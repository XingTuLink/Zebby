//! Zebby 桌面壳：启动器本体，不承载业务。
//! 职责：单实例、定数据目录、拉起 sidecar `zebby-server`、
//! 从 runtime-port 读取实际端口并导航主窗口、系统托盘、退出时回收 sidecar。
//! 端口由服务端决定（默认 45321，可在管理后台修改），壳不再随机选端口。

use std::io::Write;
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Manager, Url,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

/// 持有所拉起的 sidecar 子进程句柄，退出时 kill 防孤儿
struct SidecarState(Mutex<Option<CommandChild>>);

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            // 已有实例：聚焦其主窗口
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![save_export, pick_directory, reveal_in_explorer])
        .setup(|app| {
            let handle = app.handle().clone();
            let data_dir = resolve_data_dir(app)?;
            // 服务端监听成功后会把实际端口写到这里；先删旧值，避免读到上一次的端口
            let port_file = data_dir.join("runtime-port");
            let _ = std::fs::remove_file(&port_file);
            // 打包后的壳没有控制台，sidecar 的输出全靠这里落盘（崩溃栈只有壳能接住）
            let log = init_log(&data_dir);
            append_event(&log, &format!("桌面壳启动，数据目录 {}", data_dir.display()));
            let web_dist = resolve_asset(app, "web/dist", "../../../apps/web/dist");
            let migrations = resolve_asset(app, "migrations", "../../../packages/db/drizzle");

            // 拉起 sidecar：核心进程只读环境变量，不感知自己被壳拉起
            let spawned = app
                .shell()
                .sidecar("zebby-server")?
                .envs([
                    ("ZEBBY_OPEN_BROWSER", "0".to_string()),
                    ("ZEBBY_DATA_DIR", data_dir.to_string_lossy().to_string()),
                    ("ZEBBY_WEB_DIST", web_dist.to_string_lossy().to_string()),
                    ("ZEBBY_MIGRATIONS_DIR", migrations.to_string_lossy().to_string()),
                    ("ZEBBY_PARENT_PID", std::process::id().to_string()),
                ])
                .spawn();
            let (mut rx, child) = match spawned {
                Ok(spawned) => spawned,
                Err(err) => {
                    append_event(&log, &format!("sidecar 拉起失败：{err}"));
                    return Err(err.into());
                }
            };
            append_event(&log, &format!("sidecar 已拉起 pid={}", child.pid()));
            app.manage(SidecarState(Mutex::new(Some(child))));

            // 转发 sidecar 日志：同时写文件，打包态才能事后看到原因
            let log_sidecar = log.clone();
            tauri::async_runtime::spawn(async move {
                while let Some(event) = rx.recv().await {
                    match event {
                        CommandEvent::Stdout(bytes) => {
                            append_raw(&log_sidecar, &bytes);
                            print!("{}", String::from_utf8_lossy(&bytes));
                        }
                        CommandEvent::Stderr(bytes) => {
                            append_raw(&log_sidecar, &bytes);
                            eprint!("{}", String::from_utf8_lossy(&bytes));
                        }
                        CommandEvent::Terminated(payload) => append_event(
                            &log_sidecar,
                            &format!(
                                "sidecar 进程结束 code={:?} signal={:?}",
                                payload.code, payload.signal
                            ),
                        ),
                        CommandEvent::Error(err) => {
                            append_event(&log_sidecar, &format!("sidecar 通信错误：{err}"))
                        }
                        _ => {}
                    }
                }
                append_event(&log_sidecar, "sidecar 输出流已关闭");
            });

            build_tray(app)?;

            // 等 sidecar 写出实际端口并连通后，导航主窗口
            std::thread::spawn(move || {
                let port = wait_for_port(&port_file);
                append_event(&log, &format!("导航主窗口 http://127.0.0.1:{port}/"));
                let url = format!("http://127.0.0.1:{port}/");
                let app_for_nav = handle.clone();
                let _ = handle.run_on_main_thread(move || {
                    if let Some(window) = app_for_nav.get_webview_window("main") {
                        if let Ok(url) = Url::parse(&url) {
                            let _ = window.navigate(url);
                        }
                        let _ = window.show();
                        let _ = window.set_focus();
                    }
                });
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            // 关闭窗口改为隐藏到托盘，服务继续开着供局域网入会
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to build tauri application")
        .run(|app, event| {
            if matches!(
                event,
                tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. }
            ) {
                kill_sidecar(app);
            }
        });
}

/// 系统托盘：打开主窗口 / 重启 / 退出
fn build_tray(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let open = MenuItem::with_id(app, "open", "打开 Zebby", true, None::<&str>)?;
    let restart = MenuItem::with_id(app, "restart", "重启应用", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &restart, &quit])?;

    use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("Zebby")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            "restart" => restart_app(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            // 左键：直接打开主窗口（show_menu_on_left_click(false) 已屏蔽菜单）
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
        });
    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    builder.build(app)?;
    Ok(())
}

/// 退出时回收 sidecar
fn kill_sidecar(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<SidecarState>() {
        if let Ok(mut guard) = state.0.lock() {
            if let Some(child) = guard.take() {
                let _ = child.kill();
            }
        }
    }
}

/// 托盘「重启应用」：先回收 sidecar，再释放单实例锁，最后让 Tauri 重新拉起自身。
/// 托盘事件跑在主线程，`restart()` 会跳过 `RunEvent::Exit`，所以 sidecar 必须在这里手动关掉；
/// 单实例锁也要提前销毁，否则新进程会把自己当成重复实例直接退出。
fn restart_app(app: &tauri::AppHandle) {
    kill_sidecar(app);
    tauri_plugin_single_instance::destroy(app);
    app.restart();
}

/// 轮询 runtime-port，直到服务端监听成功；超时回退到默认 45321
fn wait_for_port(port_file: &Path) -> u16 {
    let deadline = Instant::now() + Duration::from_secs(40);
    loop {
        if let Ok(text) = std::fs::read_to_string(port_file) {
            if let Ok(port) = text.trim().parse::<u16>() {
                if port > 0 && TcpStream::connect(("127.0.0.1", port)).is_ok() {
                    return port;
                }
            }
        }
        if Instant::now() >= deadline {
            return 45321;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

/// 数据目录用 OS 应用数据目录，避免写入安装目录
fn resolve_data_dir(app: &tauri::App) -> Result<PathBuf, Box<dyn std::error::Error>> {
    let dir = app.path().app_data_dir()?;
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// 资源目录优先（打包态）；否则回退到编译期源码树相对路径（开发态）
fn resolve_asset(app: &tauri::App, packaged_rel: &str, dev_rel: &str) -> PathBuf {
    if let Ok(resource_dir) = app.path().resource_dir() {
        let candidate = resource_dir.join(packaged_rel);
        if candidate.exists() {
            return candidate;
        }
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(dev_rel)
}

/// 单个日志文件上限；超过就轮转，只留一份归档
const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;

/// 壳侧日志与 server.log 同放 `<data>/logs`，用户可整目录打包发回
fn init_log(data_dir: &Path) -> PathBuf {
    let dir = data_dir.join("logs");
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("sidecar.log");
    append_event(&path, "———— 桌面壳启动 ————");
    path
}

/// 原始字节原样追加：sidecar 输出分块不保证按行，加前缀会把内容切碎
fn append_raw(path: &Path, bytes: &[u8]) {
    rotate_if_needed(path);
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        let _ = file.write_all(bytes);
    }
}

/// 壳自身事件带时间戳，便于和服务端日志对时间线
fn append_event(path: &Path, message: &str) {
    append_raw(
        path,
        format!("{} [shell] {}\n", utc_stamp(), message).as_bytes(),
    );
}

fn rotate_if_needed(path: &Path) {
    match std::fs::metadata(path) {
        Ok(meta) if meta.len() > MAX_LOG_BYTES => {}
        _ => return,
    }
    let old = path.with_file_name("sidecar.log.1");
    let _ = std::fs::remove_file(&old);
    let _ = std::fs::rename(path, &old);
}

/// UTC 时间戳 `YYYY-MM-DD HH:mm:ss`；标准库拿不到本地时区，故按 days-from-civil 反算 UTC。
/// 与服务端日志的本地时间存在固定时差，按顺序对照即可。
fn utc_stamp() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let days = secs.div_euclid(86_400);
    let mut rem = secs.rem_euclid(86_400);
    let hour = rem / 3600;
    rem %= 3600;
    let minute = rem / 60;
    let second = rem % 60;

    // Howard Hinnant 的 days-from-civil 逆运算
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + if month <= 2 { 1 } else { 0 };
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}Z",
        year, month, day, hour, minute, second
    )
}

/// 桌面端「另存为」：前端把已鉴权取回的内容传进来，这里弹系统保存对话框并写盘。
///
/// 不交给前端 fs 插件，是因为 fs 作用域只放行白名单目录，用户一旦选到别处就会
/// `forbidden path`；写盘放在 Rust 侧则用户可以保存到任意位置（与 dsh / 豆包一致）。
/// 返回 `None` 表示用户在对话框里取消了。
#[tauri::command]
async fn save_export(
    app: tauri::AppHandle,
    suggested_name: String,
    bytes: Vec<u8>,
) -> Result<Option<String>, String> {
    let mut builder = app.dialog().file().set_file_name(suggested_name);
    // 挂到主窗口上，对话框才是模态的，不会跑到窗口后面去
    if let Some(window) = app.get_webview_window("main") {
        builder = builder.set_parent(&window);
    }
    let picked = builder.blocking_save_file();

    let Some(picked) = picked else {
        return Ok(None);
    };

    let path = picked.into_path().map_err(|e| e.to_string())?;
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(Some(path.display().to_string()))
}

/// 桌面端选择项目目录：返回绝对路径，`None` 表示用户取消。
///
/// 服务端会再做绝对路径/存在性/realpath/白名单校验，这里只负责弹系统对话框。
#[tauri::command]
async fn pick_directory(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let mut builder = app.dialog().file().set_title("选择项目目录");
    if let Some(window) = app.get_webview_window("main") {
        builder = builder.set_parent(&window);
    }
    // blocking_pick_folder 会在 async command 里与主线程事件循环互等；
    // 改用回调 + 通道，让对话框照常在主线程弹出，命令线程只等结果
    let (sender, receiver) = std::sync::mpsc::channel();
    builder.pick_folder(move |path| {
        let _ = sender.send(path);
    });
    let picked = receiver.recv().map_err(|e| e.to_string())?;

    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    Ok(Some(path.display().to_string()))
}

/// 桌面端「在文件资源管理器中显示」：打开系统文件管理器并选中目标。
///
/// Windows 用 `explorer /select,<path>` 打开父目录并选中该项，文件与文件夹都适用；
/// 只做唤起，不做任何写操作，因此不额外限制路径。
#[tauri::command]
fn reveal_in_explorer(path: String) -> Result<(), String> {
    let target = PathBuf::from(path);
    if !target.exists() {
        return Err("路径不存在".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        use std::process::Command;
        // WebView 传来的路径可能混用 / 与 \，统一成 Windows 分隔符再交给 explorer
        let normalized = target.to_string_lossy().replace('/', "\\");
        Command::new("explorer.exe")
            .arg(format!("/select,{normalized}"))
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    #[cfg(target_os = "macos")]
    {
        use std::process::Command;
        Command::new("open")
            .arg("-R")
            .arg(&target)
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        use std::process::Command;
        let dir = if target.is_dir() {
            target.clone()
        } else {
            target
                .parent()
                .map(Path::to_path_buf)
                .ok_or("无法获取父目录")?
        };
        Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    Ok(())
}
