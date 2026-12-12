pub mod backup;
pub mod bk_admin;
pub mod calendar;
pub mod db;
pub mod gdrive;
pub mod lan_server;
pub mod local_ai;
pub mod local_ai_manager;
pub mod pro_sync;

#[cfg(not(test))]
mod commands {
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::Arc;

    use serde_json::{Map, Value as JsonValue};
    use tauri::{AppHandle, Emitter as _, Manager, State};
    use tauri_plugin_opener::OpenerExt as _;
    use zeroize::Zeroizing;

    use crate::backup::{
        BackupManifest, create_backup_archive, inspect_backup_archive_when_unlocked,
        restore_backup_archive_checked,
    };
    use crate::bk_admin::{
        AddBehaviorPointInput, AlumniRestorePreviewItem, AlumniTracerRow, AlumniTracerSummary,
        AssignClassCounselorInput, AttendanceEntryInput, AttendanceLogRow, AttendancePointsSummary,
        AttendancePointsSummaryFilter, BehaviorPointRow, BkCaseDocument, BkClassAssignment,
        BkCounselor, BkEvaluationEntry, BkJournalEntry, BulkPromotionInput, BulkPromotionResult,
        ClassAssignmentMatrixRow, CreateSociometrySessionV2Input, DapodikStudentUpsertRow,
        DapodikUpsertResult, GenerateParentPortalBatchInput, GenerateParentPortalBatchResult,
        GraduateCohortInput, GraduateCohortResult, ListAttendanceFilter, ListBehaviorPointsFilter,
        MarkRplRealizedInput, PairedDeviceRow, ParentPortalCard, PrincipalDashboardFilter,
        PrincipalDashboardSummary, RestoreAlumniItemInput, RestoreAlumniResult,
        RollbackPromotionResult, SaveAlumniTracerInput, SaveBkCaseDocumentInput,
        SaveBkCaseDocumentResult, SaveBkCounselorInput, SaveBkEvaluationInput,
        SaveSchoolLetterheadInput, SaveSociometryChoicesV2Input, SaveSpjDocumentInput,
        ServiceActivityReport, SociometryAnalysisResult, SpjDocument, StudentPromotionBatch,
        StudentQrCard, assign_class_counselor,
        bk_add_behavior_point as bk_add_behavior_point_svc,
        bk_build_parent_portal_payload_preview as bk_build_parent_portal_payload_preview_svc,
        bk_delete_attendance as bk_delete_attendance_svc,
        bk_delete_behavior_point as bk_delete_behavior_point_svc,
        bk_generate_parent_portal_access_batch as bk_generate_parent_portal_access_batch_svc,
        bk_get_attendance_points_summary as bk_get_attendance_points_summary_svc,
        bk_list_attendance as bk_list_attendance_svc,
        bk_list_behavior_points as bk_list_behavior_points_svc,
        bk_list_paired_devices as bk_list_paired_devices_svc,
        bk_list_parent_portal_cards as bk_list_parent_portal_cards_svc,
        bk_list_student_qr_cards as bk_list_student_qr_cards_svc,
        bk_record_attendance as bk_record_attendance_svc,
        bk_rename_paired_device as bk_rename_paired_device_svc,
        bk_reset_parent_portal_access as bk_reset_parent_portal_access_svc,
        bk_revoke_paired_device as bk_revoke_paired_device_svc,
        bk_set_parent_portal_active as bk_set_parent_portal_active_svc,
        bk_update_parent_portal_sharing as bk_update_parent_portal_sharing_svc,
        create_sociometry_session_v2,
        delete_bk_case_document, delete_spj_document, enter_demo_mode, exit_demo_mode,
        get_alumni_restore_preview, get_alumni_tracer_summary, get_class_assignment_matrix,
        get_principal_dashboard_summary, get_service_activity_report, get_sociometry_analysis,
        graduate_cohort_students, list_alumni_tracer, list_bk_case_documents,
        list_bk_class_assignments, list_bk_counselors, list_promotion_batches,
        list_spj_documents, mark_rpl_realized_and_sync_journal, next_case_document_number,
        promote_and_graduate_students, reset_demo_mode, restore_alumni_students,
        rollback_promotion_batch, save_alumni_tracer, save_bk_case_document, save_bk_counselor,
        save_bk_evaluation, save_school_letterhead, save_sociometry_choices_v2, save_spj_document,
        set_bk_counselor_active, smart_upsert_students_dapodik, sync_counseling_to_journal,
    };
    use crate::calendar::{
        CalendarIntegrationStatus, CalendarScheduleItem, CalendarState, CalendarSyncResult,
        RplTrackerFilter, RplTrackerRow, RplTrackerStats, SaveCalendarIntegrationInput,
        UpdateRplTrackerInput, UpsertCalendarEventInput, connect_google_calendar,
        delete_calendar_event_and_remote, disconnect_google_calendar,
        export_calendar_ics_on_conn, fetch_credential_json_from_url_when_unlocked,
        get_calendar_integration_status_on_conn, get_rpl_tracker_stats_on_conn,
        list_unified_calendar_events_on_conn, save_calendar_integration,
        sync_google_calendar_now, sync_ical_feed, update_rpl_tracker_on_conn,
        upsert_calendar_event_on_conn,
    };
    use crate::db::{
        DbPaths, DbState, DbStatusResponse, ExecuteResult, change_pin_with_paths,
        execute_on_conn, inspect_status_with_paths, lock_slot, reset_vault_with_paths,
        restore_snapshot_on_conn, select_on_conn, setup_pin_with_paths, unlock_with_paths,
        validate_ipc_sql, verify_pin_with_paths,
    };
    use crate::gdrive::{
        DriveBackupItem, GdriveState, GdriveStatus, PreparedDriveRestore, connect_google_drive,
        disconnect_google_drive, list_google_drive_backups, prepare_restore_from_drive,
        restore_staging_path, run_google_drive_backup,
    };
    use crate::lan_server::{
        DiscoveredSyncHost, LanIpOption, LanServerState, LanSessionStatus, StartLanSessionInput,
        StopCallback, SubmitCallback, WifiSyncExchangeSummary, discover_sync_hosts,
        exchange_and_merge_wifi_sync_with_peer, list_ips_when_unlocked,
    };
    use crate::local_ai::{
        AiApplyActionResult, AiChatRequest, AiChatResponse, AiProposedAction,
        DetectedLocalProvider, LocalConnectionStatus, apply_ai_action, check_local_connection,
        detect_local_servers, ensure_db_unlocked, run_ai_chat,
    };
    use crate::local_ai_manager::{
        AiManagedProcessState, AiManagedStatus, AiManagedUninstallResult,
        cancel_managed_install_in_dir, delete_managed_model_in_dir, get_managed_status_in_dir,
        import_local_model_in_dir, install_managed_runtime_in_dir, select_managed_model_in_dir,
        start_managed_runtime_in_dir, stop_managed_runtime_in_dir, uninstall_managed_runtime_in_dir,
    };

    pub fn resolve_db_paths(app: &AppHandle) -> Result<DbPaths, String> {
        let data_dir = app
            .path()
            .app_data_dir()
            .map_err(|_| "Direktori data aplikasi tidak tersedia.".to_string())?;

        let primary_db = data_dir.join("sigurubk.db");
        if !primary_db.exists()
            && let Ok(cfg_dir) = app.path().app_config_dir()
            && cfg_dir != data_dir
            && cfg_dir.join("sigurubk.db").exists()
        {
            return Ok(DbPaths::from_dir(&cfg_dir));
        }

        fs::create_dir_all(&data_dir)
            .map_err(|_| "Gagal menyiapkan direktori database lokal.".to_string())?;
        Ok(DbPaths::from_dir(&data_dir))
    }

    pub fn resolve_app_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
        let paths = resolve_db_paths(app)?;
        Ok(paths
            .db_path
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from(".")))
    }

    #[tauri::command]
    pub fn db_status(app: AppHandle, state: State<'_, DbState>) -> Result<DbStatusResponse, String> {
        let paths = resolve_db_paths(&app)?;
        let guard = state.lock_conn()?;
        let is_demo = state.is_demo_mode();
        let mut resp = inspect_status_with_paths(guard.is_some(), &paths)?;
        resp.is_demo_mode = is_demo;
        if is_demo {
            resp.unlocked = guard.is_some();
        }
        Ok(resp)
    }

    #[tauri::command]
    pub fn db_setup_pin(
        app: AppHandle,
        state: State<'_, DbState>,
        pin: String,
    ) -> Result<(), String> {
        if state.is_demo_mode() {
            return Err("Keluar dari Mode Demo terlebih dahulu sebelum mengatur PIN brankas asli.".to_string());
        }
        let pin = Zeroizing::new(pin);
        let paths = resolve_db_paths(&app)?;
        let mut guard = state.lock_conn()?;
        setup_pin_with_paths(&mut guard, &paths, pin)
    }

    #[tauri::command]
    pub fn db_unlock(app: AppHandle, state: State<'_, DbState>, pin: String) -> Result<(), String> {
        if state.is_demo_mode() {
            return Err("Keluar dari Mode Demo terlebih dahulu sebelum membuka brankas asli.".to_string());
        }
        let pin = Zeroizing::new(pin);
        let paths = resolve_db_paths(&app)?;
        let mut guard = state.lock_conn()?;
        unlock_with_paths(&mut guard, &paths, pin)
    }

    #[tauri::command]
    pub fn db_lock(
        app: AppHandle,
        state: State<'_, DbState>,
    ) -> Result<(), String> {
        let mut guard = state.lock_conn()?;
        lock_slot(&mut guard);
        state.set_demo_mode(false);
        if let Ok(app_dir) = resolve_app_data_dir(&app) {
            let _ = fs::remove_file(restore_staging_path(&app_dir));
        }
        Ok(())
    }

    #[tauri::command]
    pub fn db_reset_vault(app: AppHandle, state: State<'_, DbState>) -> Result<(), String> {
        if state.is_demo_mode() {
            return Err("Reset brankas dinonaktifkan saat Mode Demo aktif.".to_string());
        }
        let paths = resolve_db_paths(&app)?;
        let mut guard = state.lock_conn()?;
        reset_vault_with_paths(&mut guard, &paths)
    }

    #[tauri::command]
    pub fn db_verify_pin(
        app: AppHandle,
        state: State<'_, DbState>,
        pin: String,
    ) -> Result<bool, String> {
        if state.is_demo_mode() {
            return Err("Verifikasi PIN brankas dinonaktifkan saat Mode Demo aktif.".to_string());
        }
        let pin = Zeroizing::new(pin);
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
        gdrive_state: State<'_, GdriveState>,
        current_pin: String,
        new_pin: String,
    ) -> Result<(), String> {
        if state.is_demo_mode() {
            return Err("Ubah PIN brankas dinonaktifkan selama Mode Demo aktif.".to_string());
        }
        let current_pin = Zeroizing::new(current_pin);
        let new_pin = Zeroizing::new(new_pin);
        let paths = resolve_db_paths(&app)?;
        let mut guard = state.lock_conn()?;
        change_pin_with_paths(&mut guard, &paths, current_pin, new_pin)?;
        gdrive_state.mark_dirty();
        Ok(())
    }

    #[tauri::command]
    pub fn db_select(
        state: State<'_, DbState>,
        query: String,
        bind_values: Option<Vec<JsonValue>>,
    ) -> Result<Vec<Map<String, JsonValue>>, String> {
        validate_ipc_sql(&query, true)?;
        let guard = state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci. Masukkan PIN untuk mengakses data.".to_string())?;
        select_on_conn(conn, &query, bind_values.unwrap_or_default())
    }

    #[tauri::command]
    pub fn db_execute(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        query: String,
        bind_values: Option<Vec<JsonValue>>,
    ) -> Result<ExecuteResult, String> {
        validate_ipc_sql(&query, false)?;
        let guard = state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci. Masukkan PIN untuk menyimpan perubahan.".to_string())?;
        let res = execute_on_conn(conn, &query, bind_values.unwrap_or_default())?;
        let mutates = query
            .split_whitespace()
            .next()
            .is_some_and(|kw| {
                kw.eq_ignore_ascii_case("INSERT")
                    || kw.eq_ignore_ascii_case("UPDATE")
                    || kw.eq_ignore_ascii_case("DELETE")
                    || kw.eq_ignore_ascii_case("REPLACE")
            });
        if mutates && res.rows_affected > 0 && !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub fn db_restore_snapshot(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        snapshot: JsonValue,
    ) -> Result<(), String> {
        if state.is_demo_mode() {
            return Err("Pemulihan snapshot dinonaktifkan selama Mode Demo aktif.".to_string());
        }
        let guard = state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci. Masukkan PIN untuk memulihkan data.".to_string())?;
        restore_snapshot_on_conn(conn, &snapshot, true)?;
        gdrive_state.mark_dirty();
        Ok(())
    }

    #[tauri::command]
    pub fn backup_export_local(
        app: AppHandle,
        state: State<'_, DbState>,
        target_path: String,
    ) -> Result<BackupManifest, String> {
        if state.is_demo_mode() {
            return Err("Ekspor cadangan brankas dinonaktifkan saat Mode Demo aktif.".to_string());
        }
        if target_path.trim().is_empty() {
            return Err("Lokasi berkas cadangan tidak valid.".to_string());
        }
        let paths = resolve_db_paths(&app)?;
        let mut guard = state.lock_conn()?;
        create_backup_archive(&mut guard, &paths, Path::new(target_path.trim()))
    }

    #[tauri::command]
    pub fn backup_inspect_archive(
        state: State<'_, DbState>,
        archive_path: String,
    ) -> Result<BackupManifest, String> {
        if state.is_demo_mode() {
            return Err("Inspeksi arsip cadangan dinonaktifkan saat Mode Demo aktif.".to_string());
        }
        if archive_path.trim().is_empty() {
            return Err("Lokasi berkas cadangan tidak valid.".to_string());
        }
        let guard = state.lock_conn()?;
        inspect_backup_archive_when_unlocked(&guard, Path::new(archive_path.trim()))
    }

    #[tauri::command]
    pub fn backup_restore_archive(
        app: AppHandle,
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        archive_path: String,
        pin: String,
        cleanup_after: Option<bool>,
    ) -> Result<BackupManifest, String> {
        if state.is_demo_mode() {
            return Err("Pemulihan cadangan brankas dinonaktifkan saat Mode Demo aktif.".to_string());
        }
        let pin = Zeroizing::new(pin);
        let trimmed = archive_path.trim();
        if trimmed.is_empty() {
            return Err("Lokasi berkas cadangan tidak valid.".to_string());
        }
        let paths = resolve_db_paths(&app)?;
        let app_dir = paths
            .db_path
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));
        let staging_path = restore_staging_path(&app_dir);
        let mut guard = state.lock_conn()?;
        let manifest = match restore_backup_archive_checked(
            &mut guard,
            &paths,
            Path::new(trimmed),
            pin,
            cleanup_after,
            &staging_path,
        ) {
            Ok(m) => m,
            Err(err) => {
                if guard.is_none() {
                    let _ = app.emit("db-vault-locked", true);
                }
                return Err(err);
            }
        };
        gdrive_state.mark_dirty();
        Ok(manifest)
    }

    #[tauri::command]
    pub fn gdrive_status(
        app: AppHandle,
        db_state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
    ) -> Result<GdriveStatus, String> {
        let app_dir = resolve_app_data_dir(&app)?;
        gdrive_state.status_when_unlocked(&db_state, &app_dir)
    }

    #[tauri::command]
    pub async fn gdrive_connect(
        app: AppHandle,
        db_state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
    ) -> Result<GdriveStatus, String> {
        let app_dir = resolve_app_data_dir(&app)?;
        let app_for_browser = app.clone();
        connect_google_drive(&gdrive_state, &db_state, &app_dir, move |url| {
            app_for_browser
                .opener()
                .open_url(url, None::<&str>)
                .map_err(|_| "Gagal membuka browser sistem untuk otorisasi Google.".to_string())
        })
        .await
    }

    #[tauri::command]
    pub async fn gdrive_disconnect(
        app: AppHandle,
        db_state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
    ) -> Result<GdriveStatus, String> {
        let app_dir = resolve_app_data_dir(&app)?;
        disconnect_google_drive(&gdrive_state, &db_state, &app_dir).await
    }

    #[tauri::command]
    pub fn gdrive_set_auto_backup(
        app: AppHandle,
        db_state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        enabled: bool,
    ) -> Result<GdriveStatus, String> {
        let app_dir = resolve_app_data_dir(&app)?;
        gdrive_state.set_auto_backup_when_unlocked(&db_state, &app_dir, enabled)
    }

    #[tauri::command]
    pub async fn gdrive_backup_now(
        app: AppHandle,
        db_state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
    ) -> Result<GdriveStatus, String> {
        if db_state.is_demo_mode() {
            return Err("Mode Demo aktif: cadangan Google Drive dinonaktifkan agar data asli sekolah tidak tertimpa.".to_string());
        }
        let paths = resolve_db_paths(&app)?;
        let app_dir = resolve_app_data_dir(&app)?;
        let status = run_google_drive_backup(
            &gdrive_state,
            &db_state,
            paths,
            &app_dir,
            60,
        )
        .await?;
        let _ = app.emit("gdrive-backup-updated", true);
        Ok(status)
    }

    #[tauri::command]
    pub async fn gdrive_list_backups(
        app: AppHandle,
        db_state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
    ) -> Result<Vec<DriveBackupItem>, String> {
        let app_dir = resolve_app_data_dir(&app)?;
        list_google_drive_backups(&gdrive_state, &db_state, &app_dir).await
    }

    #[tauri::command]
    pub async fn gdrive_prepare_restore(
        app: AppHandle,
        db_state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        file_id: String,
        file_name: String,
    ) -> Result<PreparedDriveRestore, String> {
        let app_dir = resolve_app_data_dir(&app)?;
        prepare_restore_from_drive(&gdrive_state, &db_state, &app_dir, file_id, file_name).await
    }

    #[tauri::command]
    pub fn lan_list_ips(state: State<'_, DbState>) -> Result<Vec<LanIpOption>, String> {
        list_ips_when_unlocked(&state)
    }

    #[tauri::command]
    pub fn lan_server_status(
        db_state: State<'_, DbState>,
        state: State<'_, LanServerState>,
    ) -> Result<LanSessionStatus, String> {
        state.status_when_unlocked(&db_state)
    }

    #[tauri::command]
    pub fn lan_start_server(
        app: AppHandle,
        db_state: State<'_, DbState>,
        lan_state: State<'_, LanServerState>,
        input: StartLanSessionInput,
    ) -> Result<LanSessionStatus, String> {
        let app_submit = app.clone();
        let cb: SubmitCallback = Arc::new(move |evt| {
            if !app_submit.state::<DbState>().is_demo_mode() {
                app_submit.state::<GdriveState>().mark_dirty();
            }
            let _ = app_submit.emit("lan-assessment-submitted", evt);
        });
        let stop_cb: StopCallback = Arc::new(move || {
            let _ = app.emit("lan-server-stopped", true);
        });
        lan_state.start_session_when_unlocked(&db_state, input, Some(cb), Some(stop_cb))
    }

    #[tauri::command]
    pub fn lan_stop_server(
        db_state: State<'_, DbState>,
        lan_state: State<'_, LanServerState>,
    ) -> Result<(), String> {
        lan_state.stop_when_unlocked(&db_state)
    }

    #[tauri::command]
    pub async fn lan_sync_exchange(
        app: AppHandle,
        state: State<'_, DbState>,
        peer_url: String,
        pairing_code: String,
        since: String,
        device_id: String,
    ) -> Result<WifiSyncExchangeSummary, String> {
        let summary = exchange_and_merge_wifi_sync_with_peer(
            &state,
            &peer_url,
            &pairing_code,
            &since,
            &device_id,
        )
        .await?;
        if !state.is_demo_mode() {
            app.state::<GdriveState>().mark_dirty();
        }
        Ok(summary)
    }

    #[tauri::command]
    pub async fn lan_discover_sync_hosts(
        state: State<'_, DbState>,
    ) -> Result<Vec<DiscoveredSyncHost>, String> {
        ensure_db_unlocked(&state)?;
        if state.is_demo_mode() {
            return Err("Mode Demo aktif: pemindaian sinkronisasi LAN Wi-Fi dinonaktifkan sementara.".to_string());
        }
        tauri::async_runtime::spawn_blocking(discover_sync_hosts)
            .await
            .map_err(|_| "Gagal menjalankan pemindaian perangkat Wi-Fi.".to_string())?
    }

    #[tauri::command]
    pub fn rpl_get_tracker_stats(
        state: State<'_, DbState>,
        filter: Option<RplTrackerFilter>,
    ) -> Result<RplTrackerStats, String> {
        let guard = state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci. Masukkan PIN untuk mengakses data.".to_string())?;
        get_rpl_tracker_stats_on_conn(conn, &filter.unwrap_or_default())
    }

    #[tauri::command]
    pub fn rpl_update_tracker_status(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        input: UpdateRplTrackerInput,
    ) -> Result<RplTrackerRow, String> {
        let guard = state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci. Masukkan PIN untuk menyimpan perubahan.".to_string())?;
        let row = update_rpl_tracker_on_conn(conn, input)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(row)
    }

    #[tauri::command]
    pub fn calendar_list_unified_events(
        state: State<'_, DbState>,
        start_date: Option<String>,
        end_date: Option<String>,
    ) -> Result<Vec<CalendarScheduleItem>, String> {
        let guard = state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci.".to_string())?;
        list_unified_calendar_events_on_conn(conn, start_date.as_deref(), end_date.as_deref())
    }

    #[tauri::command]
    pub fn calendar_upsert_event(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        input: UpsertCalendarEventInput,
    ) -> Result<CalendarScheduleItem, String> {
        let guard = state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci.".to_string())?;
        let item = upsert_calendar_event_on_conn(conn, input)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(item)
    }

    #[tauri::command]
    pub async fn calendar_delete_event(
        app: AppHandle,
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        id: i64,
        also_delete_remote: Option<bool>,
    ) -> Result<(), String> {
        let app_dir = resolve_app_data_dir(&app)?;
        delete_calendar_event_and_remote(&state, &app_dir, id, also_delete_remote.unwrap_or(true)).await?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(())
    }

    #[tauri::command]
    pub fn calendar_export_ics(
        state: State<'_, DbState>,
        start_date: Option<String>,
        end_date: Option<String>,
        uid_key: Option<String>,
    ) -> Result<String, String> {
        let guard = state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci.".to_string())?;
        export_calendar_ics_on_conn(
            conn,
            start_date.as_deref(),
            end_date.as_deref(),
            uid_key.as_deref(),
        )
    }

    #[tauri::command]
    pub async fn calendar_sync_ical_feed(
        app: AppHandle,
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        ical_url: Option<String>,
        tz_offset_minutes: Option<i32>,
    ) -> Result<CalendarSyncResult, String> {
        let app_dir = resolve_app_data_dir(&app)?;
        let res = sync_ical_feed(&state, &app_dir, ical_url, tz_offset_minutes).await?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub fn calendar_get_integration_status(
        app: AppHandle,
        state: State<'_, DbState>,
    ) -> Result<CalendarIntegrationStatus, String> {
        let app_dir = resolve_app_data_dir(&app)?;
        let guard = state.lock_conn()?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "Database masih terkunci.".to_string())?;
        get_calendar_integration_status_on_conn(conn, &app_dir)
    }

    #[tauri::command]
    pub async fn calendar_save_integration(
        app: AppHandle,
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        input: SaveCalendarIntegrationInput,
    ) -> Result<CalendarIntegrationStatus, String> {
        let app_dir = resolve_app_data_dir(&app)?;
        let status = save_calendar_integration(&state, &app_dir, input).await?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(status)
    }

    #[tauri::command]
    pub async fn calendar_fetch_credential_url(
        state: State<'_, DbState>,
        url: String,
    ) -> Result<String, String> {
        fetch_credential_json_from_url_when_unlocked(&state, &url).await
    }

    #[tauri::command]
    pub async fn calendar_google_connect(
        app: AppHandle,
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        cal_state: State<'_, CalendarState>,
    ) -> Result<CalendarIntegrationStatus, String> {
        let app_dir = resolve_app_data_dir(&app)?;
        let app_for_browser = app.clone();
        let res = connect_google_calendar(
            &cal_state,
            &state,
            &app_dir,
            Arc::clone(&gdrive_state.stop_flag),
            move |url| {
                app_for_browser
                    .opener()
                    .open_url(url, None::<&str>)
                    .map_err(|_| "Gagal membuka browser sistem untuk otorisasi Google Calendar.".to_string())
            },
        )
        .await?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub async fn calendar_google_disconnect(
        app: AppHandle,
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
    ) -> Result<CalendarIntegrationStatus, String> {
        let app_dir = resolve_app_data_dir(&app)?;
        let res = disconnect_google_calendar(&state, &app_dir).await?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub async fn calendar_google_sync_now(
        app: AppHandle,
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        tz_offset_minutes: Option<i32>,
    ) -> Result<CalendarSyncResult, String> {
        let app_dir = resolve_app_data_dir(&app)?;
        let res = sync_google_calendar_now(&state, &app_dir, tz_offset_minutes).await?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub fn rpl_mark_realized_and_sync_journal(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        input: MarkRplRealizedInput,
    ) -> Result<BkJournalEntry, String> {
        let entry = mark_rpl_realized_and_sync_journal(&state, input)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(entry)
    }

    #[tauri::command]
    pub fn bk_sync_counseling_to_journal(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        counseling_id: i64,
    ) -> Result<BkJournalEntry, String> {
        let entry = sync_counseling_to_journal(&state, counseling_id)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(entry)
    }

    #[tauri::command]
    pub fn bk_get_service_activity_report(
        state: State<'_, DbState>,
        mode: String,
        month_key: Option<String>,
        academic_year: Option<String>,
        semester: Option<String>,
    ) -> Result<ServiceActivityReport, String> {
        get_service_activity_report(
            &state,
            &mode,
            month_key.as_deref(),
            academic_year.as_deref(),
            semester.as_deref(),
        )
    }

    #[tauri::command]
    pub fn bk_save_evaluation(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        input: SaveBkEvaluationInput,
    ) -> Result<BkEvaluationEntry, String> {
        let entry = save_bk_evaluation(&state, input)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(entry)
    }

    #[tauri::command]
    pub fn bk_list_case_documents(
        state: State<'_, DbState>,
        doc_type: Option<String>,
        student_id: Option<i64>,
    ) -> Result<Vec<BkCaseDocument>, String> {
        list_bk_case_documents(&state, doc_type, student_id)
    }

    #[tauri::command]
    pub fn bk_next_case_document_number(
        state: State<'_, DbState>,
        doc_type: String,
        event_date: Option<String>,
    ) -> Result<String, String> {
        next_case_document_number(&state, doc_type, event_date)
    }

    #[tauri::command]
    pub fn bk_save_case_document(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        input: SaveBkCaseDocumentInput,
    ) -> Result<SaveBkCaseDocumentResult, String> {
        let res = save_bk_case_document(&state, input)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub fn bk_delete_case_document(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        id: i64,
    ) -> Result<(), String> {
        delete_bk_case_document(&state, id)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(())
    }

    #[tauri::command]
    pub fn bk_list_counselors(
        state: State<'_, DbState>,
        include_inactive: Option<bool>,
    ) -> Result<Vec<BkCounselor>, String> {
        list_bk_counselors(&state, include_inactive)
    }

    #[tauri::command]
    pub fn bk_save_counselor(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        input: SaveBkCounselorInput,
    ) -> Result<BkCounselor, String> {
        let res = save_bk_counselor(&state, input)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub fn bk_set_counselor_active(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        id: String,
        is_active: bool,
    ) -> Result<BkCounselor, String> {
        let res = set_bk_counselor_active(&state, id, is_active)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub fn bk_list_class_assignments(
        state: State<'_, DbState>,
        academic_year: String,
    ) -> Result<Vec<BkClassAssignment>, String> {
        list_bk_class_assignments(&state, academic_year)
    }

    #[tauri::command]
    pub fn bk_get_class_assignment_matrix(
        state: State<'_, DbState>,
        academic_year: String,
    ) -> Result<Vec<ClassAssignmentMatrixRow>, String> {
        get_class_assignment_matrix(&state, academic_year)
    }

    #[tauri::command]
    pub fn bk_assign_class_counselor(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        input: AssignClassCounselorInput,
    ) -> Result<Option<BkClassAssignment>, String> {
        let res = assign_class_counselor(&state, input)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub fn bk_get_principal_dashboard_summary(
        state: State<'_, DbState>,
        filter: PrincipalDashboardFilter,
    ) -> Result<PrincipalDashboardSummary, String> {
        get_principal_dashboard_summary(&state, filter)
    }

    #[tauri::command]
    pub fn demo_enter_mode(
        app: AppHandle,
        state: State<'_, DbState>,
        lan_state: State<'_, LanServerState>,
    ) -> Result<(), String> {
        let app_dir = resolve_app_data_dir(&app)?;
        enter_demo_mode(&app_dir, &state, &lan_state)
    }

    #[tauri::command]
    pub fn demo_reset_data(state: State<'_, DbState>) -> Result<(), String> {
        reset_demo_mode(&state)
    }

    #[tauri::command]
    pub fn demo_exit_mode(
        state: State<'_, DbState>,
        lan_state: State<'_, LanServerState>,
        gdrive_state: State<'_, GdriveState>,
    ) -> Result<(), String> {
        exit_demo_mode(&state, &lan_state)?;
        gdrive_state.clear_dirty();
        Ok(())
    }

    #[tauri::command]
    pub fn bk_save_school_letterhead(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        input: SaveSchoolLetterheadInput,
    ) -> Result<(), String> {
        save_school_letterhead(&state, input)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(())
    }

    #[tauri::command]
    pub fn bk_create_sociometry_session_v2(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        input: CreateSociometrySessionV2Input,
    ) -> Result<i64, String> {
        let id = create_sociometry_session_v2(&state, input)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(id)
    }

    #[tauri::command]
    pub fn bk_save_sociometry_choices_v2(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        input: SaveSociometryChoicesV2Input,
    ) -> Result<(), String> {
        save_sociometry_choices_v2(&state, input)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(())
    }

    #[tauri::command]
    pub fn bk_get_sociometry_analysis(
        state: State<'_, DbState>,
        session_id: i64,
    ) -> Result<SociometryAnalysisResult, String> {
        get_sociometry_analysis(&state, session_id)
    }

    #[tauri::command]
    pub fn bk_list_alumni_tracer(
        state: State<'_, DbState>,
        graduation_year: Option<String>,
    ) -> Result<Vec<AlumniTracerRow>, String> {
        list_alumni_tracer(&state, graduation_year)
    }

    #[tauri::command]
    pub fn bk_get_alumni_tracer_summary(
        state: State<'_, DbState>,
        graduation_year: Option<String>,
    ) -> Result<AlumniTracerSummary, String> {
        get_alumni_tracer_summary(&state, graduation_year)
    }

    #[tauri::command]
    pub fn bk_save_alumni_tracer(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        input: SaveAlumniTracerInput,
    ) -> Result<AlumniTracerRow, String> {
        let res = save_alumni_tracer(&state, input)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub fn bk_list_spj_documents(state: State<'_, DbState>) -> Result<Vec<SpjDocument>, String> {
        list_spj_documents(&state)
    }

    #[tauri::command]
    pub fn bk_save_spj_document(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        input: SaveSpjDocumentInput,
    ) -> Result<SpjDocument, String> {
        let res = save_spj_document(&state, input)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub fn bk_delete_spj_document(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        id: i64,
    ) -> Result<(), String> {
        delete_spj_document(&state, id)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(())
    }

    #[tauri::command]
    pub fn bk_record_attendance(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        items: Vec<AttendanceEntryInput>,
    ) -> Result<Vec<AttendanceLogRow>, String> {
        let rows = bk_record_attendance_svc(&state, items)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(rows)
    }

    #[tauri::command]
    pub fn bk_list_attendance(
        state: State<'_, DbState>,
        filter: Option<ListAttendanceFilter>,
    ) -> Result<Vec<AttendanceLogRow>, String> {
        bk_list_attendance_svc(&state, filter.unwrap_or_default())
    }

    #[tauri::command]
    pub fn bk_delete_attendance(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        id: String,
    ) -> Result<(), String> {
        bk_delete_attendance_svc(&state, id)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(())
    }

    #[tauri::command]
    pub fn bk_add_behavior_point(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        input: AddBehaviorPointInput,
    ) -> Result<BehaviorPointRow, String> {
        let row = bk_add_behavior_point_svc(&state, input)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(row)
    }

    #[tauri::command]
    pub fn bk_list_behavior_points(
        state: State<'_, DbState>,
        filter: Option<ListBehaviorPointsFilter>,
    ) -> Result<Vec<BehaviorPointRow>, String> {
        bk_list_behavior_points_svc(&state, filter.unwrap_or_default())
    }

    #[tauri::command]
    pub fn bk_delete_behavior_point(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        id: String,
    ) -> Result<(), String> {
        bk_delete_behavior_point_svc(&state, id)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(())
    }

    #[tauri::command]
    pub fn bk_get_attendance_points_summary(
        state: State<'_, DbState>,
        filter: Option<AttendancePointsSummaryFilter>,
    ) -> Result<AttendancePointsSummary, String> {
        bk_get_attendance_points_summary_svc(&state, filter.unwrap_or_default())
    }

    #[tauri::command]
    pub fn bk_list_student_qr_cards(
        state: State<'_, DbState>,
        class_name: Option<String>,
        counselor_id: Option<String>,
        academic_year: Option<String>,
    ) -> Result<Vec<StudentQrCard>, String> {
        bk_list_student_qr_cards_svc(&state, class_name, counselor_id, academic_year)
    }

    #[tauri::command]
    pub fn bk_list_paired_devices(state: State<'_, DbState>) -> Result<Vec<PairedDeviceRow>, String> {
        bk_list_paired_devices_svc(&state)
    }

    #[tauri::command]
    pub fn bk_rename_paired_device(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        device_id: String,
        device_name: String,
    ) -> Result<(), String> {
        bk_rename_paired_device_svc(&state, device_id, device_name)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(())
    }

    #[tauri::command]
    pub fn bk_revoke_paired_device(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        device_id: String,
    ) -> Result<(), String> {
        bk_revoke_paired_device_svc(&state, device_id)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(())
    }

    #[tauri::command]
    pub fn bk_generate_parent_portal_access_batch(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        input: Option<GenerateParentPortalBatchInput>,
    ) -> Result<GenerateParentPortalBatchResult, String> {
        let res = bk_generate_parent_portal_access_batch_svc(&state, input.unwrap_or_default())?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub fn bk_reset_parent_portal_access(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        student_id: i64,
    ) -> Result<ParentPortalCard, String> {
        let res = bk_reset_parent_portal_access_svc(&state, student_id)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub fn bk_set_parent_portal_active(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        student_id: i64,
        is_active: bool,
    ) -> Result<ParentPortalCard, String> {
        let res = bk_set_parent_portal_active_svc(&state, student_id, is_active)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub fn bk_update_parent_portal_sharing(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        student_id: i64,
        shared_parent_note: Option<String>,
        share_parent_note: bool,
    ) -> Result<ParentPortalCard, String> {
        let res = bk_update_parent_portal_sharing_svc(
            &state,
            student_id,
            shared_parent_note,
            share_parent_note,
        )?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub fn bk_list_parent_portal_cards(
        state: State<'_, DbState>,
        class_name: Option<String>,
        academic_year: Option<String>,
        counselor_id: Option<String>,
    ) -> Result<Vec<ParentPortalCard>, String> {
        bk_list_parent_portal_cards_svc(&state, class_name, academic_year, counselor_id)
    }

    #[tauri::command]
    pub fn bk_build_parent_portal_payload_preview(
        state: State<'_, DbState>,
        student_id: i64,
    ) -> Result<serde_json::Value, String> {
        bk_build_parent_portal_payload_preview_svc(&state, student_id)
    }

    #[tauri::command]
    pub fn students_promote_and_graduate(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        input: BulkPromotionInput,
    ) -> Result<BulkPromotionResult, String> {
        let res = promote_and_graduate_students(&state, input)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub fn students_graduate_cohort(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        input: GraduateCohortInput,
    ) -> Result<GraduateCohortResult, String> {
        let res = graduate_cohort_students(&state, input)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub fn students_list_promotion_batches(
        state: State<'_, DbState>,
    ) -> Result<Vec<StudentPromotionBatch>, String> {
        list_promotion_batches(&state)
    }

    #[tauri::command]
    pub fn students_rollback_promotion_batch(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        batch_id: String,
    ) -> Result<RollbackPromotionResult, String> {
        let res = rollback_promotion_batch(&state, batch_id)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub fn students_get_alumni_restore_preview(
        state: State<'_, DbState>,
        student_ids: Vec<i64>,
    ) -> Result<Vec<AlumniRestorePreviewItem>, String> {
        get_alumni_restore_preview(&state, student_ids)
    }

    #[tauri::command]
    pub fn students_restore_alumni(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        items: Vec<RestoreAlumniItemInput>,
    ) -> Result<RestoreAlumniResult, String> {
        let res = restore_alumni_students(&state, items)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub fn students_upsert_dapodik(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        rows: Vec<DapodikStudentUpsertRow>,
    ) -> Result<DapodikUpsertResult, String> {
        let res = smart_upsert_students_dapodik(&state, rows)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub async fn ai_detect_local_servers(
        state: State<'_, DbState>,
        proc_state: State<'_, AiManagedProcessState>,
    ) -> Result<Vec<DetectedLocalProvider>, String> {
        detect_local_servers(&state, &proc_state).await
    }

    #[tauri::command]
    pub async fn ai_check_connection(
        state: State<'_, DbState>,
        proc_state: State<'_, AiManagedProcessState>,
        base_url: String,
    ) -> Result<LocalConnectionStatus, String> {
        check_local_connection(&state, &proc_state, base_url).await
    }

    #[tauri::command]
    pub async fn ai_chat(
        state: State<'_, DbState>,
        proc_state: State<'_, AiManagedProcessState>,
        request: AiChatRequest,
    ) -> Result<AiChatResponse, String> {
        run_ai_chat(&state, &proc_state, request).await
    }

    #[tauri::command]
    pub fn ai_apply_action(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        action: AiProposedAction,
    ) -> Result<AiApplyActionResult, String> {
        let res = apply_ai_action(&state, action)?;
        if !state.is_demo_mode() {
            gdrive_state.mark_dirty();
        }
        Ok(res)
    }

    #[tauri::command]
    pub fn ai_managed_status(
        app: AppHandle,
        state: State<'_, DbState>,
        proc_state: State<'_, AiManagedProcessState>,
    ) -> Result<AiManagedStatus, String> {
        let app_dir = resolve_app_data_dir(&app)?;
        get_managed_status_in_dir(&state, &proc_state, &app_dir)
    }

    #[tauri::command]
    pub async fn ai_managed_install(
        app: AppHandle,
        state: State<'_, DbState>,
        proc_state: State<'_, AiManagedProcessState>,
        model_id: Option<String>,
    ) -> Result<AiManagedStatus, String> {
        let app_dir = resolve_app_data_dir(&app)?;
        let app_for_emit = app.clone();
        install_managed_runtime_in_dir(&state, &proc_state, &app_dir, model_id, move |progress| {
            let _ = app_for_emit.emit("ai-runtime-progress", progress);
        })
        .await
    }

    #[tauri::command]
    pub fn ai_managed_cancel_install(
        app: AppHandle,
        state: State<'_, DbState>,
        proc_state: State<'_, AiManagedProcessState>,
    ) -> Result<(), String> {
        let app_dir = resolve_app_data_dir(&app)?;
        cancel_managed_install_in_dir(&state, &proc_state, &app_dir)
    }

    #[tauri::command]
    pub async fn ai_managed_start(
        app: AppHandle,
        state: State<'_, DbState>,
        proc_state: State<'_, AiManagedProcessState>,
    ) -> Result<AiManagedStatus, String> {
        let app_dir = resolve_app_data_dir(&app)?;
        start_managed_runtime_in_dir(&state, &proc_state, &app_dir).await
    }

    #[tauri::command]
    pub async fn ai_managed_stop(
        app: AppHandle,
        state: State<'_, DbState>,
        proc_state: State<'_, AiManagedProcessState>,
    ) -> Result<AiManagedStatus, String> {
        let app_dir = resolve_app_data_dir(&app)?;
        stop_managed_runtime_in_dir(&state, &proc_state, &app_dir).await
    }

    #[tauri::command]
    pub async fn ai_managed_uninstall(
        app: AppHandle,
        state: State<'_, DbState>,
        proc_state: State<'_, AiManagedProcessState>,
    ) -> Result<AiManagedUninstallResult, String> {
        let app_dir = resolve_app_data_dir(&app)?;
        uninstall_managed_runtime_in_dir(&state, &proc_state, &app_dir).await
    }

    #[tauri::command]
    pub async fn ai_managed_select_model(
        app: AppHandle,
        state: State<'_, DbState>,
        proc_state: State<'_, AiManagedProcessState>,
        model_filename: String,
    ) -> Result<AiManagedStatus, String> {
        let app_dir = resolve_app_data_dir(&app)?;
        select_managed_model_in_dir(&state, &proc_state, &app_dir, model_filename).await
    }

    #[tauri::command]
    pub async fn ai_managed_delete_model(
        app: AppHandle,
        state: State<'_, DbState>,
        proc_state: State<'_, AiManagedProcessState>,
        model_filename: String,
    ) -> Result<AiManagedUninstallResult, String> {
        let app_dir = resolve_app_data_dir(&app)?;
        delete_managed_model_in_dir(&state, &proc_state, &app_dir, model_filename).await
    }

    #[tauri::command]
    pub async fn ai_managed_import_local_model(
        app: AppHandle,
        state: State<'_, DbState>,
        proc_state: State<'_, AiManagedProcessState>,
        source_path: String,
    ) -> Result<AiManagedStatus, String> {
        let app_dir = resolve_app_data_dir(&app)?;
        import_local_model_in_dir(&state, &proc_state, &app_dir, source_path).await
    }

    #[tauri::command]
    pub async fn pro_sync_get_status(
        state: State<'_, DbState>,
        refresh_remote: Option<bool>,
    ) -> Result<crate::pro_sync::ProSyncStatus, String> {
        crate::pro_sync::pro_sync_get_status_svc(&state, refresh_remote.unwrap_or(false)).await
    }

    #[tauri::command]
    pub async fn pro_sync_activate_license(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        api_base_url: Option<String>,
        npsn: String,
        license_key: String,
        device_name: String,
    ) -> Result<crate::pro_sync::ProSyncStatus, String> {
        crate::pro_sync::pro_sync_activate_license_svc(
            &state,
            &gdrive_state,
            api_base_url,
            npsn,
            license_key,
            device_name,
        )
        .await
    }

    #[tauri::command]
    pub fn pro_sync_disconnect(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
    ) -> Result<crate::pro_sync::ProSyncStatus, String> {
        crate::pro_sync::pro_sync_disconnect_svc(&state, &gdrive_state)
    }

    #[tauri::command]
    pub async fn pro_sync_create_pairing_ticket(
        state: State<'_, DbState>,
        role: String,
        counselor_id: Option<String>,
    ) -> Result<crate::pro_sync::PairingTicketResult, String> {
        crate::pro_sync::pro_sync_create_pairing_ticket_svc(&state, role, counselor_id).await
    }

    #[tauri::command]
    pub async fn pro_sync_list_cloud_devices(
        state: State<'_, DbState>,
    ) -> Result<Vec<crate::pro_sync::CloudPairedDevice>, String> {
        crate::pro_sync::pro_sync_list_cloud_devices_svc(&state).await
    }

    #[tauri::command]
    pub async fn pro_sync_revoke_cloud_device(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
        device_id: String,
    ) -> Result<(), String> {
        crate::pro_sync::pro_sync_revoke_cloud_device_svc(&state, &gdrive_state, device_id).await
    }

    #[tauri::command]
    pub async fn pro_sync_sync_now(
        state: State<'_, DbState>,
        gdrive_state: State<'_, GdriveState>,
    ) -> Result<crate::pro_sync::ProSyncRunSummary, String> {
        crate::pro_sync::pro_sync_sync_now_svc(&state, &gdrive_state).await
    }
}

#[cfg(not(test))]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;
    use tauri::{Emitter as _, Manager as _, RunEvent, WindowEvent};

    #[cfg(target_os = "windows")]
    {
        let local_app_data = std::env::var_os("LOCALAPPDATA")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let webview_dir = local_app_data.join("com.sigurubk.desktop").join("EBWebView");
        if let Err(err) = std::fs::create_dir_all(&webview_dir) {
            eprintln!(
                "[SI Guru BK] Gagal menyiapkan folder WebView2 ({}): {err}",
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
        .manage(gdrive::GdriveState::new())
        .manage(calendar::CalendarState::new())
        .manage(lan_server::LanServerState::new())
        .manage(local_ai_manager::AiManagedProcessState::new())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let Some(window) = app.get_webview_window("main") else {
                eprintln!("[SI Guru BK] Window utama 'main' tidak ditemukan (gagal membuat WebView2).");
                return Err("Window utama 'main' tidak ditemukan".into());
            };
            if let Err(err) = window.unminimize() {
                eprintln!("[SI Guru BK] Gagal unminimize window utama: {err}");
            }
            if let Err(err) = window.show() {
                eprintln!("[SI Guru BK] Gagal menampilkan window utama: {err}");
            }
            if let Err(err) = window.set_focus() {
                eprintln!("[SI Guru BK] Gagal memfokuskan window utama: {err}");
            }

            // Penjadwal Auto-Backup Google Drive di latar belakang (harian atau 2 menit setelah perubahan data).
            let bg_app = app.handle().clone();
            std::thread::spawn(move || {
                loop {
                    for _ in 0..60 {
                        if bg_app.state::<gdrive::GdriveState>().is_stopped() {
                            return;
                        }
                        std::thread::sleep(Duration::from_secs(1));
                    }
                    let Ok(paths) = commands::resolve_db_paths(&bg_app) else {
                        continue;
                    };
                    let Some(app_dir) = paths.db_path.parent().map(std::path::Path::to_path_buf)
                    else {
                        continue;
                    };
                    let gdrive = bg_app.state::<gdrive::GdriveState>();
                    let prefs = gdrive.read_prefs(&app_dir);
                    if !prefs.auto_backup_enabled || !gdrive.has_saved_token(&app_dir) {
                        continue;
                    }
                    let db_state = bg_app.state::<db::DbState>();
                    if db_state.is_demo_mode() {
                        continue;
                    }
                    let db_unlocked = db_state
                        .lock_conn()
                        .map(|g| g.is_some())
                        .unwrap_or(false);
                    if !db_unlocked {
                        continue;
                    }
                    let now = backup::now_unix_secs();
                    let daily_due = now.saturating_sub(prefs.last_backup_epoch) >= 86_400;
                    let change_due =
                        gdrive.is_dirty() && now.saturating_sub(gdrive.last_change_epoch()) >= 120;
                    if daily_due || change_due {
                        let res = tauri::async_runtime::block_on(gdrive::run_google_drive_backup(
                            &gdrive,
                            &db_state,
                            paths,
                            &app_dir,
                            30,
                        ));
                        let _ = bg_app.emit("gdrive-backup-updated", res.is_ok());
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::db_status,
            commands::db_setup_pin,
            commands::db_unlock,
            commands::db_lock,
            commands::db_reset_vault,
            commands::db_verify_pin,
            commands::db_change_pin,
            commands::db_select,
            commands::db_execute,
            commands::db_restore_snapshot,
            commands::backup_export_local,
            commands::backup_inspect_archive,
            commands::backup_restore_archive,
            commands::gdrive_status,
            commands::gdrive_connect,
            commands::gdrive_disconnect,
            commands::gdrive_set_auto_backup,
            commands::gdrive_backup_now,
            commands::gdrive_list_backups,
            commands::gdrive_prepare_restore,
            commands::lan_list_ips,
            commands::lan_server_status,
            commands::lan_start_server,
            commands::lan_stop_server,
            commands::lan_sync_exchange,
            commands::lan_discover_sync_hosts,
            commands::rpl_get_tracker_stats,
            commands::rpl_update_tracker_status,
            commands::rpl_mark_realized_and_sync_journal,
            commands::bk_sync_counseling_to_journal,
            commands::bk_get_service_activity_report,
            commands::bk_save_evaluation,
            commands::bk_list_case_documents,
            commands::bk_next_case_document_number,
            commands::bk_save_case_document,
            commands::bk_delete_case_document,
            commands::bk_list_counselors,
            commands::bk_save_counselor,
            commands::bk_set_counselor_active,
            commands::bk_list_class_assignments,
            commands::bk_get_class_assignment_matrix,
            commands::bk_assign_class_counselor,
            commands::bk_get_principal_dashboard_summary,
            commands::demo_enter_mode,
            commands::demo_reset_data,
            commands::demo_exit_mode,
            commands::bk_save_school_letterhead,
            commands::bk_create_sociometry_session_v2,
            commands::bk_save_sociometry_choices_v2,
            commands::bk_get_sociometry_analysis,
            commands::bk_list_alumni_tracer,
            commands::bk_get_alumni_tracer_summary,
            commands::bk_save_alumni_tracer,
            commands::bk_list_spj_documents,
            commands::bk_save_spj_document,
            commands::bk_delete_spj_document,
            commands::bk_record_attendance,
            commands::bk_list_attendance,
            commands::bk_delete_attendance,
            commands::bk_add_behavior_point,
            commands::bk_list_behavior_points,
            commands::bk_delete_behavior_point,
            commands::bk_get_attendance_points_summary,
            commands::bk_list_student_qr_cards,
            commands::bk_list_paired_devices,
            commands::bk_rename_paired_device,
            commands::bk_revoke_paired_device,
            commands::bk_generate_parent_portal_access_batch,
            commands::bk_reset_parent_portal_access,
            commands::bk_set_parent_portal_active,
            commands::bk_update_parent_portal_sharing,
            commands::bk_list_parent_portal_cards,
            commands::bk_build_parent_portal_payload_preview,
            commands::students_promote_and_graduate,
            commands::students_graduate_cohort,
            commands::students_list_promotion_batches,
            commands::students_rollback_promotion_batch,
            commands::students_get_alumni_restore_preview,
            commands::students_restore_alumni,
            commands::students_upsert_dapodik,
            commands::calendar_list_unified_events,
            commands::calendar_upsert_event,
            commands::calendar_delete_event,
            commands::calendar_export_ics,
            commands::calendar_sync_ical_feed,
            commands::calendar_get_integration_status,
            commands::calendar_save_integration,
            commands::calendar_fetch_credential_url,
            commands::calendar_google_connect,
            commands::calendar_google_disconnect,
            commands::calendar_google_sync_now,
            commands::ai_detect_local_servers,
            commands::ai_check_connection,
            commands::ai_chat,
            commands::ai_apply_action,
            commands::ai_managed_status,
            commands::ai_managed_install,
            commands::ai_managed_cancel_install,
            commands::ai_managed_start,
            commands::ai_managed_stop,
            commands::ai_managed_uninstall,
            commands::ai_managed_select_model,
            commands::ai_managed_delete_model,
            commands::ai_managed_import_local_model,
            commands::pro_sync_get_status,
            commands::pro_sync_activate_license,
            commands::pro_sync_disconnect,
            commands::pro_sync_create_pairing_ticket,
            commands::pro_sync_list_cloud_devices,
            commands::pro_sync_revoke_cloud_device,
            commands::pro_sync_sync_now,
        ])
        .build(tauri::generate_context!())
    {
        Ok(app) => app,
        Err(err) => {
            eprintln!("[SI Guru BK] Gagal membangun aplikasi Tauri/WebView2: {err}");
            std::process::exit(1);
        }
    };

    let closing_after_backup = Arc::new(AtomicBool::new(false));
    app.run(move |app_handle, event| match event {
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::CloseRequested { api, .. },
            ..
        } if label == "main" && !closing_after_backup.load(Ordering::SeqCst) => {
            let gdrive = app_handle.state::<gdrive::GdriveState>();
            let should_sync_on_close = (|| {
                let paths = commands::resolve_db_paths(app_handle).ok()?;
                let app_dir = paths.db_path.parent()?.to_path_buf();
                let prefs = gdrive.read_prefs(&app_dir);
                if !prefs.auto_backup_enabled
                    || !gdrive.is_dirty()
                    || !gdrive.has_saved_token(&app_dir)
                {
                    return None;
                }
                let db_state = app_handle.state::<db::DbState>();
                if db_state.is_demo_mode() {
                    return None;
                }
                let unlocked = db_state
                    .lock_conn()
                    .map(|g| g.is_some())
                    .unwrap_or(false);
                if unlocked {
                    Some((paths, app_dir))
                } else {
                    None
                }
            })();

            if let Some((paths, app_dir)) = should_sync_on_close {
                api.prevent_close();
                closing_after_backup.store(true, Ordering::SeqCst);
                if let Some(window) = app_handle.get_webview_window("main") {
                    let _ = window.hide();
                }
                let exit_handle = app_handle.clone();
                std::thread::spawn(move || {
                    let gdrive_ref = exit_handle.state::<gdrive::GdriveState>();
                    let db_ref = exit_handle.state::<db::DbState>();
                    let _ = tauri::async_runtime::block_on(gdrive::run_google_drive_backup(
                        &gdrive_ref,
                        &db_ref,
                        paths,
                        &app_dir,
                        6,
                    ));
                    exit_handle.exit(0);
                });
            }
        }
        RunEvent::ExitRequested { .. } | RunEvent::Exit => {
            app_handle.state::<gdrive::GdriveState>().signal_stop();
            let _ = app_handle
                .state::<local_ai_manager::AiManagedProcessState>()
                .stop_sync();
        }
        _ => {}
    });
}
