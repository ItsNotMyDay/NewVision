#[cfg(target_os = "linux")]
mod wayland_overlay;

use std::{
    collections::HashMap,
    fs,
    net::IpAddr,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    thread,
    time::Duration,
};

use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, State,
    WebviewUrl, WebviewWindowBuilder,
};
use uuid::Uuid;
use tauri_plugin_shell::{process::{CommandChild, CommandEvent}, ShellExt};

const GO2RTC_BASE_URL: &str = "http://127.0.0.1:1984";
const GO2RTC_API_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
struct AppConfig {
    version: u32,
    cameras: Vec<Camera>,
    groups: Vec<CameraGroup>,
    layouts: HashMap<String, Vec<String>>,
    qualities: HashMap<String, HashMap<String, String>>,
    display_names: HashMap<String, String>,
    selected_monitors: Vec<usize>,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            version: 1,
            cameras: Vec::new(),
            groups: Vec::new(),
            layouts: HashMap::new(),
            qualities: HashMap::new(),
            display_names: HashMap::new(),
            selected_monitors: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CameraGroup {
    id: String,
    name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Camera {
    id: String,
    name: String,
    ip: String,
    port: u16,
    #[serde(default)]
    group_id: Option<String>,
    // RTSP credentials are stored in the user's app_config_dir/config.json.
    // They are deliberately never sent back to the frontend.
    password: String,
}

#[derive(Debug, Deserialize)]
struct AddCameraInput {
    name: String,
    ip: String,
    port: u16,
    password: String,
}

#[derive(Debug, Clone, Serialize)]
struct CameraDto {
    id: String,
    name: String,
    ip: String,
    port: u16,
    group_id: Option<String>,
    low_stream: String,
    high_stream: String,
}

impl From<&Camera> for CameraDto {
    fn from(camera: &Camera) -> Self {
        Self {
            id: camera.id.clone(),
            name: camera.name.clone(),
            ip: camera.ip.clone(),
            port: camera.port,
            group_id: camera.group_id.clone(),
            low_stream: stream_name(&camera.id, "low"),
            high_stream: stream_name(&camera.id, "high"),
        }
    }
}

#[derive(Debug, Serialize)]
struct AddCameraResult {
    camera: CameraDto,
    relay_ready: bool,
    warning: Option<String>,
}

#[derive(Debug, Serialize)]
struct AppSnapshot {
    cameras: Vec<CameraDto>,
    groups: Vec<CameraGroup>,
    layouts: HashMap<String, Vec<String>>,
    qualities: HashMap<String, HashMap<String, String>>,
    selected_monitors: Vec<usize>,
    go2rtc_url: String,
    relay_ready: bool,
}

#[derive(Debug, Clone, Serialize)]
struct MonitorDto {
    index: usize,
    name: String,
    display_name: String,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale_factor: f64,
}

struct AppState {
    config: Mutex<AppConfig>,
    config_path: PathBuf,
    go2rtc_config_path: PathBuf,
    child: Mutex<Option<CommandChild>>,
    sidecar_running: AtomicBool,
    shutting_down: AtomicBool,
    go2rtc_url: String,
    display_overlay_child: Mutex<Option<std::process::Child>>,
}

fn lock_error<T>(_: std::sync::PoisonError<T>) -> String {
    "Внутренняя ошибка: состояние приложения заблокировано".to_string()
}

fn load_config(path: &Path) -> AppConfig {
    match fs::read_to_string(path) {
        Ok(contents) => serde_json::from_str::<AppConfig>(&contents).unwrap_or_default(),
        Err(_) => AppConfig::default(),
    }
}

fn persist_config(path: &Path, config: &AppConfig) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Не удалось определить каталог настроек".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("Не удалось создать каталог настроек: {e}"))?;

    let json = serde_json::to_vec_pretty(config)
        .map_err(|e| format!("Не удалось сериализовать настройки: {e}"))?;
    fs::write(path, json).map_err(|e| format!("Не удалось сохранить config.json: {e}"))
}

fn stream_name(camera_id: &str, quality: &str) -> String {
    format!("cam_{camera_id}_{quality}")
}

fn rtsp_url(camera: &Camera, quality: &str) -> String {
    let encoded_password = utf8_percent_encode(&camera.password, NON_ALPHANUMERIC).to_string();
    let host = match camera.ip.parse::<IpAddr>() {
        Ok(IpAddr::V6(_)) => format!("[{}]", camera.ip),
        _ => camera.ip.clone(),
    };
    let path = if quality == "high" { "onvif1" } else { "onvif2" };

    format!(
        "rtsp://admin:{encoded_password}@{host}:{}/{path}",
        camera.port
    )
}

fn http_client() -> Result<Client, String> {
    Client::builder()
        .timeout(GO2RTC_API_TIMEOUT)
        .build()
        .map_err(|e| format!("Не удалось создать HTTP-клиент: {e}"))
}

fn relay_is_ready(base_url: &str) -> bool {
    let Ok(client) = http_client() else {
        return false;
    };
    client
        .get(format!("{base_url}/api/streams"))
        .send()
        .map(|response| response.status().is_success())
        .unwrap_or(false)
}

fn register_one_stream(
    client: &Client,
    base_url: &str,
    name: &str,
    source: &str,
) -> Result<(), String> {
    let response = client
        .put(format!("{base_url}/api/streams"))
        .query(&[("name", name), ("src", source)])
        .send()
        .map_err(|e| format!("Не удалось обратиться к go2rtc: {e}"))?;

    response
        .error_for_status()
        .map(|_| ())
        .map_err(|e| format!("go2rtc отклонил поток {name}: {e}"))
}

fn register_camera(client: &Client, base_url: &str, camera: &Camera) -> Result<(), String> {
    let low_name = stream_name(&camera.id, "low");
    let high_name = stream_name(&camera.id, "high");

    register_one_stream(client, base_url, &low_name, &rtsp_url(camera, "low"))?;
    if let Err(error) = register_one_stream(client, base_url, &high_name, &rtsp_url(camera, "high")) {
        // Do not leave a half-registered camera if only its second stream failed.
        let _ = delete_one_stream(client, base_url, &low_name);
        return Err(error);
    }
    Ok(())
}

fn delete_one_stream(client: &Client, base_url: &str, name: &str) -> Result<(), String> {
    let response = client
        .delete(format!("{base_url}/api/streams"))
        .query(&[("src", name)])
        .send()
        .map_err(|e| format!("Не удалось удалить поток {name}: {e}"))?;

    response
        .error_for_status()
        .map(|_| ())
        .map_err(|e| format!("go2rtc не удалил поток {name}: {e}"))
}

fn delete_camera_streams(client: &Client, base_url: &str, camera_id: &str) {
    let _ = delete_one_stream(client, base_url, &stream_name(camera_id, "low"));
    let _ = delete_one_stream(client, base_url, &stream_name(camera_id, "high"));
}

fn ensure_go2rtc_yaml(path: &Path) -> Result<(), String> {
    if path.exists() {
        return Ok(());
    }

    let parent = path
        .parent()
        .ok_or_else(|| "Не удалось определить каталог go2rtc.yaml".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("Не удалось создать каталог go2rtc: {e}"))?;

    // API is bound to loopback only. RTSP sources can still point to Radmin VPN IPs.
    let yaml = r#"api:
  listen: 127.0.0.1:1984
  origin: "*"
log:
  level: warn
"#;
    fs::write(path, yaml).map_err(|e| format!("Не удалось создать go2rtc.yaml: {e}"))
}

fn sync_saved_cameras(app: AppHandle) {
    let base_url = app.state::<AppState>().go2rtc_url.clone();
    let Ok(client) = http_client() else {
        return;
    };

    for attempt in 0..40 {
        if relay_is_ready(&base_url) {
            // Read the latest JSON snapshot only after go2rtc is ready. This also
            // includes cameras added while the sidecar was still starting.
            let cameras = match app.state::<AppState>().config.lock() {
                Ok(config) => config.cameras.clone(),
                Err(_) => return,
            };
            for camera in &cameras {
                if let Err(error) = register_camera(&client, &base_url, camera) {
                    eprintln!("NewVision: {error}");
                }
            }
            return;
        }
        if attempt < 39 {
            thread::sleep(Duration::from_millis(500));
        }
    }
    eprintln!("NewVision: go2rtc did not become ready; saved cameras will be retried next launch.");
}

fn start_go2rtc(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let base_url = state.go2rtc_url.clone();

    if relay_is_ready(&base_url) {
        let app_handle = app.clone();
        thread::spawn(move || sync_saved_cameras(app_handle));
        return Ok(());
    }

    // Only one supervisor/startup path may spawn the bundled relay.
    if state
        .sidecar_running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(());
    }

    let spawn_result = (|| {
        ensure_go2rtc_yaml(&state.go2rtc_config_path)?;
        let config_path = state.go2rtc_config_path.to_string_lossy().to_string();
        let command = app
            .shell()
            .sidecar("go2rtc")
            .map_err(|e| format!("Не удалось найти встроенный sidecar go2rtc: {e}"))?
            .args(["-config".to_string(), config_path])
            .set_process_group(true)
            .kill_on_drop(true);

        command
            .spawn()
            .map_err(|e| format!("Не удалось запустить go2rtc sidecar: {e}"))
    })();

    let (mut events, child) = match spawn_result {
        Ok(result) => result,
        Err(error) => {
            state.sidecar_running.store(false, Ordering::SeqCst);
            return Err(error);
        }
    };
    *state.child.lock().map_err(lock_error)? = Some(child);

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(event) = events.recv().await {
            match event {
                CommandEvent::Stdout(line) => {
                    let line = String::from_utf8_lossy(&line);
                    eprintln!("go2rtc: {line}");
                }
                CommandEvent::Stderr(line) => {
                    let line = String::from_utf8_lossy(&line);
                    eprintln!("go2rtc: {line}");
                }
                CommandEvent::Terminated(payload) => {
                    eprintln!("NewVision: go2rtc terminated with code {:?}", payload.code);
                }
                _ => {}
            }
        }

        // The supervisor observes this flag and starts a fresh process.
        let state = app_handle.state::<AppState>();
        state.sidecar_running.store(false, Ordering::SeqCst);
        if let Ok(mut child) = state.child.lock() {
            child.take();
        };
    });

    let app_handle = app.clone();
    thread::spawn(move || sync_saved_cameras(app_handle));
    Ok(())
}

fn supervise_go2rtc(app: AppHandle) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(3));
        let state = app.state::<AppState>();

        if state.shutting_down.load(Ordering::SeqCst) {
            break;
        }
        if relay_is_ready(&state.go2rtc_url) {
            continue;
        }
        if !state.sidecar_running.load(Ordering::SeqCst) {
            if let Err(error) = start_go2rtc(&app) {
                eprintln!("NewVision: automatic go2rtc restart failed: {error}");
            }
        }
    });
}

fn to_monitor_dto(
    index: usize,
    monitor: &tauri::window::Monitor,
    display_names: &HashMap<String, String>,
) -> MonitorDto {
    let position = monitor.position();
    let size = monitor.size();
    let name = monitor
        .name()
        .map(|name| name.to_string())
        .unwrap_or_else(|| format!("Монитор {}", index + 1));
    let display_name = display_names
        .get(&index.to_string())
        .filter(|value| !value.trim().is_empty())
        .cloned()
        .unwrap_or_else(|| name.clone());

    MonitorDto {
        index,
        name,
        display_name,
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
        scale_factor: monitor.scale_factor(),
    }
}

#[tauri::command]
fn list_monitors(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<MonitorDto>, String> {
    let window = app
        .get_webview_window("main")
        .or_else(|| app.webview_windows().into_values().next())
        .ok_or_else(|| "Не найдено окно приложения для получения списка мониторов".to_string())?;

    let monitors = window
        .available_monitors()
        .map_err(|e| format!("Не удалось получить мониторы: {e}"))?;
    let display_names = state.config.lock().map_err(lock_error)?.display_names.clone();

    Ok(monitors
        .iter()
        .enumerate()
        .map(|(index, monitor)| to_monitor_dto(index, monitor, &display_names))
        .collect())
}

#[tauri::command]
fn rename_monitor_display(
    monitor_index: usize,
    name: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Не найдено главное окно приложения".to_string())?;
    let monitors = window.available_monitors()
        .map_err(|e| format!("Не удалось получить мониторы: {e}"))?;
    if monitor_index >= monitors.len() {
        return Err("Выбранный монитор больше не доступен".to_string());
    }

    let clean_name = name.trim();
    if clean_name.chars().count() > 80 {
        return Err("Название дисплея не должно быть длиннее 80 символов".to_string());
    }

    let mut config = state.config.lock().map_err(lock_error)?;
    let previous = config.clone();
    if clean_name.is_empty() {
        config.display_names.remove(&monitor_index.to_string());
    } else {
        config.display_names.insert(monitor_index.to_string(), clean_name.to_string());
    }
    if let Err(error) = persist_config(&state.config_path, &config) {
        *config = previous;
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
fn get_monitor_display_label(
    monitor_index: usize,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Не найдено главное окно приложения".to_string())?;
    let monitors = window.available_monitors()
        .map_err(|e| format!("Не удалось получить мониторы: {e}"))?;
    let monitor = monitors.get(monitor_index)
        .ok_or_else(|| "Выбранный монитор больше не доступен".to_string())?;

    let hardware_name = monitor.name()
        .map(|name| name.to_string())
        .unwrap_or_else(|| format!("Монитор {}", monitor_index + 1));
    let config = state.config.lock().map_err(lock_error)?;
    Ok(config.display_names
        .get(&monitor_index.to_string())
        .filter(|value| !value.trim().is_empty())
        .cloned()
        .unwrap_or(hardware_name))
}

#[cfg(target_os = "linux")]
fn launch_wayland_display_identification(
    state: &AppState,
    specs: Vec<wayland_overlay::OverlaySpec>,
) -> Result<usize, String> {
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};
    use std::sync::mpsc;

    if specs.is_empty() {
        return Ok(0);
    }

    let mut child_slot = state.display_overlay_child.lock().map_err(lock_error)?;
    if let Some(mut previous) = child_slot.take() {
        let _ = previous.kill();
        let _ = previous.wait();
    }

    let executable = std::env::current_exe()
        .map_err(|e| format!("Не удалось определить исполняемый файл NewVision: {e}"))?;
    let payload = serde_json::to_string(&specs)
        .map_err(|e| format!("Не удалось подготовить список дисплеев: {e}"))?;

    let mut child = Command::new(executable)
        .arg("--newvision-wayland-overlay")
        .arg(payload)
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .map_err(|e| format!("Не удалось запустить Wayland-индикатор дисплеев: {e}"))?;

    let stdout = child.stdout.take()
        .ok_or_else(|| "Не удалось получить канал запуска Wayland-индикатора".to_string())?;
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let _ = reader.read_line(&mut line);
        let _ = sender.send(line);
    });

    match receiver.recv_timeout(Duration::from_secs(10)) {
        Ok(line) if line.trim() == "READY" => {
            *child_slot = Some(child);
            Ok(specs.len())
        }
        Ok(line) => {
            let _ = child.kill();
            let _ = child.wait();
            let details = line.trim();
            if details.is_empty() {
                Err("Wayland-индикатор завершился до отображения меток. Проверьте поддержку wlr-layer-shell в композиторе.".to_string())
            } else {
                Err(details.strip_prefix("ERROR:")
                    .unwrap_or(details)
                    .trim()
                    .to_string())
            }
        }
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            Err(format!("Wayland-индикатор не подтвердил запуск ({error}). Проверьте поддержку zwlr_layer_shell_v1 и доступность шрифтов в системе."))
        }
    }
}

#[tauri::command]
async fn identify_monitors(
    app: AppHandle,
    _state: State<'_, AppState>,
) -> Result<usize, String> {
    let main_window = app
        .get_webview_window("main")
        .ok_or_else(|| "Не найдено главное окно приложения".to_string())?;
    let monitors = main_window.available_monitors()
        .map_err(|e| format!("Не удалось получить мониторы: {e}"))?;

    // On Linux Wayland, window positioning is controlled by the compositor.
    // Use real layer-shell surfaces bound to wl_output instead of xdg_toplevel windows.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WAYLAND_DISPLAY").is_some() {
        let display_names = _state.config.lock().map_err(lock_error)?.display_names.clone();
        let mut specs = Vec::with_capacity(monitors.len());
        for (index, monitor) in monitors.iter().enumerate() {
            let output_name = monitor.name()
                .map(|name| name.to_string())
                .filter(|name| !name.trim().is_empty())
                .ok_or_else(|| format!("Не удалось определить Wayland output для дисплея {}.", index + 1))?;
            let display_name = display_names
                .get(&index.to_string())
                .filter(|value| !value.trim().is_empty())
                .cloned()
                .unwrap_or_else(|| output_name.clone());
            specs.push(wayland_overlay::OverlaySpec {
                output_name,
                heading: format!("ДИСПЛЕЙ {}", index + 1),
                display_name,
            });
        }
        return launch_wayland_display_identification(&_state, specs);
    }

    // Windows and Linux X11 keep the original Tauri-window implementation.
    let mut created = 0usize;

    for (index, monitor) in monitors.iter().enumerate() {
        let label = format!("identify-{index}");
        if let Some(previous) = app.get_webview_window(&label) {
            let _ = previous.close();
        }

        let scale = monitor.scale_factor().max(1.0);
        let popup_width = (420.0 * scale).round() as u32;
        let popup_height = (104.0 * scale).round() as u32;
        let margin = (24.0 * scale).round() as i32;
        let position = monitor.position();
        let size = monitor.size();
        let x = position.x + size.width as i32 - popup_width as i32 - margin;
        let y = position.y + size.height as i32 - popup_height as i32 - margin;

        let overlay = WebviewWindowBuilder::new(
            &app,
            &label,
            WebviewUrl::App("index.html".into()),
        )
        .title(format!("NewVision — определение дисплея {}", index + 1))
        .decorations(false)
        .resizable(false)
        .focused(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .transparent(true)
        .no_redirection_bitmap(true)
        .shadow(false)
        .position(x as f64 / scale, y as f64 / scale)
        .inner_size(popup_width as f64 / scale, popup_height as f64 / scale)
        .build()
        .map_err(|e| format!("Не удалось создать метку дисплея {}: {e}", index + 1))?;

        overlay.set_position(PhysicalPosition::new(x, y))
            .map_err(|e| format!("Не удалось разместить метку дисплея {}: {e}", index + 1))?;
        overlay.set_size(PhysicalSize::new(popup_width, popup_height))
            .map_err(|e| format!("Не удалось изменить размер метки дисплея {}: {e}", index + 1))?;
        overlay.show()
            .map_err(|e| format!("Не удалось показать метку дисплея {}: {e}", index + 1))?;

        thread::spawn(move || {
            thread::sleep(Duration::from_secs(5));
            let _ = overlay.close();
        });
        created += 1;
    }

    Ok(created)
}

#[tauri::command]
fn get_app_snapshot(state: State<'_, AppState>) -> Result<AppSnapshot, String> {
    let config = state.config.lock().map_err(lock_error)?.clone();
    let cameras = config.cameras.iter().map(CameraDto::from).collect();

    Ok(AppSnapshot {
        cameras,
        groups: config.groups,
        layouts: config.layouts,
        qualities: config.qualities,
        selected_monitors: config.selected_monitors,
        go2rtc_url: state.go2rtc_url.clone(),
        relay_ready: relay_is_ready(&state.go2rtc_url),
    })
}

#[tauri::command]
fn add_camera(input: AddCameraInput, state: State<'_, AppState>) -> Result<AddCameraResult, String> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err("Укажите название камеры".to_string());
    }
    if name.chars().count() > 80 {
        return Err("Название камеры не должно быть длиннее 80 символов".to_string());
    }

    let ip: IpAddr = input
        .ip
        .trim()
        .parse()
        .map_err(|_| "Введите корректный IPv4 или IPv6 адрес камеры".to_string())?;
    if input.port == 0 {
        return Err("Порт должен быть в диапазоне 1–65535".to_string());
    }

    let camera = Camera {
        id: Uuid::new_v4().simple().to_string(),
        name: name.to_string(),
        ip: ip.to_string(),
        port: input.port,
        group_id: None,
        password: input.password,
    };

    {
        let mut config = state.config.lock().map_err(lock_error)?;
        config.cameras.push(camera.clone());
        if let Err(error) = persist_config(&state.config_path, &config) {
            config.cameras.retain(|item| item.id != camera.id);
            return Err(error);
        }
    }

    let relay_result = http_client().and_then(|client| {
        register_camera(&client, &state.go2rtc_url, &camera)
    });
    let (relay_ready, warning) = match relay_result {
        Ok(()) => (true, None),
        Err(error) => (false, Some(format!(
            "Камера сохранена. Потоки будут зарегистрированы, когда go2rtc станет доступен: {error}"
        ))),
    };

    Ok(AddCameraResult {
        camera: CameraDto::from(&camera),
        relay_ready,
        warning,
    })
}


#[tauri::command]
fn add_group(name: String, state: State<'_, AppState>) -> Result<CameraGroup, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Укажите название группы".to_string());
    }
    if name.chars().count() > 80 {
        return Err("Название группы не должно быть длиннее 80 символов".to_string());
    }

    let group = CameraGroup {
        id: Uuid::new_v4().simple().to_string(),
        name: name.to_string(),
    };
    let mut config = state.config.lock().map_err(lock_error)?;
    let previous = config.clone();
    config.groups.push(group.clone());
    if let Err(error) = persist_config(&state.config_path, &config) {
        *config = previous;
        return Err(error);
    }
    Ok(group)
}

#[tauri::command]
fn rename_group(
    group_id: String,
    name: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Укажите название группы".to_string());
    }
    if name.chars().count() > 80 {
        return Err("Название группы не должно быть длиннее 80 символов".to_string());
    }

    let mut config = state.config.lock().map_err(lock_error)?;
    let previous = config.clone();
    let group = config.groups.iter_mut()
        .find(|group| group.id == group_id)
        .ok_or_else(|| "Группа не найдена".to_string())?;
    group.name = name.to_string();
    if let Err(error) = persist_config(&state.config_path, &config) {
        *config = previous;
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
fn move_camera(
    camera_id: String,
    target_group_id: Option<String>,
    target_index: usize,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let mut config = state.config.lock().map_err(lock_error)?;
    if let Some(group_id) = target_group_id.as_ref() {
        if !config.groups.iter().any(|group| &group.id == group_id) {
            return Err("Целевая группа больше не существует".to_string());
        }
    }

    let previous = config.clone();
    let current_index = config.cameras.iter()
        .position(|camera| camera.id == camera_id)
        .ok_or_else(|| "Камера не найдена".to_string())?;
    let mut camera = config.cameras.remove(current_index);
    camera.group_id = target_group_id.clone();

    let target_positions: Vec<usize> = config.cameras.iter()
        .enumerate()
        .filter_map(|(index, item)| (item.group_id.as_ref() == target_group_id.as_ref()).then_some(index))
        .collect();
    let insertion_index = if target_index < target_positions.len() {
        target_positions[target_index]
    } else {
        target_positions.last().map(|index| index + 1).unwrap_or(config.cameras.len())
    };
    config.cameras.insert(insertion_index, camera);

    if let Err(error) = persist_config(&state.config_path, &config) {
        *config = previous;
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
fn save_screen_quality(
    screen_index: usize,
    camera_id: String,
    quality: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    if quality != "low" && quality != "high" {
        return Err("Неизвестный вариант видеопотока".to_string());
    }
    let mut config = state.config.lock().map_err(lock_error)?;
    if !config.cameras.iter().any(|camera| camera.id == camera_id) {
        return Err("Камера больше не существует".to_string());
    }
    let previous = config.clone();
    config.qualities
        .entry(screen_index.to_string())
        .or_default()
        .insert(camera_id, quality);
    if let Err(error) = persist_config(&state.config_path, &config) {
        *config = previous;
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
fn delete_camera(camera_id: String, state: State<'_, AppState>) -> Result<(), String> {
    let camera_id = camera_id.trim().to_string();
    if camera_id.is_empty() {
        return Err("Не указан идентификатор камеры".to_string());
    }

    {
        let mut config = state.config.lock().map_err(lock_error)?;
        let previous = config.clone();
        config.cameras.retain(|camera| camera.id != camera_id);
        for camera_ids in config.layouts.values_mut() {
            camera_ids.retain(|id| id != &camera_id);
        }
        for screen_qualities in config.qualities.values_mut() {
            screen_qualities.remove(&camera_id);
        }
        if let Err(error) = persist_config(&state.config_path, &config) {
            *config = previous;
            return Err(error);
        }
    }

    if let Ok(client) = http_client() {
        delete_camera_streams(&client, &state.go2rtc_url, &camera_id);
    }
    Ok(())
}

#[tauri::command]
fn save_screen_layout(
    screen_index: usize,
    camera_ids: Vec<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let mut config = state.config.lock().map_err(lock_error)?;
    let known_ids: Vec<String> = config.cameras.iter().map(|camera| camera.id.clone()).collect();
    let mut unique = Vec::new();

    for id in camera_ids {
        if !known_ids.iter().any(|known| known == &id) {
            return Err(format!("Камера {id} больше не существует"));
        }
        if !unique.contains(&id) {
            unique.push(id);
        }
    }

    let previous = config.clone();
    config.layouts.insert(screen_index.to_string(), unique);
    if let Err(error) = persist_config(&state.config_path, &config) {
        *config = previous;
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
async fn open_monitor_windows(
    app: AppHandle,
    monitor_indices: Vec<usize>,
    state: State<'_, AppState>,
) -> Result<Vec<String>, String> {
    if monitor_indices.is_empty() {
        return Err("Выберите хотя бы один монитор".to_string());
    }

    // Defensive backend guard: an empty, borderless window on the primary
    // display can hide the dashboard and look like the application froze.
    let has_cameras = {
        let config = state.config.lock().map_err(lock_error)?;
        !config.cameras.is_empty()
    };
    if !has_cameras {
        return Err("Нельзя открыть экран без добавленных камер.".to_string());
    }

    let main_window = app
        .get_webview_window("main")
        .ok_or_else(|| "Не найдено главное окно приложения".to_string())?;
    let monitors = main_window
        .available_monitors()
        .map_err(|e| format!("Не удалось получить мониторы: {e}"))?;

    let mut indices = Vec::new();
    for index in monitor_indices {
        if index >= monitors.len() {
            return Err(format!("Монитор с индексом {index} больше недоступен"));
        }
        if !indices.contains(&index) {
            indices.push(index);
        }
    }

    {
        let mut config = state.config.lock().map_err(lock_error)?;
        let previous = config.clone();
        config.selected_monitors = indices.clone();
        if let Err(error) = persist_config(&state.config_path, &config) {
            *config = previous;
            return Err(error);
        }
    }

    // Close screen windows that were active before but are no longer selected.
    let stale_labels: Vec<String> = app
        .webview_windows()
        .keys()
        .filter_map(|label| {
            let index = label.strip_prefix("screen-")?.parse::<usize>().ok()?;
            if indices.contains(&index) { None } else { Some(label.clone()) }
        })
        .collect();
    for stale_label in stale_labels {
        if let Some(window) = app.get_webview_window(&stale_label) {
            window
                .close()
                .map_err(|e| format!("Не удалось закрыть невыбранное окно {stale_label}: {e}"))?;
        }
    }

    let mut labels = Vec::new();
    for index in indices {
        let monitor = &monitors[index];
        let label = format!("screen-{index}");
        let position = monitor.position();
        let size = monitor.size();
        let physical_position = PhysicalPosition::new(position.x, position.y);
        let physical_size = PhysicalSize::new(size.width, size.height);

        if let Some(window) = app.get_webview_window(&label) {
            window
                .set_position(physical_position)
                .map_err(|e| format!("Не удалось переместить окно {label}: {e}"))?;
            window
                .set_size(physical_size)
                .map_err(|e| format!("Не удалось изменить размер окна {label}: {e}"))?;
            window
                .show()
                .map_err(|e| format!("Не удалось показать окно {label}: {e}"))?;
            let _ = window.set_focus();
        } else {
            // Create at a safe origin, then position using physical monitor
            // coordinates so mixed-DPI displays do not end up offset.
            let window = WebviewWindowBuilder::new(
                &app,
                &label,
                WebviewUrl::App("index.html".into()),
            )
            .title(format!("NewVision — экран {}", index + 1))
            .decorations(false)
            .resizable(false)
            .position(0.0, 0.0)
            .inner_size(
                size.width as f64 / monitor.scale_factor(),
                size.height as f64 / monitor.scale_factor(),
            )
            .build()
            .map_err(|e| format!("Не удалось создать окно {label}: {e}"))?;
            window
                .set_position(physical_position)
                .map_err(|e| format!("Не удалось переместить окно {label}: {e}"))?;
            window
                .set_size(physical_size)
                .map_err(|e| format!("Не удалось изменить размер окна {label}: {e}"))?;
            window
                .show()
                .map_err(|e| format!("Не удалось показать окно {label}: {e}"))?;
        }
        labels.push(label);
    }

    Ok(labels)
}


#[tauri::command]
async fn open_monitor_window(
    app: AppHandle,
    monitor_index: usize,
    camera_ids: Vec<String>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    if camera_ids.is_empty() {
        return Err("Выберите хотя бы одну камеру или группу".to_string());
    }

    let main_window = app.get_webview_window("main")
        .ok_or_else(|| "Не найдено главное окно приложения".to_string())?;
    let monitors = main_window.available_monitors()
        .map_err(|e| format!("Не удалось получить мониторы: {e}"))?;
    let monitor = monitors.get(monitor_index)
        .ok_or_else(|| format!("Монитор с индексом {monitor_index} больше недоступен"))?;

    {
        let mut config = state.config.lock().map_err(lock_error)?;
        let known_ids: Vec<String> = config.cameras.iter().map(|camera| camera.id.clone()).collect();
        let mut unique = Vec::new();
        for camera_id in camera_ids {
            if !known_ids.iter().any(|known| known == &camera_id) {
                return Err("Одна из выбранных камер больше не существует".to_string());
            }
            if !unique.contains(&camera_id) {
                unique.push(camera_id);
            }
        }
        if unique.is_empty() {
            return Err("Выберите хотя бы одну камеру или группу".to_string());
        }

        let previous = config.clone();
        config.layouts.insert(monitor_index.to_string(), unique);
        if !config.selected_monitors.contains(&monitor_index) {
            config.selected_monitors.push(monitor_index);
            config.selected_monitors.sort_unstable();
        }
        if let Err(error) = persist_config(&state.config_path, &config) {
            *config = previous;
            return Err(error);
        }
    }

    let label = format!("screen-{monitor_index}");
    let position = monitor.position();
    let size = monitor.size();
    let physical_position = PhysicalPosition::new(position.x, position.y);
    let physical_size = PhysicalSize::new(size.width, size.height);

    if let Some(window) = app.get_webview_window(&label) {
        window.set_position(physical_position)
            .map_err(|e| format!("Не удалось переместить окно {label}: {e}"))?;
        window.set_size(physical_size)
            .map_err(|e| format!("Не удалось изменить размер окна {label}: {e}"))?;
        window.show().map_err(|e| format!("Не удалось показать окно {label}: {e}"))?;
        let _ = window.set_focus();
    } else {
        let window = WebviewWindowBuilder::new(
            &app,
            &label,
            WebviewUrl::App("index.html".into()),
        )
        .title(format!("NewVision — экран {}", monitor_index + 1))
        .decorations(false)
        .resizable(false)
        .position(0.0, 0.0)
        .inner_size(
            size.width as f64 / monitor.scale_factor(),
            size.height as f64 / monitor.scale_factor(),
        )
        .build()
        .map_err(|e| format!("Не удалось создать окно {label}: {e}"))?;
        window.set_position(physical_position)
            .map_err(|e| format!("Не удалось переместить окно {label}: {e}"))?;
        window.set_size(physical_size)
            .map_err(|e| format!("Не удалось изменить размер окна {label}: {e}"))?;
        window.show().map_err(|e| format!("Не удалось показать окно {label}: {e}"))?;
    }

    Ok(label)
}

#[tauri::command]
fn close_monitor_window(
    app: AppHandle,
    monitor_index: usize,
    state: State<'_, AppState>,
) -> Result<(), String> {
    {
        let mut config = state.config.lock().map_err(lock_error)?;
        let previous = config.clone();
        config.selected_monitors.retain(|index| *index != monitor_index);
        if let Err(error) = persist_config(&state.config_path, &config) {
            *config = previous;
            return Err(error);
        }
    }
    if let Some(window) = app.get_webview_window(&format!("screen-{monitor_index}")) {
        window.close().map_err(|e| format!("Не удалось закрыть экран: {e}"))?;
    }
    Ok(())
}


#[tauri::command]
fn go2rtc_status(state: State<'_, AppState>) -> bool {
    relay_is_ready(&state.go2rtc_url)
}

/// If this executable was started in its private Wayland-overlay mode, run the
/// lightweight layer-shell helper and exit without starting the Tauri UI.
pub fn maybe_run_wayland_overlay_helper() {
    #[cfg(target_os = "linux")]
    {
        use std::io::Write;

        let mut args = std::env::args().skip(1);
        if args.next().as_deref() == Some("--newvision-wayland-overlay") {
            let payload = args.next().unwrap_or_default();
            match wayland_overlay::run_from_json(&payload) {
                Ok(()) => std::process::exit(0),
                Err(error) => {
                    println!("ERROR:{error}");
                    let _ = std::io::stdout().flush();
                    std::process::exit(1);
                }
            }
        }
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            fs::create_dir_all(&config_dir)?;
            let config_path = config_dir.join("config.json");
            let go2rtc_config_path = config_dir.join("go2rtc.yaml");
            let mut config = load_config(&config_path);
            if config.cameras.is_empty() && !config.selected_monitors.is_empty() {
                config.selected_monitors.clear();
                if let Err(error) = persist_config(&config_path, &config) {
                    eprintln!("NewVision: could not clear stale monitor selection: {error}");
                }
            }

            app.manage(AppState {
                config: Mutex::new(config),
                config_path,
                go2rtc_config_path,
                child: Mutex::new(None),
                sidecar_running: AtomicBool::new(false),
                shutting_down: AtomicBool::new(false),
                go2rtc_url: GO2RTC_BASE_URL.to_string(),
                display_overlay_child: Mutex::new(None),
            });

            if let Err(error) = start_go2rtc(app.handle()) {
                eprintln!("NewVision: {error}");
            }
            supervise_go2rtc(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_monitors,
            rename_monitor_display,
            get_monitor_display_label,
            identify_monitors,
            get_app_snapshot,
            add_camera,
            add_group,
            rename_group,
            move_camera,
            delete_camera,
            save_screen_layout,
            save_screen_quality,
            open_monitor_window,
            close_monitor_window,
            open_monitor_windows,
            go2rtc_status
        ])
        .build(tauri::generate_context!())
        .expect("error while building NewVision")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app.try_state::<AppState>() {
                    state.shutting_down.store(true, Ordering::SeqCst);
                    if let Ok(mut overlay_child) = state.display_overlay_child.lock() {
                        if let Some(mut process) = overlay_child.take() {
                            let _ = process.kill();
                            let _ = process.wait();
                        }
                    }
                    if let Ok(mut child) = state.child.lock() {
                        if let Some(process) = child.take() {
                            let _ = process.kill();
                        }
                    }
                }
            }
        });
}