//! Chunked source SHA-256 shared by extraction and validation identity checks.
use gim_native_core::NativeError;
use sha2::{Digest, Sha256};
use std::path::Path;

pub(crate) fn source_sha(path: &Path) -> Result<String, NativeError> {
    use std::io::Read;
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    let mut buffer = [0; 65536];
    loop {
        let n = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
    }
    Ok(format!("{:x}", hash.finalize()))
}
