fn main() {
    // 自定义命令要进 app ACL，否则 remote origin（webview 加载的是 http://127.0.0.1:<port>）
    // 调不动它；commands() 会自动生成 allow-<command> / deny-<command> 权限。
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&["save_export", "pick_directory", "reveal_in_explorer"]),
        ),
    )
    .expect("failed to run tauri-build");
}
