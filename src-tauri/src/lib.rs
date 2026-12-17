pub mod ai;
pub mod commands;
pub mod config;
pub mod db;
pub mod discipline;
pub mod importers;
pub mod metrics;
pub mod models;
pub mod queries;
pub mod storage;
pub mod updater;

use std::sync::Mutex;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let paths = storage::StoragePaths::init(app.handle())
                .map_err(|e| Box::new(e) as Box<dyn std::error::Error>)?;

            config::ensure_config_exists(&paths.config_path)
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

            let conn = db::init_db(&paths.db_path)
                .map_err(|e| Box::new(e) as Box<dyn std::error::Error>)?;

            app.manage(paths);
            app.manage(db::DbState(Mutex::new(conn)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            config::get_app_config,
            config::save_app_config,
            commands::list_accounts,
            commands::create_account,
            commands::update_account,
            commands::delete_account,
            commands::list_playbooks,
            commands::upsert_playbook,
            commands::delete_playbook,
            commands::list_trades,
            commands::get_trade_detail,
            commands::create_trade,
            commands::update_trade,
            commands::delete_trade,
            commands::get_dashboard_data,
            commands::save_trade_snapshot,
            commands::delete_trade_snapshot,
            commands::preview_csv_import,
            commands::commit_csv_import,
            commands::create_backup_zip,
            commands::get_uploads_dir,
            ai::analyze_trade,
            ai::suggest_tags,
            ai::generate_coach_review,
            ai::list_coach_reviews,
            updater::check_for_updates,
            updater::install_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Trading Journal desktop application");
}
