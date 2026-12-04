use gim_native_core::{NativeError, NativeErrorCode};
mod plugins;
mod settings;
mod source_sessions;
mod storage;
use gim_native_core::{MobileMemoryStatus, MobileSourceEntry, MobileSourceSession};
use settings::Settings;
use source_sessions::SourceSessions;
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tauri::{Emitter, Manager};
#[derive(Clone)]
struct Store {
    root: PathBuf,
    cancelled: Arc<AtomicBool>,
    busy: Arc<AtomicBool>,
    sessions: Arc<SourceSessions>,
    plugin_install_busy: Arc<AtomicBool>,
}
struct ImportLease(Arc<AtomicBool>);
impl Drop for ImportLease {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}
#[cfg(test)]
mod threading_tests {
    use super::*;
    #[test]
    fn import_busy_lease_releases_on_failure_without_resetting_cancellation() {
        let busy = Arc::new(AtomicBool::new(true));
        let cancelled = Arc::new(AtomicBool::new(true));
        let held = busy.clone();
        let _ = std::panic::catch_unwind(move || {
            let _lease = ImportLease(held);
            panic!("import failed");
        });
        assert!(!busy.load(Ordering::Acquire));
        assert!(cancelled.load(Ordering::Acquire));
    }
}
#[tauri::command]
async fn list_projects(
    store: tauri::State<'_, Store>,
) -> Result<Vec<storage::ProjectMeta>, NativeError> {
    let root = store.root.clone();
    tauri::async_runtime::spawn_blocking(move || {
        Ok(storage::list(&root)
            .into_iter()
            .filter(storage::source_committed)
            .collect())
    })
    .await
    .map_err(|error| NativeError::new(NativeErrorCode::Internal, error.to_string()))?
}
#[tauri::command]
async fn prepare_project(
    app: tauri::AppHandle,
    store: tauri::State<'_, Store>,
    input: storage::ImportFile,
) -> Result<storage::Prepared, NativeError> {
    let s = store.inner().clone();
    if s.busy.swap(true, Ordering::AcqRel) {
        return tauri::async_runtime::spawn_blocking(move || {
            storage::discard(&s.root, &input.path)?;
            Err(NativeError::new(
                NativeErrorCode::OperationFailed,
                "已有导入正在进行，请稍后重试",
            ))
        })
        .await
        .map_err(|error| NativeError::new(NativeErrorCode::Internal, error.to_string()))?;
    }
    s.cancelled.store(false, Ordering::Relaxed);
    let lease = ImportLease(s.busy.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let _lease = lease;
        storage::prepare(&s.root, input, &s.cancelled, |stage, done, total| {
            let _ = app.emit(
                "import-progress",
                serde_json::json!({"stage":stage,"done":done,"total":total}),
            );
        })
    })
    .await
    .map_err(|e| NativeError::new(NativeErrorCode::Internal, e.to_string()))?
}
#[tauri::command]
async fn discard_import(store: tauri::State<'_, Store>, path: String) -> Result<(), NativeError> {
    let root = store.root.clone();
    tauri::async_runtime::spawn_blocking(move || storage::discard(&root, &path))
        .await
        .map_err(|error| NativeError::new(NativeErrorCode::Internal, error.to_string()))?
}
#[tauri::command]
async fn cancel_import(store: tauri::State<'_, Store>) -> Result<(), NativeError> {
    let flag = store.cancelled.clone();
    tauri::async_runtime::spawn_blocking(move || storage::cancel_task(&flag))
        .await
        .map_err(|e| NativeError::new(NativeErrorCode::Internal, e.to_string()))
}
#[tauri::command]
async fn get_project_cache(
    store: tauri::State<'_, Store>,
    id: String,
) -> Result<tauri::ipc::Response, NativeError> {
    let root = store.root.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cache = storage::recover_cache_miss(storage::cached_json(&root, &id))?;
        storage::touch(&root, &id)?;
        Ok(tauri::ipc::Response::new(
            cache.unwrap_or_else(|| "null".into()),
        ))
    })
    .await
    .map_err(|error| NativeError::new(NativeErrorCode::Internal, error.to_string()))?
}
#[tauri::command]
async fn read_text_entries(
    store: tauri::State<'_, Store>,
    id: String,
    session: Option<MobileSourceSession>,
) -> Result<Vec<storage::TextEntry>, NativeError> {
    let s = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || match session {
        Some(session) if session.id == id => s.sessions.read(&session, |flag| {
            storage::text_entries_cancellable(&s.root, &id, flag)
        }),
        Some(_) => Err(NativeError::new(
            NativeErrorCode::SessionSuperseded,
            "工程会话不匹配",
        )),
        None => storage::text_entries(&s.root, &id),
    })
    .await
    .map_err(|e| NativeError::new(NativeErrorCode::Internal, e.to_string()))?
}
#[tauri::command]
async fn commit_project(
    store: tauri::State<'_, Store>,
    id: String,
    payload_json: String,
    session: Option<MobileSourceSession>,
) -> Result<(), NativeError> {
    let s = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || match session {
        Some(session) if session.id == id => s.sessions.with_current(&session, |_| {
            storage::commit_json(&s.root, &id, payload_json)
        }),
        Some(_) => Err(NativeError::new(
            NativeErrorCode::SessionSuperseded,
            "工程会话不匹配",
        )),
        None => storage::commit_json(&s.root, &id, payload_json),
    })
    .await
    .map_err(|e| NativeError::new(NativeErrorCode::Internal, e.to_string()))?
}
#[tauri::command]
async fn read_source(
    store: tauri::State<'_, Store>,
    id: String,
    path: String,
) -> Result<String, NativeError> {
    let root = store.root.clone();
    tauri::async_runtime::spawn_blocking(move || storage::source(&root, &id, &path))
        .await
        .map_err(|e| NativeError::new(NativeErrorCode::Internal, e.to_string()))?
}
#[tauri::command]
async fn read_project_header(
    store: tauri::State<'_, Store>,
    id: String,
) -> Result<Vec<u8>, NativeError> {
    let root = store.root.clone();
    tauri::async_runtime::spawn_blocking(move || storage::header(&root, &id))
        .await
        .map_err(|e| NativeError::new(NativeErrorCode::Internal, e.to_string()))?
}
#[tauri::command]
async fn delete_project(
    app: tauri::AppHandle,
    store: tauri::State<'_, Store>,
    id: String,
) -> Result<(), NativeError> {
    let root = store.root.clone();
    tauri::async_runtime::spawn_blocking(move || {
        storage::delete(&root, &id)?;
        plugins::clear_project(&app, &root, &id)
    })
    .await
    .map_err(|error| NativeError::new(NativeErrorCode::Internal, error.to_string()))?
}
#[tauri::command]
async fn preview_cache(
    store: tauri::State<'_, Store>,
    id: String,
    key: String,
    data: Option<serde_json::Value>,
) -> Result<Option<serde_json::Value>, NativeError> {
    let root = store.root.clone();
    tauri::async_runtime::spawn_blocking(move || storage::preview(&root, &id, &key, data))
        .await
        .map_err(|e| NativeError::new(NativeErrorCode::Internal, e.to_string()))?
}
#[tauri::command]
async fn get_settings(store: tauri::State<'_, Store>) -> Result<Settings, NativeError> {
    let root = store.root.clone();
    tauri::async_runtime::spawn_blocking(move || Ok(settings::load(&root)))
        .await
        .map_err(|error| NativeError::new(NativeErrorCode::Internal, error.to_string()))?
}
#[tauri::command]
async fn save_settings(
    store: tauri::State<'_, Store>,
    settings: Settings,
) -> Result<(), NativeError> {
    let root = store.root.clone();
    tauri::async_runtime::spawn_blocking(move || settings::save(&root, settings))
        .await
        .map_err(|error| NativeError::new(NativeErrorCode::Internal, error.to_string()))?
}
#[tauri::command]
async fn available_model_memory(app: tauri::AppHandle) -> Result<MobileMemoryStatus, NativeError> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "android")]
        if let Ok(status) = tauri_plugin_gim_import::model_memory(&app) {
            return Ok(status);
        }
        #[cfg(not(target_os = "android"))]
        let _ = app;
        Ok(MobileMemoryStatus {
            available_bytes: gim_native_core::available_mobile_memory(),
            low_memory: None,
        })
    })
    .await
    .map_err(|error| NativeError::new(NativeErrorCode::Internal, error.to_string()))?
}

#[tauri::command]
async fn begin_source_session(
    store: tauri::State<'_, Store>,
    id: String,
) -> Result<MobileSourceSession, NativeError> {
    let s = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        storage::validate_source(&s.root, &id)?;
        Ok(s.sessions.begin(id))
    })
    .await
    .map_err(|e| NativeError::new(NativeErrorCode::Internal, e.to_string()))?
}
#[tauri::command]
async fn close_source_session(
    store: tauri::State<'_, Store>,
    session: MobileSourceSession,
) -> Result<(), NativeError> {
    let sessions = store.sessions.clone();
    tauri::async_runtime::spawn_blocking(move || sessions.close(&session))
        .await
        .map_err(|e| NativeError::new(NativeErrorCode::Internal, e.to_string()))
}
#[tauri::command]
async fn prepare_source_catalog(
    store: tauri::State<'_, Store>,
    session: MobileSourceSession,
    rebuild: Option<bool>,
) -> Result<(), NativeError> {
    let s = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        s.sessions.read(&session, |flag| {
            storage::ensure_project_sources(&s.root, &session.id, flag, rebuild.unwrap_or(false))
        })
    })
    .await
    .map_err(|e| NativeError::new(NativeErrorCode::Internal, e.to_string()))?
}
#[tauri::command]
async fn project_source_page(
    store: tauri::State<'_, Store>,
    session: MobileSourceSession,
    after: u64,
    limit: u32,
) -> Result<Vec<MobileSourceEntry>, NativeError> {
    let s = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        s.sessions.read(&session, |flag| {
            storage::project_source_page(&s.root, &session.id, after, limit, flag)
        })
    })
    .await
    .map_err(|e| NativeError::new(NativeErrorCode::Internal, e.to_string()))?
}
#[tauri::command]
async fn project_source_bytes(
    store: tauri::State<'_, Store>,
    session: MobileSourceSession,
    entry_id: u64,
    offset: u64,
    length: u32,
) -> Result<tauri::ipc::Response, NativeError> {
    let s = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        s.sessions.read(&session, |flag| {
            Ok(tauri::ipc::Response::new(storage::project_source_bytes(
                &s.root,
                &session.id,
                entry_id,
                offset,
                length,
                flag,
            )?))
        })
    })
    .await
    .map_err(|e| NativeError::new(NativeErrorCode::Internal, e.to_string()))?
}
#[tauri::command]
async fn project_source_batch(
    store: tauri::State<'_, Store>,
    session: MobileSourceSession,
    ranges: Vec<gim_native_core::MobileEntryRange>,
) -> Result<tauri::ipc::Response, NativeError> {
    let s = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        s.sessions.read(&session, |flag| {
            Ok(tauri::ipc::Response::new(storage::project_source_batch(
                &s.root,
                &session.id,
                &ranges,
                flag,
            )?))
        })
    })
    .await
    .map_err(|e| NativeError::new(NativeErrorCode::Internal, e.to_string()))?
}
#[tauri::command]
async fn publish_project_route(
    store: tauri::State<'_, Store>,
    session: MobileSourceSession,
    project_type: String,
    root_entry: Option<String>,
) -> Result<(), NativeError> {
    let s = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        s.sessions.with_current(&session, |_| {
            storage::set_project_route(&s.root, &session.id, &project_type, root_entry.as_deref())
        })
    })
    .await
    .map_err(|e| NativeError::new(NativeErrorCode::Internal, e.to_string()))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_gim_import::init())
        .setup(|app| {
            let root = app.path().app_data_dir()?;
            #[cfg(target_os = "android")]
            let root = root.join("files"); // Tauri getDataDir is dataDir; SAF uses Android filesDir.
            std::fs::create_dir_all(&root)?;
            storage::clean_imports(&root).map_err(std::io::Error::other)?;
            let _ = plugins::clean_imports(&root);
            app.manage(Store {
                root,
                cancelled: Arc::new(AtomicBool::new(false)),
                busy: Arc::new(AtomicBool::new(false)),
                sessions: Arc::new(SourceSessions::default()),
                plugin_install_busy: Arc::new(AtomicBool::new(false)),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            available_model_memory,
            plugins::plugin_management,
            begin_source_session,
            close_source_session,
            prepare_source_catalog,
            project_source_page,
            project_source_bytes,
            project_source_batch,
            publish_project_route,
            list_projects,
            prepare_project,
            cancel_import,
            discard_import,
            get_project_cache,
            read_text_entries,
            commit_project,
            read_source,
            read_project_header,
            delete_project,
            preview_cache,
            get_settings,
            save_settings
        ])
        .run(tauri::generate_context!())
        .expect("无法启动GIM浏览器 应用");
}

#[cfg(test)]
fn workspace_test_temp() -> std::path::PathBuf {
    let root =
        std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tmp/tests/mobile-native");
    std::fs::create_dir_all(&root).expect("workspace test directory must be writable");
    root
}
