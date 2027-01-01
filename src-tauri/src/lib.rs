use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};

#[cfg(not(unix))]
use std::net::TcpListener;
#[cfg(unix)]
use std::os::unix::net::{UnixListener, UnixStream};
#[cfg(windows)]
use std::os::windows::process::CommandExt;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

static WINDOW_SEQ: AtomicUsize = AtomicUsize::new(1);

struct BackendState {
    port: u16,
    child: Mutex<Option<Child>>,
    desktop_lock: Option<PathBuf>,
}

fn enriched_path() -> String {
    #[cfg(unix)]
    {
        let mut parts: Vec<String> = vec![
            "/opt/homebrew/bin".into(),
            "/usr/local/bin".into(),
            "/usr/bin".into(),
            "/bin".into(),
        ];
        if let Ok(home) = std::env::var("HOME") {
            parts.insert(0, format!("{home}/.local/bin"));
            parts.push(format!("{home}/.cargo/bin"));
        }
        if let Ok(existing) = std::env::var("PATH") {
            for p in existing.split(':').filter(|s| !s.is_empty()) {
                if !parts.iter().any(|x| x == p) {
                    parts.push(p.to_string());
                }
            }
        }
        parts.join(":")
    }
    #[cfg(windows)]
    {
        let mut parts: Vec<String> = Vec::new();
        if let Ok(profile) = std::env::var("USERPROFILE") {
            parts.push(format!("{profile}\\.local\\bin"));
            parts.push(format!("{profile}\\.cargo\\bin"));
        }
        if let Ok(appdata) = std::env::var("APPDATA") {
            parts.push(format!("{appdata}\\npm"));
        }
        if let Ok(existing) = std::env::var("PATH") {
            for p in existing.split(';').filter(|s| !s.is_empty()) {
                if !parts.iter().any(|x| x.eq_ignore_ascii_case(p)) {
                    parts.push(p.to_string());
                }
            }
        }
        parts.join(";")
    }
}

fn codereader_data_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(|h| PathBuf::from(h).join(".codereader"))
}

#[cfg(unix)]
fn desktop_lock_path() -> Option<PathBuf> {
    codereader_data_dir().map(|d| d.join("desktop.sock"))
}

#[cfg(not(unix))]
fn desktop_lock_path() -> Option<PathBuf> {
    codereader_data_dir().map(|d| d.join("desktop.port"))
}

#[cfg(unix)]
enum InstanceLockResult {
    Primary(UnixListener),
    FocusedExisting,
    Unavailable,
}

#[cfg(not(unix))]
enum InstanceLockResult {
    Primary(TcpListener),
    FocusedExisting,
    Unavailable,
}

#[cfg(unix)]
fn try_focus_existing_instance() -> InstanceLockResult {
    let Some(sock_path) = desktop_lock_path() else {
        return InstanceLockResult::Unavailable;
    };
    if let Some(parent) = sock_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    if let Ok(mut stream) = UnixStream::connect(&sock_path) {
        let _ = stream.set_write_timeout(Some(Duration::from_millis(400)));
        let _ = stream.set_read_timeout(Some(Duration::from_millis(400)));
        if stream.write_all(b"FOCUS\n").is_ok() {
            let mut ack = [0u8; 8];
            let _ = stream.read(&mut ack);
            return InstanceLockResult::FocusedExisting;
        }
    }

    let _ = std::fs::remove_file(&sock_path);
    match UnixListener::bind(&sock_path) {
        Ok(listener) => InstanceLockResult::Primary(listener),
        Err(err) => {
            eprintln!("[gloss] warning: failed to bind desktop single-instance socket: {err}");
            InstanceLockResult::Unavailable
        }
    }
}

#[cfg(not(unix))]
fn try_focus_existing_instance() -> InstanceLockResult {
    let Some(port_file) = desktop_lock_path() else {
        return InstanceLockResult::Unavailable;
    };
    if let Some(parent) = port_file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    if let Ok(raw) = std::fs::read_to_string(&port_file) {
        if let Ok(port) = raw.trim().parse::<u16>() {
            let addr = format!("127.0.0.1:{port}");
            if let Ok(addr_parsed) = addr.parse() {
                if let Ok(mut stream) =
                    TcpStream::connect_timeout(&addr_parsed, Duration::from_millis(350))
                {
                    let _ = stream.set_write_timeout(Some(Duration::from_millis(350)));
                    let _ = stream.set_read_timeout(Some(Duration::from_millis(350)));
                    if stream.write_all(b"FOCUS\n").is_ok() {
                        let mut ack = [0u8; 8];
                        let _ = stream.read(&mut ack);
                        return InstanceLockResult::FocusedExisting;
                    }
                }
            }
        }
    }

    let _ = std::fs::remove_file(&port_file);
    match TcpListener::bind("127.0.0.1:0") {
        Ok(listener) => {
            if let Ok(addr) = listener.local_addr() {
                let _ = std::fs::write(&port_file, addr.port().to_string());
            }
            InstanceLockResult::Primary(listener)
        }
        Err(err) => {
            eprintln!("[gloss] warning: failed to bind desktop single-instance port: {err}");
            InstanceLockResult::Unavailable
        }
    }
}

fn find_sidecar_or_node_bin() -> Option<String> {
    for env_key in ["GLOSS_NODE_BIN", "CODEREADER_NODE_BIN"] {
        if let Ok(explicit) = std::env::var(env_key) {
            if Path::new(&explicit).exists() {
                return Some(explicit);
            }
        }
    }

    // 1. Bundled sidecar next to the app binary (`Gloss.app/Contents/MacOS/gloss-node`)
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sidecar_name = if cfg!(windows) {
                "gloss-node.exe"
            } else {
                "gloss-node"
            };
            let bundled = dir.join(sidecar_name);
            if bundled.exists() {
                return Some(bundled.to_string_lossy().to_string());
            }
        }
    }

    // 2. Dev sidecar under `src-tauri/binaries/gloss-node-*`
    let host_sidecar = if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        Some("gloss-node-aarch64-apple-darwin")
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        Some("gloss-node-x86_64-apple-darwin")
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        Some("gloss-node-x86_64-unknown-linux-gnu")
    } else if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
        Some("gloss-node-aarch64-unknown-linux-gnu")
    } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        Some("gloss-node-x86_64-pc-windows-msvc.exe")
    } else {
        None
    };
    if let Some(name) = host_sidecar {
        for rel in [
            format!("binaries/{name}"),
            format!("src-tauri/binaries/{name}"),
            format!("../src-tauri/binaries/{name}"),
        ] {
            let p = PathBuf::from(rel);
            if p.exists() {
                return Some(p.canonicalize().unwrap_or(p).to_string_lossy().to_string());
            }
        }
    }

    // 3. Fallback to system Node in dev environments
    #[cfg(unix)]
    {
        for cand in [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
        ] {
            if Path::new(cand).exists() {
                return Some(cand.to_string());
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            let local = format!("{home}/.local/bin/node");
            if Path::new(&local).exists() {
                return Some(local);
            }
        }
        Some("node".to_string())
    }
    #[cfg(windows)]
    {
        for cand in ["C:\\Program Files\\nodejs\\node.exe"] {
            if Path::new(cand).exists() {
                return Some(cand.to_string());
            }
        }
        if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
            let local = PathBuf::from(local_app)
                .join("Programs")
                .join("nodejs")
                .join("node.exe");
            if local.exists() {
                return Some(local.to_string_lossy().to_string());
            }
        }
        Some("node.exe".to_string())
    }
}

fn is_gloss_health_ok(port: u16) -> bool {
    let addr = format!("127.0.0.1:{port}");
    let Ok(mut stream) = TcpStream::connect_timeout(
        &addr.parse().unwrap(),
        Duration::from_millis(250),
    ) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(400)));
    let req = format!("GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = String::new();
    let _ = stream.read_to_string(&mut buf);
    buf.contains("200 OK") && buf.contains("\"ok\":true") && buf.contains("\"app\":\"gloss\"")
}

fn resolve_server_bundle(app: &tauri::AppHandle) -> Option<(PathBuf, PathBuf)> {
    if let Ok(res_dir) = app.path().resource_dir() {
        for bundle_root in [
            res_dir.join("server-bundle"),
            res_dir.join("_up_").join("server").join("bundle"),
        ] {
            let entry = bundle_root.join("server.mjs");
            if entry.exists() {
                return Some((entry, bundle_root));
            }
        }
    }
    for rel in [
        "../server/bundle/server.mjs",
        "server/bundle/server.mjs",
        "../../server/bundle/server.mjs",
    ] {
        let p = PathBuf::from(rel);
        if p.exists() {
            let canon = p.canonicalize().unwrap_or(p);
            let root = canon
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| PathBuf::from("."));
            return Some((canon, root));
        }
    }
    None
}

fn parse_ready_port(line: &str) -> Option<u16> {
    let json_part = line.strip_prefix("GLOSS_READY ")?;
    let val: serde_json::Value = serde_json::from_str(json_part).ok()?;
    let port = val.get("port")?.as_u64()?;
    u16::try_from(port).ok().filter(|&p| p > 0)
}

fn start_backend(app: &tauri::AppHandle) -> (u16, Option<Child>) {
    // Only reuse external dev server during `tauri dev` (`debug_assertions`), never in release `.app`
    if cfg!(debug_assertions) && is_gloss_health_ok(3456) {
        return (3456, None);
    }

    let Some((entry, resource_dir)) = resolve_server_bundle(app) else {
        eprintln!("[gloss] server bundle not found");
        return (3456, None);
    };
    let Some(node_bin) = find_sidecar_or_node_bin() else {
        eprintln!("[gloss] gloss-node sidecar and system node not found");
        return (3456, None);
    };

    let mut cmd = Command::new(&node_bin);
    #[cfg(windows)]
    {
        // Prevent flashing a console window when spawning gloss-node.exe from GUI app
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.arg(&entry)
        .current_dir(&resource_dir)
        // Port 0 lets the OS assign an ephemeral conflict-free loopback port exclusively for Gloss.app
        .env("PORT", "0")
        .env("HOST", "127.0.0.1")
        .env("GLOSS_OWNED_BY", "desktop")
        .env("GLOSS_RESOURCE_DIR", &resource_dir)
        .env("PATH", enriched_path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());

    match cmd.spawn() {
        Ok(mut child) => {
            let (tx, rx) = mpsc::channel::<u16>();
            if let Some(stdout) = child.stdout.take() {
                std::thread::spawn(move || {
                    let reader = BufReader::new(stdout);
                    let mut notified = false;
                    for line in reader.lines().map_while(Result::ok) {
                        if !notified {
                            if let Some(port) = parse_ready_port(&line) {
                                let _ = tx.send(port);
                                notified = true;
                            }
                        }
                        println!("{line}");
                    }
                });
            }

            let deadline = Instant::now() + Duration::from_secs(8);
            while Instant::now() < deadline {
                if let Ok(port) = rx.recv_timeout(Duration::from_millis(120)) {
                    if is_gloss_health_ok(port) {
                        return (port, Some(child));
                    }
                    return (port, Some(child));
                }
                if let Ok(Some(_)) = child.try_wait() {
                    return (3456, None);
                }
            }
            eprintln!("[gloss] timed out waiting for GLOSS_READY port announcement");
            (3456, Some(child))
        }
        Err(err) => {
            eprintln!("[gloss] failed to spawn backend ({node_bin}): {err}");
            (3456, None)
        }
    }
}

fn terminate_child_gracefully(child: &mut Child) {
    #[cfg(unix)]
    {
        let pid = child.id().to_string();
        let _ = Command::new("kill").args(["-TERM", &pid]).status();
        let deadline = Instant::now() + Duration::from_millis(900);
        while Instant::now() < deadline {
            if let Ok(Some(_)) = child.try_wait() {
                return;
            }
            std::thread::sleep(Duration::from_millis(40));
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[tauri::command]
fn get_backend_url(state: tauri::State<'_, BackendState>) -> String {
    format!("http://127.0.0.1:{}", state.port)
}

#[tauri::command]
fn open_new_window(app: tauri::AppHandle, search: Option<String>) -> Result<(), String> {
    let seq = WINDOW_SEQ.fetch_add(1, Ordering::Relaxed);
    let label = format!("win-{seq}");
    let clean_search = search.unwrap_or_default();
    let suffix = if clean_search.is_empty() {
        String::new()
    } else if clean_search.starts_with('?') {
        clean_search
    } else {
        format!("?{clean_search}")
    };
    let target = format!("index.html{suffix}");
    WebviewWindowBuilder::new(&app, label, WebviewUrl::App(target.into()))
        .title("Gloss")
        .inner_size(1380.0, 860.0)
        .min_inner_size(900.0, 620.0)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn reveal_in_finder(path: String) -> Result<(), String> {
    let target = Path::new(&path);
    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("open");
        if target.is_file() {
            cmd.arg("-R");
        }
        cmd.arg(&path);
        cmd.status().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("explorer");
        if target.is_file() {
            cmd.arg(format!("/select,{path}"));
        } else {
            cmd.arg(&path);
        }
        cmd.status().map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let open_target = if target.is_file() {
            target.parent().unwrap_or(target)
        } else {
            target
        };
        Command::new("xdg-open")
            .arg(open_target)
            .status()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn focus_or_reopen_window(app: &tauri::AppHandle) {
    let windows = app.webview_windows();
    if let Some(win) = windows
        .values()
        .find(|w| w.is_focused().unwrap_or(false))
        .or_else(|| windows.values().next())
    {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    } else {
        let _ = open_new_window(app.clone(), None);
    }
}

fn build_app_menu(app: &tauri::AppHandle, locale: &str) -> tauri::Result<Menu<tauri::Wry>> {
    let is_en = locale == "en";

    let new_win_item = MenuItem::with_id(
        app,
        "new_window",
        if is_en { "New Window" } else { "新建窗口" },
        true,
        Some("CmdOrCtrl+N"),
    )?;
    let open_repo_item = MenuItem::with_id(
        app,
        "open_repo",
        if is_en { "Open Repository..." } else { "打开仓库..." },
        true,
        Some("CmdOrCtrl+O"),
    )?;

    #[cfg(target_os = "macos")]
    {
        let app_submenu = Submenu::with_items(
            app,
            "Gloss",
            true,
            &[
                &PredefinedMenuItem::about(app, None, None)?,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::services(app, None)?,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::hide(app, None)?,
                &PredefinedMenuItem::hide_others(app, None)?,
                &PredefinedMenuItem::show_all(app, None)?,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::quit(app, None)?,
            ],
        )?;
        let file_submenu = Submenu::with_items(
            app,
            if is_en { "File" } else { "文件" },
            true,
            &[
                &new_win_item,
                &open_repo_item,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::close_window(app, None)?,
            ],
        )?;
        let edit_submenu = Submenu::with_items(
            app,
            if is_en { "Edit" } else { "编辑" },
            true,
            &[
                &PredefinedMenuItem::undo(app, None)?,
                &PredefinedMenuItem::redo(app, None)?,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::cut(app, None)?,
                &PredefinedMenuItem::copy(app, None)?,
                &PredefinedMenuItem::paste(app, None)?,
                &PredefinedMenuItem::select_all(app, None)?,
            ],
        )?;
        let window_submenu = Submenu::with_items(
            app,
            if is_en { "Window" } else { "窗口" },
            true,
            &[
                &PredefinedMenuItem::minimize(app, None)?,
                &PredefinedMenuItem::maximize(app, None)?,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::fullscreen(app, None)?,
            ],
        )?;
        Menu::with_items(
            app,
            &[&app_submenu, &file_submenu, &edit_submenu, &window_submenu],
        )
    }

    #[cfg(not(target_os = "macos"))]
    {
        let file_submenu = Submenu::with_items(
            app,
            if is_en { "File" } else { "文件" },
            true,
            &[
                &new_win_item,
                &open_repo_item,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::close_window(app, None)?,
                &PredefinedMenuItem::quit(app, None)?,
            ],
        )?;
        let edit_submenu = Submenu::with_items(
            app,
            if is_en { "Edit" } else { "编辑" },
            true,
            &[
                &PredefinedMenuItem::cut(app, None)?,
                &PredefinedMenuItem::copy(app, None)?,
                &PredefinedMenuItem::paste(app, None)?,
                &PredefinedMenuItem::select_all(app, None)?,
            ],
        )?;
        #[cfg(target_os = "windows")]
        let window_submenu = Submenu::with_items(
            app,
            if is_en { "Window" } else { "窗口" },
            true,
            &[
                &PredefinedMenuItem::minimize(app, None)?,
                &PredefinedMenuItem::maximize(app, None)?,
            ],
        )?;
        #[cfg(not(target_os = "windows"))]
        let window_submenu = Submenu::with_items(
            app,
            if is_en { "Window" } else { "窗口" },
            true,
            &[&PredefinedMenuItem::minimize(app, None)?],
        )?;
        Menu::with_items(app, &[&file_submenu, &edit_submenu, &window_submenu])
    }
}

#[tauri::command]
fn set_app_locale(app: tauri::AppHandle, locale: String) -> Result<(), String> {
    let menu = build_app_menu(&app, &locale).map_err(|e| e.to_string())?;
    app.set_menu(menu).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let single_instance_listener = match try_focus_existing_instance() {
        InstanceLockResult::Primary(listener) => Some(listener),
        InstanceLockResult::FocusedExisting => return,
        InstanceLockResult::Unavailable => None,
    };

    let desktop_lock = desktop_lock_path();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let (port, child) = start_backend(app.handle());
            app.manage(BackendState {
                port,
                child: Mutex::new(child),
                desktop_lock: desktop_lock.clone(),
            });

            if let Some(listener) = single_instance_listener {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    for stream in listener.incoming().flatten() {
                        let mut s = stream;
                        let mut buf = [0u8; 64];
                        let _ = s.read(&mut buf);
                        let _ = s.write_all(b"OK\n");
                        let h = handle.clone();
                        let _ = handle.run_on_main_thread(move || {
                            focus_or_reopen_window(&h);
                        });
                    }
                });
            }

            let menu = build_app_menu(app.handle(), "zh")?;
            app.set_menu(menu)?;
            Ok(())
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if id == "new_window" {
                let focused = app
                    .webview_windows()
                    .into_values()
                    .find(|w| w.is_focused().unwrap_or(false));
                if let Some(win) = focused {
                    let _ = win.emit("menu:new-window", ());
                } else {
                    let _ = open_new_window(app.clone(), None);
                }
            } else if id == "open_repo" {
                let focused = app
                    .webview_windows()
                    .into_values()
                    .find(|w| w.is_focused().unwrap_or(false));
                if let Some(win) = focused {
                    let _ = win.emit("menu:open-repo", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_backend_url,
            open_new_window,
            reveal_in_finder,
            set_app_locale
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::Exit) {
            if let Some(state) = app_handle.try_state::<BackendState>() {
                if let Ok(mut guard) = state.child.lock() {
                    if let Some(mut child) = guard.take() {
                        terminate_child_gracefully(&mut child);
                    }
                }
                if let Some(lock_path) = &state.desktop_lock {
                    let _ = std::fs::remove_file(lock_path);
                }
            }
        }
    });
}
