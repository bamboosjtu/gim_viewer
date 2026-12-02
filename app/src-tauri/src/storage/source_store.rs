use super::{dir, internal, open_private_source, read_meta, source_pack, write_meta};
use gim_native_core::{
    extract_from_path_cancellable, extraction_limits, MobileSourceEntry, NativeError,
    NativeErrorCode,
};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, OnceLock, Weak,
    },
};

const PACK: &str = "cache/source-v1.pack";
static OWNERS: OnceLock<Mutex<HashMap<PathBuf, Weak<Mutex<()>>>>> = OnceLock::new();
static NEXT_TASK: AtomicU64 = AtomicU64::new(1);
// Serialize only the final filesystem rename against cancellation. Decoding,
// hashing and SQLite transactions remain outside this critical section.
static PUBLICATION: Mutex<()> = Mutex::new(());

pub fn cancel_task(flag: &AtomicBool) {
    let _guard = PUBLICATION.lock().unwrap_or_else(|e| e.into_inner());
    flag.store(true, Ordering::Release);
}

pub(super) fn publish(temp: &Path, target: &Path, flag: &AtomicBool) -> Result<(), NativeError> {
    let _guard = PUBLICATION.lock().map_err(internal)?;
    check_cancelled(flag)?;
    fs::rename(temp, target).map_err(NativeError::from)
}

pub(super) fn owner(root: &Path, id: &str) -> Result<Arc<Mutex<()>>, NativeError> {
    let key = dir(root, id)?;
    let mut owners = OWNERS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(internal)?;
    if let Some(lock) = owners.get(&key).and_then(Weak::upgrade) {
        return Ok(lock);
    }
    owners.retain(|_, lock| lock.strong_count() != 0);
    let lock = Arc::new(Mutex::new(()));
    owners.insert(key, Arc::downgrade(&lock));
    Ok(lock)
}

pub(super) fn check_cancelled(flag: &AtomicBool) -> Result<(), NativeError> {
    if flag.load(Ordering::Acquire) {
        Err(NativeError::new(
            NativeErrorCode::Cancelled,
            "工程任务已取消",
        ))
    } else {
        Ok(())
    }
}

pub(super) fn pending_path(project: &Path, suffix: &str) -> PathBuf {
    let task = NEXT_TASK.fetch_add(1, Ordering::Relaxed);
    project.join("cache").join(format!(
        ".source-pending-{}-{task}-{suffix}",
        std::process::id()
    ))
}

pub(super) fn pack_path(project: &Path) -> PathBuf {
    project.join(PACK)
}

/// Rebuild requires source SHA verification. Browsing only checks the private-source stamp.
pub(super) fn verified_source(
    root: &Path,
    id: &str,
    cancelled: &AtomicBool,
) -> Result<PathBuf, NativeError> {
    let mut file = open_private_source(root, id)?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0u8; 256 * 1024];
    loop {
        check_cancelled(cancelled)?;
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
    }
    if format!("{:x}", hash.finalize()) != id {
        return Err(NativeError::new(
            NativeErrorCode::SourceChanged,
            "私有源包 SHA 校验失败，不能重建缓存",
        ));
    }
    Ok(dir(root, id)?.join("source/original.gim"))
}

pub fn ensure_project_sources(
    root: &Path,
    id: &str,
    cancelled: &AtomicBool,
) -> Result<(), NativeError> {
    let lock = owner(root, id)?;
    let _guard = lock.lock().map_err(internal)?;
    check_cancelled(cancelled)?;
    super::validate_source(root, id)?;
    let project = dir(root, id)?;
    match source_pack::Reader::open(&pack_path(&project), id) {
        Ok(_) => return Ok(()),
        Err(e) if e.code != NativeErrorCode::IndexInvalid => return Err(e),
        Err(_) => {}
    }
    let src = verified_source(root, id, cancelled)?;
    let temp = pending_path(&project, "pack");
    fs::create_dir_all(project.join("cache"))?;
    let result = (|| {
        let mut out = source_pack::Writer::create(&temp)?;
        extract_from_path_cancellable(
            &src,
            &extraction_limits().mobile,
            cancelled,
            |path, bytes| {
                check_cancelled(cancelled)?;
                out.append(&path, &bytes)
            },
        )?;
        out.finish(id)?;
        super::validate_source(root, id)?;
        publish(&temp, &pack_path(&project), cancelled)
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

pub fn project_source_page(
    root: &Path,
    id: &str,
    after: u64,
    limit: u32,
) -> Result<Vec<MobileSourceEntry>, NativeError> {
    super::validate_source(root, id)?;
    source_pack::Reader::open(&pack_path(&dir(root, id)?), id)?.page(after, limit)
}

pub fn project_source_bytes(
    root: &Path,
    id: &str,
    entry_id: u64,
    offset: u64,
    length: u32,
) -> Result<Vec<u8>, NativeError> {
    super::validate_source(root, id)?;
    source_pack::Reader::open(&pack_path(&dir(root, id)?), id)?.bytes(entry_id, offset, length)
}

pub fn project_source_batch(
    root: &Path,
    id: &str,
    ranges: &[gim_native_core::MobileEntryRange],
) -> Result<Vec<u8>, NativeError> {
    super::validate_source(root, id)?;
    source_pack::Reader::open(&pack_path(&dir(root, id)?), id)?.batch(ranges)
}

pub fn set_project_route(
    root: &Path,
    id: &str,
    project_type: &str,
    root_entry: Option<&str>,
) -> Result<(), NativeError> {
    let lock = owner(root, id)?;
    let _guard = lock.lock().map_err(internal)?;
    super::validate_source(root, id)?;
    let mut meta = read_meta(root, id)?;
    if !matches!(
        project_type,
        "transmission_line" | "substation" | "equipment" | "hybrid" | "unknown"
    ) || (meta.source_magic.as_deref() == Some("GIMPKGT") && project_type != "transmission_line")
        || root_entry.is_some_and(|p| p.len() > 4096)
    {
        return Err(NativeError::new(
            NativeErrorCode::InvalidInput,
            "工程类型或入口无效",
        ));
    }
    meta.project_type = Some(project_type.to_owned());
    meta.root_entry = root_entry.map(str::to_owned);
    write_meta(&dir(root, id)?, &meta)
}
