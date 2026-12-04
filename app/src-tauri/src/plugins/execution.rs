use super::{check_project_session, database, error, invalid};
use crate::{storage, Store};
use base64::{engine::general_purpose::STANDARD, Engine};
use gim_native_core::{MobileSourceSession, NativeError, NativeErrorCode, ProjectMeta};
use gim_plugin_store::{InstalledPlugin, PluginStore};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use tauri_plugin_gim_import::{runtime_call, PluginRuntimeCall};

const MAX_INPUT: usize = 32 * 1024 * 1024;

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Execution {
    pub installation_id: String,
    pub revision: i64,
    pub token: String,
    pub source_session: Option<MobileSourceSession>,
    pub dataset_id: Option<String>,
    pub inputs: BTreeMap<String, String>,
    pub request_id: u64,
}

pub(super) fn availability(app: &tauri::AppHandle) -> Value {
    runtime_call(app, PluginRuntimeCall::Availability, json!({}))
        .unwrap_or_else(|_| json!({"reason":"Android 插件隔离服务不可用。"}))
}

fn capable(manifest: &Value, key: &str) -> bool {
    manifest["capabilities"]
        .as_array()
        .is_some_and(|list| list.iter().any(|cap| cap == key))
}
pub(super) fn unavailable<'a>(platform: &'a Value, manifest: &Value) -> Option<&'a str> {
    platform["reason"].as_str().or_else(|| {
        (capable(manifest, "https") && platform["https"] != true)
            .then_some("当前 Android 运行时尚未提供插件所需的 HTTPS 代理。")
    })
}
fn live(db: &PluginStore, id: &str, revision: i64) -> Result<InstalledPlugin, NativeError> {
    db.installation(id)
        .map_err(error)?
        .filter(|p| p.enabled && p.revision == revision)
        .ok_or_else(|| {
            NativeError::new(NativeErrorCode::SessionSuperseded, "插件已停用或状态已变化")
        })
}
pub(super) fn reserve(
    app: &tauri::AppHandle,
    store: &Store,
    id: &str,
    revision: i64,
    session: Option<&MobileSourceSession>,
) -> Result<Value, NativeError> {
    let manifest = live(&database(&store.root)?, id, revision)?
        .package
        .manifest;
    if let Some(reason) = unavailable(&availability(app), &manifest) {
        return Err(invalid(reason));
    }
    let reserve = || {
        runtime_call(
            app,
            PluginRuntimeCall::Reserve,
            json!({
                "installationId":id, "revision":revision,
                "sourceSha256":session.map(|session| &session.source_sha256),
                "sourceGeneration":session.map(|session| session.generation),
            }),
        )
    };
    match session {
        Some(session) => store.sessions.with_current(session, |_| reserve()),
        None => reserve(),
    }
}
pub(super) fn cancel(app: &tauri::AppHandle, id: &str, token: &str) -> Result<Value, NativeError> {
    runtime_call(
        app,
        PluginRuntimeCall::Cancel,
        json!({"installationId":id,"token":token}),
    )
}
pub(super) fn cancel_project(app: &tauri::AppHandle, sha: &str) -> Result<Value, NativeError> {
    runtime_call(app, PluginRuntimeCall::Cancel, json!({"sourceSha256":sha}))
}

fn valid_day(value: &str) -> bool {
    let b = value.as_bytes();
    if b.len() != 10
        || b[4] != b'-'
        || b[7] != b'-'
        || !b
            .iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
    {
        return false;
    }
    let y: u32 = value[..4].parse().unwrap_or(0);
    let m: u32 = value[5..7].parse().unwrap_or(0);
    let d: u32 = value[8..].parse().unwrap_or(0);
    let max = match m {
        2 if y.is_multiple_of(4) && (!y.is_multiple_of(100) || y.is_multiple_of(400)) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        _ => 0,
    };
    d > 0 && d <= max
}
fn check_action(manifest: &Value, run: &Execution, probe: bool) -> Result<(), NativeError> {
    if probe {
        return Ok(());
    }
    if let Some(id) = &run.dataset_id {
        let dataset = manifest["datasets"]
            .as_array()
            .and_then(|list| list.iter().find(|d| d["id"] == id.as_str()))
            .ok_or_else(|| invalid("插件未声明此数据集"))?;
        let inputs = dataset["inputs"]
            .as_array()
            .ok_or_else(|| invalid("数据集输入声明无效"))?;
        if run.source_session.is_none()
            || run.inputs.len() != inputs.len()
            || inputs.iter().any(|f| {
                !f["key"]
                    .as_str()
                    .and_then(|key| run.inputs.get(key))
                    .is_some_and(|v| valid_day(v))
            })
        {
            return Err(invalid("数据集日期或工程身份无效"));
        }
    } else if !capable(manifest, "test-connection")
        || run.source_session.is_some()
        || !run.inputs.is_empty()
    {
        return Err(invalid("无效的连接测试请求"));
    }
    Ok(())
}

fn settings(
    db: &PluginStore,
    plugin: &InstalledPlugin,
    sha: Option<&str>,
) -> Result<(Value, Vec<Value>), NativeError> {
    let mut sealed = BTreeMap::new();
    let values = db
        .runtime_settings(plugin, sha, |aad, bytes| {
            let cipher = std::str::from_utf8(bytes)
                .map_err(|_| gim_plugin_store::StoreError::Invalid("无效的 Android 凭据"))?;
            sealed.insert(aad.to_owned(), cipher.to_owned());
            Ok(String::new())
        })
        .map_err(error)?;
    let mut scoped = json!({"installation":{},"project":{}});
    let mut protected = Vec::new();
    for field in plugin.package.manifest["settings"]
        .as_array()
        .into_iter()
        .flatten()
    {
        let (Some(key), Some(scope)) = (field["key"].as_str(), field["scope"].as_str()) else {
            continue;
        };
        if let Some(value) = values.get(key) {
            if field["type"] == "secret" {
                let code = if scope == "project" {
                    sha.unwrap_or("")
                } else {
                    ""
                };
                let binding = format!("{}:{code}:{key}", plugin.installation_id);
                if let Some(cipher) = sealed.remove(&binding) {
                    protected
                        .push(json!({"key":key,"scope":scope,"binding":binding,"sealed":cipher}));
                }
            } else {
                scoped[scope][key] = json!(value);
            }
        }
    }
    Ok((scoped, protected))
}

fn project_context(meta: &ProjectMeta, session: &MobileSourceSession) -> Value {
    let kind = match (meta.source_magic.as_deref(), meta.project_type.as_deref()) {
        (Some("GIMPKGT"), _) | (None, None) => "transmission_line",
        (_, Some("transmission_line")) => "transmission_line",
        (_, Some("substation")) => "substation",
        (_, Some("equipment")) => "equipment",
        (_, Some("hybrid")) => "hybrid",
        _ => "unknown",
    };
    json!({
        "projectId":session.id, "sourceSha256":session.source_sha256,
        "projectType":kind, "name":meta.name, "externalProperties":{},
    })
}

fn payload(
    store: &Store,
    run: &Execution,
    probe: bool,
    platform: &Value,
) -> Result<(String, Value), NativeError> {
    let db = database(&store.root)?;
    let plugin = live(&db, &run.installation_id, run.revision)?;
    let m = &plugin.package.manifest;
    if let Some(reason) = unavailable(platform, m) {
        return Err(invalid(reason));
    }
    check_action(m, run, probe)?;
    let session = run.source_session.as_ref();
    let mut context = json!({
        "sessionGeneration":session.map_or(0, |session| session.generation),
        "configRevision":run.revision,
    });
    if let Some(session) = session {
        let meta = store
            .sessions
            .read(session, |_| storage::read_meta(&store.root, &session.id))?;
        context["project"] = project_context(&meta, session);
    }
    let entry = String::from_utf8(db.read_entry(&plugin).map_err(error)?)
        .map_err(|_| invalid("插件入口不是 UTF-8"))?;
    let (settings, protected) = if probe {
        (json!({"installation":{},"project":{}}), Vec::new())
    } else {
        settings(
            &db,
            &plugin,
            session.map(|session| session.source_sha256.as_str()),
        )?
    };
    let mut resources = BTreeMap::new();
    let mut size = entry.len();
    if capable(m, "resources") {
        for path in m["assets"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            let bytes = db.read_asset(&plugin, path).map_err(error)?;
            size += bytes.len().div_ceil(3) * 4;
            if size > MAX_INPUT {
                return Err(invalid("插件运行输入超过 Android 管道限额"));
            }
            resources.insert(path, STANDARD.encode(bytes));
        }
    }
    let json = json!({"entry":entry,"settings":settings,"protectedSettings":protected,"resources":resources,
        "probe":probe,"test":!probe && run.dataset_id.is_none(),"request":{"installationId":plugin.installation_id,
        "pluginId":plugin.package.plugin_id,"datasetId":run.dataset_id,"inputs":run.inputs,"requestId":run.request_id,
        "context":context}});
    let wire = serde_json::to_string(&json).map_err(|_| invalid("插件运行输入无效"))?;
    if wire.len() > MAX_INPUT {
        return Err(invalid("插件运行输入超过 Android 管道限额"));
    }
    Ok((wire, m.clone()))
}

fn checked_reply(
    reply: &Value,
    manifest: &Value,
    dataset: Option<&str>,
) -> Result<Value, NativeError> {
    let failure = || invalid("插件运行结果格式无效");
    let text = reply["reply"].as_str().ok_or_else(failure)?;
    let value: Value = serde_json::from_str(text).map_err(|_| failure())?;
    if value["ok"] != true {
        let code = value["code"]
            .as_str()
            .filter(|code| {
                matches!(
                    *code,
                    "permission"
                        | "authentication"
                        | "busy"
                        | "network"
                        | "incomplete"
                        | "unsupported"
                )
            })
            .unwrap_or("failed");
        return Ok(json!({"ok":false,"code":code}));
    }
    let rows = value["rows"].as_array().ok_or_else(failure)?;
    if let Some(dataset) = dataset {
        let schema = manifest["datasets"]
            .as_array()
            .and_then(|list| list.iter().find(|d| d["id"] == dataset))
            .ok_or_else(failure)?;
        let fields: BTreeMap<_, _> = ["columns", "details"]
            .iter()
            .flat_map(|name| schema[name].as_array().into_iter().flatten())
            .filter_map(|field| Some((field["key"].as_str()?, field["type"].as_str()?)))
            .collect();
        let mut keys = HashSet::new();
        for row in rows {
            let key = row["key"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(failure)?;
            let cells = row["values"].as_object().ok_or_else(failure)?;
            if row.as_object().map(|o| o.len()) != Some(2)
                || !keys.insert(key)
                || cells.iter().any(|(key, v)| {
                    !fields.get(key.as_str()).is_some_and(|ty| {
                        v.is_null()
                            || (*ty == "text" && v.is_string())
                            || (*ty == "number" && v.is_number())
                    })
                })
            {
                return Err(failure());
            }
        }
    } else if !rows.is_empty() {
        return Err(failure());
    }
    Ok(json!({"ok":true,"rows":rows}))
}

pub(super) fn execute(
    app: &tauri::AppHandle,
    store: &Store,
    run: Execution,
    progress: Option<tauri::ipc::Channel<Value>>,
    probe: bool,
) -> Result<Value, NativeError> {
    let platform = availability(app);
    let (wire, manifest) = payload(store, &run, probe, &platform)?;
    let domains = if capable(&manifest, "https") && !probe {
        manifest["domains"].clone()
    } else {
        json!([])
    };
    let session = run.source_session.as_ref();
    check_project_session(store, session)?;
    let args = json!({
        "token":run.token, "installationId":run.installation_id, "revision":run.revision,
        "sourceSha256":session.map(|session| &session.source_sha256),
        "sourceGeneration":session.map(|session| session.generation),
        "payload":wire, "progress":progress, "authorizedDomains":domains,
    });
    let reply = runtime_call(app, PluginRuntimeCall::Execute, args)?;
    check_project_session(store, session)?;
    live(&database(&store.root)?, &run.installation_id, run.revision)?;
    checked_reply(&reply, &manifest, run.dataset_id.as_deref())
}

pub(super) fn check_activation(
    app: &tauri::AppHandle,
    store: &Store,
    id: &str,
) -> Result<(), NativeError> {
    let plugin = {
        database(&store.root)?
            .installation(id)
            .map_err(error)?
            .ok_or_else(|| invalid("插件已卸载"))
    }?;
    if !plugin.enabled || unavailable(&availability(app), &plugin.package.manifest).is_some() {
        return Ok(());
    }
    let id = plugin.installation_id.clone();
    let response = reserve(app, store, &id, plugin.revision, None)?;
    let token = response["token"]
        .as_str()
        .ok_or_else(|| invalid("插件令牌无效"))?
        .to_owned();
    let run = Execution {
        installation_id: id.clone(),
        revision: plugin.revision,
        token: token.clone(),
        source_session: None,
        dataset_id: None,
        inputs: BTreeMap::new(),
        request_id: 0,
    };
    let ready = execute(app, store, run, None, true).is_ok_and(|reply| reply["ok"] == true);
    let _ = cancel(app, &id, &token);
    if ready {
        return Ok(());
    }
    {
        let mut db = database(&store.root)?;
        if plugin.can_rollback {
            db.rollback(&plugin).map_err(error)?;
        } else {
            db.set_enabled(&plugin, false).map_err(error)?;
        }
        Err(invalid("插件启动失败，已撤销此次启用或更新"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn project_actions_check_the_calendar_and_expose_only_declared_cells() {
        assert!(valid_day("2024-02-29"));
        for date in ["2025-02-29", "2025-04-31", "2025-01-00", "2025-1-01"] {
            assert!(!valid_day(date));
        }
        let manifest = json!({"datasets":[{"id":"notes","columns":[{"key":"caption","type":"text"}],"details":[]}]});
        let reply = |rows: Value| json!({"reply":json!({"ok":true,"rows":rows}).to_string()});
        assert!(checked_reply(
            &reply(json!([{"key":"one","values":{"caption":"Sample"}}])),
            &manifest,
            Some("notes")
        )
        .is_ok());
        for bad in [
            json!([{"key":"one","values":{"caption":123}}]),
            json!([{"key":"one","values":{"unknown":"unpublished"}}]),
            json!([{"key":"one","values":{},"extra":"unpublished"}]),
            json!([{"key":"one","values":{}},{"key":"one","values":{}}]),
        ] {
            assert!(checked_reply(&reply(bad), &manifest, Some("notes")).is_err());
        }
        let error = json!({"reply":json!({"ok":false,"code":"network","detail":"private text"}).to_string()});
        assert_eq!(
            checked_reply(&error, &manifest, None).unwrap(),
            json!({"ok":false,"code":"network"})
        );
    }
}
