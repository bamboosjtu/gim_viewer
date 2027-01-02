use super::*;
use std::io::Write;
use std::sync::atomic::AtomicU64;

pub(super) fn test_root() -> PathBuf {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let parent = crate::workspace_test_temp();
    loop {
        let seq = NEXT.fetch_add(1, Ordering::Relaxed);
        let root = parent.join(format!("source-m1-{}-{seq}", std::process::id()));
        match fs::create_dir(&root) {
            Ok(()) => return root,
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => panic!(
                "cannot create source test directory {}: {e}",
                root.display()
            ),
        }
    }
}

#[test]
fn parallel_source_tests_reserve_separate_directories() {
    const WORKERS: usize = 8;
    let start = std::sync::Barrier::new(WORKERS);
    let roots = std::thread::scope(|scope| {
        let workers: Vec<_> = (0..WORKERS)
            .map(|_| {
                scope.spawn(|| {
                    start.wait();
                    test_root()
                })
            })
            .collect();
        workers
            .into_iter()
            .map(|worker| worker.join().unwrap())
            .collect::<std::collections::HashSet<_>>()
    });
    assert_eq!(roots.len(), WORKERS);
    for root in roots {
        fs::remove_dir(root).expect("each caller must already own an empty directory");
    }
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
        project_source_batch(&root, id, &ranges, &flag).unwrap(),
        b"eco\0\xff"
    );
    assert!(prepared.meta.parser_version.is_empty() && source_committed(&prepared.meta));
    clean_imports(&root).unwrap();
    assert_eq!(list(&root).len(), 1);
    assert!(header(&root, id).unwrap().is_empty());
    let first = project_source_page(&root, id, 0, 1, &flag).unwrap();
    let next = project_source_page(&root, id, first[0].id, 2, &flag).unwrap();
    assert_eq!(
        (first[0].id, first[0].bytes, first[0].path.as_str()),
        (1, 4, "a/x.stl")
    );
    assert_eq!(next[0].path, "b/x.stl");
    assert_eq!(
        project_source_bytes(&root, id, 1, 1, 2, &flag).unwrap(),
        b"\xffA"
    );
    assert!(project_source_bytes(&root, id, 1, u64::MAX, 1, &flag).is_err());
    assert!(project_source_bytes(&root, id, 1, 3, 2, &flag).is_err());
    assert!(project_source_bytes(&root, id, 0, 0, 0, &flag).is_err());
    assert_eq!(
        project_source_bytes(&root, id, 3, 0, 0, &flag).unwrap(),
        Vec::<u8>::new()
    );
    assert!(project_source_page(&root, id, 3, 1, &flag)
        .unwrap()
        .is_empty());
    assert!(project_source_page(&root, id, 4, 1, &flag).is_err());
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
    let cancelled = AtomicBool::new(true);
    assert_eq!(
        ensure_project_sources(&root, id, &cancelled, false)
            .unwrap_err()
            .code,
        NativeErrorCode::Cancelled
    );
    assert_eq!(fs::read(&pack).unwrap(), b"damaged");
    ensure_project_sources(&root, id, &flag, false).unwrap();
    assert_eq!(
        project_source_bytes(&root, id, 1, 0, 4, &flag).unwrap(),
        b"\0\xffAB"
    );
    assert_eq!(
        fs::read(dir(&root, id).unwrap().join("source/original.gim")).unwrap(),
        bytes
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn damaged_directory_recovers_on_page_range_and_batch_reads() {
    let root = test_root();
    clean_imports(&root).unwrap();
    let flag = AtomicBool::new(false);
    let original = zip_entries();
    let prepared = prepare(&root, stage(&root, &original), &flag, |_, _, _| {}).unwrap();
    let id = &prepared.meta.id;
    let project = dir(&root, id).unwrap();
    let pack = source_store::pack_path(&project);
    let healthy = fs::read(&pack).unwrap();
    let mut damaged = healthy.clone();
    // Change only the recorded offset of the second entry. It still points
    // inside the payload, but no longer agrees with its contiguous neighbors.
    let footer = damaged.len() - source_pack::FOOTER;
    assert_eq!(&damaged[footer..footer + 8], b"GIMSRC01");
    let directory =
        u64::from_le_bytes(damaged[footer + 72..footer + 80].try_into().unwrap()) as usize;
    damaged[directory + source_pack::ROW] += 1;
    let ranges = [gim_native_core::MobileEntryRange {
        entry_id: 2,
        offset: 0,
        length: 6,
    }];
    fs::write(&pack, &damaged).unwrap();
    ensure_project_sources(&root, id, &flag, false).unwrap();
    assert_eq!(fs::read(&pack).unwrap(), damaged);
    assert_eq!(
        project_source_page(&root, id, 1, 1, &flag).unwrap()[0].path,
        "b/x.stl"
    );
    assert_eq!(fs::read(&pack).unwrap(), healthy);
    fs::write(&pack, &damaged).unwrap();
    assert_eq!(
        project_source_bytes(&root, id, 2, 0, 6, &flag).unwrap(),
        b"second"
    );
    assert_eq!(fs::read(&pack).unwrap(), healthy);
    fs::write(&pack, &damaged).unwrap();
    let barrier = std::sync::Barrier::new(4);
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| {
                barrier.wait();
                assert_eq!(
                    project_source_batch(&root, id, &ranges, &flag).unwrap(),
                    b"second"
                );
            });
        }
    });
    assert_eq!(fs::read(&pack).unwrap(), healthy);
    assert_eq!(
        fs::read(project.join("source/original.gim")).unwrap(),
        original
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn checksum_detects_payload_damage_and_rebuilds_from_original_source() {
    let root = test_root();
    clean_imports(&root).unwrap();
    let flag = AtomicBool::new(false);
    let original = zip_entries();
    let prepared = prepare(&root, stage(&root, &original), &flag, |_, _, _| {}).unwrap();
    let id = &prepared.meta.id;
    let project = dir(&root, id).unwrap();
    let pack = source_store::pack_path(&project);
    let healthy = fs::read(&pack).unwrap();
    let mut damaged = healthy.clone();
    damaged["a/x.stl".len()] = 1;
    fs::write(&pack, &damaged).unwrap();
    // A blocked entry read is an index error, so the source store rebuilds the
    // pack from the retained original instead of returning the damaged byte.
    assert_eq!(
        project_source_bytes(&root, id, 1, 0, 4, &flag).unwrap(),
        [0, 0xff, b'A', b'B']
    );
    assert_eq!(fs::read(&pack).unwrap(), healthy);
    assert_eq!(
        project_source_bytes(&root, id, 1, 4, 1, &flag)
            .unwrap_err()
            .code,
        NativeErrorCode::InvalidInput
    );
    let cancelled = AtomicBool::new(true);
    assert_eq!(
        ensure_project_sources(&root, id, &cancelled, true)
            .unwrap_err()
            .code,
        NativeErrorCode::Cancelled
    );
    assert_eq!(fs::read(&pack).unwrap(), healthy);
    assert_eq!(
        fs::read(project.join("source/original.gim")).unwrap(),
        original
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
    ensure_project_sources(&root, id, &flag, false).unwrap();
    assert_eq!(
        project_source_page(&root, id, 0, 4, &flag).unwrap().len(),
        3
    );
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
    for c in &cases {
        let bytes = fs::read(c["file"].as_str().unwrap()).unwrap();
        let project = prepare(&root, stage(&root, &bytes), &flag, |_, _, _| {}).unwrap();
        assert_eq!(project.meta.id, c["sha256"].as_str().unwrap());
        assert_eq!(project.meta.source_magic.as_deref(), c["magic"].as_str());
        ensure_project_sources(&root, &project.meta.id, &flag, false).unwrap();
        verify_range_receipt(&root, &project.meta.id, c, &flag);
        if c["checkRebuild"].as_bool() == Some(true) {
            ensure_project_sources(&root, &project.meta.id, &flag, true).unwrap();
            verify_range_receipt(&root, &project.meta.id, c, &flag);
        }
    }
    fs::remove_dir_all(root).unwrap();
}

fn verify_range_receipt(root: &Path, id: &str, c: &serde_json::Value, flag: &AtomicBool) {
    let mut paths = HashMap::new();
    let mut cursor = 0;
    let mut pages = 0;
    loop {
        let page = project_source_page(root, id, cursor, 256, flag).unwrap();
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
            root,
            id,
            paths[r["path"].as_str().unwrap()],
            r["offset"].as_u64().unwrap(),
            r["length"].as_u64().unwrap() as u32,
            flag,
        )
        .unwrap();
        assert_eq!(
            format!("{:x}", Sha256::digest(data)),
            r["sha256"].as_str().unwrap()
        );
    }
    println!(
        "source SHA {} magic {} entries {cursor} pages {pages} verified ranges {}",
        id,
        c["magic"].as_str().unwrap(),
        ranges.len()
    );
}
