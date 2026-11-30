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
    scope: String,
    stage: Option<String>,
    model: Option<String>,
}
impl ValidationOptions {
    fn check(&self) -> Result<(), NativeError> {
        if !matches!(self.scope.as_str(), "substation-basic" | "line-basic")
            || !matches!(
                self.stage.as_deref(),
                None | Some("preliminary" | "construction" | "as-built")
            )
            || !matches!(
                self.model.as_deref(),
                None | Some("generic" | "product" | "assembly")
            )
        {
            return Err("校验配置无效".into());
        }
        Ok(())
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
    options: &ValidationOptions,
) -> Result<ProcessTask, NativeError> {
    options.check()?;
    let parent = output.parent().ok_or("无效的报告目录")?;
    fs::create_dir_all(parent)?;
    let workspace = tempfile::Builder::new().prefix("run-").tempdir_in(parent)?;
    let mut cmd = Command::new(dir.join(if cfg!(windows) { "node.exe" } else { "node" }));
    cmd.current_dir(dunce::simplified(dir))
        .arg("command.js")
        .arg(dunce::simplified(input))
        .arg("--expected-sha256")
        .arg(sha)
        .args(["--format", "json", "--scope", &options.scope, "--out"])
        .arg(workspace.path().join("report.json"))
        .env("TEMP", workspace.path())
        .env("TMP", workspace.path())
        .env("TMPDIR", workspace.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .env("GIM_VALIDATE_PARENT_PIPE", "1")
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH");
    if let Some(stage) = &options.stage {
        cmd.arg("--stage").arg(stage);
    }
    if let Some(model) = &options.model {
        cmd.arg("--model").arg(model);
    }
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
    if !matches!(code, Some(0 | 1 | 3)) {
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
            let message = match fs::rename(fresh, &full) {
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
    match fs::rename(fresh, report) {
        Ok(()) => RunStatus::Published,
        Err(error) => RunStatus::Failed {
            message: format!("未取得本次校验报告：{error}"),
        },
    }
}

fn monitor(mut task: ProcessTask, run: &Run) -> RunStatus {
    let log = task
        .child
        .stderr
        .take()
        .map(|s| thread::spawn(|| stderr_tail(s)));
    let mut cancelling = None;
    let result = loop {
        if run.cancel.load(Ordering::Acquire) {
            drop(task.child.stdin.take());
            let started = cancelling.get_or_insert_with(std::time::Instant::now);
            if started.elapsed() >= Duration::from_secs(2) {
                let _ = task.child.kill();
                let _ = task.child.wait();
                break RunStatus::Cancelled;
            }
        }
        match task.child.try_wait() {
            Ok(Some(_)) if run.cancel.load(Ordering::Acquire) => break RunStatus::Cancelled,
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
        let child = launch(&dir, &path, &project.generated, &sha256, &options)?;
        let ticket = NEXT.fetch_add(1, Ordering::Relaxed);
        let run = Arc::new(Run {
            ticket,
            cancel: AtomicBool::new(false),
            status: Mutex::new(RunStatus::Running),
        });
        *guard = Some(Arc::clone(&run));
        thread::spawn(move || {
            let outcome = monitor(child, &run);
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
        let mut options = ValidationOptions {
            scope: "line-basic".into(),
            stage: Some("as-built".into()),
            model: None,
        };
        assert!(options.check().is_ok());
        options.scope = "other.json".into();
        assert!(options.check().is_err());
        options.scope = "substation-basic".into();
        options.stage = Some("--out".into());
        assert!(options.check().is_err());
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
        for code in [0, 1, 3] {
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
            publish_result(Some(3), &fresh, &report),
            RunStatus::Failed { .. }
        ));
        assert!(report.with_extension("full.json").is_file());
        assert_eq!(fs::read_to_string(&report).unwrap(), "3");
        fs::write(&fresh, "partial write").unwrap();
        assert!(matches!(
            publish_result(Some(2), &fresh, &report),
            RunStatus::Failed { .. }
        ));
        assert_eq!(fs::read_to_string(&report).unwrap(), "3");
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
        let sha = crate::substation_extraction_job::source_sha(&source).unwrap();
        let opts = ValidationOptions {
            scope: "substation-basic".into(),
            stage: Some("construction".into()),
            model: Some("product".into()),
        };
        let run = Run {
            ticket: 1,
            cancel: AtomicBool::new(false),
            status: Mutex::new(RunStatus::Running),
        };
        let execute = |expected: &str| {
            monitor(
                launch(&dir, &source, &report, expected, &opts).unwrap(),
                &run,
            )
        };
        let published = execute(&sha);
        assert!(matches!(published, RunStatus::Published), "{published:?}");
        let bytes = fs::read(&report).unwrap();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["input"]["sha256"], sha);
        assert_eq!(json["reportProfile"], "local-full");
        assert!(matches!(execute(&"0".repeat(64)), RunStatus::Failed { .. }));
        assert_eq!(fs::read(&report).unwrap(), bytes);
        run.cancel.store(true, Ordering::Release);
        assert!(matches!(execute(&sha), RunStatus::Cancelled));
        assert_eq!(fs::read(&report).unwrap(), bytes);
    }
}
