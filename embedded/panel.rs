//! PrivateServe's Windows-only host adapter for CC Switch v4.0.56.
use std::io::{BufRead, BufReader, Write};
use tauri::{AppHandle, Emitter, Manager};

// Keep a snapshot for WebView startup and reloads. The host resolves system
// appearance, so a previous WebView override never controls the color scheme.
static HOST_THEME: std::sync::Mutex<&'static str> = std::sync::Mutex::new("system");

#[tauri::command]
pub fn private_serve_theme() -> &'static str {
    *HOST_THEME.lock().unwrap()
}

#[link(name = "user32")]
extern "system" {
    fn GetWindowLongW(hwnd: isize, index: i32) -> i32;
    fn SetWindowLongW(hwnd: isize, index: i32, value: i32) -> i32;
    fn SetParent(child: isize, parent: isize) -> isize;
    fn GetParent(hwnd: isize) -> isize;
    fn SetWindowPos(hwnd: isize, after: isize, x: i32, y: i32, w: i32, h: i32, flags: u32) -> i32;
    fn IsWindow(hwnd: isize) -> i32;
    fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
}

pub fn attach(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let host = std::env::var("PS_HOST_HWND")?.parse::<isize>()?;
    let pid = std::env::var("PS_HOST_PID")?.parse::<u32>()?;
    let pipe = std::env::var("PS_HOST_PIPE")?;
    let token = std::env::var("PS_HOST_TOKEN")?;
    for key in ["PS_HOST_HWND", "PS_HOST_PID", "PS_HOST_PIPE", "PS_HOST_TOKEN"] {
        std::env::remove_var(key);
    }
    let mut parent_pid = 0;
    let window = app.get_webview_window("main").ok_or("missing main window")?;
    let hwnd = window.hwnd()?.0 as isize;
    // The window starts invisible. Convert it to a real child before first paint.
    unsafe {
        GetWindowThreadProcessId(host, &mut parent_pid);
        if host == 0 || parent_pid != pid || pid == 0 { return Err("invalid host".into()); }
        let style = GetWindowLongW(hwnd, -16) as u32;
        let child = (style & !0x80cf0000) | 0x46000000; // CHILD, CLIPSIBLINGS, CLIPCHILDREN
        SetWindowLongW(hwnd, -16, child as i32);
        SetWindowLongW(hwnd, -20, GetWindowLongW(hwnd, -20) & !0x40000);
        SetParent(hwnd, host);
        if GetParent(hwnd) != host { return Err("cannot embed panel".into()); }
        SetWindowPos(hwnd, 0, 0, 0, 1, 1, 0x00b0); // FRAMECHANGED, NOACTIVATE, HIDEWINDOW
    }
    let mut stream = std::fs::OpenOptions::new().read(true).write(true).open(pipe)?;
    writeln!(stream, "{token}")?;
    writeln!(stream, "theme-ready")?;
    let app = app.clone();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stream);
        loop {
            let mut message = String::new();
            if !matches!(reader.read_line(&mut message), Ok(n) if n > 0) { break; }
            let Ok(cmd) = serde_json::from_str::<serde_json::Value>(&message) else { continue; };
            if cmd["type"] == "quit" { break; }
            if cmd["type"] == "theme" {
                let theme = match cmd["value"].as_str() {
                    Some("light") => "light",
                    Some("dark") => "dark",
                    _ => continue,
                };
                *HOST_THEME.lock().unwrap() = theme;
                let _ = app.emit_to("main", "private-serve-theme", theme);
                continue;
            }
            if cmd["type"] == "import" {
                let Some(link) = cmd["url"].as_str() else { continue; };
                if super::handle_deeplink_url(&app, link, false, "PrivateServe") {
                    if writeln!(reader.get_mut(), "imported").is_err() { break; }
                }
                continue;
            }
            let bounds = ["x","y","w","h"].map(|k| cmd[k].as_i64().unwrap_or_default().clamp(0, 65535) as i32);
            let handle = app.clone();
            if app.run_on_main_thread(move || {
                let [x,y,w,h] = bounds;
                unsafe {
                    if IsWindow(host) == 0 || GetParent(hwnd) != host { return; }
                    let flags = if w > 0 && h > 0 { 0x50 } else { 0x97 }; // show or hide without focus
                    SetWindowPos(hwnd, 0, x, y, w, h, flags);
                }
                let _ = handle.emit("main-window-visibility-changed", ());
            }).is_err() { break; }
        }
        // Use the upstream shutdown path, including proxy configuration restoration.
        app.exit(0);
    });
    Ok(())
}
