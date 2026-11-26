use tauri_plugin_sql::{Migration, MigrationKind};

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

    let migrations = vec![Migration {
        version: 1,
        description: "initial_siapbk_schema",
        sql: include_str!("../migrations/001_initial.sql"),
        kind: MigrationKind::Up,
    }];

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(
            tauri_plugin_sql::Builder::new()
                .add_migrations("sqlite:siapbk.db", migrations)
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
