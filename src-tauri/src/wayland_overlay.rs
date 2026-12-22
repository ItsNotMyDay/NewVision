//! Small Wayland helper that draws temporary display labels using wlr-layer-shell.
//! It runs as a child mode of the main NewVision executable, so no additional
//! sidecar binary or platform-independent Tauri window behavior is required.

use std::{
    fs,
    io::{self, Write},
    thread,
    time::Duration,
};

use fontdue::{Font, FontSettings};
use serde::{Deserialize, Serialize};
use smithay_client_toolkit::{
    compositor::{CompositorHandler, CompositorState},
    delegate_registry, output::{OutputHandler, OutputInfo, OutputState},
    registry::{ProvidesRegistryState, RegistryState},
    registry_handlers,
    shell::{
        wlr_layer::{
            Anchor, KeyboardInteractivity, Layer, LayerShell, LayerShellHandler, LayerSurface,
            LayerSurfaceConfigure,
        },
        WaylandSurface,
    },
    shm::{slot::SlotPool, Shm, ShmHandler},
};
use wayland_client::{
    globals::registry_queue_init,
    protocol::{wl_output, wl_shm, wl_surface},
    Connection, QueueHandle,
};

const WIDTH: u32 = 420;
const HEIGHT: u32 = 104;
const OUTPUT_MARGIN: i32 = 24;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct OverlaySpec {
    pub output_name: String,
    pub heading: String,
    pub display_name: String,
}

fn normalize_output_identity(value: &str) -> String {
    value
        .chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn output_identity_score(info: &OutputInfo, monitor_name: &str) -> u8 {
    let desired = normalize_output_identity(monitor_name);
    if desired.is_empty() {
        return 0;
    }

    let connector_name = info.name.as_deref()
        .map(normalize_output_identity)
        .unwrap_or_default();
    let description = info.description.as_deref()
        .map(normalize_output_identity)
        .unwrap_or_default();
    let model = normalize_output_identity(&info.model);
    let make_and_model = normalize_output_identity(&format!("{} {}", info.make, info.model));

    if connector_name == desired {
        return 100;
    }
    if description == desired {
        return 95;
    }
    if model == desired {
        return 90;
    }
    if !description.is_empty() && description.contains(&desired) {
        return 85;
    }
    if !model.is_empty() && model.contains(&desired) {
        return 80;
    }
    if make_and_model.contains(&desired) {
        return 70;
    }

    0
}

pub(crate) fn run_from_json(payload: &str) -> Result<(), String> {
    let specs: Vec<OverlaySpec> = serde_json::from_str(payload)
        .map_err(|e| format!("Не удалось прочитать параметры Wayland-индикатора: {e}"))?;
    if specs.is_empty() {
        return Ok(());
    }

    let font = load_system_font()?;
    let connection = Connection::connect_to_env()
        .map_err(|e| format!("Не удалось подключиться к Wayland: {e}"))?;
    let (globals, mut event_queue) = registry_queue_init(&connection)
        .map_err(|e| format!("Не удалось прочитать Wayland registry: {e}"))?;
    let qh = event_queue.handle();

    let compositor = CompositorState::bind(&globals, &qh)
        .map_err(|e| format!("Wayland compositor не предоставляет wl_compositor: {e}"))?;
    let layer_shell = LayerShell::bind(&globals, &qh)
        .map_err(|_| "Композитор не поддерживает zwlr_layer_shell_v1 (wlr-layer-shell).".to_string())?;
    let shm = Shm::bind(&globals, &qh)
        .map_err(|e| format!("Wayland compositor не предоставляет wl_shm: {e}"))?;

    let mut state = OverlayState {
        registry_state: RegistryState::new(&globals),
        output_state: OutputState::new(&globals, &qh),
        shm,
        pool: None,
        font,
        specs,
        layers: Vec::new(),
        sizes: Vec::new(),
        configured: Vec::new(),
        ready: false,
        closed: false,
    };

    // The initial roundtrip populates wl_output names before surfaces are created.
    event_queue.roundtrip(&mut state)
        .map_err(|e| format!("Не удалось получить список Wayland-дисплеев: {e}"))?;

    let mut outputs = Vec::with_capacity(state.specs.len());
    let mut used_output_ids = Vec::with_capacity(state.specs.len());
    for spec in &state.specs {
        // Tauri/winit may expose the monitor's human-readable EDID name
        // ("LG FULL HD"), while wl_output.name is only the connector
        // ("HDMI-A-1"). Match all stable identity fields advertised by
        // the compositor, preferring exact description/model matches.
        let mut candidates = state.output_state.outputs()
            .filter_map(|output| {
                let info = state.output_state.info(&output)?;
                if used_output_ids.contains(&info.id) {
                    return None;
                }
                let score = output_identity_score(&info, &spec.output_name);
                (score > 0).then_some((score, info.id, output.clone(), info))
            })
            .collect::<Vec<_>>();
        candidates.sort_by(|left, right| right.0.cmp(&left.0));

        let best_score = candidates.first().map(|candidate| candidate.0);
        let matching_count = best_score.map(|score| {
            candidates.iter().filter(|candidate| candidate.0 == score).count()
        }).unwrap_or(0);

        if matching_count != 1 {
            let available = state.output_state.outputs()
                .filter_map(|output| state.output_state.info(&output))
                .map(|info| {
                    format!(
                        "{} [description: {}; make: {}; model: {}]",
                        info.name.as_deref().unwrap_or("без connector-имени"),
                        info.description.as_deref().unwrap_or("—"),
                        info.make,
                        info.model
                    )
                })
                .collect::<Vec<_>>()
                .join("; ");
            if matching_count > 1 {
                return Err(format!(
                    "Не удалось однозначно сопоставить дисплей '{}': найдено несколько подходящих выходов: {}",
                    spec.output_name,
                    candidates.iter()
                        .take_while(|candidate| Some(candidate.0) == best_score)
                        .map(|candidate| candidate.3.name.as_deref().unwrap_or("без имени").to_string())
                        .collect::<Vec<_>>()
                        .join(", ")
                ));
            }
            return Err(format!(
                "Не удалось сопоставить дисплей '{}' с Wayland output. Доступные выходы: {}",
                spec.output_name,
                if available.is_empty() { "нет данных".to_string() } else { available }
            ));
        }

        let (_, output_id, output, _) = candidates.remove(0);
        used_output_ids.push(output_id);
        outputs.push(output);
    }

    let pool_size = (WIDTH as usize) * (HEIGHT as usize) * 4 * state.specs.len();
    state.pool = Some(
        SlotPool::new(pool_size.max((WIDTH * HEIGHT * 4) as usize), &state.shm)
            .map_err(|e| format!("Не удалось создать буфер Wayland: {e}"))?
    );

    for (spec_index, output) in outputs.iter().enumerate() {
        let surface = compositor.create_surface(&qh);
        let layer = layer_shell.create_layer_surface(
            &qh,
            surface,
            Layer::Overlay,
            Some("newvision-display-identification"),
            Some(output),
        );
        layer.set_size(WIDTH, HEIGHT);
        layer.set_anchor(Anchor::BOTTOM | Anchor::RIGHT);
        layer.set_margin(0, OUTPUT_MARGIN, OUTPUT_MARGIN, 0);
        layer.set_exclusive_zone(0);
        layer.set_keyboard_interactivity(KeyboardInteractivity::None);
        layer.commit();

        state.layers.push(layer);
        state.sizes.push((WIDTH, HEIGHT));
        state.configured.push(false);
        let _ = spec_index;
    }

    // Once every output has configured and displayed its buffer, the parent
    // receives READY. The helper stays alive for five seconds and then exits.
    while !state.closed {
        event_queue.blocking_dispatch(&mut state)
            .map_err(|e| format!("Ошибка обработки Wayland-событий: {e}"))?;
    }

    Ok(())
}

fn load_system_font() -> Result<Font, String> {
    let candidates = [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSansCondensed.ttf",
        "/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf",
        "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
        "/usr/share/fonts/TTF/DejaVuSans.ttf",
    ];

    for path in candidates {
        if let Ok(bytes) = fs::read(path) {
            if let Ok(font) = Font::from_bytes(bytes, FontSettings::default()) {
                return Ok(font);
            }
        }
    }

    Err("Не найден системный TrueType-шрифт. Установите fonts-dejavu-core или аналогичный шрифт.".to_string())
}

struct OverlayState {
    registry_state: RegistryState,
    output_state: OutputState,
    shm: Shm,
    pool: Option<SlotPool>,
    font: Font,
    specs: Vec<OverlaySpec>,
    layers: Vec<LayerSurface>,
    sizes: Vec<(u32, u32)>,
    configured: Vec<bool>,
    ready: bool,
    closed: bool,
}

impl OverlayState {
    fn draw(&mut self, index: usize) -> Result<(), String> {
        let (width, height) = self.sizes[index];
        let spec = self.specs[index].clone();
        let font = &self.font;
        let pool = self.pool.as_mut().ok_or_else(|| "Wayland buffer pool is not initialized".to_string())?;
        let (buffer, canvas) = pool
            .create_buffer(width as i32, height as i32, width as i32 * 4, wl_shm::Format::Argb8888)
            .map_err(|e| format!("Не удалось выделить буфер метки дисплея: {e}"))?;

        draw_badge(canvas, width, height, font, &spec);

        let layer = &self.layers[index];
        layer.wl_surface().damage_buffer(0, 0, width as i32, height as i32);
        buffer.attach_to(layer.wl_surface())
            .map_err(|e| format!("Не удалось прикрепить изображение метки: {e}"))?;
        layer.commit();

        if !self.configured[index] {
            self.configured[index] = true;
        }
        if !self.ready && self.configured.iter().all(|configured| *configured) {
            self.ready = true;
            println!("READY");
            let _ = io::stdout().flush();
            thread::spawn(|| {
                thread::sleep(Duration::from_secs(5));
                std::process::exit(0);
            });
        }
        Ok(())
    }
}

fn draw_badge(canvas: &mut [u8], width: u32, height: u32, font: &Font, spec: &OverlaySpec) {
    canvas.fill(0);

    for y in 0..height {
        for x in 0..width {
            if inside_rounded_rect(x, y, width, height, 14) {
                set_pixel(canvas, width, x as i32, y as i32, [20, 27, 39, 238], 255);
            }
        }
    }

    for y in 17..(height.saturating_sub(17)) {
        for x in 0..4 {
            set_pixel(canvas, width, x as i32, y as i32, [98, 210, 157, 255], 255);
        }
    }

    draw_text(canvas, width, height, font, &spec.heading, 23, 35, 14.0, [157, 174, 195, 255]);
    draw_text(canvas, width, height, font, &spec.display_name, 23, 76, 24.0, [242, 246, 252, 255]);
}

fn inside_rounded_rect(x: u32, y: u32, width: u32, height: u32, radius: i32) -> bool {
    let x = x as i32;
    let y = y as i32;
    let width = width as i32;
    let height = height as i32;
    let nearest_x = x.clamp(radius, width - radius - 1);
    let nearest_y = y.clamp(radius, height - radius - 1);
    let dx = x - nearest_x;
    let dy = y - nearest_y;
    dx * dx + dy * dy <= radius * radius
}

fn draw_text(
    canvas: &mut [u8],
    width: u32,
    height: u32,
    font: &Font,
    text: &str,
    origin_x: i32,
    baseline: i32,
    size: f32,
    color: [u8; 4],
) {
    let mut pen_x = origin_x;
    for character in text.chars() {
        let (metrics, bitmap) = font.rasterize(character, size);
        if pen_x + metrics.advance_width.ceil() as i32 > width as i32 - 18 {
            break;
        }
        let glyph_left = pen_x + metrics.xmin;
        let glyph_top = baseline - metrics.ymin - metrics.height as i32;
        for glyph_y in 0..metrics.height {
            for glyph_x in 0..metrics.width {
                let coverage = bitmap[glyph_y * metrics.width + glyph_x];
                if coverage == 0 {
                    continue;
                }
                set_pixel(
                    canvas,
                    width,
                    glyph_left + glyph_x as i32,
                    glyph_top + glyph_y as i32,
                    color,
                    coverage,
                );
            }
        }
        pen_x += metrics.advance_width.round() as i32;
    }
    let _ = height;
}

fn set_pixel(
    canvas: &mut [u8],
    width: u32,
    x: i32,
    y: i32,
    color: [u8; 4],
    coverage: u8,
) {
    if x < 0 || y < 0 || x >= width as i32 {
        return;
    }
    let index = (y as usize * width as usize + x as usize) * 4;
    if index + 3 >= canvas.len() {
        return;
    }

    let source_alpha = (u16::from(color[3]) * u16::from(coverage) / 255) as u8;
    let inverse_alpha = 255u16 - u16::from(source_alpha);
    let source_red = u16::from(color[0]) * u16::from(source_alpha) / 255;
    let source_green = u16::from(color[1]) * u16::from(source_alpha) / 255;
    let source_blue = u16::from(color[2]) * u16::from(source_alpha) / 255;

    // wl_shm::Argb8888 is a premultiplied ARGB value in native little-endian bytes.
    canvas[index] = (source_blue + u16::from(canvas[index]) * inverse_alpha / 255) as u8;
    canvas[index + 1] = (source_green + u16::from(canvas[index + 1]) * inverse_alpha / 255) as u8;
    canvas[index + 2] = (source_red + u16::from(canvas[index + 2]) * inverse_alpha / 255) as u8;
    canvas[index + 3] = (u16::from(source_alpha) + u16::from(canvas[index + 3]) * inverse_alpha / 255) as u8;
}

impl CompositorHandler for OverlayState {
    fn scale_factor_changed(
        &mut self,
        _conn: &Connection,
        _qh: &QueueHandle<Self>,
        _surface: &wl_surface::WlSurface,
        _new_factor: i32,
    ) {
    }

    fn transform_changed(
        &mut self,
        _conn: &Connection,
        _qh: &QueueHandle<Self>,
        _surface: &wl_surface::WlSurface,
        _new_transform: wl_output::Transform,
    ) {
    }

    fn frame(
        &mut self,
        _conn: &Connection,
        _qh: &QueueHandle<Self>,
        _surface: &wl_surface::WlSurface,
        _time: u32,
    ) {
    }

    fn surface_enter(
        &mut self,
        _conn: &Connection,
        _qh: &QueueHandle<Self>,
        _surface: &wl_surface::WlSurface,
        _output: &wl_output::WlOutput,
    ) {
    }

    fn surface_leave(
        &mut self,
        _conn: &Connection,
        _qh: &QueueHandle<Self>,
        _surface: &wl_surface::WlSurface,
        _output: &wl_output::WlOutput,
    ) {
    }
}

impl OutputHandler for OverlayState {
    fn output_state(&mut self) -> &mut OutputState {
        &mut self.output_state
    }

    fn new_output(
        &mut self,
        _conn: &Connection,
        _qh: &QueueHandle<Self>,
        _output: wl_output::WlOutput,
    ) {
    }

    fn update_output(
        &mut self,
        _conn: &Connection,
        _qh: &QueueHandle<Self>,
        _output: wl_output::WlOutput,
    ) {
    }

    fn output_destroyed(
        &mut self,
        _conn: &Connection,
        _qh: &QueueHandle<Self>,
        _output: wl_output::WlOutput,
    ) {
        self.closed = true;
    }
}

impl LayerShellHandler for OverlayState {
    fn closed(
        &mut self,
        _conn: &Connection,
        _qh: &QueueHandle<Self>,
        _layer: &LayerSurface,
    ) {
        self.closed = true;
    }

    fn configure(
        &mut self,
        _conn: &Connection,
        _qh: &QueueHandle<Self>,
        layer: &LayerSurface,
        configure: LayerSurfaceConfigure,
        _serial: u32,
    ) {
        let index = self.layers.iter().position(|candidate| {
            candidate.wl_surface() == layer.wl_surface()
        });
        let Some(index) = index else {
            return;
        };

        if configure.new_size.0 > 0 && configure.new_size.1 > 0 {
            self.sizes[index] = configure.new_size;
        }

        if let Err(error) = self.draw(index) {
            eprintln!("Wayland overlay rendering failed: {error}");
            self.closed = true;
        }
    }
}

impl ShmHandler for OverlayState {
    fn shm_state(&mut self) -> &mut Shm {
        &mut self.shm
    }
}

delegate_registry!(OverlayState);
smithay_client_toolkit::delegate_dispatch2!(OverlayState);

impl ProvidesRegistryState for OverlayState {
    fn registry(&mut self) -> &mut RegistryState {
        &mut self.registry_state
    }

    registry_handlers! {
        OutputState
    }
}
