use super::*;
use std::io::Write;

fn test_root() -> PathBuf {
    crate::workspace_test_temp().join(format!(
        "source-m1-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ))
}
fn stage(root: &Path, bytes: &[u8]) -> ImportFile {
    let dir = root.join("projects/.imports/copy");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("original.gim");
    fs::write(&path, bytes).unwrap();
    ImportFile {
        path: path.to_string_lossy().into(),
        name: "sample.gim".into(),
        size: bytes.len() as u64,
        sha256: format!("{:x}", Sha256::digest(bytes)),
    }
}
fn zip_entries() -> Vec<u8> {
    let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (path, data) in [
        ("a/x.stl", b"\x00\xffAB".as_slice()),
        ("b/x.stl", b"second"),
        ("d/empty.dev", b""),
    ] {
        writer
            .start_file(path, zip::write::SimpleFileOptions::default())
            .unwrap();
        writer.write_all(data).unwrap();
    }
    writer.finish().unwrap().into_inner()
}

#[test]
fn bare_sources_keep_bytes_and_publish_before_semantics() {
    let root = test_root();
    clean_imports(&root).unwrap();
    let bytes = zip_entries();
    let flag = AtomicBool::new(false);
    let prepared = prepare(&root, stage(&root, &bytes), &flag, |_, _, _| {}).unwrap();
    let id = &prepared.meta.id;
    assert_eq!(prepared.meta.source_magic.as_deref(), Some("zip"));
    let ranges = [
        gim_native_core::MobileEntryRange {
            entry_id: 2,
            offset: 1,
            length: 3,
        },
        gim_native_core::MobileEntryRange {
            entry_id: 1,
            offset: 0,
            length: 2,
        },
    ];
    assert_eq!(
        project_source_batch(&root, id, &ranges).unwrap(),
        b"eco\0\xff"
    );
    assert!(prepared.meta.parser_version.is_empty() && source_committed(&prepared.meta));
    clean_imports(&root).unwrap();
    assert_eq!(list(&root).len(), 1);
    assert!(header(&root, id).unwrap().is_empty());
    let first = project_source_page(&root, id, 0, 1).unwrap();
    let next = project_source_page(&root, id, first[0].id, 2).unwrap();
    assert_eq!(
        (first[0].id, first[0].bytes, first[0].path.as_str()),
        (1, 4, "a/x.stl")
    );
    assert_eq!(next[0].path, "b/x.stl");
    assert_eq!(project_source_bytes(&root, id, 1, 1, 2).unwrap(), b"\xffA");
    assert!(project_source_bytes(&root, id, 1, u64::MAX, 1).is_err());
    assert!(project_source_bytes(&root, id, 1, 3, 2).is_err());
    assert!(project_source_bytes(&root, id, 0, 0, 0).is_err());
    assert_eq!(
        project_source_bytes(&root, id, 3, 0, 0).unwrap(),
        Vec::<u8>::new()
    );
    assert!(project_source_page(&root, id, 3, 1).unwrap().is_empty());
    assert!(project_source_page(&root, id, 4, 1).is_err());
    set_project_route(&root, id, "equipment", Some("d/empty.dev")).unwrap();
    assert_eq!(
        read_meta(&root, id).unwrap().project_type.as_deref(),
        Some("equipment")
    );
    assert!(cached(&root, id).unwrap().is_none());
    assert!(text_entries(&root, id).is_err());
    assert!(commit(&root, id, serde_json::Value::Null).is_err());
    let pack = source_store::pack_path(&dir(&root, id).unwrap());
    fs::write(&pack, b"damaged").unwrap();
    assert_eq!(
        project_source_page(&root, id, 0, 1).unwrap_err().code,
        NativeErrorCode::IndexInvalid
    );
    let cancelled = AtomicBool::new(true);
    assert_eq!(
        ensure_project_sources(&root, id, &cancelled)
            .unwrap_err()
            .code,
        NativeErrorCode::Cancelled
    );
    assert_eq!(fs::read(&pack).unwrap(), b"damaged");
    ensure_project_sources(&root, id, &flag).unwrap();
    assert_eq!(
        project_source_bytes(&root, id, 1, 0, 4).unwrap(),
        b"\0\xffAB"
    );
    assert_eq!(
        fs::read(dir(&root, id).unwrap().join("source/original.gim")).unwrap(),
        bytes
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn gimpkgs_magic_matches_on_cold_warm_and_rebuild() {
    let root = test_root();
    clean_imports(&root).unwrap();
    let mut bytes = b"GIMPKGS".to_vec();
    bytes.extend(zip_entries());
    let flag = AtomicBool::new(false);
    let prepared = prepare(&root, stage(&root, &bytes), &flag, |_, _, _| {}).unwrap();
    let id = &prepared.meta.id;
    assert_eq!(header(&root, id).unwrap(), b"GIMPKGS");
    assert_eq!(
        prepare(&root, stage(&root, &bytes), &flag, |_, _, _| {})
            .unwrap()
            .duplicate,
        true
    );
    fs::remove_file(source_store::pack_path(&dir(&root, id).unwrap())).unwrap();
    ensure_project_sources(&root, id, &flag).unwrap();
    assert_eq!(project_source_page(&root, id, 0, 4).unwrap().len(), 3);
    fs::remove_dir_all(root).unwrap();
}

#[test]
#[ignore = "Local real GIM packages and independently decoded range receipts required"]
fn local_source_ranges_match_independent_decoder() {
    let manifest =
        std::env::var("GIM_MOBILE_SOURCE_RECEIPTS").expect("set GIM_MOBILE_SOURCE_RECEIPTS");
    let cases: Vec<serde_json::Value> =
        serde_json::from_slice(&fs::read(manifest).unwrap()).unwrap();
    assert!(!cases.is_empty());
    let root = test_root();
    clean_imports(&root).unwrap();
    let flag = AtomicBool::new(false);
    for c in cases {
        let bytes = fs::read(c["file"].as_str().unwrap()).unwrap();
        let project = prepare(&root, stage(&root, &bytes), &flag, |_, _, _| {}).unwrap();
        assert_eq!(project.meta.id, c["sha256"].as_str().unwrap());
        assert_eq!(project.meta.source_magic.as_deref(), c["magic"].as_str());
        ensure_project_sources(&root, &project.meta.id, &flag).unwrap();
        let mut paths = HashMap::new();
        let mut cursor = 0;
        let mut pages = 0;
        loop {
            let page = project_source_page(&root, &project.meta.id, cursor, 256).unwrap();
            if page.is_empty() {
                break;
            }
            pages += 1;
            for e in page {
                assert!(e.id > cursor);
                cursor = e.id;
                paths.insert(e.path, e.id);
            }
        }
        assert_eq!(cursor, c["count"].as_u64().unwrap());
        let ranges = c["ranges"].as_array().unwrap();
        assert!(!ranges.is_empty());
        for r in ranges {
            let data = project_source_bytes(
                &root,
                &project.meta.id,
                paths[r["path"].as_str().unwrap()],
                r["offset"].as_u64().unwrap(),
                r["length"].as_u64().unwrap() as u32,
            )
            .unwrap();
            assert_eq!(
                format!("{:x}", Sha256::digest(data)),
                r["sha256"].as_str().unwrap()
            );
        }
        println!(
            "source SHA {} magic {} entries {cursor} pages {pages} verified ranges {}",
            project.meta.id,
            project.meta.source_magic.unwrap(),
            ranges.len()
        );
    }
    fs::remove_dir_all(root).unwrap();
}
