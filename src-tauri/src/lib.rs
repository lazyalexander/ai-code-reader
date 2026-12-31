use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

static WINDOW_SEQ: AtomicUsize = AtomicUsize::new(1);

struct BackendState {
    port: u16,
    child: Mutex<Option<Child>>,
}

fn enriched_path() -> String {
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

fn find_node_bin() -> Option<String> {
    if let Ok(explicit) = std::env::var("CODEREADER_NODE_BIN") {
        if Path::new(&explicit).exists() {
            return Some(explicit);
        }
    }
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

fn is_health_ok(port: u16) -> bool {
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
    buf.contains("200 OK") && buf.contains("\"ok\":true")
}

fn pick_port() -> u16 {
    if TcpListener::bind("127.0.0.1:3456").is_ok() {
        return 3456;
    }
    TcpListener::bind("127.0.0.1:0")
        .and_then(|l| l.local_addr())
        .map(|a| a.port())
        .unwrap_or(3456)
}

fn resolve_server_entry(app: &tauri::AppHandle) -> Option<PathBuf> {
    if let Ok(res_dir) = app.path().resource_dir() {
        for cand in [
            res_dir.join("server-bundle").join("server.mjs"),
            res_dir.join("_up_").join("server").join("bundle").join("server.mjs"),
        ] {
            if cand.exists() {
                return Some(cand);
            }
        }
    }
    // Dev mode: cargo runs from src-tauri/ or workspace root
    for rel in [
        "../server/bundle/server.mjs",
        "server/bundle/server.mjs",
        "../../server/bundle/server.mjs",
    ] {
        let p = PathBuf::from(rel);
        if p.exists() {
            return p.canonicalize().ok().or(Some(p));
        }
    }
    None
}

fn start_or_adopt_backend(app: &tauri::AppHandle) -> (u16, Option<Child>) {
    if is_health_ok(3456) {
        return (3456, None);
    }

    let port = pick_port();
    let Some(entry) = resolve_server_entry(app) else {
        eprintln!("[ai-code-reader-desktop] server bundle not found");
        return (port, None);
    };
    let Some(node_bin) = find_node_bin() else {
        eprintln!("[ai-code-reader-desktop] node binary not found");
        return (port, None);
    };

    let entry_dir = entry.parent().unwrap_or_else(|| Path::new("."));
    let mut cmd = Command::new(&node_bin);
    cmd.arg(&entry)
        .current_dir(entry_dir)
        .env("PORT", port.to_string())
        .env("HOST", "127.0.0.1")
        .env("PATH", enriched_path())
        .stdin(Stdio::null())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());

    match cmd.spawn() {
        Ok(mut child) => {
            let deadline = Instant::now() + Duration::from_secs(6);
            while Instant::now() < deadline {
                if is_health_ok(port) {
                    return (port, Some(child));
                }
                if let Ok(Some(_)) = child.try_wait() {
                    return (port, None);
                }
                std::thread::sleep(Duration::from_millis(80));
            }
            (port, Some(child))
        }
        Err(err) => {
            eprintln!("[ai-code-reader-desktop] failed to spawn node backend: {err}");
            (port, None)
        }
    }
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
    let mut cmd = Command::new("open");
    if target.is_file() {
        cmd.arg("-R");
    }
    cmd.arg(&path);
    cmd.status().map_err(|e| e.to_string())?;
    Ok(())
}

fn build_app_menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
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

    let new_win_item = MenuItem::with_id(app, "new_window", "新建窗口", true, Some("CmdOrCtrl+N"))?;
    let open_repo_item = MenuItem::with_id(app, "open_repo", "打开仓库...", true, Some("CmdOrCtrl+O"))?;
    let file_submenu = Submenu::with_items(
        app,
        "文件",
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
        "编辑",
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
        "窗口",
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let (port, child) = start_or_adopt_backend(app.handle());
            app.manage(BackendState {
                port,
                child: Mutex::new(child),
            });
            let menu = build_app_menu(app.handle())?;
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
            reveal_in_finder
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::Exit) {
            if let Some(state) = app_handle.try_state::<BackendState>() {
                if let Ok(mut guard) = state.child.lock() {
                    if let Some(mut child) = guard.take() {
                        let _ = child.kill();
                        let _ = child.wait();
                    }
                }
            }
        }
    });
}
