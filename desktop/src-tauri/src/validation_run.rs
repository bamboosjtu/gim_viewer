use crate::{require_authorized_path, validation_report::project_location, AuthorizedFilePaths};
use gim_native_core::NativeError;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    thread,
    time::Duration,
};
use tauri::Manager;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationOptions {
    stage: String,
    inventory: serde_json::Value,
}
impl ValidationOptions {
    fn check(&self) -> Result<(), NativeError> {
        if !matches!(self.stage.as_str(), "preliminary" | "construction") {
            return Err("请选择初步设计或施工图设计".into());
        }
        Ok(())
    }
}

fn project_scope(magic: &str, project_type: &str) -> Result<&'static str, NativeError> {
    match (magic, project_type) {
        ("GIMPKGT", _) => Ok("line-basic"),
        ("GIMPKGS", _) => Ok("substation-basic"),
        (_, "transmission_line") => Ok("line-basic"),
        (_, "substation" | "equipment") => Ok("substation-basic"),
        _ => Err("当前工程没有唯一的变电或架空线路专业".into()),
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub enum RunStatus {
    Running,
    Published,
    Cancelled,
    Failed { message: String },
}
struct Run {
    ticket: u64,
    cancel: AtomicBool,
    status: Mutex<RunStatus>,
}
static CURRENT: Mutex<Option<Arc<Run>>> = Mutex::new(None);
static NEXT: AtomicU64 = AtomicU64::new(1);

fn running(run: &Run) -> bool {
    run.status
        .lock()
        .is_ok_and(|s| matches!(*s, RunStatus::Running))
}
pub fn cancel_active() -> bool {
    if let Ok(guard) = CURRENT.lock() {
        if let Some(run) = guard.as_ref().filter(|r| running(r)) {
            run.cancel.store(true, Ordering::Release);
            return true;
        }
    }
    false
}
pub fn is_running() -> bool {
    CURRENT
        .lock()
        .is_ok_and(|g| g.as_ref().is_some_and(|r| running(r)))
}

fn runtime_dir(app: &tauri::AppHandle) -> Result<PathBuf, NativeError> {
    let dir = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("validation-cli");
    if dir.join("command.js").is_file() {
        return Ok(dir);
    }
    #[cfg(debug_assertions)]
    {
        let staged = Path::new(env!("CARGO_MANIFEST_DIR")).join("validation-cli");
        if staged.join("command.js").is_file() {
            return Ok(staged);
        }
    }
    Err(
        "未找到随应用分发的校验工具，请重新安装桌面程序；开发环境请运行 npm run validation:prepare"
            .into(),
    )
}

fn verify_runtime(dir: &Path) -> Result<(), NativeError> {
    let manifest: std::collections::BTreeMap<String, String> = serde_json::from_str(include_str!(
        concat!(env!("OUT_DIR"), "/validation-runtime-v1.json")
    ))
    .map_err(|_| "校验运行时清单无效")?;
    if manifest.is_empty() {
        return Err("本构建未包含校验运行时清单，请重新准备并构建桌面程序".into());
    }
    for name in [
        if cfg!(windows) { "node.exe" } else { "node" },
        "command.js",
        "plugin-runner.cjs",
        "package.json",
        if cfg!(windows) {
            "gim-archive-reader.exe"
        } else {
            "gim-archive-reader"
        },
    ] {
        let expected = manifest.get(name).ok_or("校验运行时清单缺少必要文件")?;
        verify_file(&dir.join(name), expected)?;
    }
    Ok(())
}

fn verify_file(path: &Path, expected: &str) -> Result<(), NativeError> {
    if crate::source_sha::source_sha(path)? != expected {
        return Err(format!("校验运行时文件与发布版本不一致：{}", path.display()).into());
    }
    Ok(())
}

struct ProcessTask {
    child: Child,
    workspace: tempfile::TempDir,
    report: PathBuf,
}
fn launch(
    dir: &Path,
    input: &Path,
    output: &Path,
    sha: &str,
    scope: &str,
    options: &ValidationOptions,
) -> Result<ProcessTask, NativeError> {
    options.check()?;
    verify_runtime(dir)?;
    let parent = output.parent().ok_or("无效的报告目录")?;
    fs::create_dir_all(parent)?;
    let workspace = tempfile::Builder::new()
        .prefix("gim-validation-")
        .tempdir()?;
    let scratch = dunce::simplified(workspace.path());
    if options.inventory["sha256"].as_str() != Some(sha) {
        return Err("实体清单与当前工程不匹配".into());
    }
    let inventory = scratch.join("inventory.json");
    serde_json::to_writer(fs::File::create(&inventory)?, &options.inventory)
        .map_err(|e| e.to_string())?;
    let mut cmd = Command::new(dir.join(if cfg!(windows) { "node.exe" } else { "node" }));
    cmd.current_dir(dunce::simplified(dir))
        .arg("command.js")
        .arg(dunce::simplified(input))
        .arg("--inventory")
        .arg(&inventory)
        .arg("--expected-sha256")
        .arg(sha)
        .args(["--format", "json", "--scope", scope, "--out"])
        .arg(scratch.join("report.json"))
        .args(["--stage", &options.stage])
        .env("TEMP", scratch)
        .env("TMP", scratch)
        .env("TMPDIR", scratch)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .env("GIM_VALIDATE_PARENT_PIPE", "1")
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let child = cmd
        .spawn()
        .map_err(|e| NativeError::from(format!("无法启动本地校验工具：{e}")))?;
    Ok(ProcessTask {
        child,
        workspace,
        report: output.to_owned(),
    })
}

// Drain stdout-independent CLI diagnostics without retaining an unbounded log.
fn stderr_tail(mut stream: impl Read) -> String {
    let mut buf = [0u8; 4096];
    let mut tail = Vec::new();
    while let Ok(n) = stream.read(&mut buf) {
        if n == 0 {
            break;
        }
        tail.extend_from_slice(&buf[..n]);
        if tail.len() > 4096 {
            tail.drain(..tail.len() - 4096);
        }
    }
    String::from_utf8_lossy(&tail).trim().to_owned()
}

fn publish_result(code: Option<i32>, fresh: &Path, report: &Path) -> RunStatus {
    if !matches!(code, Some(0 | 1)) {
        return RunStatus::Failed {
            message: code.map_or_else(
                || "校验进程异常终止".into(),
                |n| format!("校验未完成（退出码 {n}）"),
            ),
        };
    }
    // An unhandled Node startup error can also exit 1. The per-run file proves publication.
    if let Ok(meta) = fs::metadata(fresh) {
        if meta.len() > crate::validation_report::MAX_BYTES {
            let full = report.with_extension("full.json");
            let message = match publish_file(fresh, &full) {
                Ok(()) => format!(
                    "校验已完成，报告超过面板的 {} MiB 限额。完整 JSON 位于 {}",
                    crate::validation_report::MAX_BYTES / 1024 / 1024,
                    full.display()
                ),
                Err(error) => format!("无法保存完整报告：{error}"),
            };
            return RunStatus::Failed { message };
        }
    }
    match publish_file(fresh, report) {
        Ok(()) => RunStatus::Published,
        Err(error) => RunStatus::Failed {
            message: format!("未取得本次校验报告：{error}"),
        },
    }
}

fn stopped(timed_out: bool) -> RunStatus {
    if timed_out {
        RunStatus::Failed {
            message: "校验超过 30 分钟，任务已终止".into(),
        }
    } else {
        RunStatus::Cancelled
    }
}

// The private extraction area and the report store may live on different volumes.
fn publish_file(fresh: &Path, destination: &Path) -> std::io::Result<()> {
    match fs::rename(fresh, destination) {
        Err(e) if e.kind() == std::io::ErrorKind::CrossesDevices => {
            let mut tmp = tempfile::NamedTempFile::new_in(destination.parent().unwrap())?;
            std::io::copy(&mut fs::File::open(fresh)?, tmp.as_file_mut())?;
            tmp.persist(destination)?;
            Ok(())
        }
        outcome => outcome,
    }
}

const VALIDATION_TIMEOUT: Duration = Duration::from_secs(30 * 60);

fn monitor(mut task: ProcessTask, run: &Run, timeout: Duration) -> RunStatus {
    let log = task
        .child
        .stderr
        .take()
        .map(|s| thread::spawn(|| stderr_tail(s)));
    let deadline = std::time::Instant::now() + timeout;
    let mut cancelling = None;
    let result = loop {
        let timed_out = std::time::Instant::now() >= deadline;
        if timed_out || run.cancel.load(Ordering::Acquire) {
            drop(task.child.stdin.take());
            let started = cancelling.get_or_insert_with(std::time::Instant::now);
            if started.elapsed() >= Duration::from_secs(2) {
                let _ = task.child.kill();
                let _ = task.child.wait();
                break stopped(timed_out);
            }
        }
        match task.child.try_wait() {
            Ok(Some(_)) if cancelling.is_some() => break stopped(timed_out),
            Ok(Some(status)) => {
                break publish_result(
                    status.code(),
                    &task.workspace.path().join("report.json"),
                    &task.report,
                )
            }
            Ok(None) => thread::sleep(Duration::from_millis(100)),
            Err(e) => {
                let _ = task.child.kill();
                let _ = task.child.wait();
                break RunStatus::Failed {
                    message: e.to_string(),
                };
            }
        }
    };
    let detail = log.and_then(|t| t.join().ok()).unwrap_or_default();
    match result {
        RunStatus::Failed { message } if !detail.is_empty() => RunStatus::Failed {
            message: format!("{message}：{detail}"),
        },
        other => other,
    }
}

#[tauri::command]
pub async fn start_project_validation(
    app_handle: tauri::AppHandle,
    project_id: i64,
    sha256: String,
    magic: String,
    options: ValidationOptions,
) -> Result<u64, NativeError> {
    crate::native_command::blocking("start_project_validation", move || {
        let project = project_location(&app_handle, project_id, &sha256, &magic)?;
        let path = require_authorized_path(
            &app_handle.state::<AuthorizedFilePaths>(),
            project.source.to_str().ok_or("无效工程路径")?,
            Some("gim"),
        )?;
        let dir = runtime_dir(&app_handle)?;
        let mut guard = CURRENT.lock().map_err(|_| "校验任务不可用")?;
        if guard.as_ref().is_some_and(|r| running(r)) {
            return Err("已有校验任务正在运行".into());
        }
        let scope = project_scope(&magic, &project.project_type)?;
        let child = launch(&dir, &path, &project.generated, &sha256, scope, &options)?;
        let ticket = NEXT.fetch_add(1, Ordering::Relaxed);
        let run = Arc::new(Run {
            ticket,
            cancel: AtomicBool::new(false),
            status: Mutex::new(RunStatus::Running),
        });
        *guard = Some(Arc::clone(&run));
        thread::spawn(move || {
            let outcome = monitor(child, &run, VALIDATION_TIMEOUT);
            if let Ok(mut s) = run.status.lock() {
                *s = outcome;
            }
        });
        Ok(ticket)
    })
    .await
}

#[tauri::command]
pub async fn poll_project_validation(ticket: u64, cancel: bool) -> Result<RunStatus, NativeError> {
    crate::native_command::blocking("poll_project_validation", move || {
        let guard = CURRENT.lock().map_err(|_| "校验任务不可用")?;
        let run = guard
            .as_ref()
            .filter(|r| r.ticket == ticket)
            .ok_or("校验任务已结束")?;
        if cancel {
            run.cancel.store(true, Ordering::Release);
        }
        let status = run.status.lock().map_err(|_| "校验任务不可用")?.clone();
        Ok(status)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_builtin_cli_arguments_can_cross_the_window_boundary() {
        for stage in ["preliminary", "construction"] {
            assert!(ValidationOptions {
                stage: stage.into(),
                inventory: serde_json::Value::Null,
            }
            .check()
            .is_ok());
        }
        assert!(ValidationOptions {
            stage: "as-built".into(),
            inventory: serde_json::Value::Null,
        }
        .check()
        .is_err());
        assert_eq!(
            project_scope("zip", "transmission_line").unwrap(),
            "line-basic"
        );
        assert!(project_scope("zip", "unknown").is_err());
    }

    #[test]
    fn changed_runtime_payload_is_rejected() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tmp");
        let dir = tempfile::tempdir_in(root).unwrap();
        let file = dir.path().join("command.js");
        fs::write(&file, "reviewed").unwrap();
        let digest = crate::source_sha::source_sha(&file).unwrap();
        verify_file(&file, &digest).unwrap();
        fs::write(&file, "changed").unwrap();
        assert!(verify_file(&file, &digest).is_err());
    }

    #[test]
    fn publishes_only_new_reports_for_cli_completion_codes() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tmp/validation-report-native");
        fs::create_dir_all(&root).unwrap();
        let dir = tempfile::tempdir_in(root).unwrap();
        let report = dir.path().join("saved.json");
        let fresh = dir.path().join("new.json");
        fs::write(&report, b"last good").unwrap();
        assert!(matches!(
            publish_result(Some(1), &fresh, &report),
            RunStatus::Failed { .. }
        ));
        assert_eq!(fs::read(&report).unwrap(), b"last good");
        for code in [0, 1] {
            fs::write(&fresh, code.to_string()).unwrap();
            assert!(matches!(
                publish_result(Some(code), &fresh, &report),
                RunStatus::Published
            ));
            assert_eq!(fs::read_to_string(&report).unwrap(), code.to_string());
        }
        fs::File::create(&fresh)
            .unwrap()
            .set_len(crate::validation_report::MAX_BYTES + 1)
            .unwrap();
        assert!(matches!(
            publish_result(Some(1), &fresh, &report),
            RunStatus::Failed { .. }
        ));
        assert!(report.with_extension("full.json").is_file());
        assert_eq!(fs::read_to_string(&report).unwrap(), "1");
        fs::write(&fresh, "invalid completion code").unwrap();
        assert!(matches!(
            publish_result(Some(3), &fresh, &report),
            RunStatus::Failed { .. }
        ));
        assert_eq!(fs::read_to_string(&report).unwrap(), "1");
        fs::write(&fresh, "partial write").unwrap();
        assert!(matches!(
            publish_result(Some(2), &fresh, &report),
            RunStatus::Failed { .. }
        ));
        assert_eq!(fs::read_to_string(&report).unwrap(), "1");
    }

    #[test]
    #[ignore = "requires a workspace GIM and the staged desktop validation runtime"]
    fn local_report_publication_and_cancellation() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .canonicalize()
            .unwrap();
        let tmp = root.join("tmp").canonicalize().unwrap();
        let source = PathBuf::from(std::env::var_os("GIM_VALIDATION_SAMPLE").unwrap())
            .canonicalize()
            .unwrap();
        assert!(source.starts_with(&tmp));
        let scratch = tempfile::Builder::new()
            .prefix("validation-host-")
            .tempdir_in(&tmp)
            .unwrap();
        let report = scratch.path().join("report.json");
        let dir = root.join("desktop/src-tauri/validation-cli");
        let sha = crate::source_sha::source_sha(&source).unwrap();
        let opts = ValidationOptions {
            stage: "construction".into(),
            inventory: serde_json::json!({"sha256":sha,"magic":"GIMPKGS","recognitionVersion":"test",
                "complete":true,"entities":[],"families":[],"ownership":[],"pending":[],"ifcPaths":[],"blockedSources":[]}),
        };
        let run = Run {
            ticket: 1,
            cancel: AtomicBool::new(false),
            status: Mutex::new(RunStatus::Running),
        };
        let execute = |expected: &str| {
            monitor(
                launch(&dir, &source, &report, expected, "substation-basic", &opts).unwrap(),
                &run,
                VALIDATION_TIMEOUT,
            )
        };
        let published = execute(&sha);
        assert!(matches!(published, RunStatus::Published), "{published:?}");
        let bytes = fs::read(&report).unwrap();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["input"]["sha256"], sha);
        assert_eq!(json["reportProfile"], "local-issues");
        assert_eq!(json["schemaVersion"], 1);
        assert_eq!(json["runStatus"], "COMPLETE");
        assert_eq!(json["verdict"], "PASS");
        assert_eq!(json["failedEntities"], serde_json::json!([]));
        let timeout = monitor(
            launch(&dir, &source, &report, &sha, "substation-basic", &opts).unwrap(),
            &run,
            Duration::ZERO,
        );
        assert!(matches!(timeout, RunStatus::Failed { message } if message.contains("30 分钟")));
        assert_eq!(fs::read(&report).unwrap(), bytes);
        assert!(launch(
            &dir,
            &source,
            &report,
            &"0".repeat(64),
            "substation-basic",
            &opts
        )
        .is_err());
        assert_eq!(fs::read(&report).unwrap(), bytes);
        run.cancel.store(true, Ordering::Release);
        assert!(matches!(execute(&sha), RunStatus::Cancelled));
        assert_eq!(fs::read(&report).unwrap(), bytes);
    }
}
