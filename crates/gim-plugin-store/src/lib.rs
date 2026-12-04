//! Verified offline packages. No entry is extracted to a filesystem path or executed.
//!
//! A v1 archive is a single-disk ZIP with stored or deflated regular files. Use UTF-8
//! relative paths, implicit directories, ordinary ZIP offsets and no archive comment.
//! Include `manifest.json`, the entry and assets it declares, `integrity.json` and
//! `signature.ed25519`. The integrity object has a `files` array of `{path, sha256}`
//! objects covering exactly the manifest, entry and assets. Digests are lowercase hex
//! SHA-256 of the uncompressed file bytes. The signature file contains 64 raw Ed25519
//! bytes over [SIGNED_PREFIX] followed immediately by the exact UTF-8 integrity bytes.
//! No JSON reserialization is performed when verifying a signature.
//!
//! Hosts configure [PackageLimits] and provision [TrustedPublisher] bindings out of
//! band. [prepare_package] verifies before presenting a [PackageInfo]; retain its
//! opaque [VerifiedPackage] until approval. [PluginStore::install] consumes the same
//! bytes in a single transaction. A newly installed plugin starts disabled. To update,
//! stop its outstanding runtime requests, install the approved release, and start a
//! new runtime if enabled. On startup failure invoke [PluginStore::rollback] using
//! the returned installation revision. The host coordinates secrets and execution.
//! Reading the installed manifest for management never requires enabling the runtime.
mod package;
mod settings;
mod store;

pub use package::{
    prepare_package, PackageInfo, PackageLimits, PublisherTrustFile, TrustedPublisher,
    VerifiedPackage, SIGNED_PREFIX,
};
pub use settings::PluginSettings;
pub use store::{InstalledPlugin, PluginStore};

pub type Result<T> = std::result::Result<T, StoreError>;

#[derive(Debug)]
pub enum StoreError {
    Invalid(&'static str),
    Io(std::io::Error),
    Archive(zip::result::ZipError),
    Json(serde_json::Error),
    Database(rusqlite::Error),
}

impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Invalid(message) => f.write_str(message),
            Self::Io(e) => write!(f, "Plugin I/O: {e}"),
            Self::Archive(e) => write!(f, "Plugin ZIP: {e}"),
            Self::Json(e) => write!(f, "Plugin metadata: {e}"),
            Self::Database(e) => write!(f, "Plugin store: {e}"),
        }
    }
}
impl std::error::Error for StoreError {}
impl From<std::io::Error> for StoreError {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}
impl From<zip::result::ZipError> for StoreError {
    fn from(e: zip::result::ZipError) -> Self {
        Self::Archive(e)
    }
}
impl From<serde_json::Error> for StoreError {
    fn from(e: serde_json::Error) -> Self {
        Self::Json(e)
    }
}
impl From<rusqlite::Error> for StoreError {
    fn from(e: rusqlite::Error) -> Self {
        Self::Database(e)
    }
}
