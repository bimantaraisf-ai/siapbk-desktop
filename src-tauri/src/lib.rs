mod db;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "windows")]
    {
        let local_app_data = std::env::var_os("LOCALAPPDATA")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let webview_dir = local_app_data.join("com.siapbk.desktop").join("EBWebView");
        let _ = std::fs::create_dir_all(&webview_dir);
        let webview_exe = r"C:\Program Files (x86)\Microsoft\EdgeWebView\Application\158.0.4370.33";
        // Aman di awal run() sebelum Tauri/Tokio membuat thread latar.
        unsafe {
            std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &webview_dir);
            if std::path::Path::new(webview_exe).exists() {
                std::env::set_var("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", webview_exe);
            }
            std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "--disable-gpu");
        }
    }

    tauri::Builder::default()
        .manage(db::DbState::new())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            db::db_status,
            db::db_setup_pin,
            db::db_unlock,
            db::db_lock,
            db::db_verify_pin,
            db::db_change_pin,
            db::db_select,
            db::db_execute,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
