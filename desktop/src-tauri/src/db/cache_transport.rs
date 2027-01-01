//! Raw binary IPC envelopes and authorized cached-source reads.

use super::cache_paths::{
    atomic_write, cache_file_path, cache_project_root_for_batch, prepare_cache_write,
    BatchCachePathResolver, PreparedCacheWrite,
};
use super::cache_protocol::{
    decode_cache_write_packet, encode_batch_cache_response, own_cache_write_request,
    BatchCacheFileResult,
};
use super::projects::{ensure_project_exists, ensure_project_source_sha};
use super::semantic_pack::{
    read_line_semantic_pack_entry, read_substation_pack_bytes, read_substation_pack_entry,
    substation_pack_index, substation_pack_len,
};
use super::DbState;
use gim_native_core::NativeError;
use std::fs as stdfs;
use std::time::Instant;
use tauri::Manager;

/// Tauri command：以 Raw IPC 写入缓存文件，避免 Vec<u8> JSON 数字数组膨胀。
#[tauri::command]
pub async fn write_cache_file_binary(
    app_handle: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<String, NativeError> {
    let packet = own_cache_write_request(request)?;
    crate::native_command::blocking("write_cache_file_binary", move || {
        let packet = packet.into_bytes(None)?;
        let (meta, bytes) = decode_cache_write_packet(&packet)?;
        let conn = app_handle.state::<DbState>();
        let guard = conn
            .0
            .lock()
            .map_err(|e| format!("获取数据库锁失败: {}", e))?;
        ensure_project_exists(&guard, meta.project_id)?;
        ensure_project_source_sha(&guard, meta.project_id, meta.source_gim_sha256.as_deref())?;
        drop(guard);
        let path = cache_file_path(&app_handle, meta.project_id, &meta.entry_path)?;
        if let Some(source_sha256) = meta.source_gim_sha256.as_deref() {
            let prepared = prepare_cache_write(&path, bytes, "", true)?;
            commit_source_cache_write(&conn, meta.project_id, source_sha256, prepared)?;
        } else {
            atomic_write(&path, bytes, "")?;
        }
        Ok(path.to_string_lossy().to_string())
    })
    .await
}

fn commit_source_cache_write(
    state: &DbState,
    project_id: i64,
    source_sha256: &str,
    prepared: PreparedCacheWrite<'_>,
) -> Result<(), NativeError> {
    // Hold the identity lock across rename only. Disk writes and sync happen
    // before this lock so unrelated projects can continue to use the database.
    let guard = state
        .0
        .lock()
        .map_err(|e| format!("获取数据库锁失败: {}", e))?;
    ensure_project_source_sha(&guard, project_id, Some(source_sha256))?;
    prepared.commit("")
}

/// Tauri command：读取缓存的 IFC 文件（路径由 project_id + entry_path 计算，不接受任意路径）
#[tauri::command]
pub async fn read_cached_ifc(
    app_handle: tauri::AppHandle,
    project_id: i64,
    entry_path: String,
) -> Result<tauri::ipc::Response, NativeError> {
    crate::native_command::blocking("read_cached_ifc", move || {
        {
            let conn = app_handle.state::<DbState>();
            let guard = conn
                .0
                .lock()
                .map_err(|e| format!("获取数据库锁失败: {}", e))?;
            ensure_project_exists(&guard, project_id)?;
        }
        let path = cache_file_path(&app_handle, project_id, &entry_path)?;
        let bytes = stdfs::read(&path).map_err(|e| format!("读取缓存文件失败: {}", e))?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
}

/// Split only large in-memory responses. Use one authorized read and preserve
/// the SQLite snapshot. A separate channel per invoke keeps sessions isolated.
pub(super) fn page_reply(
    bytes: Vec<u8>,
    pages: Option<tauri::ipc::Channel<tauri::ipc::Response>>,
) -> Result<tauri::ipc::Response, NativeError> {
    const PAGE: usize = 1024 * 1024;
    let Some(channel) = pages.filter(|_| (4 * PAGE..=512 * PAGE).contains(&bytes.len())) else {
        return Ok(tauri::ipc::Response::new(bytes));
    };
    let total = (bytes.len() as u32).to_le_bytes();
    for (i, chunk) in bytes.chunks(PAGE).enumerate() {
        let mut packet = Vec::with_capacity(chunk.len() + 8);
        packet.extend_from_slice(&total);
        packet.extend_from_slice(&((i * PAGE) as u32).to_le_bytes());
        packet.extend_from_slice(chunk);
        channel
            .send(tauri::ipc::Response::new(packet))
            .map_err(|error| error.to_string())?;
    }
    let mut receipt = b"GWS1".to_vec();
    receipt.extend_from_slice(&total);
    Ok(tauri::ipc::Response::new(receipt))
}

/// Tauri command：读取 extracted/{project_id} 下的任意 GIM 条目。
///
/// 与 read_cached_ifc 相同，目标路径只由 project_id + entry_path 计算，
/// 不接受前端传入的绝对路径，供原生解压后的磁盘懒读 File 适配器使用。
#[tauri::command]
pub async fn read_cached_entry(
    app_handle: tauri::AppHandle,
    project_id: i64,
    webview: tauri::Webview,
    pages: Option<tauri::ipc::JavaScriptChannelId>,
    entry_path: String,
) -> Result<tauri::ipc::Response, NativeError> {
    crate::native_command::blocking("read_cached_entry", move || {
        let pages = pages.map(|id| id.channel_on(webview));
        {
            let conn = app_handle.state::<DbState>();
            let guard = conn
                .0
                .lock()
                .map_err(|e| format!("获取数据库锁失败: {}", e))?;
            ensure_project_exists(&guard, project_id)?;
        }
        let path = cache_file_path(&app_handle, project_id, &entry_path)?;
        let bytes = match stdfs::read(&path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                // 线路原生解压会把 parser 文本放入连续 semantic pack，避免数万
                // 个小文件 open。source/几何查看仍沿用原来的单条 API；只有
                // pack-backed 条目才在这里按 offset 懒读，普通缓存行为不变。
                let root = cache_project_root_for_batch(&app_handle, project_id)?;
                if let Some(bytes) = read_line_semantic_pack_entry(&root, &entry_path)
                    .ok()
                    .flatten()
                {
                    bytes
                } else if let Some(bytes) = read_substation_pack_entry(&root, &entry_path) {
                    // 变电原生解压把 CBM/DEV/FAM/PHM/MOD/STL 放进同一个 pack，
                    // 只有 IFC 保留独立文件；这里按 offset 懒读同样的条目。
                    bytes
                } else {
                    return Err(format!("读取缓存条目失败: {}", error).into());
                }
            }
            Err(error) => return Err(format!("读取缓存条目失败: {}", error).into()),
        };
        page_reply(bytes, pages)
    })
    .await
}

/// Tauri command：批量读取缓存文件（一次 IPC 替代 N 次 read_cached_ifc）。
///
/// 用于缓存命中时批量加载 DEV/PHM/MOD/STL 文件，避免数千次 IPC 往返。
/// 单个文件读取失败不影响其他文件（对应 item.bytes = null）。
#[tauri::command]
pub async fn batch_read_cached_files(
    app_handle: tauri::AppHandle,
    project_id: i64,
    entry_paths: Vec<String>,
) -> Result<tauri::ipc::Response, NativeError> {
    let total_started = Instant::now();
    crate::native_command::blocking("batch_read_cached_files", move || {
        {
            let conn = app_handle.state::<DbState>();
            let guard = conn
                .0
                .lock()
                .map_err(|e| format!("获取数据库锁失败: {}", e))?;
            ensure_project_exists(&guard, project_id)?;
        }
        if entry_paths.len() > gim_native_core::extraction_limits().max_entries {
            return Err("批量读取缓存文件数量超过安全上限".to_string().into());
        }
        // 同一批次共享 project 根目录；逐条只做相对路径和 reparse-point
        // 检查，避免重复 app_data_dir/canonicalize 带来的秒级开销。
        let batch_root = cache_project_root_for_batch(&app_handle, project_id)?;
        let mut path_resolver = BatchCachePathResolver::new(&batch_root)?;
        // 变电原生解压把非 IFC 条目写入连续 pack；命中该 pack 时整批只 open 一次，
        // 避免对两万多个语义文本条目逐个 open（冷启动的主要写/读成本）。
        let substation_index = substation_pack_index(&batch_root).ok();
        let substation_pack_len = substation_pack_len(&batch_root);
        let mut substation_pack_file: Option<stdfs::File> = None;
        let read_substation = |entry_path: &str,
                               pack_file: &mut Option<stdfs::File>|
         -> Option<Vec<u8>> {
            match (substation_index.as_deref(), substation_pack_len) {
                (Some(index), Some(pack_len)) => {
                    read_substation_pack_bytes(&batch_root, index, pack_len, pack_file, entry_path)
                }
                _ => None,
            }
        };
        let mut results = Vec::with_capacity(entry_paths.len());
        let mut total_bytes: u64 = 0;
        let mut resolve_ms = 0.0_f64;
        let mut read_ms = 0.0_f64;
        let mut hit_count: u32 = 0;
        for entry_path in &entry_paths {
            // pack 成员直接按索引区间读取，跳过逐条路径拼接与 reparse 检查；
            // 非 pack 条目（IFC 或旧缓存）仍走原有的受限路径解析。
            if let Some(bytes) = read_substation(entry_path, &mut substation_pack_file) {
                hit_count = hit_count.saturating_add(1);
                total_bytes = total_bytes
                    .checked_add(bytes.len() as u64)
                    .ok_or_else(|| "批量读取缓存文件总量溢出".to_string())?;
                if total_bytes > gim_native_core::extraction_limits().max_total_uncompressed_bytes {
                    return Err("批量读取缓存文件总量超过安全上限".to_string().into());
                }
                results.push(BatchCacheFileResult {
                    entry_path: entry_path.clone(),
                    bytes: Some(bytes),
                });
                continue;
            }
            let resolve_started = Instant::now();
            let path = match path_resolver.resolve(entry_path) {
                Ok(p) => p,
                Err(_) => {
                    resolve_ms += resolve_started.elapsed().as_secs_f64() * 1000.0;
                    results.push(BatchCacheFileResult {
                        entry_path: entry_path.clone(),
                        bytes: None,
                    });
                    continue;
                }
            };
            resolve_ms += resolve_started.elapsed().as_secs_f64() * 1000.0;
            let read_started = Instant::now();
            let bytes = stdfs::read(&path)
                .ok()
                .or_else(|| read_substation(entry_path, &mut substation_pack_file));
            read_ms += read_started.elapsed().as_secs_f64() * 1000.0;
            if let Some(ref data) = bytes {
                hit_count = hit_count.saturating_add(1);
                total_bytes = total_bytes
                    .checked_add(data.len() as u64)
                    .ok_or_else(|| "批量读取缓存文件总量溢出".to_string())?;
                if total_bytes > gim_native_core::extraction_limits().max_total_uncompressed_bytes {
                    return Err("批量读取缓存文件总量超过安全上限".to_string().into());
                }
            }
            results.push(BatchCacheFileResult {
                entry_path: entry_path.clone(),
                bytes,
            });
        }
        // GIMR v2：在原有 item 列表前附加 Rust 内部阶段计时。旧 WebView
        // 仍可解析 v1；新 WebView 只把这些字段写入 perfTimings，不改变业务 Map API。
        let out = encode_batch_cache_response(
            results,
            total_bytes,
            hit_count,
            read_ms,
            resolve_ms,
            total_started,
        )?;
        Ok(tauri::ipc::Response::new(out))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use gim_native_core::NativeErrorCode;
    use rusqlite::Connection;
    use std::sync::Mutex;

    #[test]
    fn source_replacement_rejects_prepared_cache_and_removes_its_temporary_file() {
        let root = crate::workspace_test_temp().join(format!(
            "gim-cache-publish-{}-{}",
            std::process::id(),
            crate::db::now_ms()
        ));
        stdfs::create_dir_all(&root).unwrap();
        let path = root.join("engineering.bin");
        stdfs::write(&path, b"previous").unwrap();
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE gim_project(id INTEGER PRIMARY KEY, sha256 TEXT);
             INSERT INTO gim_project VALUES (1, 'old');",
        )
        .unwrap();
        let state = DbState(Mutex::new(conn));

        let stale = prepare_cache_write(&path, b"stale", "", true).unwrap();
        assert_eq!(stdfs::read_dir(&root).unwrap().count(), 2);
        state
            .0
            .lock()
            .unwrap()
            .execute("UPDATE gim_project SET sha256='new' WHERE id=1", [])
            .unwrap();
        let error = commit_source_cache_write(&state, 1, "old", stale).unwrap_err();
        assert_eq!(error.code, NativeErrorCode::SourceChanged);
        assert_eq!(stdfs::read(&path).unwrap(), b"previous");
        assert_eq!(stdfs::read_dir(&root).unwrap().count(), 1);

        let current = prepare_cache_write(&path, b"replacement", "", true).unwrap();
        commit_source_cache_write(&state, 1, "new", current).unwrap();
        assert_eq!(stdfs::read(&path).unwrap(), b"replacement");
        assert_eq!(stdfs::read_dir(&root).unwrap().count(), 1);
        stdfs::remove_file(path).unwrap();
        stdfs::remove_dir(root).unwrap();
    }

    #[test]
    fn unsuccessful_cache_replacement_removes_the_staging_file() {
        let root = crate::workspace_test_temp().join(format!(
            "gim-failed-cache-publish-{}-{}",
            std::process::id(),
            crate::db::now_ms()
        ));
        let destination = root.join("existing-directory");
        stdfs::create_dir_all(&destination).unwrap();
        let prepared = prepare_cache_write(&destination, b"failed", "", true).unwrap();
        assert_eq!(stdfs::read_dir(&root).unwrap().count(), 2);
        assert!(prepared.commit("").is_err());
        assert!(destination.is_dir());
        assert_eq!(stdfs::read_dir(&root).unwrap().count(), 1);
        stdfs::remove_dir(destination).unwrap();
        stdfs::remove_dir(root).unwrap();
    }
}
