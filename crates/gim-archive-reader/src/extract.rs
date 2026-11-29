use crate::protocol::Request;
use cap_std::fs::{Dir, OpenOptions};
use gim_native_core::{
    extract_from_path_with_quota, ExtractionQuota, NativeError, NativeErrorCode,
};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{Read, Seek, Write};
use std::path::PathBuf;

fn create(dir: &Dir, name: &str) -> Result<cap_std::fs::File, NativeError> {
    Ok(dir.open_with(name, OpenOptions::new().write(true).create_new(true))?)
}

fn copy_input(
    request: &Request,
    dir: &Dir,
    limit: u64,
) -> Result<(String, cap_std::fs::File), NativeError> {
    let mut source = std::fs::File::open(&request.input)?;
    let mut options = OpenOptions::new();
    options.read(true).write(true).create_new(true);
    #[cfg(windows)]
    {
        use cap_std::fs::OpenOptionsExt;
        options.share_mode(1);
    }
    let mut out = dir.open_with("source.bin", &options)?;
    let mut hasher = Sha256::new();
    let mut bytes = [0; 65536];
    let mut size = 0;
    loop {
        let count = source.read(&mut bytes)?;
        if count == 0 {
            break;
        }
        size += count as u64;
        if size > limit {
            return Err(NativeError::new(
                NativeErrorCode::ResourceLimit,
                "archive exceeds input quota",
            ));
        }
        out.write_all(&bytes[..count])?;
        hasher.update(&bytes[..count]);
    }
    out.flush()?;
    out.rewind()?;
    Ok((format!("{:x}", hasher.finalize()), out))
}

#[cfg(unix)]
fn input_path(file: &cap_std::fs::File) -> PathBuf {
    use std::os::fd::AsRawFd;
    PathBuf::from(format!("/dev/fd/{}", file.as_raw_fd()))
}
#[cfg(windows)]
fn input_path(_: &cap_std::fs::File) -> PathBuf {
    PathBuf::from("source.bin")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    entry_id: usize,
    path: String,
    storage_path: String,
    size: usize,
}

pub fn extract(request: &Request) -> Result<Value, NativeError> {
    let meta = std::fs::symlink_metadata(&request.directory)?;
    if !meta.is_dir() {
        return Err("Invalid private directory".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err("Reparse directory".into());
        }
    }
    std::env::set_current_dir(&request.directory)?;
    let dir = Dir::open_ambient_dir(".", cap_std::ambient_authority())?;
    writeln!(create(&dir, "reader.pid")?, "{}", std::process::id())?;
    let quota = ExtractionQuota::default();
    let (sha, pinned) = copy_input(request, &dir, quota.max_archive_bytes)?;
    let mut entries = Vec::new();
    let mut total = 0_u64;
    let info = extract_from_path_with_quota(&input_path(&pinned), &quota, |path, data| {
        let entry_id = entries.len();
        let storage_path = format!("entry-{entry_id}");
        let mut file = create(&dir, &storage_path)?;
        file.write_all(&data)?;
        file.flush()?;
        total += data.len() as u64;
        entries.push(Entry {
            entry_id,
            path,
            storage_path,
            size: data.len(),
        });
        Ok(())
    })?;
    drop(pinned);
    dir.remove_file("source.bin")?;
    let manifest = json!({
        "schemaVersion":1,"protocolVersion":1,"readerVersion":env!("CARGO_PKG_VERSION"),
        "runId":request.id,"input":{"sha256":sha,"magic":info.magic},
        "entries": entries, "totalBytes":total,"entryCount":entries.len()
    });
    let bytes = serde_json::to_vec(&manifest).map_err(|e| e.to_string())?;
    let mut out = create(&dir, "manifest.tmp")?;
    out.write_all(&bytes)?;
    out.sync_all()?;
    drop(out);
    dir.rename("manifest.tmp", &dir, "manifest.json")?;
    Ok(
        json!({"sha256":format!("{:x}",Sha256::digest(&bytes)),"entryCount":entries.len(),"totalBytes":total}),
    )
}
