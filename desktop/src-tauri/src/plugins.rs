//! Desktop plugin host: signed local packages, DPAPI-backed settings, a trusted
//! Node sidecar and the same Host API v1 dataset lifecycle as the Android host.

use crate::dpapi;
use gim_native_core::{NativeError, NativeErrorCode};
use gim_plugin_store::{
    prepare_package, InstalledPlugin, PackageLimits, PluginStore, PublisherTrustFile, StoreError,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

mod runs;
use runs::{PluginRun, PluginRuns};

const LIMITS: PackageLimits = PackageLimits {
    archive_bytes: 32 * 1024 * 1024,
    entry_bytes: 16 * 1024 * 1024,
    total_bytes: 64 * 1024 * 1024,
    entries: 4096,
};
const TRUST_BYTES: u64 = 32 * 1024;
const MAX_RUNTIME_BYTES: usize = 32 * 1024 * 1024;
const PROJECT_TYPES: [&str; 5] = [
    "transmission_line",
    "substation",
    "equipment",
    "hybrid",
    "unknown",
];

fn error(value: StoreError) -> NativeError {
    NativeError::new(NativeErrorCode::OperationFailed, value.to_string())
}
fn invalid(message: impl Into<String>) -> NativeError {
    NativeError::new(NativeErrorCode::InvalidInput, message.into())
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Project {
    project_id: String,
    source_sha256: String,
    project_type: String,
    name: String,
    #[serde(default)]
    external_properties: Value,
    session_generation: u64,
}

impl Project {
    fn validate(&self) -> Result<(), NativeError> {
        if self.project_id.trim().is_empty()
            || self.name.len() > 512
            || !PROJECT_TYPES.contains(&self.project_type.as_str())
            || self.source_sha256.len() != 64
            || !self
                .source_sha256
                .bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        {
            return Err(invalid("插件工程上下文无效"));
        }
        if !self.external_properties.is_object() && !self.external_properties.is_null() {
            return Err(invalid("插件工程扩展属性无效"));
        }
        Ok(())
    }
    fn sha(&self) -> &str {
        &self.source_sha256
    }
    fn context(&self) -> Value {
        json!({
            "project": {
                "projectId": self.project_id,
                "sourceSha256": self.source_sha256,
                "projectType": self.project_type,
                "name": self.name,
                "externalProperties": self.external_properties,
            },
            "sessionGeneration": self.session_generation,
        })
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Request {
    List {
        project: Option<Project>,
    },
    Install,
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
        project: Option<Project>,
        changes: BTreeMap<String, String>,
    },
    ClearBinding {
        installation_id: String,
        revision: i64,
        project: Project,
    },
    HasDatasets {
        project: Project,
    },
    Query {
        installation_id: String,
        revision: i64,
        project: Project,
        dataset_id: String,
        request_id: u64,
        inputs: BTreeMap<String, String>,
    },
    TestConnection {
        installation_id: String,
        revision: i64,
        request_id: u64,
    },
    Cancel {
        request_id: u64,
    },
    Prepare,
}

pub(crate) struct PluginHost {
    db: Option<Mutex<PluginStore>>,
    unavailable: Option<String>,
    scratch: PathBuf,
    runs: PluginRuns,
}

impl PluginHost {
    pub fn open(root: &Path) -> Result<Self, NativeError> {
        let dir = root.join("plugins");
        let scratch = dir.join(".runs");
        fs::create_dir_all(&scratch)?;
        let db = PluginStore::open(dir.join("registry.sqlite")).map_err(error)?;
        Ok(Self {
            db: Some(Mutex::new(db)),
            unavailable: None,
            scratch,
            runs: PluginRuns::default(),
        })
    }

    /// A damaged registry must not prevent the Viewer from opening a project.
    pub fn unavailable(reason: String) -> Self {
        Self {
            db: None,
            unavailable: Some(reason),
            scratch: std::env::temp_dir(),
            runs: PluginRuns::default(),
        }
    }

    fn database(&self) -> Result<std::sync::MutexGuard<'_, PluginStore>, NativeError> {
        self.db
            .as_ref()
            .ok_or_else(|| {
                invalid(
                    self.unavailable
                        .clone()
                        .unwrap_or_else(|| "插件数据库不可用".to_owned()),
                )
            })?
            .lock()
            .map_err(|_| invalid("插件数据库不可用"))
    }

    fn cancel_all(&self) {
        self.runs.cancel_all();
    }
}

fn live(db: &PluginStore, id: &str, revision: i64) -> Result<InstalledPlugin, NativeError> {
    db.installation(id)
        .map_err(error)?
        .filter(|plugin| plugin.revision == revision)
        .ok_or_else(|| {
            NativeError::new(NativeErrorCode::SessionSuperseded, "插件状态已变化，请刷新")
        })
}

fn capable(manifest: &Value, capability: &str) -> bool {
    manifest["capabilities"]
        .as_array()
        .is_some_and(|list| list.iter().any(|item| item == capability))
}

fn runtime_dir(app: &tauri::AppHandle) -> Result<PathBuf, NativeError> {
    let dir = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("validation-cli");
    if dir.join("plugin-runner.cjs").is_file() {
        return Ok(dir);
    }
    #[cfg(debug_assertions)]
    {
        let staged = Path::new(env!("CARGO_MANIFEST_DIR")).join("validation-cli");
        if staged.join("plugin-runner.cjs").is_file() {
            return Ok(staged);
        }
    }
    Err(invalid(
        "未找到随应用分发的插件运行时，请重新安装桌面程序；开发环境请运行 npm run validation:prepare",
    ))
}

fn runtime_node(app: &tauri::AppHandle) -> Result<(PathBuf, PathBuf), NativeError> {
    let dir = runtime_dir(app)?;
    let node = dir.join(if cfg!(windows) { "node.exe" } else { "node" });
    let runner = dir.join("plugin-runner.cjs");
    if !node.is_file() || !runner.is_file() {
        return Err(invalid("插件运行时文件不完整"));
    }
    Ok((dir, node))
}

fn unavailable(app: &tauri::AppHandle) -> Option<String> {
    runtime_node(app).err().map(|error| error.message)
}

fn manifest_for(plugin: &InstalledPlugin) -> Value {
    plugin.package.manifest.clone()
}

fn list(
    app: &tauri::AppHandle,
    host: &PluginHost,
    project: Option<&Project>,
) -> Result<Value, NativeError> {
    if let Some(project) = project {
        project.validate()?;
    }
    let db = host.database()?;
    let reason = unavailable(app);
    let sha = project.map(Project::sha);
    let mut result = Vec::new();
    for installed in db.list().map_err(error)? {
        let settings = db.settings(&installed, sha).map_err(error)?;
        result.push(json!({
            "installationId": installed.installation_id,
            "manifest": manifest_for(&installed),
            "enabled": installed.enabled,
            "configRevision": installed.revision,
            "values": settings.values,
            "storedSecrets": settings.stored_secrets,
            "canRollback": installed.can_rollback,
            "runtimeUnavailableReason": reason,
        }));
    }
    Ok(Value::Array(result))
}

fn pick_file(app: &tauri::AppHandle, label: &str, extension: &str) -> Result<PathBuf, NativeError> {
    let picked = app
        .dialog()
        .file()
        .add_filter(label, &[extension])
        .blocking_pick_file()
        .ok_or_else(|| NativeError::new(NativeErrorCode::Cancelled, "已取消选择"))?;
    picked.into_path().map_err(|e| invalid(e.to_string()))
}

fn read_limited(path: &Path, limit: u64) -> Result<Vec<u8>, NativeError> {
    let meta = fs::metadata(path)?;
    if !meta.is_file() || meta.len() > limit {
        return Err(invalid("插件文件超过大小限制"));
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    fs::File::open(path)?
        .take(limit.saturating_add(1))
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(invalid("插件文件超过大小限制"));
    }
    Ok(bytes)
}

fn install(app: &tauri::AppHandle, host: &PluginHost) -> Result<Value, NativeError> {
    let trust_path = pick_file(app, "发布者信任文件", "gimtrust")?;
    let trust =
        PublisherTrustFile::parse(&read_limited(&trust_path, TRUST_BYTES)?).map_err(error)?;
    let package_path = pick_file(app, "插件包", "zip")?;
    let bytes = read_limited(&package_path, LIMITS.archive_bytes)?;
    let verified = prepare_package(
        std::io::Cursor::new(bytes),
        &[trust.binding().map_err(error)?],
        LIMITS,
    )
    .map_err(error)?;
    let info = verified.info().clone();
    let mut db = host.database()?;
    db.install(verified).map_err(error)?;
    host.cancel_all();
    Ok(json!({
        "pluginId": info.plugin_id,
        "name": info.name,
        "version": info.version,
        "publisher": info.publisher,
        "packageSha256": info.package_sha256,
    }))
}

fn set_enabled(
    host: &PluginHost,
    id: &str,
    revision: i64,
    enabled: bool,
) -> Result<Value, NativeError> {
    let mut db = host.database()?;
    let installed = live(&db, id, revision)?;
    db.set_enabled(&installed, enabled).map_err(error)?;
    if !enabled {
        host.cancel_all();
    }
    Ok(Value::Null)
}

fn rollback(host: &PluginHost, id: &str, revision: i64) -> Result<Value, NativeError> {
    let mut db = host.database()?;
    let installed = live(&db, id, revision)?;
    db.rollback(&installed).map_err(error)?;
    host.cancel_all();
    Ok(Value::Null)
}

fn uninstall(host: &PluginHost, id: &str, revision: i64) -> Result<Value, NativeError> {
    let mut db = host.database()?;
    let installed = live(&db, id, revision)?;
    db.uninstall(&installed).map_err(error)?;
    host.cancel_all();
    Ok(Value::Null)
}

fn save_settings(
    host: &PluginHost,
    id: &str,
    revision: i64,
    project: Option<&Project>,
    changes: &BTreeMap<String, String>,
) -> Result<Value, NativeError> {
    if let Some(project) = project {
        project.validate()?;
    }
    let mut db = host.database()?;
    let installed = live(&db, id, revision)?;
    let sha = project.map(Project::sha);
    db.save_settings(&installed, sha, changes, |binding, value| {
        dpapi::seal(binding, value).map_err(|_| StoreError::Invalid("Windows DPAPI 未能保存凭据"))
    })
    .map_err(error)?;
    host.cancel_all();
    Ok(Value::Null)
}

fn clear_binding(
    host: &PluginHost,
    id: &str,
    revision: i64,
    project: &Project,
) -> Result<Value, NativeError> {
    project.validate()?;
    let mut db = host.database()?;
    let installed = live(&db, id, revision)?;
    db.clear_binding(&installed, project.sha()).map_err(error)?;
    host.cancel_all();
    Ok(Value::Null)
}

fn has_datasets(host: &PluginHost, project: &Project) -> Result<Value, NativeError> {
    project.validate()?;
    let db = host.database()?;
    let found = db.list().map_err(error)?.into_iter().any(|plugin| {
        plugin.enabled
            && plugin.package.manifest["datasets"]
                .as_array()
                .is_some_and(|datasets| !datasets.is_empty())
    });
    Ok(json!(found))
}

fn settings_for(
    db: &PluginStore,
    installed: &InstalledPlugin,
    project: Option<&Project>,
) -> Result<Value, NativeError> {
    let sha = project.map(Project::sha);
    let values = db
        .runtime_settings(installed, sha, |binding, cipher| {
            dpapi::unseal(binding, cipher)
                .map_err(|_| StoreError::Invalid("Windows DPAPI 无法读取插件凭据"))
        })
        .map_err(error)?;
    let mut scoped = json!({"installation": {}, "project": {}});
    for field in installed.package.manifest["settings"]
        .as_array()
        .into_iter()
        .flatten()
    {
        let (Some(key), Some(scope)) = (field["key"].as_str(), field["scope"].as_str()) else {
            continue;
        };
        if let Some(value) = values.get(key) {
            scoped[scope][key] = json!(value);
        }
    }
    Ok(scoped)
}

fn input_payload(
    db: &PluginStore,
    installed: &InstalledPlugin,
    project: Option<&Project>,
    dataset_id: Option<&str>,
    inputs: &BTreeMap<String, String>,
    request_id: u64,
    test: bool,
) -> Result<Value, NativeError> {
    let manifest = &installed.package.manifest;
    if capable(manifest, "https") && manifest["domains"].as_array().is_none_or(|d| d.is_empty()) {
        return Err(invalid("插件 HTTPS 目的地声明无效"));
    }
    if !test {
        let dataset_id = dataset_id.ok_or_else(|| invalid("缺少数据集"))?;
        let dataset = manifest["datasets"]
            .as_array()
            .and_then(|list| list.iter().find(|item| item["id"] == dataset_id))
            .ok_or_else(|| invalid("插件未声明此数据集"))?;
        let fields = dataset["inputs"]
            .as_array()
            .ok_or_else(|| invalid("数据集输入声明无效"))?;
        if inputs.len() != fields.len()
            || fields.iter().any(|field| {
                !field["key"]
                    .as_str()
                    .and_then(|key| inputs.get(key))
                    .is_some_and(|value| valid_day(value))
            })
        {
            return Err(invalid("数据集日期无效"));
        }
    } else if !capable(manifest, "test-connection") || !inputs.is_empty() {
        return Err(invalid("插件未声明连接测试"));
    }
    let settings = settings_for(db, installed, project)?;
    let mut resources = BTreeMap::new();
    let mut size = 0usize;
    if capable(manifest, "resources") {
        for path in manifest["assets"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            let bytes = db.read_asset(installed, path).map_err(error)?;
            size += bytes.len();
            if size > MAX_RUNTIME_BYTES {
                return Err(invalid("插件资源超过运行时限额"));
            }
            resources.insert(path, base64(&bytes));
        }
    }
    let entry = String::from_utf8(db.read_entry(installed).map_err(error)?)
        .map_err(|_| invalid("插件入口不是 UTF-8"))?;
    let context = match project {
        Some(project) => {
            let mut context = project.context();
            context["configRevision"] = json!(installed.revision);
            context
        }
        None => json!({"configRevision": installed.revision}),
    };
    Ok(json!({
        "entry": entry,
        "settings": settings,
        "resources": resources,
        "test": test,
        "request": {
            "installationId": installed.installation_id,
            "pluginId": installed.package.plugin_id,
            "datasetId": dataset_id,
            "inputs": inputs,
            "requestId": request_id,
            "context": context,
        },
        "authorizedDomains": if capable(manifest, "https") { manifest["domains"].clone() } else { json!([]) },
    }))
}

fn base64(bytes: &[u8]) -> String {
    use base64::{engine::general_purpose::STANDARD, Engine};
    STANDARD.encode(bytes)
}

fn valid_day(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    if !bytes
        .iter()
        .enumerate()
        .all(|(index, byte)| index == 4 || index == 7 || byte.is_ascii_digit())
    {
        return false;
    }
    let year: u32 = value[..4].parse().unwrap_or(0);
    let month: u32 = value[5..7].parse().unwrap_or(0);
    let day: u32 = value[8..].parse().unwrap_or(0);
    let max = match month {
        2 if year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400)) => {
            29
        }
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        _ => 0,
    };
    day > 0 && day <= max
}

fn run_command(
    app: &tauri::AppHandle,
    host: &PluginHost,
    run: &PluginRun<'_>,
    payload: &Value,
    channel: Option<&tauri::ipc::Channel<Value>>,
) -> Result<Value, NativeError> {
    let mut wire = serde_json::to_vec(payload).map_err(|_| invalid("插件运行输入无效"))?;
    if wire.len() > MAX_RUNTIME_BYTES {
        return Err(invalid("插件运行输入超过限额"));
    }
    wire.push(b'\n');
    let (dir, node) = runtime_node(app)?;
    let scratch = tempfile::Builder::new()
        .prefix("gim-plugin-")
        .tempdir_in(&host.scratch)?;
    let mut command = Command::new(node);
    command
        .current_dir(&dir)
        .arg("plugin-runner.cjs")
        .env("TEMP", scratch.path())
        .env("TMP", scratch.path())
        .env("TMPDIR", scratch.path())
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let (mut stdin, stdout) = run.start(&mut command)?;
    let writer = std::thread::spawn(move || stdin.write_all(&wire));
    let result = read_terminal(BufReader::new(stdout), channel);
    if result.is_err() {
        // A protocol failure must release both pipes before joining the writer.
        run.cancel();
    }
    let wait = run.wait();
    let write = writer.join().map_err(|_| invalid("插件运行输入未发送"))?;
    let terminal = result?;
    wait?;
    write?;
    Ok(terminal)
}

fn read_terminal(
    mut reader: BufReader<impl Read>,
    channel: Option<&tauri::ipc::Channel<Value>>,
) -> Result<Value, NativeError> {
    let mut line = String::new();
    loop {
        line.clear();
        let count = (&mut reader)
            .take(MAX_RUNTIME_BYTES as u64 + 1)
            .read_line(&mut line)?;
        if count == 0 || count > MAX_RUNTIME_BYTES {
            return Err(invalid("插件运行时未返回有效结果"));
        }
        let Ok(message) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if message.get("pages").is_some() {
            if let Some(channel) = channel {
                let _ = channel.send(message);
            }
        } else if let Some(ok) = message["ok"].as_bool() {
            return Ok(if ok {
                json!({"ok": true, "rows": message["rows"]})
            } else {
                json!({"ok": false, "code": message["code"].as_str().unwrap_or("failed")})
            });
        }
    }
}

fn query(
    app: &tauri::AppHandle,
    host: &PluginHost,
    id: &str,
    revision: i64,
    project: &Project,
    dataset_id: &str,
    request_id: u64,
    inputs: &BTreeMap<String, String>,
    channel: Option<&tauri::ipc::Channel<Value>>,
) -> Result<Value, NativeError> {
    let run = host.runs.claim(request_id)?;
    project.validate()?;
    let db = host.database()?;
    let installed = live(&db, id, revision)?;
    if !installed.enabled {
        return Err(invalid("插件已停用"));
    }
    let payload = input_payload(
        &db,
        &installed,
        Some(project),
        Some(dataset_id),
        inputs,
        request_id,
        false,
    )?;
    drop(db);
    run_command(app, host, &run, &payload, channel)
}

fn test_connection(
    app: &tauri::AppHandle,
    host: &PluginHost,
    id: &str,
    revision: i64,
    request_id: u64,
    channel: Option<&tauri::ipc::Channel<Value>>,
) -> Result<Value, NativeError> {
    let run = host.runs.claim(request_id)?;
    let db = host.database()?;
    let installed = live(&db, id, revision)?;
    if !installed.enabled {
        return Err(invalid("插件已停用"));
    }
    let payload = input_payload(
        &db,
        &installed,
        None,
        None,
        &BTreeMap::new(),
        request_id,
        true,
    )?;
    drop(db);
    run_command(app, host, &run, &payload, channel)
}

fn dispatch(
    app: &tauri::AppHandle,
    host: &PluginHost,
    request: Request,
    channel: Option<&tauri::ipc::Channel<Value>>,
) -> Result<Value, NativeError> {
    match request {
        Request::List { project } => list(app, host, project.as_ref()),
        Request::Install => install(app, host),
        Request::SetEnabled {
            installation_id,
            revision,
            enabled,
        } => set_enabled(host, &installation_id, revision, enabled),
        Request::Rollback {
            installation_id,
            revision,
        } => rollback(host, &installation_id, revision),
        Request::Uninstall {
            installation_id,
            revision,
        } => uninstall(host, &installation_id, revision),
        Request::SaveSettings {
            installation_id,
            revision,
            project,
            changes,
        } => save_settings(host, &installation_id, revision, project.as_ref(), &changes),
        Request::ClearBinding {
            installation_id,
            revision,
            project,
        } => clear_binding(host, &installation_id, revision, &project),
        Request::HasDatasets { project } => has_datasets(host, &project),
        Request::Query {
            installation_id,
            revision,
            project,
            dataset_id,
            request_id,
            inputs,
        } => query(
            app,
            host,
            &installation_id,
            revision,
            &project,
            &dataset_id,
            request_id,
            &inputs,
            channel,
        ),
        Request::TestConnection {
            installation_id,
            revision,
            request_id,
        } => test_connection(app, host, &installation_id, revision, request_id, channel),
        Request::Prepare => Ok(json!({"requestId": host.runs.reserve()?})),
        Request::Cancel { request_id } => {
            host.runs.cancel(request_id);
            Ok(Value::Null)
        }
    }
}

#[tauri::command]
pub(crate) async fn plugin_management(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    request: Value,
    progress: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<Value, NativeError> {
    crate::native_command::blocking("plugin_management", move || {
        let request: Request =
            serde_json::from_value(request).map_err(|_| invalid("插件请求无效"))?;
        let channel = progress.map(|id| id.channel_on(webview));
        let host = app.state::<PluginHost>();
        dispatch(&app, &host, request, channel.as_ref())
    })
    .await
}
