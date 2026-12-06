use super::{
    archive_error, open_disk_archive, remember_sevenz_error, unique_entry_path, zip_error,
    CancelAwareReader, ExtractionMetadata, NativeError, NativeErrorCode,
};
use std::{
    collections::HashSet,
    io::{Read, Seek, Write},
    path::Path,
    sync::atomic::AtomicBool,
};

/// Writes a private, unpublished pack. The caller publishes it only after the entire archive succeeds.
pub trait MobileSourceWriter {
    fn begin_entry(&mut self, path: &str, size: u64) -> Result<Box<dyn Write + '_>, NativeError>;
    fn check_payload_space(&self, _bytes: u128) -> Result<(), NativeError> {
        Ok(())
    }
    fn end_entry(&mut self) -> Result<(), NativeError> {
        Ok(())
    }
}

/// MemAvailable is the kernel's current estimate, including reclaimable memory.
/// Some WebViews also expose a smaller per-isolate ceiling; the browser checks both.
pub fn available_mobile_memory() -> Option<u64> {
    #[cfg(any(target_os = "android", target_os = "linux"))]
    {
        let info = std::fs::read_to_string("/proc/meminfo").ok()?;
        let mut value = info
            .lines()
            .find_map(|line| line.strip_prefix("MemAvailable:"))?
            .split_whitespace();
        let kib: u64 = value.next()?.parse().ok()?;
        if value.next()? != "kB" {
            return None;
        }
        kib.checked_mul(1024)
    }
    #[cfg(not(any(target_os = "android", target_os = "linux")))]
    {
        None
    }
}

fn source_read_error(path: &str, error: std::io::Error) -> NativeError {
    error
        .get_ref()
        .and_then(|e| e.downcast_ref::<NativeError>())
        .cloned()
        .unwrap_or_else(|| {
            NativeError::new(
                NativeErrorCode::InputCorrupt,
                format!("读取条目 {path} 失败: {error}"),
            )
        })
}

/// Check decoded bytes independently of the directory declaration, including the decoder's EOF/CRC.
fn copy_entry(
    input: &mut dyn Read,
    output: &mut dyn Write,
    path: &str,
    size: u64,
    buffer: &mut [u8],
) -> Result<(), NativeError> {
    let mut remaining = size;
    while remaining != 0 {
        let n = remaining.min(buffer.len() as u64) as usize;
        input
            .read_exact(&mut buffer[..n])
            .map_err(|e| source_read_error(path, e))?;
        output.write_all(&buffer[..n]).map_err(|e| {
            if e.kind() == std::io::ErrorKind::StorageFull {
                NativeError::new(NativeErrorCode::Io, "设备实际存储空间不足")
                    .operation("source-cache-space")
            } else {
                NativeError::from(e)
            }
        })?;
        remaining -= n as u64;
    }
    if input
        .read(&mut buffer[..1])
        .map_err(|e| source_read_error(path, e))?
        != 0
    {
        return Err(NativeError::new(
            NativeErrorCode::InputCorrupt,
            format!("条目 {path} 实际大小与目录不符"),
        ));
    }
    Ok(())
}

/// Source bytes pass through a bounded buffer regardless of compressed size or expansion
/// ratio. The sink enforces the capacity of its actual destination (file or memory).
pub fn write_mobile_sources(
    file: &Path,
    cancelled: &AtomicBool,
    output: &mut impl MobileSourceWriter,
    progress: impl FnMut(u64),
) -> Result<ExtractionMetadata, NativeError> {
    let archive = open_disk_archive(file, None)?;
    let archive_len = archive.reader.len;
    write_sources(
        archive.reader,
        archive_len,
        archive.is_sevenz,
        available_mobile_memory(),
        cancelled,
        output,
        progress,
    )?;
    Ok(archive.info)
}

fn write_sources<W: MobileSourceWriter>(
    reader: impl Read + Seek,
    archive_len: u64,
    is_sevenz: bool,
    directory_memory: Option<u64>,
    cancelled: &AtomicBool,
    output: &mut W,
    mut progress: impl FnMut(u64),
) -> Result<(), NativeError> {
    let mut paths = HashSet::new();
    let mut entries = 0u64;
    let mut names_bytes = 0u64;
    let mut buffer = vec![0; 64 * 1024];
    let mut entry =
        |output: &mut W, name: &str, directory: bool, size: u64, input: &mut dyn Read| {
            // Bound the resident path index, independently of the bytes passed through it.
            names_bytes = names_bytes
                .saturating_add(name.len() as u64 + std::mem::size_of::<String>() as u64);
            if directory_memory.is_some_and(|memory| names_bytes > memory)
                || paths.try_reserve(1).is_err()
            {
                return Err(NativeError::new(
                    NativeErrorCode::ResourceLimit,
                    "当前可用内存不足以保存来源目录",
                ));
            }
            let path = unique_entry_path(name, directory, &mut paths)?;
            if !directory {
                let mut dest = output.begin_entry(&path, size)?;
                copy_entry(
                    &mut CancelAwareReader {
                        inner: input,
                        cancelled,
                    },
                    &mut *dest,
                    &path,
                    size,
                    &mut buffer,
                )?;
                drop(dest);
                output.end_entry()?;
                entries += 1;
                progress(entries);
            }
            Ok(())
        };
    if is_sevenz {
        let mut original = None;
        let mut decoder =
            sevenz_rust::SevenZReader::new(reader, archive_len, sevenz_rust::Password::empty())
                .map_err(archive_error)?;
        output.check_payload_space(
            decoder
                .archive()
                .files
                .iter()
                .map(|e| u128::from(e.size()))
                .sum(),
        )?;
        decoder
            .for_each_entries(|f, input| {
                entry(output, &f.name, f.is_directory(), f.size(), input)
                    .map(|()| true)
                    .map_err(|err| remember_sevenz_error(err, &mut original))
            })
            .map_err(|err| original.unwrap_or_else(|| archive_error(err)))?;
    } else {
        let mut decoder = zip::ZipArchive::new(reader).map_err(zip_error)?;
        if let Some(bytes) = decoder.decompressed_size() {
            output.check_payload_space(bytes)?;
        }
        for i in 0..decoder.len() {
            let mut f = decoder.by_index(i).map_err(zip_error)?;
            let name = String::from_utf8_lossy(f.name_raw()).into_owned();
            entry(output, &name, f.is_dir(), f.size(), &mut f)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[derive(Default)]
    struct Sink(Vec<(String, Vec<u8>)>);
    impl MobileSourceWriter for Sink {
        fn begin_entry(&mut self, path: &str, _: u64) -> Result<Box<dyn Write + '_>, NativeError> {
            self.0.push((path.to_owned(), vec![]));
            Ok(Box::new(&mut self.0.last_mut().unwrap().1))
        }
    }

    fn extract(
        files: &[(&str, &[u8])],
        memory: Option<u64>,
        cancel: bool,
    ) -> Result<Sink, NativeError> {
        let mut writer = zip::ZipWriter::new(Cursor::new(vec![]));
        for &(name, data) in files {
            writer
                .start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            writer.write_all(data).unwrap();
        }
        let archive = writer.finish().unwrap().into_inner();
        let size = archive.len() as u64;
        let mut sink = Sink::default();
        write_sources(
            Cursor::new(archive),
            size,
            false,
            memory,
            &AtomicBool::new(cancel),
            &mut sink,
            |_| {},
        )?;
        Ok(sink)
    }

    #[test]
    fn expanded_source_size_does_not_consume_the_directory_memory_budget() {
        let data = vec![42; 70_000];
        let sink = extract(
            &[("other/large.IfC", &data), ("next.dev", b"next")],
            Some(128),
            false,
        )
        .unwrap();
        assert_eq!(
            sink.0,
            [
                ("other/large.IfC".to_owned(), data),
                ("next.dev".into(), b"next".to_vec())
            ]
        );
    }

    #[test]
    fn isolates_real_memory_pressure_from_unsafe_paths_and_cancellation() {
        let code = |files: &[(&str, &[u8])], memory, cancel| {
            extract(files, memory, cancel).err().unwrap().code
        };
        assert_eq!(
            code(&[("a.ifc", b"0")], Some(0), false),
            NativeErrorCode::ResourceLimit
        );
        assert_eq!(
            code(&[("../bad.ifc", b"0")], None, false),
            NativeErrorCode::InvalidPath
        );
        assert_eq!(
            code(&[("a.ifc", b"0"), ("A.IFC", b"1")], None, false),
            NativeErrorCode::InvalidPath
        );
        assert_eq!(
            code(&[("a.ifc", b"0")], None, true),
            NativeErrorCode::Cancelled
        );
    }
    #[test]
    fn rejects_truncated_or_overlong_decoded_entries() {
        for data in [b"ab".as_slice(), b"abcd".as_slice()] {
            let mut written = vec![];
            let err =
                copy_entry(&mut &data[..], &mut written, "a.ifc", 3, &mut [0; 2]).unwrap_err();
            assert_eq!(err.code, NativeErrorCode::InputCorrupt);
            assert!(written.len() <= 3);
        }
    }
}
