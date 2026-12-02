use crate::{Result, StoreError::Invalid};
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::io::{Cursor, Read};
use zip::{CompressionMethod, ZipArchive};

pub const SIGNED_PREFIX: &[u8] = b"GIM plugin package v1\0";
const MANIFEST: &str = "manifest.json";
const INTEGRITY: &str = "integrity.json";
const SIGNATURE: &str = "signature.ed25519";

/// Platform policy is supplied by the caller, independently of the archive.
#[derive(Clone, Copy)]
pub struct PackageLimits {
    pub archive_bytes: u64,
    pub entry_bytes: u64,
    pub total_bytes: u64,
    pub entries: usize,
}

pub struct TrustedPublisher<'a> {
    pub plugin_id: &'a str,
    pub publisher: &'a str,
    pub public_key: [u8; 32],
}

/// An independently obtained trust binding, never read from inside a plugin archive.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PublisherTrustFile {
    pub plugin_id: String,
    pub publisher: String,
    pub public_key: String,
}

impl PublisherTrustFile {
    pub fn parse(bytes: &[u8]) -> Result<Self> {
        let file: Self = serde_json::from_slice(bytes)?;
        if !identifier(&file.plugin_id) || file.publisher.trim().is_empty() {
            return Err(Invalid("Invalid publisher identity"));
        }
        file.binding()?;
        Ok(file)
    }
    pub fn binding(&self) -> Result<TrustedPublisher<'_>> {
        let mut public_key = [0; 32];
        hex::decode_to_slice(&self.public_key, &mut public_key)
            .map_err(|_| Invalid("Invalid Ed25519 public key"))?;
        VerifyingKey::from_bytes(&public_key).map_err(|_| Invalid("Invalid Ed25519 public key"))?;
        Ok(TrustedPublisher {
            plugin_id: &self.plugin_id,
            publisher: &self.publisher,
            public_key,
        })
    }
    pub fn fingerprint(&self) -> Result<String> {
        Ok(hex::encode(Sha256::digest(self.binding()?.public_key)))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageInfo {
    pub plugin_id: String,
    pub name: String,
    pub version: String,
    pub publisher: String,
    pub package_sha256: String,
    pub manifest: serde_json::Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    id: String,
    name: String,
    publisher: String,
    version: String,
    host_api: u32,
    entry: String,
    assets: Vec<String>,
    capabilities: Vec<Capability>,
    domains: Vec<String>,
    settings: Vec<Setting>,
    datasets: Vec<Dataset>,
}
#[derive(Hash, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Capability {
    Https,
    Resources,
    TestConnection,
    MapPoints,
}

#[derive(Deserialize)]
struct Setting {
    key: String,
    label: String,
    #[serde(rename = "type")]
    kind: SettingType,
    scope: SettingScope,
    required: bool,
    #[serde(default)]
    constraints: Constraints,
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum SettingType {
    Text,
    Secret,
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum SettingScope {
    Installation,
    Project,
}
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Constraints {
    length: Option<u64>,
    ascii_alphanumeric: Option<bool>,
}
#[derive(Deserialize)]
struct Dataset {
    id: String,
    label: String,
    inputs: Vec<Field>,
    columns: Vec<Field>,
    details: Vec<Field>,
}
#[derive(Deserialize)]
struct Field {
    key: String,
    label: String,
    #[serde(rename = "type")]
    kind: String,
}
#[derive(Deserialize)]
struct Integrity {
    files: Vec<InventoryItem>,
}
#[derive(Deserialize)]
struct InventoryItem {
    path: String,
    sha256: String,
}

pub struct VerifiedPackage {
    pub(crate) info: PackageInfo,
    pub(crate) entry: String,
    pub(crate) signing_key: [u8; 32],
    pub(crate) files: BTreeMap<String, Vec<u8>>,
}

impl VerifiedPackage {
    pub fn info(&self) -> &PackageInfo {
        &self.info
    }
}

fn read_limited(reader: impl Read, limit: u64) -> Result<Vec<u8>> {
    let mut output = Vec::new();
    reader
        .take(limit.saturating_add(1))
        .read_to_end(&mut output)?;
    if output.len() as u64 > limit {
        return Err(Invalid("Plugin package exceeds size policy"));
    }
    Ok(output)
}

// The v1 envelope uses a single disk, ordinary ZIP offsets, and no archive comment.
// zip indexes by filename and overwrites identical keys. Compare against the independently
// counted on-wire entries before accepting a normalized directory.
fn directory_count(bytes: &[u8], limit: usize) -> Result<usize> {
    let invalid = || Invalid("Invalid v1 ZIP directory");
    let end = bytes.len().checked_sub(22).ok_or_else(invalid)?;
    let record = &bytes[end..];
    if record[..8] != *b"PK\x05\x06\0\0\0\0"
        || record[8..10] != record[10..12]
        || record[20..] != [0, 0]
    {
        return Err(invalid());
    }
    let count = u16::from_le_bytes([record[10], record[11]]) as usize;
    let size = u32::from_le_bytes(record[12..16].try_into().unwrap()) as usize;
    let mut offset = u32::from_le_bytes(record[16..20].try_into().unwrap()) as usize;
    if count > limit || offset.checked_add(size) != Some(end) {
        return Err(invalid());
    }
    for _ in 0..count {
        let header = bytes
            .get(offset..)
            .and_then(|tail| tail.get(..46))
            .ok_or_else(invalid)?;
        if header[..4] != *b"PK\x01\x02" {
            return Err(invalid());
        }
        let extra: usize = [28, 30, 32]
            .into_iter()
            .map(|i| u16::from_le_bytes([header[i], header[i + 1]]) as usize)
            .sum();
        offset = offset.checked_add(46 + extra).ok_or_else(invalid)?;
        if offset > end {
            return Err(invalid());
        }
    }
    if offset != end {
        return Err(invalid());
    }
    Ok(count)
}

fn valid_path(path: &str) -> bool {
    path.split('/').all(|part| {
        let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        !part.is_empty()
            && !part.ends_with(['.', ' '])
            && !part
                .chars()
                .any(|c| c.is_control() || "\\:<>\"|?*".contains(c))
            && !matches!(stem.as_str(), "CON" | "PRN" | "NUL" | "AUX")
            && !(stem.len() == 4
                && (stem.starts_with("COM") || stem.starts_with("LPT"))
                && matches!(stem.as_bytes()[3], b'1'..=b'9'))
    })
}

fn native_or_executable(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path).to_ascii_lowercase();
    name.contains(".so.")
        || name.rsplit_once('.').is_some_and(|(_, ext)| {
            matches!(
                ext,
                "node"
                    | "so"
                    | "dll"
                    | "dylib"
                    | "exe"
                    | "com"
                    | "dex"
                    | "jar"
                    | "apk"
                    | "bat"
                    | "cmd"
                    | "ps1"
            )
        })
}

fn unpack(bytes: &[u8], limits: PackageLimits) -> Result<BTreeMap<String, Vec<u8>>> {
    let count = directory_count(bytes, limits.entries)?;
    let mut archive = ZipArchive::new(Cursor::new(bytes))?;
    if archive.len() != count || archive.offset() != 0 {
        return Err(Invalid("Duplicate ZIP entries or prefixed archive"));
    }
    let mut files = BTreeMap::new();
    let mut folded = HashSet::new();
    let mut remaining = limits.total_bytes;
    for i in 0..count {
        let item = archive.by_index(i)?;
        let name = item.name().to_owned();
        let mode = item.unix_mode().unwrap_or(0) & 0o170000;
        if !valid_path(&name)
            || native_or_executable(&name)
            || item.name_raw() != name.as_bytes()
            || !folded.insert(name.to_lowercase())
            || !matches!(mode, 0 | 0o100000)
            || item.is_dir()
            || item.encrypted()
            || !matches!(
                item.compression(),
                CompressionMethod::Stored | CompressionMethod::Deflated
            )
        {
            return Err(Invalid("Invalid plugin package entry"));
        }
        let limit = remaining.min(limits.entry_bytes);
        let expected = item.size();
        if expected > limit {
            return Err(Invalid("Plugin package exceeds expanded size policy"));
        }
        let data = read_limited(item, limit)?;
        if data.len() as u64 != expected {
            return Err(Invalid("Invalid expanded entry size"));
        }
        remaining -= expected;
        files.insert(name, data);
    }
    // Preserve a genuine directory tree for a host that later materializes these resources.
    if folded.iter().any(|path| {
        path.match_indices('/')
            .any(|(i, _)| folded.contains(&path[..i]))
    }) {
        return Err(Invalid("Conflicting plugin file and directory names"));
    }
    Ok(files)
}

fn identifier(key: &str) -> bool {
    let mut bytes = key.bytes();
    matches!(bytes.next(), Some(c) if c.is_ascii_alphabetic())
        && bytes.all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
        && !matches!(
            key,
            "constructor"
                | "prototype"
                | "toString"
                | "valueOf"
                | "isPrototypeOf"
                | "propertyIsEnumerable"
                | "toLocaleString"
                | "hasOwnProperty"
        )
}
fn unique<'a>(values: impl Iterator<Item = &'a str>) -> bool {
    let mut seen = HashSet::new();
    values.into_iter().all(|v| seen.insert(v))
}
fn valid_domain(domain: &str) -> bool {
    domain.len() <= 253
        && domain.split('.').all(|p| {
            !p.is_empty()
                && p.len() <= 63
                && !p.starts_with('-')
                && !p.ends_with('-')
                && p.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
}
fn valid_fields(fields: &[Field], types: &[&str]) -> bool {
    unique(fields.iter().map(|f| f.key.as_str()))
        && fields.iter().all(|f| {
            identifier(&f.key) && !f.label.trim().is_empty() && types.contains(&f.kind.as_str())
        })
}
fn valid_dataset(dataset: &Dataset) -> bool {
    let column_types: BTreeMap<_, _> = dataset.columns.iter().map(|f| (&f.key, &f.kind)).collect();
    identifier(&dataset.id)
        && !dataset.label.trim().is_empty()
        && !dataset.columns.is_empty()
        && valid_fields(&dataset.inputs, &["date"])
        && valid_fields(&dataset.columns, &["text", "number"])
        && valid_fields(&dataset.details, &["text", "number"])
        && dataset
            .details
            .iter()
            .all(|f| column_types.get(&f.key).is_none_or(|ty| **ty == f.kind))
}
fn valid_setting(field: &Setting) -> bool {
    // Their enum/bool types are checked by serde; no host defaults replace malformed declarations.
    let _ = (
        &field.kind,
        &field.scope,
        field.required,
        field.constraints.ascii_alphanumeric,
    );
    identifier(&field.key)
        && !field.label.trim().is_empty()
        && field
            .constraints
            .length
            .is_none_or(|n| n > 0 && n <= 9_007_199_254_740_991)
}
fn validate_manifest(m: &Manifest) -> Result<()> {
    let domains: HashSet<_> = m.domains.iter().map(|d| d.to_ascii_lowercase()).collect();
    let capabilities: HashSet<_> = m.capabilities.iter().collect();
    if m.host_api != 1
        || !identifier(&m.id)
        || [&m.name, &m.publisher, &m.version]
            .iter()
            .any(|s| s.trim().is_empty())
        || !(m.entry.ends_with(".js") || m.entry.ends_with(".cjs"))
        || domains.len() != m.domains.len()
        || !m.domains.iter().all(|d| valid_domain(d))
        || (!domains.is_empty() && !capabilities.contains(&Capability::Https))
        || capabilities.len() != m.capabilities.len()
    {
        return Err(Invalid(
            "Incompatible plugin identity, entry or capabilities",
        ));
    }
    if !unique(m.settings.iter().map(|s| s.key.as_str()))
        || !m.settings.iter().all(valid_setting)
        || !unique(m.datasets.iter().map(|s| s.id.as_str()))
        || !m.datasets.iter().all(valid_dataset)
    {
        return Err(Invalid("Invalid plugin settings or dataset declaration"));
    }
    Ok(())
}

fn verify_inventory(
    files: &mut BTreeMap<String, Vec<u8>>,
    manifest: &Manifest,
    trust: &[TrustedPublisher<'_>],
) -> Result<[u8; 32]> {
    let integrity = files
        .remove(INTEGRITY)
        .ok_or(Invalid("Missing integrity inventory"))?;
    let signature = files
        .remove(SIGNATURE)
        .ok_or(Invalid("Missing package signature"))?;
    let signature =
        Signature::from_slice(&signature).map_err(|_| Invalid("Invalid package signature"))?;
    let message = [SIGNED_PREFIX, integrity.as_slice()].concat();
    let signing_key = trust
        .iter()
        .filter(|p| p.plugin_id == manifest.id && p.publisher == manifest.publisher)
        .find(|p| {
            VerifyingKey::from_bytes(&p.public_key)
                .is_ok_and(|k| k.verify_strict(&message, &signature).is_ok())
        })
        .ok_or(Invalid("Untrusted plugin publisher or signature"))?
        .public_key;
    let inventory: Integrity = serde_json::from_slice(&integrity)?;
    if inventory.files.len() != files.len()
        || !unique(inventory.files.iter().map(|f| f.path.as_str()))
    {
        return Err(Invalid("Incomplete package inventory"));
    }
    for item in inventory.files {
        let data = files
            .get(&item.path)
            .ok_or(Invalid("Missing inventoried file"))?;
        if hex::encode(Sha256::digest(data)) != item.sha256 {
            return Err(Invalid("Mismatched package digest"));
        }
    }
    Ok(signing_key)
}

/// Verify the exact bytes once. Present `info()` for approval, then move this same package into install.
pub fn prepare_package(
    reader: impl Read,
    trust: &[TrustedPublisher<'_>],
    limits: PackageLimits,
) -> Result<VerifiedPackage> {
    let bytes = read_limited(reader, limits.archive_bytes)?;
    let package_sha256 = hex::encode(Sha256::digest(&bytes));
    let mut files = unpack(&bytes, limits)?;
    let raw_manifest = files.get(MANIFEST).ok_or(Invalid("Missing manifest"))?;
    let m: Manifest = serde_json::from_slice(raw_manifest)?;
    validate_manifest(&m)?;
    let manifest = serde_json::from_slice(raw_manifest)?;
    let signing_key = verify_inventory(&mut files, &m, trust)?;
    let paths = std::iter::once(MANIFEST)
        .chain(std::iter::once(m.entry.as_str()))
        .chain(m.assets.iter().map(String::as_str));
    if !unique(paths.clone())
        || paths.clone().count() != files.len()
        || !paths.into_iter().all(|path| files.contains_key(path))
    {
        return Err(Invalid("Undeclared or missing plugin entry or resource"));
    }
    files.remove(MANIFEST);
    Ok(VerifiedPackage {
        info: PackageInfo {
            plugin_id: m.id,
            name: m.name,
            version: m.version,
            publisher: m.publisher,
            package_sha256,
            manifest,
        },
        entry: m.entry,
        signing_key,
        files,
    })
}
