//! Zebby 桌面壳：启动器本体，不承载业务。
//! 职责：单实例、选空闲端口、定数据目录、拉起 sidecar `zebby-server`、
//! 就绪后把主窗口导航到本地服务地址、系统托盘、退出时回收 sidecar。

use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Manager, Url,
};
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
        .setup(|app| {
            let handle = app.handle().clone();
            let port = pick_free_port()?;
            let data_dir = resolve_data_dir(app)?;
            let web_dist = resolve_asset(app, "web/dist", "../../../apps/web/dist");
            let migrations = resolve_asset(app, "migrations", "../../../packages/db/drizzle");

            // 拉起 sidecar：核心进程只读环境变量，不感知自己被壳拉起
            let (mut rx, child) = app
                .shell()
                .sidecar("zebby-server")?
                .envs([
                    ("ZEBBY_PORT", port.to_string()),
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

            // 端口就绪后导航主窗口并显示
            let url = format!("http://127.0.0.1:{port}/");
            std::thread::spawn(move || {
                for _ in 0..160 {
                    if TcpStream::connect(("127.0.0.1", port)).is_ok() {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(250));
                }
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

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("Zebby")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            "quit" => app.exit(0),
            _ => {}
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

/// 绑 127.0.0.1:0 取一个空闲端口后释放，交给 sidecar 用
fn pick_free_port() -> Result<u16, Box<dyn std::error::Error>> {
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let port = listener.local_addr()?.port();
    drop(listener);
    Ok(port)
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