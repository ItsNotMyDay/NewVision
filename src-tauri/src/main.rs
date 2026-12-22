// Keep the binary entry point deliberately small. The application lives in lib.rs
// so Tauri's mobile/desktop build tooling can reuse the same crate layout.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    newvision_lib::maybe_run_wayland_overlay_helper();
    newvision_lib::run();
}
