//! 使用随包分发的 7-Zip 命令行解码器做流式解压。
//!
//! 纯 Rust sevenz-rust 的单线程解码在本项目目标样本上约 95 s（327 MB），
//! 7-Zip 原生解码到管道约 2.5 s。为保持发布版只有一个 `GIM-Reader.exe`，
//! `7z.exe` / `7z.dll` 以字节形式嵌入主程序，首次使用时释放到临时目录再
//! 调用；LGPL 许可说明见 README 与 `License.txt`（嵌入资源）。

use gim_native_core::{NativeError, NativeErrorCode};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;

use sha2::{Digest, Sha256};

const EMBEDDED_7Z_EXE: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/third_party/7zip/7z.exe"
));
const EMBEDDED_7Z_DLL: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/third_party/7zip/7z.dll"
));

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn embedded_hashes() -> (&'static str, &'static str) {
    static HASHES: OnceLock<(String, String)> = OnceLock::new();
    let (exe, dll) =
        HASHES.get_or_init(|| (sha256_hex(EMBEDDED_7Z_EXE), sha256_hex(EMBEDDED_7Z_DLL)));
    (exe.as_str(), dll.as_str())
}

/// 文件内容必须与嵌入副本的 SHA-256 完全一致；大小相同不再视为可信。
fn file_matches(path: &Path, expected: &str) -> bool {
    if !path.is_file() {
        return false;
    }
    fs::read(path)
        .map(|bytes| sha256_hex(&bytes) == expected)
        .unwrap_or(false)
}

fn write_verified(path: &Path, bytes: &[u8], expected: &str) -> Result<(), NativeError> {
    if file_matches(path, expected) {
        return Ok(());
    }
    // 先写同目录临时文件并校验，再替换；避免中途失败留下“大小相同”的半文件。
    let temp = path.with_extension("tmp");
    fs::write(&temp, bytes).map_err(|e| format!("写入 {} 失败: {e}", temp.display()))?;
    if !file_matches(&temp, expected) {
        let _ = fs::remove_file(&temp);
        return Err(format!("{} 写入后 SHA-256 校验失败", temp.display()).into());
    }
    if path.exists() {
        fs::remove_file(path).map_err(|e| format!("替换 {} 失败: {e}", path.display()))?;
    }
    fs::rename(&temp, path).map_err(|e| format!("提交 {} 失败: {e}", path.display()))?;
    if !file_matches(path, expected) {
        return Err(format!("{} 提交后 SHA-256 校验失败", path.display()).into());
    }
    Ok(())
}

/// 定位可用的 7z.exe：同目录 sidecar 必须与嵌入副本哈希一致；否则释放嵌入副本。
pub fn locate_7z() -> Option<PathBuf> {
    static RESOLVED: OnceLock<Option<PathBuf>> = OnceLock::new();
    RESOLVED
        .get_or_init(|| {
            let (exe_hash, dll_hash) = embedded_hashes();
            if let Ok(exe) = std::env::current_exe() {
                if let Some(dir) = exe.parent() {
                    let candidate = dir.join("7z.exe");
                    // 不信任“存在且大小相同”的 sidecar；来源不明但哈希一致才可用。
                    if file_matches(&candidate, exe_hash)
                        && file_matches(&dir.join("7z.dll"), dll_hash)
                    {
                        return Some(candidate);
                    }
                }
            }
            extract_embedded().ok()
        })
        .clone()
}

fn extract_embedded() -> Result<PathBuf, NativeError> {
    let (exe_hash, dll_hash) = embedded_hashes();
    // 目录按内容哈希命名：不同版本/不同二进制不会复用同一可预测路径。
    let dir = embedded_runtime_root()
        .join("gim-viewer-7zip")
        .join(format!("{}-{}", &exe_hash[..16], &dll_hash[..16]));
    fs::create_dir_all(&dir).map_err(|e| format!("创建 7z 临时目录失败: {e}"))?;
    let exe = dir.join("7z.exe");
    let dll = dir.join("7z.dll");
    write_verified(&exe, EMBEDDED_7Z_EXE, exe_hash)?;
    write_verified(&dll, EMBEDDED_7Z_DLL, dll_hash)?;
    // 执行前最后再确认一次，覆盖释放期间被替换的窗口。
    if !file_matches(&exe, exe_hash) || !file_matches(&dll, dll_hash) {
        return Err("随包 7z.exe/7z.dll 完整性校验失败".to_string().into());
    }
    Ok(exe)
}

pub fn is_available() -> bool {
    locate_7z().is_some()
}

/// 将 `archive_path[offset..]` 流式解压，并按 `entries` 顺序切分后调用 sink。
///
/// `entries` 必须来自同一归档的只读检查（路径已校验、顺序为归档物理顺序）。
pub fn extract_stream<F>(
    archive_path: &Path,
    offset: u64,
    entries: &[gim_native_core::StreamEntry],
    temp_dir: &Path,
    mut sink: F,
) -> Result<(), NativeError>
where
    F: FnMut(String, Vec<u8>) -> Result<(), NativeError>,
{
    let seven_zip = locate_7z().ok_or_else(|| "随包 7z.exe 不可用".to_string())?;
    let temp_archive = temp_dir.join(".gim-archive-stream.7z");
    let _ = fs::remove_file(&temp_archive);
    {
        let mut source = File::open(archive_path).map_err(|e| format!("打开 GIM 失败: {e}"))?;
        source
            .seek(SeekFrom::Start(offset))
            .map_err(|e| format!("定位归档偏移失败: {e}"))?;
        let mut target =
            File::create(&temp_archive).map_err(|e| format!("创建临时归档失败: {e}"))?;
        std::io::copy(&mut source, &mut target).map_err(|e| format!("复制归档载荷失败: {e}"))?;
        target
            .flush()
            .map_err(|e| format!("刷新临时归档失败: {e}"))?;
    }

    let mut stderr_reader = None;
    let result = (|| -> Result<(), NativeError> {
        let mut command = Command::new(&seven_zip);
        command
            .arg("e")
            .arg(&temp_archive)
            .args(["-so", "-bso0", "-bsp0", "-bd", "-y"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = ReapedChild(
            command
                .spawn()
                .map_err(|e| format!("启动 7z.exe 失败: {e}"))?,
        );
        let mut stdout = child
            .0
            .stdout
            .take()
            .ok_or_else(|| "7z stdout 不可用".to_string())?;
        if let Some(stderr) = child.0.stderr.take() {
            stderr_reader = Some(std::thread::spawn(move || bounded_stderr_tail(stderr)));
        }
        let mut output = std::io::BufReader::with_capacity(1 << 20, &mut stdout);
        consume_entries(&mut output, entries, &mut sink)?;
        let status = child
            .0
            .wait()
            .map_err(|e| format!("等待 7z 退出失败: {e}"))?;
        if !status.success() {
            return Err(format!("7z 解压失败（{status}）").into());
        }
        Ok(())
    })();

    // On an early read/sink error ReapedChild has already killed and waited
    // for the decoder, so the bounded stderr reader can always be joined.
    let stderr_tail = stderr_reader
        .and_then(|reader| reader.join().ok())
        .unwrap_or_default();
    let _ = fs::remove_file(&temp_archive);
    result.map_err(|error| {
        if !stderr_tail.is_empty() {
            eprintln!("[GIM private 7z diagnostic] {stderr_tail}");
        }
        decoder_error(error, &stderr_tail)
    })
}

fn consume_entries(
    output: &mut impl Read,
    entries: &[gim_native_core::StreamEntry],
    sink: &mut impl FnMut(String, Vec<u8>) -> Result<(), NativeError>,
) -> Result<(), NativeError> {
    for entry in entries {
        let size = usize::try_from(entry.size).map_err(|_| format!("条目过大: {}", entry.path))?;
        let mut bytes = vec![0; size];
        output.read_exact(&mut bytes)?;
        if Some(crc32fast::hash(&bytes)) != entry.crc {
            return Err(NativeError::new(
                NativeErrorCode::InputCorrupt,
                format!("7z entry checksum mismatch: {}", entry.path),
            ));
        }
        sink(entry.path.clone(), bytes)?;
    }
    if output.read(&mut [0u8; 1])? != 0 {
        return Err(NativeError::new(
            NativeErrorCode::InputCorrupt,
            "Unexpected trailing 7z output",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod stream_tests {
    use super::*;
    #[test]
    fn verify_entry_before_publishing_and_require_eof() {
        let entries = [gim_native_core::StreamEntry {
            path: "a".into(),
            size: 2,
            crc: Some(crc32fast::hash(b"ab")),
        }];
        let mut calls = 0;
        let mut sink = |_, _| {
            calls += 1;
            Ok(())
        };
        assert!(consume_entries(&mut &b"cd"[..], &entries, &mut sink).is_err());
        assert!(consume_entries(&mut &b"ab!"[..], &entries, &mut sink).is_err());
        consume_entries(&mut &b"ab"[..], &entries, &mut sink).unwrap();
        assert_eq!(calls, 2);
    }
}
fn decoder_error(error: NativeError, stderr: &str) -> NativeError {
    if !matches!(
        error.code,
        NativeErrorCode::OperationFailed | NativeErrorCode::Io
    ) {
        return error;
    }
    match corrupt_stderr_code(stderr) {
        Some(code) => {
            NativeError::new(NativeErrorCode::InputCorrupt, format!("7z {code}; {error}"))
        }
        None => error,
    }
}

fn bounded_stderr_tail(mut stderr: impl Read) -> String {
    const LIMIT: usize = 8192;
    let mut tail = Vec::new();
    let mut chunk = [0u8; 2048];
    loop {
        match stderr.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(read) => {
                tail.extend_from_slice(&chunk[..read]);
                if tail.len() > LIMIT {
                    let excess = tail.len() - LIMIT;
                    tail.drain(..excess);
                }
            }
        }
    }
    String::from_utf8_lossy(&tail).into_owned()
}

fn corrupt_stderr_code(stderr: &str) -> Option<&'static str> {
    let lower = stderr.to_ascii_lowercase();
    if lower.contains("crc failed") || lower.contains("crc error") {
        Some("CRC_ERROR")
    } else if lower.contains("data error") {
        Some("DATA_ERROR")
    } else if lower.contains("headers error") {
        Some("HEADER_ERROR")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decoder_stderr_distinguishes_corrupt_input_from_other_failures() {
        assert_eq!(
            corrupt_stderr_code("ERROR: Data Error : source"),
            Some("DATA_ERROR")
        );
        assert_eq!(corrupt_stderr_code("CRC Failed"), Some("CRC_ERROR"));
        assert_eq!(corrupt_stderr_code("cannot create output"), None);
        assert_eq!(
            decoder_error(
                NativeError::new(NativeErrorCode::Cancelled, "stop"),
                "CRC failed"
            )
            .code,
            NativeErrorCode::Cancelled
        );
        assert_eq!(
            decoder_error(
                NativeError::new(NativeErrorCode::ResourceLimit, "limit"),
                "CRC failed"
            )
            .code,
            NativeErrorCode::ResourceLimit
        );
        assert_eq!(
            decoder_error(NativeError::from("decoder failed"), "CRC failed").code,
            NativeErrorCode::InputCorrupt
        );
    }

    #[test]
    fn embedded_hashes_are_sha256_hex() {
        let (exe, dll) = embedded_hashes();
        assert_eq!(exe.len(), 64);
        assert_eq!(dll.len(), 64);
        assert!(exe.chars().all(|c| c.is_ascii_hexdigit()));
        assert!(dll.chars().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(exe, sha256_hex(EMBEDDED_7Z_EXE));
    }

    #[test]
    fn tampered_sidecar_is_not_trusted_even_with_same_size() {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("gim-7z-integrity-{}-{nonce}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("7z.dll");
        fs::write(&path, vec![0u8; EMBEDDED_7Z_DLL.len()]).unwrap();
        let (_, dll_hash) = embedded_hashes();
        let actual = sha256_hex(&fs::read(&path).unwrap());
        assert_ne!(
            actual, dll_hash,
            "tampered file unexpectedly matches embedded hash"
        );
        assert!(
            !file_matches(&path, dll_hash),
            "hash comparison accepted tampered file"
        );
        let _ = fs::remove_dir_all(dir);
    }
}

/// Owns a running child until it has been reaped, including sink/read errors.
struct ReapedChild(std::process::Child);
impl Drop for ReapedChild {
    fn drop(&mut self) {
        drop(self.0.stdout.take());
        if !matches!(self.0.try_wait(), Ok(Some(_))) {
            let _ = self.0.kill();
        }
        let _ = self.0.wait();
    }
}

#[cfg(all(test, windows))]
mod process_guard_tests {
    use super::*;
    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut std::ffi::c_void;
        fn WaitForSingleObject(handle: *mut std::ffi::c_void, milliseconds: u32) -> u32;
        fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
    }
    #[test]
    fn early_sink_error_reaps_running_child() {
        use std::os::windows::process::CommandExt;
        let child = Command::new("powershell.exe")
            .args(["-NoProfile", "-Command", "Start-Sleep -Seconds 60"])
            .creation_flags(0x08000000)
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let handle = unsafe { OpenProcess(0x00100000, 0, child.id()) };
        assert!(!handle.is_null());
        let fail = || -> Result<(), NativeError> {
            let _owned = ReapedChild(child);
            Err("sink failure".into())
        };
        assert!(fail().is_err());
        assert_eq!(
            unsafe { WaitForSingleObject(handle, 0) },
            0,
            "child must be terminated and reaped before returning"
        );
        unsafe {
            CloseHandle(handle);
        }
    }
}

fn embedded_runtime_root() -> PathBuf {
    #[cfg(test)]
    {
        crate::workspace_test_temp()
    }
    #[cfg(not(test))]
    {
        if let Some(root) = option_env!("GIM_ACCEPTANCE_DATA_ROOT") {
            PathBuf::from(root).join("temporary")
        } else {
            std::env::temp_dir()
        }
    }
}
