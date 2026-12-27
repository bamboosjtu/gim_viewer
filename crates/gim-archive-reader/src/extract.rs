use crate::protocol::Request;
use cap_std::fs::{Dir, OpenOptions};
use gim_native_core::{
    extract_from_path_with_quota, ExtractionQuota, NativeError, NativeErrorCode,
};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{BufWriter, Read, Seek, Write};
use std::path::PathBuf;

/// Track the first failing operation without putting local paths in the protocol.
#[derive(Default)]
pub struct Progress {
    operation: &'static str,
    category: &'static str,
    os: Option<i32>,
    completed: usize,
}
impl Progress {
    fn at(&mut self, operation: &'static str, category: &'static str) {
        self.operation = operation;
        self.category = category;
    }
    fn io<T>(
        &mut self,
        operation: &'static str,
        category: &'static str,
        result: std::io::Result<T>,
    ) -> Result<T, NativeError> {
        self.at(operation, category);
        result.map_err(|err| {
            self.os = err.raw_os_error();
            err.into()
        })
    }
    pub fn failure(&self, error: NativeError) -> Value {
        json!({"stage":"extract","operation":self.operation,"pathKind":self.category,
        "entriesWritten":self.completed,"osCode":self.os,"code":error.code,
        "message":format!("Archive reader failed at {}",self.operation)})
    }
}

fn create(dir: &Dir, name: &str) -> std::io::Result<cap_std::fs::File> {
    dir.open_with(name, OpenOptions::new().write(true).create_new(true))
}

fn copy_input(
    request: &Request,
    dir: &Dir,
    limit: u64,
    p: &mut Progress,
) -> Result<(String, cap_std::fs::File), NativeError> {
    let mut source = p.io("open-input", "input", std::fs::File::open(&request.input))?;
    let mut options = OpenOptions::new();
    options.read(true).write(true).create_new(true);
    #[cfg(windows)]
    {
        use cap_std::fs::OpenOptionsExt;
        options.share_mode(1);
    }
    let mut out = p.io("create-copy", "copy", dir.open_with("source.bin", &options))?;
    let mut hasher = Sha256::new();
    let mut bytes = [0; 65536];
    let mut size = 0;
    loop {
        let count = p.io("read-input", "input", source.read(&mut bytes))?;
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
        p.io("write-copy", "copy", out.write_all(&bytes[..count]))?;
        hasher.update(&bytes[..count]);
    }
    p.io("flush-copy", "copy", out.flush())?;
    p.io("rewind-copy", "copy", out.rewind())?;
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
    #[serde(skip_serializing_if = "Option::is_none")]
    offset: Option<usize>,
    size: usize,
}

// A bounded private page avoids creating tens of thousands of sibling files
// and repeating all Windows path checks for every small attribute document.
const PAGE_BYTES: usize = 4 * 1024 * 1024;
#[derive(Default)]
struct Members {
    entries: Vec<Entry>,
    total: u64,
    page: Option<(String, BufWriter<cap_std::fs::File>, usize)>,
}
impl Members {
    fn finish_page(&mut self, p: &mut Progress) -> Result<(), NativeError> {
        if let Some((_, mut writer, _)) = self.page.take() {
            p.io("flush-member", "member", writer.flush())?;
        }
        Ok(())
    }
    fn push(
        &mut self,
        dir: &Dir,
        p: &mut Progress,
        path: String,
        data: &[u8],
    ) -> Result<(), NativeError> {
        let entry_id = self.entries.len();
        if self
            .page
            .as_ref()
            .is_some_and(|(_, _, used)| data.len() > PAGE_BYTES - *used)
        {
            self.finish_page(p)?;
        }
        let (storage_path, offset) = if data.len() > 64 * 1024 {
            self.finish_page(p)?;
            let name = format!("entry-{entry_id}");
            let mut out = p.io("create-member", "member", create(dir, &name))?;
            p.io("write-member", "member", out.write_all(data))?;
            p.io("flush-member", "member", out.flush())?;
            (name, None)
        } else {
            if self.page.is_none() {
                let name = format!("page-{entry_id}");
                let out = p.io("create-member", "member", create(dir, &name))?;
                self.page = Some((name, BufWriter::with_capacity(65536, out), 0));
            }
            let (name, out, used) = self.page.as_mut().unwrap();
            let start = *used;
            p.io("write-member", "member", out.write_all(data))?;
            *used += data.len();
            (name.clone(), Some(start))
        };
        self.total += data.len() as u64;
        self.entries.push(Entry {
            entry_id,
            path,
            storage_path,
            offset,
            size: data.len(),
        });
        p.completed = self.entries.len();
        p.at("decode-archive", "copy");
        Ok(())
    }
}

fn prepare(request: &Request, p: &mut Progress) -> Result<Dir, NativeError> {
    let meta = p.io(
        "work-metadata",
        "work",
        std::fs::symlink_metadata(&request.directory),
    )?;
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
    p.io(
        "change-directory",
        "work",
        std::env::set_current_dir(&request.directory),
    )?;
    let dir = p.io(
        "open-directory",
        "work",
        Dir::open_ambient_dir(".", cap_std::ambient_authority()),
    )?;
    let mut pid = p.io("create-pid", "pid", create(&dir, "reader.pid"))?;
    p.io("write-pid", "pid", writeln!(pid, "{}", std::process::id()))?;
    Ok(dir)
}

pub fn extract(request: &Request, p: &mut Progress) -> Result<Value, NativeError> {
    let dir = prepare(request, p)?;
    let quota = ExtractionQuota::default();
    let (sha, pinned) = copy_input(request, &dir, quota.max_archive_bytes, p)?;
    let mut members = Members::default();
    p.at("decode-archive", "copy");
    let info = extract_from_path_with_quota(&input_path(&pinned), &quota, |path, data| {
        members.push(&dir, p, path, &data)
    })?;
    members.finish_page(p)?;
    drop(pinned);
    p.io("remove-copy", "copy", dir.remove_file("source.bin"))?;
    let entries = members.entries;
    let total = members.total;
    p.at("encode-manifest", "manifest");
    let manifest = json!({
        "schemaVersion":1,"protocolVersion":1,"readerVersion":env!("CARGO_PKG_VERSION"),
        "runId":request.id,"input":{"sha256":sha,"magic":info.magic},
        "entries": entries, "totalBytes":total,"entryCount":entries.len()
    });
    let bytes = serde_json::to_vec(&manifest).map_err(|e| e.to_string())?;
    let mut out = p.io("create-manifest", "manifest", create(&dir, "manifest.tmp"))?;
    p.io("write-manifest", "manifest", out.write_all(&bytes))?;
    p.io("sync-manifest", "manifest", out.sync_all())?;
    drop(out);
    p.io(
        "publish-manifest",
        "manifest",
        dir.rename("manifest.tmp", &dir, "manifest.json"),
    )?;
    Ok(
        json!({"sha256":format!("{:x}",Sha256::digest(&bytes)),"entryCount":entries.len(),"totalBytes":total}),
    )
}
