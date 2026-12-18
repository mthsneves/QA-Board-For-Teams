pub mod integrations;
pub mod storage;
pub mod monday_mcp;

#[tauri::command]
fn health_check() -> &'static str {
    "QA Board backend ready"
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(monday_mcp::MondayMcpState::default())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            health_check,
            monday_mcp::monday_mcp_status,
            monday_mcp::monday_mcp_connect,
            monday_mcp::monday_mcp_disconnect,
            monday_mcp::monday_mcp_board,
            monday_mcp::monday_mcp_items,
            monday_mcp::monday_mcp_prepare,
            monday_mcp::monday_mcp_confirm,
            storage::save_attachment,
            storage::read_attachment,
            storage::delete_attachment,
            storage::export_backup_zip,
            storage::import_backup_zip,
            storage::save_export_file,
            integrations::get_integrations_secret_status,
            integrations::save_integration_secret,
            integrations::delete_integration_secret,
            integrations::test_jira_connection,
            integrations::create_jira_issue,
            integrations::fetch_jira_issue_status,
            integrations::test_ado_connection,
            integrations::create_ado_work_item,
            integrations::fetch_ado_work_item_status,
            integrations::test_slack_connection,
            integrations::send_slack_run_summary,
        ])
        .run(tauri::generate_context!())
        .expect("error while running QA Board application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_health_check_returns_ready() {
        assert_eq!(health_check(), "QA Board backend ready");
    }
}
