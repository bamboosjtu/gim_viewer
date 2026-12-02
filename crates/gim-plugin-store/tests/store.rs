use std::collections::BTreeMap;
use std::io::{Cursor, Write};
use std::path::Path;

use ed25519_dalek::{Signer, SigningKey};
use gim_plugin_store::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

const ID: &str = "sample.notes";
const PUBLISHER: &str = "Fixture publisher";

fn signing_key() -> SigningKey {
    SigningKey::from_bytes(&[41; 32])
}

fn limits() -> PackageLimits {
    PackageLimits {
        archive_bytes: 100_000,
        entry_bytes: 20_000,
        total_bytes: 50_000,
        entries: 12,
    }
}

fn trust(key: &SigningKey) -> TrustedPublisher<'static> {
    TrustedPublisher {
        plugin_id: ID,
        publisher: PUBLISHER,
        public_key: key.verifying_key().to_bytes(),
    }
}

fn declaration(version: &str) -> Value {
    json!({
        "hostApi":1,"id":ID,"name":"Notes","publisher":PUBLISHER,"version":version,
        "entry":"lib/entry.cjs","assets":["assets/note.txt"],"capabilities":["resources"],
        "domains":[],"settings":[],"datasets":[]
    })
}

fn source(m: Value, content: &[u8]) -> BTreeMap<String, Vec<u8>> {
    BTreeMap::from([
        ("manifest.json".into(), serde_json::to_vec(&m).unwrap()),
        ("lib/entry.cjs".into(), b"module.exports = {};".to_vec()),
        ("assets/note.txt".into(), content.to_vec()),
    ])
}

fn sign(files: &mut BTreeMap<String, Vec<u8>>, key: &SigningKey) {
    let items: Vec<_> = files
        .iter()
        .map(|(path, data)| json!({"path":path,"sha256":hex::encode(Sha256::digest(data))}))
        .collect();
    let inventory = serde_json::to_vec(&json!({"files":items})).unwrap();
    let message = [SIGNED_PREFIX, inventory.as_slice()].concat();
    files.insert("integrity.json".into(), inventory);
    files.insert(
        "signature.ed25519".into(),
        key.sign(&message).to_bytes().to_vec(),
    );
}

fn zip(files: BTreeMap<String, Vec<u8>>, symlink: bool) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for (name, bytes) in files {
        writer.start_file(name, options).unwrap();
        writer.write_all(&bytes).unwrap();
    }
    if symlink {
        writer
            .add_symlink("link", "manifest.json", options)
            .unwrap();
    }
    writer.finish().unwrap().into_inner()
}

fn fixture(version: &str, bytes: &[u8], key: &SigningKey) -> Vec<u8> {
    let mut files = source(declaration(version), bytes);
    sign(&mut files, key);
    zip(files, false)
}

fn prepare(bytes: &[u8]) -> Result<VerifiedPackage> {
    prepare_package(bytes, &[trust(&signing_key())], limits())
}

fn workspace_temp() -> tempfile::TempDir {
    let parent = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tmp/plugin-store-tests");
    std::fs::create_dir_all(&parent).unwrap();
    tempfile::tempdir_in(parent).unwrap()
}

#[test]
fn installation_survives_restart_and_rollback_revokes_old_instances() {
    let dir = workspace_temp();
    let db = dir.path().join("plugins.sqlite");
    let v1 = fixture("1", b"first", &signing_key());
    let v2 = fixture("2", b"second", &signing_key());
    let verified = prepare(&v1).unwrap();
    assert_eq!(
        verified.info().package_sha256,
        hex::encode(Sha256::digest(&v1))
    );
    let mut store = PluginStore::open(&db).unwrap();
    let fresh = store.install(verified).unwrap();
    assert!(!fresh.enabled);
    assert!(store.read_entry(&fresh).is_err());
    let enabled = store.set_enabled(&fresh, true).unwrap();
    assert_eq!(
        store.read_asset(&enabled, "assets/note.txt").unwrap(),
        b"first"
    );
    assert!(store.read_asset(&enabled, "manifest.json").is_err());
    assert!(store.read_asset(&enabled, "lib/entry.cjs").is_err());
    drop(store);

    let mut store = PluginStore::open(&db).unwrap();
    assert_eq!(
        store.list().unwrap()[0].installation_id,
        enabled.installation_id
    );
    assert_eq!(
        store.install(prepare(&v1).unwrap()).unwrap().revision,
        enabled.revision
    );
    let next = store.install(prepare(&v2).unwrap()).unwrap();
    assert!(next.enabled && next.can_rollback);
    assert_eq!(
        store.read_asset(&next, "assets/note.txt").unwrap(),
        b"second"
    );
    assert!(store.read_entry(&enabled).is_err());
    assert!(store.rollback(&enabled).is_err());
    let recovered = store.rollback(&next).unwrap();
    assert_eq!(recovered.package.version, "1");
    assert!(store.read_entry(&enabled).is_err());
    assert_eq!(
        store.read_asset(&recovered, "assets/note.txt").unwrap(),
        b"first"
    );
    assert!(store.rollback(&recovered).is_err());
    let disabled = store.set_enabled(&recovered, false).unwrap();
    assert!(store.read_entry(&recovered).is_err());
    store.uninstall(&disabled).unwrap();
    assert!(store.list().unwrap().is_empty());
    let installed_again = store.install(prepare(&v1).unwrap()).unwrap();
    assert_ne!(installed_again.installation_id, disabled.installation_id);
    assert!(store.uninstall(&disabled).is_err());
}

#[test]
fn wrong_publisher_same_version_and_injected_write_failure_preserve_the_previous_release() {
    let dir = workspace_temp();
    let db = dir.path().join("plugins.sqlite");
    let mut store = PluginStore::open(&db).unwrap();
    let first = store
        .install(prepare(&fixture("1", b"one", &signing_key())).unwrap())
        .unwrap();
    assert!(store
        .install(prepare(&fixture("1", b"changed", &signing_key())).unwrap())
        .is_err());
    let another = SigningKey::from_bytes(&[42; 32]);
    let second = fixture("2", b"two", &another);
    assert!(prepare(&second).is_err());
    let independently_trusted =
        prepare_package(second.as_slice(), &[trust(&another)], limits()).unwrap();
    assert!(store.install(independently_trusted).is_err());
    let connection = rusqlite::Connection::open(&db).unwrap();
    connection.execute_batch("CREATE TRIGGER fail_write BEFORE INSERT ON files BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
    let next = fixture("2", b"two", &signing_key());
    assert!(store.install(prepare(&next).unwrap()).is_err());
    assert_eq!(store.get(ID).unwrap().unwrap().revision, first.revision);
    assert_eq!(
        connection
            .query_row("SELECT COUNT(*) FROM releases", [], |row| row
                .get::<_, usize>(0))
            .unwrap(),
        1
    );
    connection
        .execute_batch("DROP TRIGGER fail_write;")
        .unwrap();
    assert!(store.install(prepare(&next).unwrap()).is_ok());
}

#[test]
fn archive_rejects_tampering_links_unsafe_paths_and_public_identity_mismatch() {
    let key = signing_key();
    let mut files = source(declaration("1"), b"note");
    sign(&mut files, &key);
    let good = zip(files.clone(), false);
    let wrong = TrustedPublisher {
        plugin_id: "another",
        ..trust(&key)
    };
    assert!(prepare_package(good.as_slice(), &[wrong], limits()).is_err());
    let wrong = TrustedPublisher {
        publisher: "Other",
        ..trust(&key)
    };
    assert!(prepare_package(good.as_slice(), &[wrong], limits()).is_err());
    assert!(prepare(&zip(files.clone(), true)).is_err());
    for bad in [
        "../x",
        "/absolute",
        "a\\b",
        "assets/NOTE.txt",
        "assets",
        "assets/NUL",
        "assets/module.node",
    ] {
        let mut damaged = files.clone();
        damaged.insert(bad.into(), vec![1]);
        assert!(prepare(&zip(damaged, false)).is_err(), "{bad}");
    }
    for bad in [
        "manifest.json",
        "lib/entry.cjs",
        "assets/note.txt",
        "integrity.json",
        "signature.ed25519",
    ] {
        let mut damaged = files.clone();
        damaged.get_mut(bad).unwrap()[0] ^= 1;
        assert!(prepare(&zip(damaged, false)).is_err(), "{bad}");
    }
    let mut incompatible = declaration("1");
    incompatible["hostApi"] = json!(2);
    let mut bad = source(incompatible, b"x");
    sign(&mut bad, &key);
    assert!(prepare(&zip(bad, false)).is_err());
}

#[test]
fn individual_and_aggregate_limits_apply_before_activation() {
    let bytes = fixture("1", b"x", &signing_key());
    for policy in [
        PackageLimits {
            archive_bytes: bytes.len() as u64 - 1,
            ..limits()
        },
        PackageLimits {
            entries: 4,
            ..limits()
        },
        PackageLimits {
            entry_bytes: 20,
            ..limits()
        },
        PackageLimits {
            total_bytes: 300,
            ..limits()
        },
    ] {
        assert!(prepare_package(bytes.as_slice(), &[trust(&signing_key())], policy).is_err());
    }
    assert!(prepare(&bytes).is_ok());
}

#[test]
fn a_stale_caller_cannot_disable_an_updated_plugin() {
    let dir = workspace_temp();
    let db = dir.path().join("plugins.sqlite");
    let mut first = PluginStore::open(&db).unwrap();
    let mut second = PluginStore::open(&db).unwrap();
    let initial = first
        .install(prepare(&fixture("1", b"x", &signing_key())).unwrap())
        .unwrap();
    let active = second.set_enabled(&initial, true).unwrap();
    assert!(first.set_enabled(&initial, false).is_err());
    assert!(first.read_entry(&initial).is_err());
    assert!(first.read_entry(&active).is_ok());
}

#[test]
fn a_signed_archive_must_match_the_manifest_exactly() {
    let key = signing_key();
    let mut extra = source(declaration("1"), b"text");
    extra.insert("assets/other.txt".into(), b"extra".to_vec());
    sign(&mut extra, &key);
    assert!(prepare(&zip(extra, false)).is_err());
    let mut missing = source(declaration("1"), b"text");
    missing.remove("assets/note.txt");
    sign(&mut missing, &key);
    assert!(prepare(&zip(missing, false)).is_err());
}

#[test]
fn resource_reads_require_the_capability_and_an_active_revision() {
    let mut manifest = declaration("1");
    manifest["capabilities"] = json!([]);
    let mut files = source(manifest, b"label");
    sign(&mut files, &signing_key());
    let db = workspace_temp();
    let mut store = PluginStore::open(db.path().join("plugins.sqlite")).unwrap();
    let plugin = store.install(prepare(&zip(files, false)).unwrap()).unwrap();
    let enabled = store.set_enabled(&plugin, true).unwrap();
    assert!(store.read_entry(&enabled).is_ok());
    assert!(store.read_asset(&enabled, "assets/note.txt").is_err());
}

#[test]
fn configuration_is_scoped_sealed_and_replaced_atomically() {
    let mut m = declaration("1");
    m["settings"] = json!([
        {"key":"account","label":"Account","type":"text","scope":"installation","required":true},
        {"key":"credential","label":"Credential","type":"secret","scope":"installation","required":true},
        {"key":"group","label":"Group","type":"text","scope":"project","required":true,
            "constraints":{"length":4,"asciiAlphanumeric":true}}
    ]);
    let mut files = source(m, b"text");
    sign(&mut files, &signing_key());
    let package = zip(files, false);
    let dir = workspace_temp();
    let path = dir.path().join("plugins.sqlite");
    let mut store = PluginStore::open(&path).unwrap();
    let first = store.install(prepare(&package).unwrap()).unwrap();
    let sha = "a".repeat(64);
    let other = "b".repeat(64);
    let pair = |k: &str, v: &str| (k.to_string(), v.to_string());
    let all = BTreeMap::from([
        pair("account", "test"),
        pair("credential", "fixture-value"),
        pair("group", "0bCd"),
    ]);
    store
        .save_settings(&first, Some(&sha), &all, |aad, secret| {
            assert!(aad.ends_with("::credential"));
            assert_eq!(secret, "fixture-value");
            Ok(vec![5, 2, 9])
        })
        .unwrap();
    assert!(store.settings(&first, Some(&sha)).is_err());
    let get = |store: &PluginStore| store.get(ID).unwrap().unwrap();
    let saved = get(&store);
    let view = store.settings(&saved, Some(&sha)).unwrap();
    assert_eq!(view.values.get("group").unwrap(), "0bCd");
    assert_eq!(view.stored_secrets, ["credential"]);
    assert!(!view.values.contains_key("credential"));
    assert!(!store
        .settings(&saved, Some(&other))
        .unwrap()
        .values
        .contains_key("group"));
    assert!(store
        .runtime_settings(&saved, Some(&sha), |_, _| panic!())
        .is_err());
    let account_change = BTreeMap::from([pair("account", "another")]);
    assert!(store
        .save_settings(&saved, None, &account_change, |_, _| panic!())
        .is_err());
    assert!(store
        .save_settings(&saved, Some(&sha), &all, |_, _| Err(StoreError::Invalid(
            "no key"
        )))
        .is_err());
    assert!(store
        .save_settings(
            &saved,
            Some(&sha),
            &BTreeMap::from([pair("group", "abc")]),
            |_, _| panic!()
        )
        .is_err());
    assert_eq!(get(&store).revision, saved.revision);
    let running = store.set_enabled(&saved, true).unwrap();
    let runtime = store
        .runtime_settings(&running, Some(&sha), |aad, cipher| {
            assert!(aad.ends_with("::credential"));
            assert_eq!(cipher, [5, 2, 9]);
            Ok("synthetic".into())
        })
        .unwrap();
    assert_eq!(runtime["credential"], "synthetic");
    store.clear_project_settings(&sha).unwrap();
    let current = get(&store);
    assert!(!store
        .settings(&current, Some(&sha))
        .unwrap()
        .values
        .contains_key("group"));
    assert!(store
        .settings(&current, None)
        .unwrap()
        .values
        .contains_key("account"));
    store.uninstall(&current).unwrap();
    let connection = rusqlite::Connection::open(path).unwrap();
    assert_eq!(
        connection
            .query_row("SELECT COUNT(*) FROM plugin_settings", [], |row| row
                .get::<_, usize>(0))
            .unwrap(),
        0
    );
}

#[test]
fn independently_provisioned_trust_file_uses_the_raw_key_fingerprint() {
    let key = signing_key().verifying_key().to_bytes();
    let file = PublisherTrustFile::parse(
        &serde_json::to_vec(
            &json!({"pluginId":ID,"publisher":PUBLISHER,"publicKey":hex::encode(key)}),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(file.binding().unwrap().public_key, key);
    assert_eq!(
        file.fingerprint().unwrap(),
        hex::encode(Sha256::digest(key))
    );
    assert!(PublisherTrustFile::parse(b"{}").is_err());
}
