pub mod db;
pub mod lan_server;

#[cfg(not(test))]
mod commands {
    use std::fs;
    use std::sync::Arc;

    use serde_json::{Map, Value as JsonValue};
    use tauri::{AppHandle, Emitter as _, Manager, State};

    use crate::db::{
        DbPaths, DbState, DbStatusResponse, ExecuteResult, change_pin_with_paths,
        execute_on_conn, inspect_status_with_paths, lock_slot, select_on_conn,
        setup_pin_with_paths, unlock_with_paths, verify_pin_with_paths,
    };
    use crate::lan_server::{
        LanIpOption, LanServerState, LanSessionStatus, StartLanSessionInput, SubmitCallback,
        detect_lan_ips,
    };

    fn resolve_db_paths(app: &AppHandle) -> Result<DbPaths, String> {
        let data_dir = app
            .path()
            .app_data_dir()
            .map_err(|_| "Direktori data aplikasi tidak tersedia.".to_string())?;

        let primary_db = data_dir.join("siapbk.db");
        if !primary_db.exists()
            && let Ok(cfg_dir) = app.path().app_config_dir()
            && cfg_dir != data_dir
            && cfg_dir.join("siapbk.db").exists()
        {
            return Ok(DbPaths::from_dir(&cfg_dir));
        }

        fs::create_dir_all(&data_dir)
            .map_err(|_| "Gagal menyiapkan direktori database lokal.".to_string())?;
        Ok(DbPaths::from_dir(&data_dir))
    }

    #[tauri::command]
    pub fn db_status(app: AppHandle, state: State<'_, DbState>) -> Result<DbStatusResponse, String> {
        let paths = resolve_db_paths(&app)?;
        let guard = state.lock_conn()?;
        inspect_status_with_paths(guard.is_some(), &paths)
    }

    #[tauri::command]
    pub fn db_setup_pin(
        app: AppHandle,
        state: State<'_, DbState>,
        pin: String,
    ) -> Result<(), String> {
        let paths = resolve_db_paths(&app)?;
        let mut guard = state.lock_conn()?;
        setup_pin_with_paths(&mut guard, &paths, pin)
    }

    #[tauri::command]
    pub fn db_unlock(app: AppHandle, state: State<'_, DbState>, pin: String) -> Result<(), String> {
        let paths = resolve_db_paths(&app)?;
        let mut guard = state.lock_conn()?;
        unlock_with_paths(&mut guard, &paths, pin)
    }

    #[tauri::command]
    pub fn db_lock(state: State<'_, DbState>) -> Result<(), String> {
        let mut guard = state.lock_conn()?;
        lock_slot(&mut guard);
        Ok(())
    }

    #[tauri::command]
    pub fn db_verify_pin(
        app: AppHandle,
        state: State<'_, DbState>,
        pin: String,
    ) -> Result<bool, String> {
        let paths = resolve_db_paths(&app)?;
        let guard = state.lock_conn()?;
        if guard.is_none() {
            return Ok(false);
        }
        verify_pin_with_paths(&paths, pin)
    }

    #[tauri::command]
    pub fn db_change_pin(
        app: AppHandle,
        state: State<'_, DbState>,
        current_pin: String,
        new_pin: String,
    ) -> Result<(), String> {
        let paths = resolve_db_paths(&app)?;
        let mut guard = state.lock_conn()?;
        change_pin_with_paths(&mut guard, &paths, current_pin, new_pin)
    }

    #[tauri::command]
    pub fn db_select(
        state: State<'_, DbState>,
        query: String,
        bind_values: Option<Vec<JsonValue>>,
    ) -> Result<Vec<Map<String, JsonValue>>, String> {
        let guard = state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci. Masukkan PIN untuk mengakses data.".to_string())?;
        select_on_conn(conn, &query, bind_values.unwrap_or_default())
    }

    #[tauri::command]
    pub fn db_execute(
        state: State<'_, DbState>,
        query: String,
        bind_values: Option<Vec<JsonValue>>,
    ) -> Result<ExecuteResult, String> {
        let guard = state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci. Masukkan PIN untuk menyimpan perubahan.".to_string())?;
        execute_on_conn(conn, &query, bind_values.unwrap_or_default())
    }

    #[tauri::command]
    pub fn lan_list_ips() -> Vec<LanIpOption> {
        detect_lan_ips()
    }

    #[tauri::command]
    pub fn lan_server_status(state: State<'_, LanServerState>) -> Result<LanSessionStatus, String> {
        state.status()
    }

    #[tauri::command]
    pub fn lan_start_server(
        app: AppHandle,
        db_state: State<'_, DbState>,
        lan_state: State<'_, LanServerState>,
        input: StartLanSessionInput,
    ) -> Result<LanSessionStatus, String> {
        let cb: SubmitCallback = Arc::new(move |evt| {
            let _ = app.emit("lan-assessment-submitted", evt);
        });
        lan_state.start_session(input, db_state.shared_conn(), Some(cb))
    }

    #[tauri::command]
    pub fn lan_stop_server(lan_state: State<'_, LanServerState>) -> Result<(), String> {
        lan_state.stop_sync();
        Ok(())
    }
}

#[cfg(not(test))]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    use tauri::Manager as _;

    #[cfg(target_os = "windows")]
    {
        let local_app_data = std::env::var_os("LOCALAPPDATA")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let webview_dir = local_app_data.join("com.siapbk.desktop").join("EBWebView");
        if let Err(err) = std::fs::create_dir_all(&webview_dir) {
            eprintln!(
                "[SiapBK] Gagal menyiapkan folder WebView2 ({}): {err}",
                webview_dir.display()
            );
        }
        let webview_exe = r"C:\Program Files (x86)\Microsoft\EdgeWebView\Application\158.0.4370.33";
        // Aman di awal run() sebelum Tauri/Tokio membuat thread latar.
        unsafe {
            std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &webview_dir);
            if std::path::Path::new(webview_exe)
                .join("msedgewebview2.exe")
                .is_file()
            {
                std::env::set_var("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", webview_exe);
            }
            std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "--disable-gpu");
        }
    }

    let app = match tauri::Builder::default()
        .manage(db::DbState::new())
        .manage(lan_server::LanServerState::new())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let Some(window) = app.get_webview_window("main") else {
                eprintln!("[SiapBK] Window utama 'main' tidak ditemukan (gagal membuat WebView2).");
                return Err("Window utama 'main' tidak ditemukan".into());
            };
            if let Err(err) = window.unminimize() {
                eprintln!("[SiapBK] Gagal unminimize window utama: {err}");
            }
            if let Err(err) = window.show() {
                eprintln!("[SiapBK] Gagal menampilkan window utama: {err}");
            }
            if let Err(err) = window.set_focus() {
                eprintln!("[SiapBK] Gagal memfokuskan window utama: {err}");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::db_status,
            commands::db_setup_pin,
            commands::db_unlock,
            commands::db_lock,
            commands::db_verify_pin,
            commands::db_change_pin,
            commands::db_select,
            commands::db_execute,
            commands::lan_list_ips,
            commands::lan_server_status,
            commands::lan_start_server,
            commands::lan_stop_server,
        ])
        .build(tauri::generate_context!())
    {
        Ok(app) => app,
        Err(err) => {
            eprintln!("[SiapBK] Gagal membangun aplikasi Tauri/WebView2: {err}");
            std::process::exit(1);
        }
    };

    app.run(|_, _| {});
}
