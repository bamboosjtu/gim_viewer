use super::sqlite_error;
use gim_native_core::{
    available_mobile_memory, write_mobile_sources, ExtractionMetadata, MobileSourceWriter,
    NativeError, NativeErrorCode,
};
use rusqlite::Connection;
use std::{
    io::{self, Write},
    path::Path,
    sync::atomic::AtomicBool,
};

struct LineText<'a> {
    db: &'a Connection,
    path: Option<String>,
    bytes: Vec<u8>,
    discard: io::Sink,
}
impl MobileSourceWriter for LineText<'_> {
    fn begin_entry(&mut self, path: &str, size: u64) -> Result<Box<dyn Write + '_>, NativeError> {
        if !super::line_text_path(path) {
            return Ok(Box::new(&mut self.discard));
        }
        let memory_error = || {
            NativeError::new(
                NativeErrorCode::ResourceLimit,
                "内存不足以读取线路文本，原始来源可用",
            )
        };
        let length = usize::try_from(size).map_err(|_| memory_error())?;
        self.bytes.clear();
        if length > self.bytes.capacity() {
            let extra = length - self.bytes.capacity();
            if available_mobile_memory().is_some_and(|free| extra as u64 > free) {
                return Err(memory_error());
            }
            self.bytes
                .try_reserve_exact(length)
                .map_err(|_| memory_error())?;
        }
        self.path = Some(path.to_owned());
        Ok(Box::new(&mut self.bytes))
    }
    fn end_entry(&mut self) -> Result<(), NativeError> {
        if let Some(path) = self.path.take() {
            super::insert_line_text(self.db, &path, &self.bytes)?;
        }
        Ok(())
    }
}
pub(super) fn build(
    db: &mut Connection,
    file: &Path,
    flag: &AtomicBool,
    progress: impl FnMut(u64),
) -> Result<ExtractionMetadata, NativeError> {
    let tx = db.transaction().map_err(sqlite_error)?;
    let meta = write_mobile_sources(
        file,
        flag,
        &mut LineText {
            db: &tx,
            path: None,
            bytes: Vec::new(),
            discard: io::sink(),
        },
        progress,
    )?;
    tx.commit().map_err(sqlite_error)?;
    Ok(meta)
}
