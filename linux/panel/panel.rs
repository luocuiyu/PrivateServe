//! CC Switch runs its own GTK loop. Only its main surface becomes a child
//! of the Electron X11 window. All GDK and Xlib calls stay on the GTK thread.
use gtk::prelude::*;
use std::io::{BufRead, BufReader, Write};
use std::os::fd::FromRawFd;
use std::os::unix::net::UnixStream;
use tauri::{AppHandle, Emitter, Manager};

static THEME: std::sync::Mutex<&'static str> = std::sync::Mutex::new("system");

#[tauri::command]
pub fn private_serve_theme() -> &'static str {
    *THEME.lock().unwrap()
}

type Display = *mut libc::c_void;
type Xid = libc::c_ulong;

#[link(name = "gdk-3")]
extern "C" {
    fn gdk_x11_window_get_xid(window: *mut gtk::gdk::ffi::GdkWindow) -> Xid;
    fn gdk_x11_display_get_xdisplay(display: *mut gtk::gdk::ffi::GdkDisplay) -> Display;
}

#[link(name = "X11")]
extern "C" {
    fn XReparentWindow(d: Display, child: Xid, parent: Xid, x: i32, y: i32) -> i32;
    fn XMoveResizeWindow(d: Display, child: Xid, x: i32, y: i32, w: u32, h: u32) -> i32;
    fn XGetInputFocus(d: Display, focus: *mut Xid, revert: *mut i32) -> i32;
    fn XSetInputFocus(d: Display, focus: Xid, revert: i32, time: libc::c_ulong) -> i32;
    fn XFlush(d: Display) -> i32;
}

// Keep keyboard focus within the active top-level window. Never activate
// PrivateServe if the pointer merely passes over a background window.
fn transfer_focus(display: Display, from: Xid, to: Xid) {
    unsafe {
        let (mut focus, mut revert) = (0, 0);
        XGetInputFocus(display, &mut focus, &mut revert);
        if focus == from {
            XSetInputFocus(display, to, 2, 0); // RevertToParent, CurrentTime
            XFlush(display);
        }
    }
}

pub fn attach(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let host = std::env::var("PS_HOST_XID")?.parse::<Xid>()?;
    let pid = std::env::var("PS_HOST_PID")?.parse::<i32>()?;
    if host == 0 || pid <= 1 || unsafe { libc::getppid() } != pid {
        return Err("Invalid panel host".into());
    }
    // fd 3 is the private socketpair created by Electron spawn(). No
    // credentials, endpoint names or import links are in command arguments.
    let mut channel = unsafe {
        if libc::fcntl(3, libc::F_SETFD, libc::FD_CLOEXEC) < 0 {
            return Err("Panel channel unavailable".into());
        }
        UnixStream::from_raw_fd(3)
    };
    let window = app.get_webview_window("main").ok_or("Missing panel window")?;
    let gtk = window.gtk_window()?;
    gtk.set_decorated(false);
    gtk.set_focus_on_map(false);
    gtk.realize();
    let surface = gtk.window().ok_or("Missing GDK surface")?;
    if !surface.type_().name().contains("X11") {
        return Err("Requires X11 or XWayland".into());
    }
    surface.set_override_redirect(true);
    let display = unsafe { gdk_x11_display_get_xdisplay(surface.display().as_ptr()) };
    let xid = unsafe { gdk_x11_window_get_xid(surface.as_ptr()) };
    unsafe {
        XReparentWindow(display, xid, host, 0, 0);
        XFlush(display);
    }
    gtk.connect_enter_notify_event(move |_, _| {
        transfer_focus(display, host, xid);
        gtk::glib::Propagation::Proceed
    });
    gtk.connect_leave_notify_event(move |_, _| {
        transfer_focus(display, xid, host);
        gtk::glib::Propagation::Proceed
    });

    writeln!(channel, "ready")?;
    let app = app.clone();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(channel);
        loop {
            let mut line = String::new();
            if !matches!(reader.read_line(&mut line), Ok(n) if n > 0) {
                break;
            }
            let Ok(cmd) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
            match cmd["type"].as_str() {
                Some("quit") => break,
                Some("theme") => {
                    let theme = match cmd["value"].as_str() {
                        Some("dark") => "dark",
                        Some("light") => "light",
                        _ => continue,
                    };
                    *THEME.lock().unwrap() = theme;
                    let _ = app.emit_to("main", "private-serve-theme", theme);
                }
                Some("import") => {
                    let Some(link) = cmd["url"].as_str() else { continue };
                    let ok = super::handle_deeplink_url(&app, link, false, "PrivateServe");
                    if writeln!(reader.get_mut(), "{}", if ok { "imported" } else { "failed" }).is_err() {
                        break;
                    }
                }
                Some("hide" | "bounds") => {
                    let [x, y, w, h] = ["x", "y", "w", "h"].map(|k| {
                        cmd[k].as_i64().unwrap_or_default().clamp(0, 32767) as i32
                    });
                    let handle = app.clone();
                    if app.run_on_main_thread(move || {
                        let Some(win) = handle.get_webview_window("main") else { return };
                        let Ok(gtk) = win.gtk_window() else { return };
                        let Some(surface) = gtk.window() else { return };
                        let display = unsafe { gdk_x11_display_get_xdisplay(surface.display().as_ptr()) };
                        if w == 0 || h == 0 {
                            transfer_focus(display, xid, host);
                            gtk.hide();
                        } else {
                            let scale = surface.scale_factor().max(1);
                            gtk.resize((w / scale).max(1), (h / scale).max(1));
                            // Tauri starts with an invisible GTK container. Show its
                            // descendants too, otherwise WebKit runs behind a blank box.
                            gtk.show_all();
                            unsafe {
                                XMoveResizeWindow(display, xid, x, y, w as u32, h as u32);
                                XFlush(display);
                            }
                        }
                        let _ = handle.emit("main-window-visibility-changed", ());
                    }).is_err() { break }
                }
                _ => {}
            }
        }
        // Let CC Switch restore client routing and checkpoint its database.
        app.exit(0);
    });
    Ok(())
}
