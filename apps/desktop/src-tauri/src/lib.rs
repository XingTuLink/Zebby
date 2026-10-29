//! Zebby 桌面壳：启动器本体，不承载业务。
//! 职责：单实例、定数据目录、拉起 sidecar `zebby-server`、
//! 从 runtime-port 读取实际端口并导航主窗口、系统托盘、退出时回收 sidecar。
//! 端口由服务端决定（默认 45321，可在管理后台修改），壳不再随机选端口。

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
        .invoke_handler(tauri::generate_handler![save_export, pick_directory])
        .setup(|app| {
            let handle = app.handle().clone();
            let data_dir = resolve_data_dir(app)?;
            // 服务端监听成功后会把实际端口写到这里；先删旧值，避免读到上一次的端口
            let port_file = data_dir.join("runtime-port");
            let _ = std::fs::remove_file(&port_file);
            let web_dist = resolve_asset(app, "web/dist", "../../../apps/web/dist");
            let migrations = resolve_asset(app, "migrations", "../../../packages/db/drizzle");

            // 拉起 sidecar：核心进程只读环境变量，不感知自己被壳拉起
            let (mut rx, child) = app
                .shell()
                .sidecar("zebby-server")?
                .envs([
                    ("ZEBBY_OPEN_BROWSER", "0".to_string()),
                    ("ZEBBY_DATA_DIR", data_dir.to_string_lossy().to_string()),
                    ("ZEBBY_WEB_DIST", web_dist.to_string_lossy().to_string()),
                    ("ZEBBY_MIGRATIONS_DIR", migrations.to_string_lossy().to_string()),
                    ("ZEBBY_PARENT_PID", std::process::id().to_string()),
                ])
                .spawn()?;
            app.manage(SidecarState(Mutex::new(Some(child))));

            // 转发 sidecar 日志，便于排查
            tauri::async_runtime::spawn(async move {
                while let Some(event) = rx.recv().await {
                    if let CommandEvent::Stdout(bytes) = event {
                        print!("{}", String::from_utf8_lossy(&bytes));
                    } else if let CommandEvent::Stderr(bytes) = event {
                        eprint!("{}", String::from_utf8_lossy(&bytes));
                    }
                }
            });

            build_tray(app)?;

            // 等 sidecar 写出实际端口并连通后，导航主窗口
            std::thread::spawn(move || {
                let port = wait_for_port(&port_file);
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

/// 系统托盘：打开主窗口 / 退出
fn build_tray(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let open = MenuItem::with_id(app, "open", "打开 Zebby", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;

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
