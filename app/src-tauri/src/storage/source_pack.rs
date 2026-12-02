//! The data, fixed-width directory and source identity are published by a single rename.
use gim_native_core::{MobileSourceEntry, NativeError, NativeErrorCode};
use std::{
    fs::{File, OpenOptions},
    io::{BufWriter, ErrorKind, Read, Seek, SeekFrom, Write},
    path::Path,
};

const MAGIC: &[u8; 8] = b"GIMSRC01";
const ROW: usize = 16;
const FOOTER: usize = 88;
const MAX_PAGE: u32 = 512;
const PAGE_PATH_BYTES: usize = 512 * 1024;
const MAX_RANGE: u32 = 4 * 1024 * 1024;

fn invalid() -> NativeError {
    NativeError::new(NativeErrorCode::IndexInvalid, "来源目录缺失或无效")
}
fn bad_range() -> NativeError {
    NativeError::new(NativeErrorCode::InvalidInput, "条目 ID 或读取范围无效")
}
fn cache_io(error: std::io::Error) -> NativeError {
    match error.kind() {
        ErrorKind::NotFound | ErrorKind::UnexpectedEof => invalid(),
        _ => NativeError::from(error),
    }
}

pub(super) struct Writer {
    data: BufWriter<File>,
    rows: Vec<u8>,
    position: u64,
}
impl Writer {
    pub(super) fn create(path: &Path) -> Result<Self, NativeError> {
        let file = OpenOptions::new().write(true).create_new(true).open(path)?;
        Ok(Self {
            data: BufWriter::new(file),
            rows: vec![],
            position: 0,
        })
    }
    pub(super) fn append(&mut self, path: &str, bytes: &[u8]) -> Result<(), NativeError> {
        let path_len = u32::try_from(path.len()).map_err(|_| invalid())?;
        let length = u32::try_from(bytes.len()).map_err(|_| invalid())?;
        self.rows.extend(self.position.to_le_bytes());
        self.rows.extend(path_len.to_le_bytes());
        self.rows.extend(length.to_le_bytes());
        self.data.write_all(path.as_bytes())?;
        self.data.write_all(bytes)?;
        self.position += u64::from(path_len) + u64::from(length);
        Ok(())
    }
    pub(super) fn finish(mut self, id: &str) -> Result<(), NativeError> {
        super::validate_id(id)?;
        self.data.write_all(&self.rows)?;
        self.data.write_all(MAGIC)?;
        self.data.write_all(id.as_bytes())?;
        self.data.write_all(&self.position.to_le_bytes())?;
        self.data
            .write_all(&((self.rows.len() / ROW) as u64).to_le_bytes())?;
        self.data.flush()?;
        Ok(())
    }
}

pub(super) struct Reader {
    file: File,
    directory: u64,
    count: u64,
}
impl Reader {
    pub(super) fn open(path: &Path, id: &str) -> Result<Self, NativeError> {
        super::validate_id(id)?;
        let mut file = File::open(path).map_err(cache_io)?;
        let size = file.metadata()?.len();
        let footer = size.checked_sub(FOOTER as u64).ok_or_else(invalid)?;
        file.seek(SeekFrom::Start(footer))?;
        let mut row = [0; FOOTER];
        file.read_exact(&mut row).map_err(cache_io)?;
        let directory = u64::from_le_bytes(row[72..80].try_into().unwrap());
        let count = u64::from_le_bytes(row[80..88].try_into().unwrap());
        if &row[..8] != MAGIC
            || &row[8..72] != id.as_bytes()
            || count
                .checked_mul(ROW as u64)
                .and_then(|n| directory.checked_add(n))
                != Some(footer)
        {
            return Err(invalid());
        }
        Ok(Self {
            file,
            directory,
            count,
        })
    }

    fn records(&mut self, after: u64, count: usize) -> Result<Vec<u8>, NativeError> {
        // after and count have been checked against the footer, which fits in the file.
        self.file
            .seek(SeekFrom::Start(self.directory + after * ROW as u64))?;
        // Include the following offset in the same small read to check the
        // writer's contiguous entry boundaries without scanning the directory.
        let following = usize::from(after + (count as u64) < self.count);
        let mut rows = vec![0; ROW * (count + following)];
        self.file.read_exact(&mut rows).map_err(cache_io)?;
        Ok(rows)
    }

    fn record(&self, rows: &[u8], first: bool) -> Result<(u64, u32, u64), NativeError> {
        let row = &rows[..ROW];
        let offset = u64::from_le_bytes(row[..8].try_into().unwrap());
        let name = u32::from_le_bytes(row[8..12].try_into().unwrap());
        let bytes = u64::from(u32::from_le_bytes(row[12..16].try_into().unwrap()));
        let end = rows
            .get(ROW..ROW + 8)
            .map(|n| u64::from_le_bytes(n.try_into().unwrap()))
            .unwrap_or(self.directory);
        if (first && offset != 0)
            || name == 0
            || name > 4096
            || end > self.directory
            || offset.checked_add(u64::from(name) + bytes) != Some(end)
        {
            return Err(invalid());
        }
        Ok((offset, name, bytes))
    }

    pub(super) fn page(
        &mut self,
        after: u64,
        limit: u32,
    ) -> Result<Vec<MobileSourceEntry>, NativeError> {
        if limit == 0 || limit > MAX_PAGE || after > self.count {
            return Err(bad_range());
        }
        let count = (self.count - after).min(u64::from(limit)) as usize;
        let rows = self.records(after, count)?;
        let mut out = Vec::with_capacity(count);
        let mut path_bytes = 0;
        for i in 0..count {
            let (offset, name, bytes) = self.record(&rows[i * ROW..], after == 0 && i == 0)?;
            path_bytes += name as usize;
            if path_bytes > PAGE_PATH_BYTES {
                break;
            }
            self.file.seek(SeekFrom::Start(offset))?;
            let mut name = vec![0; name as usize];
            self.file.read_exact(&mut name).map_err(cache_io)?;
            let path = String::from_utf8(name).map_err(|_| invalid())?;
            out.push(MobileSourceEntry {
                id: after + i as u64 + 1,
                path,
                bytes,
            });
        }
        Ok(out)
    }

    pub(super) fn bytes(
        &mut self,
        id: u64,
        start: u64,
        length: u32,
    ) -> Result<Vec<u8>, NativeError> {
        if length > MAX_RANGE {
            return Err(bad_range());
        }
        let mut result = vec![0; length as usize];
        self.read_into(id, start, &mut result)?;
        Ok(result)
    }

    fn read_into(&mut self, id: u64, start: u64, output: &mut [u8]) -> Result<(), NativeError> {
        if id == 0 || id > self.count {
            return Err(bad_range());
        }
        let row = self.records(id - 1, 1)?;
        let (offset, name, bytes) = self.record(&row, id == 1)?;
        if start > bytes || output.len() as u64 > bytes - start {
            return Err(bad_range());
        }
        self.file
            .seek(SeekFrom::Start(offset + u64::from(name) + start))?;
        self.file.read_exact(output).map_err(cache_io)
    }

    pub(super) fn batch(
        &mut self,
        ranges: &[gim_native_core::MobileEntryRange],
    ) -> Result<Vec<u8>, NativeError> {
        if ranges.len() > 256 {
            return Err(bad_range());
        }
        let size: u64 = ranges.iter().map(|r| u64::from(r.length)).sum();
        if size > u64::from(MAX_RANGE) {
            return Err(bad_range());
        }
        let mut out = vec![0; size as usize];
        let mut cursor = 0;
        for r in ranges {
            let end = cursor + r.length as usize;
            self.read_into(r.entry_id, r.offset, &mut out[cursor..end])?;
            cursor = end;
        }
        Ok(out)
    }
}
