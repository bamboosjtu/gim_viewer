//! The data, fixed-width directory, block checksums and source identity are published by one rename.
use gim_native_core::{
    write_mobile_sources, ExtractionMetadata, MobileSourceEntry, MobileSourceWriter, NativeError,
    NativeErrorCode,
};
use std::{
    fs::{File, OpenOptions},
    io::{BufWriter, ErrorKind, Read, Seek, SeekFrom, Write},
    path::Path,
    sync::atomic::AtomicBool,
};

const MAGIC: &[u8; 8] = b"GIMSRC01";
pub(super) const ROW: usize = 20;
pub(super) const FOOTER: usize = 96;
const MAX_PAGE: u32 = 512;
const PAGE_PATH_BYTES: usize = 512 * 1024;
const MAX_RANGE: u32 = 4 * 1024 * 1024;
/// Verify at block granularity so a partial read still proves the bytes it returns.
const BLOCK: u64 = 64 * 1024;

const fn crc_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut value = i as u32;
        let mut bit = 0;
        while bit < 8 {
            value = if value & 1 != 0 {
                0xEDB8_8320 ^ (value >> 1)
            } else {
                value >> 1
            };
            bit += 1;
        }
        table[i] = value;
        i += 1;
    }
    table
}
static CRC_TABLE: [u32; 256] = crc_table();

fn crc32_update(crc: u32, data: &[u8]) -> u32 {
    let mut value = crc;
    for byte in data {
        value = CRC_TABLE[((value ^ u32::from(*byte)) & 0xFF) as usize] ^ (value >> 8);
    }
    value
}
fn crc32(data: &[u8]) -> u32 {
    !crc32_update(u32::MAX, data)
}
fn block_count(bytes: u64) -> u64 {
    bytes.div_ceil(BLOCK)
}

fn read_verified_blocks(
    input: &mut impl Read,
    output: &mut [u8],
    crcs: &[u32],
) -> Result<(), NativeError> {
    input.read_exact(output).map_err(cache_io)?;
    if !output
        .chunks(BLOCK as usize)
        .map(crc32)
        .eq(crcs.iter().copied())
    {
        return Err(invalid());
    }
    Ok(())
}

/// Read complete checksum blocks together into the result. Partial edge blocks share one buffer.
fn read_verified_range(
    input: &mut impl Read,
    mut output: &mut [u8],
    mut crcs: &[u32],
    leading: usize,
    trailing: usize,
) -> Result<(), NativeError> {
    let mut edge = Vec::new();
    if leading != 0 {
        let block_len = (BLOCK as usize).min(leading + output.len() + trailing);
        let (crc, remaining_crcs) = crcs.split_first().ok_or_else(invalid)?;
        edge.resize(block_len, 0);
        read_verified_blocks(input, &mut edge, std::slice::from_ref(crc))?;
        let head_len = output.len().min(block_len - leading);
        let (head, remaining_output) = output.split_at_mut(head_len);
        head.copy_from_slice(&edge[leading..leading + head_len]);
        output = remaining_output;
        crcs = remaining_crcs;
    }
    if trailing == 0 || output.is_empty() {
        return read_verified_blocks(input, output, crcs);
    }

    // The output now begins on a block boundary and ends inside its last block.
    let tail_len = output.len() % BLOCK as usize;
    let (blocks, tail) = output.split_at_mut(output.len() - tail_len);
    let (crc, block_crcs) = crcs.split_last().ok_or_else(invalid)?;
    read_verified_blocks(input, blocks, block_crcs)?;
    edge.resize(tail_len + trailing, 0);
    read_verified_blocks(input, &mut edge, std::slice::from_ref(crc))?;
    tail.copy_from_slice(&edge[..tail_len]);
    Ok(())
}

#[cfg(test)]
#[test]
fn wide_entry_sizes_use_the_checked_span_and_keep_ordinary_v1_rows_strict() {
    let mut row = [0; ROW];
    row[8..12].copy_from_slice(&5u32.to_le_bytes());
    row[12..16].copy_from_slice(&u32::MAX.to_le_bytes());
    let crc_count = block_count(5u64 << 30);
    assert_eq!(
        Reader::record(&row, true, 5 + (5u64 << 30), crc_count)
            .unwrap()
            .2,
        5u64 << 30
    );
    assert!(Reader::record(&row, true, 100, crc_count).is_err());
    row[12..16].copy_from_slice(&95u32.to_le_bytes());
    assert_eq!(Reader::record(&row, true, 100, 2).unwrap().2, 95);
    assert!(Reader::record(&row, true, 101, 2).is_err());
    row[16..20].copy_from_slice(&1u32.to_le_bytes());
    assert!(Reader::record(&row, true, 100, 1).is_err());
}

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

struct Writer {
    data: BufWriter<File>,
    rows: Vec<u8>,
    position: u64,
    disk_bytes: u64,
    block_crcs: Vec<u32>,
    entry_crc: u32,
    entry_written: u64,
    entry_block_bytes: u64,
    entry_offset: u64,
    entry_path_len: u32,
    entry_size: u64,
    entry_crc_start: u32,
}
struct EntryWriter<'a> {
    writer: &'a mut Writer,
}
impl Write for EntryWriter<'_> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let writer = &mut *self.writer;
        let take = usize::try_from(block_remaining(writer.entry_block_bytes).min(buf.len() as u64))
            .map_err(|_| std::io::Error::other("source block exceeds address space"))?;
        let written = writer.data.write(&buf[..take])?;
        writer.entry_crc = crc32_update(writer.entry_crc, &buf[..written]);
        writer.entry_written += written as u64;
        writer.entry_block_bytes += written as u64;
        if writer.entry_block_bytes == BLOCK {
            writer.block_crcs.push(!writer.entry_crc);
            writer.entry_crc = u32::MAX;
            writer.entry_block_bytes = 0;
        }
        Ok(written)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.writer.data.flush()
    }
}
fn block_remaining(written: u64) -> u64 {
    BLOCK - written
}

pub(super) fn build(
    target: &Path,
    source: &Path,
    id: &str,
    cancelled: &AtomicBool,
    progress: impl FnMut(u64),
) -> Result<ExtractionMetadata, NativeError> {
    let mut writer = Writer::create(target)?;
    let metadata = write_mobile_sources(source, cancelled, &mut writer, progress)?;
    writer.finish(id)?;
    Ok(metadata)
}

impl Writer {
    fn create(path: &Path) -> Result<Self, NativeError> {
        let file = OpenOptions::new().write(true).create_new(true).open(path)?;
        Ok(Self {
            data: BufWriter::new(file),
            rows: vec![],
            position: 0,
            disk_bytes: fs2::available_space(path)?,
            block_crcs: vec![],
            entry_crc: u32::MAX,
            entry_written: 0,
            entry_block_bytes: 0,
            entry_offset: 0,
            entry_path_len: 0,
            entry_size: 0,
            entry_crc_start: 0,
        })
    }
    fn finish(mut self, id: &str) -> Result<(), NativeError> {
        super::validate_id(id)?;
        let crc_bytes = self.block_crcs.len() as u64 * 4;
        let directory = self.position + crc_bytes;
        for crc in &self.block_crcs {
            self.data.write_all(&crc.to_le_bytes())?;
        }
        self.data.write_all(&self.rows)?;
        self.data.write_all(MAGIC)?;
        self.data.write_all(id.as_bytes())?;
        self.data.write_all(&directory.to_le_bytes())?;
        self.data
            .write_all(&((self.rows.len() / ROW) as u64).to_le_bytes())?;
        self.data
            .write_all(&(self.block_crcs.len() as u64).to_le_bytes())?;
        self.data.flush()?;
        self.data.get_ref().sync_all()?;
        Ok(())
    }
}

impl MobileSourceWriter for Writer {
    fn check_payload_space(&self, bytes: u128) -> Result<(), NativeError> {
        if bytes > u128::from(self.disk_bytes) {
            return Err(NativeError::new(
                NativeErrorCode::Io,
                "设备可写空间不足，无法保存来源缓存",
            )
            .operation("source-cache-space"));
        }
        Ok(())
    }
    fn begin_entry(&mut self, path: &str, size: u64) -> Result<Box<dyn Write + '_>, NativeError> {
        let path_len = u32::try_from(path.len()).map_err(|_| invalid())?;
        let next = self
            .position
            .checked_add(u64::from(path_len))
            .and_then(|n| n.checked_add(size))
            .ok_or_else(invalid)?;
        let required = next
            .checked_add(self.rows.len() as u64 + ROW as u64 + FOOTER as u64)
            .and_then(|n| n.checked_add((self.block_crcs.len() as u64 + block_count(size)) * 4))
            .ok_or_else(invalid)?;
        self.check_payload_space(u128::from(required))?;
        self.rows.try_reserve(ROW).map_err(|_| {
            NativeError::new(NativeErrorCode::ResourceLimit, "当前内存不足以保存来源目录")
        })?;
        // Existing v1 rows use the exact u32 length. Spans at or above u32::MAX use
        // that sentinel and the existing 64-bit next offset (or directory offset).
        self.entry_offset = self.position;
        self.entry_path_len = path_len;
        self.entry_size = size;
        self.entry_crc_start = u32::try_from(self.block_crcs.len()).map_err(|_| invalid())?;
        self.entry_crc = u32::MAX;
        self.entry_written = 0;
        self.entry_block_bytes = 0;
        self.data.write_all(path.as_bytes())?;
        self.position = next;
        Ok(Box::new(EntryWriter { writer: self }))
    }
    fn end_entry(&mut self) -> Result<(), NativeError> {
        if self.entry_written != self.entry_size {
            return Err(invalid());
        }
        if self.entry_block_bytes > 0 {
            self.block_crcs.push(!self.entry_crc);
            self.entry_crc = u32::MAX;
            self.entry_block_bytes = 0;
        }
        let stored = u32::try_from(self.entry_size).unwrap_or(u32::MAX);
        self.rows.extend(self.entry_offset.to_le_bytes());
        self.rows.extend(self.entry_path_len.to_le_bytes());
        self.rows.extend(stored.to_le_bytes());
        self.rows.extend(self.entry_crc_start.to_le_bytes());
        Ok(())
    }
}

pub(super) struct Reader {
    file: File,
    crc_table: u64,
    directory: u64,
    count: u64,
    crc_count: u64,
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
        let crc_count = u64::from_le_bytes(row[88..96].try_into().unwrap());
        let crc_bytes = crc_count.checked_mul(4).ok_or_else(invalid)?;
        let crc_table = directory.checked_sub(crc_bytes).ok_or_else(invalid)?;
        if &row[..8] != MAGIC
            || &row[8..72] != id.as_bytes()
            || count
                .checked_mul(ROW as u64)
                .and_then(|n| directory.checked_add(n))
                != Some(footer)
            || crc_table > directory
        {
            return Err(invalid());
        }
        Ok(Self {
            file,
            crc_table,
            directory,
            count,
            crc_count,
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

    fn record(
        rows: &[u8],
        first: bool,
        directory: u64,
        crc_count: u64,
    ) -> Result<(u64, u32, u64, u32), NativeError> {
        let row = &rows[..ROW];
        let offset = u64::from_le_bytes(row[..8].try_into().unwrap());
        let name = u32::from_le_bytes(row[8..12].try_into().unwrap());
        let stored = u32::from_le_bytes(row[12..16].try_into().unwrap());
        let crc_start = u32::from_le_bytes(row[16..20].try_into().unwrap());
        let end = rows
            .get(ROW..ROW + 8)
            .map(|n| u64::from_le_bytes(n.try_into().unwrap()))
            .unwrap_or(directory);
        let bytes = end
            .checked_sub(offset)
            .and_then(|n| n.checked_sub(u64::from(name)))
            .ok_or_else(invalid)?;
        if (first && offset != 0)
            || name == 0
            || name > 4096
            || end > directory
            || u32::try_from(bytes).unwrap_or(u32::MAX) != stored
            || u64::from(crc_start)
                .checked_add(block_count(bytes))
                .is_none_or(|end| end > crc_count)
        {
            return Err(invalid());
        }
        Ok((offset, name, bytes, crc_start))
    }

    fn block_crcs(&mut self, start: u32, count: u64) -> Result<Vec<u32>, NativeError> {
        let mut bytes = vec![0; usize::try_from(count * 4).map_err(|_| invalid())?];
        self.file
            .seek(SeekFrom::Start(self.crc_table + u64::from(start) * 4))?;
        self.file.read_exact(&mut bytes).map_err(cache_io)?;
        Ok(bytes
            .chunks_exact(4)
            .map(|row| u32::from_le_bytes(row.try_into().unwrap()))
            .collect())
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
            let (offset, name, bytes, _) = Self::record(
                &rows[i * ROW..],
                after == 0 && i == 0,
                self.crc_table,
                self.crc_count,
            )?;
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
        let (offset, name, bytes, crc_start) =
            Self::record(&row, id == 1, self.crc_table, self.crc_count)?;
        let end = start
            .checked_add(output.len() as u64)
            .ok_or_else(bad_range)?;
        if start > bytes || end > bytes {
            return Err(bad_range());
        }
        if output.is_empty() {
            return Ok(());
        }
        let first = start / BLOCK;
        let last = (end - 1) / BLOCK;
        let blocks = last - first + 1;
        let crcs = self.block_crcs(
            crc_start
                .checked_add(u32::try_from(first).map_err(|_| bad_range())?)
                .ok_or_else(invalid)?,
            blocks,
        )?;
        let read_start = first * BLOCK;
        let read_end = (last * BLOCK).saturating_add(BLOCK).min(bytes);
        self.file
            .seek(SeekFrom::Start(offset + u64::from(name) + read_start))?;
        read_verified_range(
            &mut self.file,
            output,
            &crcs,
            (start - read_start) as usize,
            (read_end - end) as usize,
        )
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

#[cfg(test)]
mod range_tests {
    use super::*;

    struct ReadTrace<'a> {
        bytes: &'a [u8],
        calls: Vec<(usize, usize)>,
    }

    impl Read for ReadTrace<'_> {
        fn read(&mut self, output: &mut [u8]) -> std::io::Result<usize> {
            self.calls.push((output.as_ptr() as usize, output.len()));
            self.bytes.read(output)
        }
    }

    #[test]
    fn aligned_range_reads_all_blocks_into_the_result_in_one_call() {
        let data = vec![42; MAX_RANGE as usize];
        let mut output = vec![0; data.len()];
        let crcs: Vec<_> = data.chunks(BLOCK as usize).map(crc32).collect();
        let mut input = ReadTrace {
            bytes: &data,
            calls: Vec::new(),
        };
        read_verified_range(&mut input, &mut output, &crcs, 0, 0).unwrap();
        assert_eq!(input.calls, [(output.as_ptr() as usize, output.len())]);
        assert_eq!(output, data);
    }

    #[test]
    fn unaligned_range_reuses_one_edge_buffer_and_reads_middle_directly() {
        let block = BLOCK as usize;
        let data: Vec<u8> = (0..3 * block + 17).map(|n| (n % 251) as u8).collect();
        let crcs: Vec<_> = data.chunks(block).map(crc32).collect();
        let start = 11;
        let end = data.len() - 4;
        let mut output = vec![0; end - start];
        let mut input = ReadTrace {
            bytes: &data,
            calls: Vec::new(),
        };
        read_verified_range(&mut input, &mut output, &crcs, start, data.len() - end).unwrap();
        assert_eq!(output, data[start..end]);
        assert_eq!(input.calls.len(), 3);
        assert_eq!(input.calls[0].1, block);
        assert_eq!(
            input.calls[1],
            (output[block - start..].as_ptr() as usize, 2 * block)
        );
        assert_eq!(input.calls[2], (input.calls[0].0, 17));
    }

    #[test]
    fn partial_range_rejects_corruption_outside_requested_bytes() {
        let original = b"source";
        let crcs = [crc32(original)];
        for corrupt in [0, original.len() - 1] {
            let mut data = *original;
            data[corrupt] ^= 1;
            let mut output = [0; 2];
            let error =
                read_verified_range(&mut data.as_slice(), &mut output, &crcs, 1, 3).unwrap_err();
            assert_eq!(error.code, NativeErrorCode::IndexInvalid);
        }
    }
}
