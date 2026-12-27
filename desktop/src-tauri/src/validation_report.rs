use crate::db::DbState;
use gim_native_core::NativeError;
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::{Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

const MAX_MIB: u64 = 160;
pub(super) const MAX_BYTES: u64 = MAX_MIB * 1024 * 1024;
#[derive(Default)]
struct ReportSession {
    generation: u64,
    active: Option<Active>,
}
struct Active {
    ticket: u64,
    path: PathBuf,
    binding: Option<PathBuf>,
    _watch: RecommendedWatcher,
}
static SESSION: OnceLock<Mutex<ReportSession>> = OnceLock::new();
fn session() -> Result<std::sync::MutexGuard<'static, ReportSession>, NativeError> {
    SESSION
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "report lock unavailable".into())
}
#[derive(Serialize)]
pub struct Selection {
    ticket: u64,
    path: String,
}

pub(super) struct ReportProject {
    pub source: PathBuf,
    pub project_type: String,
    pub generated: PathBuf,
    side: PathBuf,
    binding: PathBuf,
}

pub(super) fn project_location(
    app: &tauri::AppHandle,
    id: i64,
    sha: &str,
    magic: &str,
) -> Result<ReportProject, NativeError> {
    if sha.len() != 64
        || !sha.bytes().all(|b| b.is_ascii_hexdigit())
        || !["GIMPKGS", "GIMPKGT", "GIMPKG", "zip", "7z"].contains(&magic)
    {
        return Err("工程身份无效".into());
    }
    let state = app.state::<DbState>();
    let (path, project_type): (String, String) = state
        .0
        .lock()
        .map_err(|_| "database unavailable")?
        .query_row(
            "SELECT path, COALESCE(project_type, '') FROM gim_project WHERE id=?1 AND sha256=?2",
            rusqlite::params![id, sha],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| "工程身份已变化")?;
    let source = PathBuf::from(path);
    let mut name = source
        .file_stem()
        .ok_or("invalid project filename")?
        .to_os_string();
    name.push("-validation.json");
    let side = source.with_file_name(name);
    let home = if cfg!(feature = "benchmark") || option_env!("GIM_ACCEPTANCE_DATA_ROOT").is_some() {
        crate::application_data_dir(app)?
    } else {
        app.path().app_local_data_dir().map_err(|e| e.to_string())?
    };
    let directory = home.join("validation-reports-v1");
    let binding = directory.join(format!("{sha}-{magic}.json"));
    Ok(ReportProject {
        source,
        project_type,
        side,
        binding,
        generated: directory.join(format!("{sha}-{magic}-validation.json")),
    })
}

#[tauri::command]
pub async fn open_validation_report(
    app_handle: tauri::AppHandle,
    pick: bool,
    generated: Option<bool>,
    project_id: Option<i64>,
    sha256: Option<String>,
    magic: Option<String>,
) -> Result<Option<Selection>, NativeError> {
    crate::native_command::blocking("open_validation_report", move || {
        let ticket = {
            let mut s = session()?;
            s.generation += 1;
            s.generation
        };
        let source = match (project_id, sha256, magic) {
            (Some(id), Some(sha), Some(m)) => Some(project_location(&app_handle, id, &sha, &m)?),
            _ => None,
        };
        let path = if pick {
            let Some(selected) = app_handle
                .dialog()
                .file()
                .add_filter("校验报告", &["json"])
                .blocking_pick_file()
            else {
                return Ok(None);
            };
            selected.into_path().map_err(|e| e.to_string())?
        } else if let Some(project) = &source {
            if generated.unwrap_or(false) {
                project.generated.clone()
            } else {
                fs::read(&project.binding)
                    .ok()
                    .and_then(|b| serde_json::from_slice::<PathBuf>(&b).ok())
                    .filter(|p| p.is_file())
                    .unwrap_or_else(|| {
                        if project.generated.is_file() {
                            project.generated.clone()
                        } else {
                            project.side.clone()
                        }
                    })
            }
        } else {
            return Ok(None);
        };
        if !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
        {
            return Err("需要 JSON 报告".into());
        }
        let parent = fs::canonicalize(path.parent().ok_or("invalid parent")?)?;
        let path = parent.join(path.file_name().ok_or("invalid filename")?);
        let target = path.clone();
        let handle = app_handle.clone();
        let mut watcher =
            notify::recommended_watcher(move |event: Result<notify::Event, notify::Error>| {
                if let Ok(event) = event {
                    if matches!(
                        event.kind,
                        notify::EventKind::Create(_)
                            | notify::EventKind::Modify(_)
                            | notify::EventKind::Remove(_)
                    ) && event.paths.iter().any(|p| {
                        p == &target
                            || (cfg!(windows)
                                && p.to_string_lossy()
                                    .eq_ignore_ascii_case(&target.to_string_lossy()))
                    }) {
                        let _ = handle.emit("validation-report-changed", ticket);
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        watcher
            .watch(&parent, RecursiveMode::NonRecursive)
            .map_err(|e| e.to_string())?;
        let mut s = session()?;
        if s.generation != ticket {
            return Ok(None);
        }
        let result = Selection {
            ticket,
            path: path.to_string_lossy().into_owned(),
        };
        s.active = Some(Active {
            ticket,
            path,
            binding: source.map(|p| p.binding),
            _watch: watcher,
        });
        Ok(Some(result))
    })
    .await
}

fn read_report(path: &Path) -> Result<Vec<u8>, NativeError> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let file = options.open(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            NativeError::from("等待本地报告")
        } else {
            NativeError::from(error)
        }
    })?;
    let parent = path.parent().ok_or("invalid report directory")?;
    if fs::canonicalize(parent)? != parent
        || same_file::Handle::from_file(file.try_clone()?)? != same_file::Handle::from_path(path)?
    {
        return Err("报告路径已变化".into());
    }
    let meta = file.metadata()?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err("报告不能是重解析点".into());
        }
    }
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return Err(format!("报告超过 {MAX_MIB} MiB 或文件无效").into());
    }
    let mut buf = Vec::with_capacity(meta.len() as usize);
    file.take(MAX_BYTES + 1).read_to_end(&mut buf)?;
    if buf.len() as u64 > MAX_BYTES {
        return Err(format!("报告超过 {MAX_MIB} MiB").into());
    }
    Ok(buf)
}
#[tauri::command]
pub async fn read_validation_report(ticket: u64) -> Result<tauri::ipc::Response, NativeError> {
    crate::native_command::blocking("read_validation_report", move || {
        let path = session()?
            .active
            .as_ref()
            .filter(|a| a.ticket == ticket)
            .ok_or("报告选择已失效")?
            .path
            .clone();
        Ok(tauri::ipc::Response::new(read_report(&path)?))
    })
    .await
}

#[tauri::command]
pub async fn finish_validation_report(ticket: u64, remember: bool) -> Result<(), NativeError> {
    crate::native_command::blocking("finish_validation_report", move || {
        let mut s = session()?;
        let Some(active) = s.active.as_ref().filter(|a| a.ticket == ticket) else {
            return Ok(());
        };
        if remember {
            if let Some(binding) = &active.binding {
                fs::create_dir_all(binding.parent().ok_or("invalid settings directory")?)?;
                fs::write(
                    binding,
                    serde_json::to_vec(&active.path).map_err(|e| e.to_string())?,
                )?;
            }
        } else {
            s.active = None;
        }
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_report_reader_rejects_oversize_before_loading() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tmp/validation-report-native");
        fs::create_dir_all(&root).unwrap();
        let root = fs::canonicalize(root).unwrap();
        let path = root.join(format!("{}-report.json", std::process::id()));
        fs::write(&path, b"{}").unwrap();
        assert_eq!(read_report(&path).unwrap(), b"{}");
        fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(MAX_BYTES + 1)
            .unwrap();
        assert!(read_report(&path).is_err());
        fs::remove_file(path).unwrap();
    }
}
