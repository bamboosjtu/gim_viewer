use std::collections::BTreeMap;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

use gim_native_core::{NativeError, NativeErrorCode};
use gim_plugin_store::{
    prepare_package, PackageLimits, PluginStore, PublisherTrustFile, StoreError,
};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri_plugin_gim_import::{confirm_plugin_action, pick_plugin_file, PluginFile};

use crate::{storage, ImportLease, Store};
mod execution;

// Host ceilings bound SAF copies and simultaneous compressed/expanded in-memory buffers.
const LIMITS: PackageLimits = PackageLimits {
    archive_bytes: 32 * 1024 * 1024,
    entry_bytes: 16 * 1024 * 1024,
    total_bytes: 64 * 1024 * 1024,
    entries: 4096,
};
const TRUST_BYTES: u64 = 32 * 1024;

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Request {
    List {
        source_sha256: Option<String>,
    },
    Install,
    Prepare {
        installation_id: String,
        revision: i64,
        source_sha256:Option<String>,
    },
    Cancel {
        installation_id: String,
        token: String,
    },
    Execute {
        #[serde(flatten)]
        run: execution::Execution,
    },
    SetEnabled {
        installation_id: String,
        revision: i64,
        enabled: bool,
    },
    Rollback {
        installation_id: String,
        revision: i64,
    },
    Uninstall {
        installation_id: String,
        revision: i64,
    },
    SaveSettings {
        installation_id: String,
        revision: i64,
        source_sha256: Option<String>,
        changes: BTreeMap<String, String>,
    },
    ClearBinding {
        installation_id: String,
        revision: i64,
        source_sha256: String,
    },
}

fn error(e: StoreError) -> NativeError {
    NativeError::new(NativeErrorCode::OperationFailed, e.to_string())
}
fn invalid(msg: &str) -> NativeError {
    NativeError::new(NativeErrorCode::InvalidInput, msg)
}
fn database(root: &Path) -> Result<PluginStore, NativeError> {
    let dir = root.join("plugins");
    fs::create_dir_all(&dir)?;
    let mut db = PluginStore::open(dir.join("registry.sqlite")).map_err(error)?;
    drain_deleted_bindings(&mut db, &dir)?;
    Ok(db)
}

fn drain_deleted_bindings(db: &mut PluginStore, dir: &Path) -> Result<(), NativeError> {
    static CLEANUP: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = CLEANUP.lock().map_err(|_| invalid("插件绑定清理不可用"))?;
    let pending = dir.join("deleted-bindings");
    if !pending.is_dir() {
        return Ok(());
    }
    for item in fs::read_dir(pending)? {
        let item = item?;
        let name = item.file_name();
        let Some(sha) = name.to_str() else {
            continue;
        };
        if !item.file_type()?.is_file() || storage::validate_id(sha).is_err() {
            continue;
        }
        db.clear_project_settings(sha).map_err(error)?;
        fs::remove_file(item.path())?;
    }
    Ok(())
}
pub(super) fn clear_project(app:&tauri::AppHandle,root: &Path, sha: &str) -> Result<(), NativeError> {
    storage::validate_id(sha)?;
    if root.join("plugins/registry.sqlite").is_file() {
        let _=execution::cancel_project(app,sha);
        let pending = root.join("plugins/deleted-bindings");
        fs::create_dir_all(&pending)?;
        fs::write(pending.join(sha), [])?;
        // A damaged or busy plugin database must not prevent deletion of a GIM project.
        // A subsequent plugin operation drains the durable marker before reading or rebinding.
        let _ = database(root);
    }
    Ok(())
}

/// The native SAF copy is a private, uniquely named temporary file. Frontend callers never supply this path.
struct Staged(PathBuf);
impl Staged {
    fn accept(root: &Path, path: String, name: &str) -> Result<Self, NativeError> {
        let path = PathBuf::from(path);
        let dir = root.join("plugins/.imports");
        if path.file_name().and_then(|s| s.to_str()) != Some(name)
            || fs::symlink_metadata(&path)?.file_type().is_symlink()
            || path.canonicalize()?.parent().and_then(Path::parent)
                != Some(dir.canonicalize()?.as_path())
        {
            return Err(invalid("无效的插件暂存文件"));
        }
        Ok(Self(path))
    }
}
impl Drop for Staged {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
        if let Some(dir) = self.0.parent() {
            let _ = fs::remove_dir(dir);
        }
    }
}
pub(super) fn clean_imports(root: &Path) -> std::io::Result<()> {
    let dir = root.join("plugins/.imports");
    if !dir.is_dir() {
        return Ok(());
    }
    for child in fs::read_dir(dir)? {
        let child = child?;
        if !child.file_type()?.is_dir() {
            continue;
        }
        for name in ["original.gimtrust", "original.gimplugin"] {
            let file = child.path().join(name);
            if file.is_file() {
                fs::remove_file(file)?;
            }
        }
        if fs::read_dir(child.path())?.next().is_none() {
            fs::remove_dir(child.path())?;
        }
    }
    Ok(())
}

fn consent(app: &tauri::AppHandle, title: &str, message: &str) -> Result<(), NativeError> {
    if confirm_plugin_action(app, title, message)? {
        Ok(())
    } else {
        Err(NativeError::new(NativeErrorCode::Cancelled, "已取消安装"))
    }
}
fn install(app: &tauri::AppHandle, state: &Store) -> Result<Value, NativeError> {
    if state.plugin_install_busy.swap(true, Ordering::AcqRel) {
        return Err(invalid("已有安装请求正在进行"));
    }
    let _lease = ImportLease(state.plugin_install_busy.clone());
    consent(
        app,
        "选择发布者信任文件",
        "请从独立可信渠道取得 .gimtrust 发布者公钥文件。先选择公钥文件，再选择本地 .gimplugin 包。",
    )?;
    let picked = pick_plugin_file(app, PluginFile::Trust, TRUST_BYTES)?;
    let trust = Staged::accept(&state.root, picked.path, "original.gimtrust")?;
    let key = PublisherTrustFile::parse(&fs::read(&trust.0)?).map_err(error)?;
    let picked = pick_plugin_file(app, PluginFile::Package, LIMITS.archive_bytes)?;
    let staged = Staged::accept(&state.root, picked.path, "original.gimplugin")?;
    let fingerprint = key.fingerprint().map_err(error)?;
    let verified = {
        prepare_package(
            File::open(&staged.0)?,
            &[key.binding().map_err(error)?],
            LIMITS,
        )
        .map_err(error)
    }?;
    let info = verified.info();
    let review=format!("{}  {}\n插件 ID：{}\n发布者：{}\n公钥 SHA-256：{}\n能力：{}\n网络域名：{}\n请与可信来源给出的指纹和权限核对。",
        info.name,info.version,info.plugin_id,info.publisher,fingerprint,info.manifest["capabilities"],info.manifest["domains"]);
    consent(app, "安装已验签的插件", &review)?;
    let root = state.root.clone();
    let path = root.clone();
    let id = info.plugin_id.clone();
    let old = database(&path)?.get(&id).map_err(error)?;
    if let Some(old) = old {
        execution::cancel(app, &old.installation_id, "")?;
    }
    let path = root.clone();
    let installed = database(&path)?.install(verified).map_err(error)?;
    execution::cancel(app, &installed.installation_id, "")?;
    execution::check_activation(app, root, &installed.installation_id)?;
    Ok(Value::Null)
}

fn active_project(root: &Path, sha: Option<&str>) -> Result<(), NativeError> {
    if let Some(sha) = sha {
        storage::validate_source(root, sha)?;
    }
    Ok(())
}

fn list(app: &tauri::AppHandle, root: &Path, sha: Option<&str>) -> Result<Value, NativeError> {
    if !root.join("plugins/registry.sqlite").is_file() {
        return Ok(json!([]));
    }
    let db = database(root)?;
    let platform = execution::availability(app);
    active_project(root, sha)?;
    let mut result = Vec::new();
    for installed in db.list().map_err(error)? {
        let settings = db.settings(&installed, sha).map_err(error)?;
        result.push(json!({"installationId":installed.installation_id,"manifest":installed.package.manifest,
                "enabled":installed.enabled,"configRevision":installed.revision,"values":settings.values,
                "storedSecrets":settings.stored_secrets,"canRollback":installed.can_rollback,
                "runtimeUnavailableReason":execution::unavailable(&platform,&installed.package.manifest)}));
    }

    Ok(Value::Array(result))
}
fn mutation_identity(request: &Request) -> Result<(&str, i64), NativeError> {
    match request {
        Request::SetEnabled {
            installation_id,
            revision,
            ..
        }
        | Request::Rollback {
            installation_id,
            revision,
        }
        | Request::Uninstall {
            installation_id,
            revision,
        }
        | Request::SaveSettings {
            installation_id,
            revision,
            ..
        }
        | Request::ClearBinding {
            installation_id,
            revision,
            ..
        } => Ok((installation_id.as_str(), *revision)),
        _ => Err(invalid("未知插件操作")),
    }
}
fn mutate(app: &tauri::AppHandle, root: &Path, request: Request) -> Result<Value, NativeError> {
    let mut db = database(root)?;
    let (id, revision) = mutation_identity(&request)?;
    let installed = db
        .installation(id)
        .map_err(error)?
        .filter(|p| p.revision == revision)
        .ok_or_else(|| {
            NativeError::new(NativeErrorCode::SessionSuperseded, "插件状态已变化，请刷新")
        })?;
    execution::cancel(app, &installed.installation_id, "")?;
    let enable = matches!(request, Request::SetEnabled { enabled: true, .. });
    match request {
        Request::SetEnabled { enabled, .. } => {
            db.set_enabled(&installed, enabled).map_err(error)?;
        }
        Request::Rollback { .. } => {
            db.rollback(&installed).map_err(error)?;
        }
        Request::Uninstall { .. } => db.uninstall(&installed).map_err(error)?,
        Request::SaveSettings {
            source_sha256,
            changes,
            ..
        } => {
            active_project(root, source_sha256.as_deref())?;
            db.save_settings(
                &installed,
                source_sha256.as_deref(),
                &changes,
                |aad, value| {
                    tauri_plugin_gim_import::seal_plugin_secret(app, aad, value)
                        .map_err(|_| StoreError::Invalid("Android Keystore 未能保存凭据"))
                },
            )
            .map_err(error)?;
        }
        Request::ClearBinding { source_sha256, .. } => {
            active_project(root, Some(&source_sha256))?;
            db.clear_binding(&installed, &source_sha256)
                .map_err(error)?;
        }
        _ => return Err(invalid("未知插件操作")),
    }

    execution::cancel(app, &installed.installation_id, "")?;
    if enable {
        execution::check_activation(app, root.to_owned(), &installed.installation_id)?;
    }
    Ok(Value::Null)
}
fn dispatch(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    store: Store,
    request: Request,
    progress: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<Value, NativeError> {
    let root = store.root.clone();
    match request {
        Request::Install => install(&app, &store),
        Request::Prepare {
            installation_id,
            revision,
            source_sha256,
        } => execution::reserve(&app, root, installation_id, revision,source_sha256),
        Request::Cancel {
            installation_id,
            token,
        } => execution::cancel(&app, &installation_id, &token),
        Request::Execute { run } => execution::execute(
            &app,
            root,
            run,
            progress.map(|channel| channel.channel_on(webview)),
            false,
        ),
        Request::List { source_sha256 } => list(&app, &root, source_sha256.as_deref()),
        other => mutate(&app, &root, other),
    }
}

#[tauri::command]
pub(crate) async fn plugin_management(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    store: tauri::State<'_, Store>,
    request: Request,
    progress: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<Value, NativeError> {
    let state = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || dispatch(app, webview, state, request, progress))
        .await
        .map_err(|_| NativeError::new(NativeErrorCode::Internal, "插件管理任务中断"))?
}
