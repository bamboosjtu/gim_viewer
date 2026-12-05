//! Shared binary cache request/response envelopes and transfer quotas.

use gim_native_core::NativeError;
pub use gim_native_core::{BatchCacheFileResult, BinaryCacheWriteMeta};
use std::time::Instant;

// ===== 缓存文件落盘 =====

/// 二进制缓存写入 IPC 的 envelope：前 9 字节为 `GIMB` + 版本 +
/// little-endian metadata 长度，随后是 JSON metadata 与原始文件字节。
/// 使用 `tauri::ipc::Request` 接收 Raw body，避免把大型文件编码成 JSON 数字数组。
const BINARY_CACHE_REQUEST_MAGIC: &[u8; 4] = b"GIMB";

const BINARY_CACHE_REQUEST_VERSION: u8 = 1;

const BINARY_CACHE_REQUEST_HEADER: usize = 9;

const MAX_BINARY_CACHE_METADATA_BYTES: usize = 16 * 1024;

pub(super) enum CacheWritePacket {
    Raw(Vec<u8>),
    Base64(String),
}

/// Take ownership before handoff. Decoding belongs to the blocking task.
pub(super) fn own_cache_write_request(
    request: tauri::ipc::Request<'_>,
) -> Result<CacheWritePacket, NativeError> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => Ok(CacheWritePacket::Raw(bytes.clone())),
        tauri::ipc::InvokeBody::Json(serde_json::Value::String(text)) => {
            Ok(CacheWritePacket::Base64(text.clone()))
        }
        _ => Err("缓存写入的 IPC 格式无效".to_string().into()),
    }
}

impl CacheWritePacket {
    pub(super) fn into_bytes(self, max_payload: Option<u64>) -> Result<Vec<u8>, NativeError> {
        use base64::{engine::general_purpose::STANDARD, Engine};
        match self {
            Self::Raw(bytes) => Ok(bytes),
            Self::Base64(text) => {
                if let Some(limit) = max_payload {
                    let max_wire = limit
                        + (BINARY_CACHE_REQUEST_HEADER + MAX_BINARY_CACHE_METADATA_BYTES) as u64;
                    if text.len() as u64 > max_wire.div_ceil(3) * 4 {
                        return Err("缓存写入超过单条配额".into());
                    }
                }
                STANDARD
                    .decode(text)
                    .map_err(|_| "缓存写入 Base64 无效".into())
            }
        }
    }
}

pub(super) fn decode_cache_write_packet(
    body: &[u8],
) -> Result<(BinaryCacheWriteMeta, &[u8]), NativeError> {
    if body.len() < BINARY_CACHE_REQUEST_HEADER
        || &body[..4] != BINARY_CACHE_REQUEST_MAGIC
        || body[4] != BINARY_CACHE_REQUEST_VERSION
    {
        return Err("缓存写入二进制 envelope 无效".to_string().into());
    }
    let metadata_len = u32::from_le_bytes([body[5], body[6], body[7], body[8]]) as usize;
    if metadata_len > MAX_BINARY_CACHE_METADATA_BYTES {
        return Err("缓存写入 metadata 过大".to_string().into());
    }
    let metadata_start = BINARY_CACHE_REQUEST_HEADER;
    let metadata_end = metadata_start
        .checked_add(metadata_len)
        .ok_or_else(|| "缓存写入 metadata 长度溢出".to_string())?;
    if metadata_end > body.len() {
        return Err("缓存写入 metadata 越界".to_string().into());
    }
    let meta: BinaryCacheWriteMeta = serde_json::from_slice(&body[metadata_start..metadata_end])
        .map_err(|e| format!("解析缓存写入 metadata 失败: {}", e))?;
    if meta.entry_path.trim().is_empty() {
        return Err("缓存写入 entry_path 不能为空".to_string().into());
    }
    Ok((meta, &body[metadata_end..]))
}

/// 批量读取缓存文件的返回项

/// 将批量读取结果编码为 GIMR v1 envelope。线路 semantic pack 与普通批量
/// 文件读取共享此编码器，确保 WebView 端只需维护一套 transferable 解析器。
pub(super) fn encode_batch_cache_response(
    results: Vec<BatchCacheFileResult>,
    total_bytes: u64,
    hit_count: u32,
    read_ms: f64,
    resolve_ms: f64,
    total_started: Instant,
) -> Result<Vec<u8>, NativeError> {
    const HEADER_SIZE: usize = 57;
    let encode_started = Instant::now();
    let mut out = Vec::new();
    out.reserve(HEADER_SIZE);
    out.extend_from_slice(b"GIMR");
    out.push(1);
    let count = u32::try_from(results.len()).map_err(|_| "批量读取结果条目数溢出".to_string())?;
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&read_ms.to_le_bytes());
    out.extend_from_slice(&resolve_ms.to_le_bytes());
    // encode_ms/total_ms 在所有 item 写入后回填。
    out.extend_from_slice(&0.0_f64.to_le_bytes());
    out.extend_from_slice(&0.0_f64.to_le_bytes());
    out.extend_from_slice(&total_bytes.to_le_bytes());
    out.extend_from_slice(&hit_count.to_le_bytes());
    out.extend_from_slice(&count.saturating_sub(hit_count).to_le_bytes());
    for item in results {
        let path = item.entry_path.as_bytes();
        let path_len = u32::try_from(path.len()).map_err(|_| "批量读取路径过长".to_string())?;
        out.extend_from_slice(&path_len.to_le_bytes());
        out.extend_from_slice(path);
        match item.bytes {
            Some(bytes) => {
                out.push(1);
                out.extend_from_slice(&(bytes.len() as u64).to_le_bytes());
                out.extend_from_slice(&bytes);
            }
            None => {
                out.push(0);
                out.extend_from_slice(&0u64.to_le_bytes());
            }
        }
    }
    let encode_ms = encode_started.elapsed().as_secs_f64() * 1000.0;
    out[25..33].copy_from_slice(&encode_ms.to_le_bytes());
    let total_ms = total_started.elapsed().as_secs_f64() * 1000.0;
    out[33..41].copy_from_slice(&total_ms.to_le_bytes());
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};

    #[test]
    fn cache_transports_decode_the_same_metadata_and_binary_payload() {
        let metadata =
            br#"{"project_id":7,"entry_path":"cache/model","source_gim_sha256":"bound-source"}"#;
        let payload = [0, 127, 128, 255];
        let bytes = [
            b"GIMB\x01".as_slice(),
            &(metadata.len() as u32).to_le_bytes(),
            metadata,
            &payload,
        ]
        .concat();
        for packet in [
            CacheWritePacket::Raw(bytes.clone()),
            CacheWritePacket::Base64(STANDARD.encode(&bytes)),
        ] {
            let owned = packet.into_bytes(Some(4)).unwrap();
            let (meta, data) = decode_cache_write_packet(&owned).unwrap();
            assert_eq!(meta.project_id, 7);
            assert_eq!(meta.entry_path, "cache/model");
            assert_eq!(meta.source_gim_sha256.as_deref(), Some("bound-source"));
            assert_eq!(data, payload);
        }
    }

    #[test]
    fn fallback_rejects_invalid_encoding_oversize_and_malformed_envelopes() {
        assert!(CacheWritePacket::Base64("????".into())
            .into_bytes(None)
            .is_err());
        assert!(CacheWritePacket::Base64("A".repeat(32768))
            .into_bytes(Some(1))
            .is_err());
        for bytes in [
            b"wrong".as_slice(),
            b"GIMB\x02\0\0\0\0",
            b"GIMB\x01\xff\xff\xff\xff",
            b"GIMB\x01\x08\0\0\0{}",
        ] {
            let decoded = CacheWritePacket::Base64(STANDARD.encode(bytes))
                .into_bytes(None)
                .unwrap();
            assert!(decode_cache_write_packet(&decoded).is_err());
        }
    }
}
