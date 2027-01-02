"""Run the desktop and native regression tests that need private L1 inputs."""

import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
DESKTOP = ROOT / "desktop"
sys.path.insert(0, str(ROOT / ".agents/skills/gim-sample-verification/scripts"))
from gimcheck.containers import open_input, probe


def sample_paths():
    for registry, names in [
        ("substation01-04.json", ["substation01", "substation02"]),
        ("line01-06.json", [f"line{i:02}" for i in range(1, 7)]),
    ]:
        path = ROOT / "benchmarks/l1" / registry
        rows = json.loads(path.read_text(encoding="utf8"))["samples"]
        for name in names:
            folder = "lines" if name.startswith("line") else "substations"
            source = ROOT / "demo" / folder / (name + ".gim")
            row, = [r for r in rows if (path.parent / r["path"]).resolve() == source]
            yield source, row["sourceSha256"]


def range_checks(files, open_entry):
    # Exercise start, interior and end reads without using the native reader as an oracle.
    checks = []
    for ext in (".cbm", ".ifc", ".mod", ".dev", ".fam", ".phm", ".stl"):
        sizes = {k: v[1] for k, v in files.items() if k.lower().endswith(ext) and v[1]}
        if not sizes:
            continue
        name = max(sizes, key=sizes.get)
        size = sizes[name]
        length = min(size, 1024)
        for offset in sorted({0, (size - length) // 2, size - length}):
            with open_entry(name) as stream:
                stream.seek(offset)
                data = stream.read(length)
            if len(data) != length:
                raise ValueError("Short read in reference decoder")
            checks.append(dict(path=name, offset=offset, length=length,
                               sha256=hashlib.sha256(data).hexdigest()))
    if not checks:
        raise ValueError("No reference ranges")
    return checks


def prepare_samples(scratch):
    cases = []
    for source, sha in sample_paths():
        if source.stem.startswith("line") and source.stem != "line02":
            with source.open("rb") as stream:
                if probe(stream)["sha256"] != sha:
                    raise ValueError(f"Unregistered contents for {source.stem}")
            continue
        with open_input(source, scratch, sha) as (identity, inventory, open_entry):
            files = inventory.files
            checks = range_checks(files, open_entry)
            cases.append(dict(file=str(source), sha256=sha, magic=identity["magic"],
                              count=len(files), ranges=checks, checkRebuild=True))
            print(f"{source.stem}: {len(files)} files, {len(checks)} ranges", flush=True)
            if source.stem == "line02":
                continue
            extensions = (".mod",)
            if source.stem == "substation01":
                shutil.copyfile(source, scratch / "sample.gim")
                extensions += (".cbm", ".fam", ".phm", ".dev", ".stl")
            dest = scratch / source.stem
            for name in files:
                if not name.lower().endswith(extensions):
                    continue
                target = dest / name
                if not target.resolve().is_relative_to(dest) or any(
                    Path(p).is_reserved() or p.endswith((" ", ".")) for p in Path(name).parts
                ):
                    raise ValueError("Unsafe sample entry")
                target.parent.mkdir(parents=True, exist_ok=True)
                with open_entry(name) as stream, target.open("xb") as out:
                    shutil.copyfileobj(stream, out)
    (scratch / "receipts.json").write_text(json.dumps(cases), encoding="utf8")


def run_frontend(scratch):
    report = scratch / "vitest.json"
    subprocess.run([
        "node", "node_modules/vitest/vitest.mjs", "run",
        "src/gim/geometry/__tests__/xmlModWorkerParser.test.ts",
        "src/services/dev-geometry/__tests__/devGeometryGate.test.ts",
        "--minWorkers=1", "--maxWorkers=1", "--reporter=json", f"--outputFile={report}",
    ], cwd=DESKTOP, check=True)
    results = json.loads(report.read_text(encoding="utf8"))
    tests = [t for suite in results["testResults"] for t in suite["assertionResults"]
             if t["title"].startswith(("substation01 ", "substation02 "))]
    if len(tests) != 3 or any(t["status"] != "passed" for t in tests):
        raise RuntimeError("Expected all three local geometry tests to pass")
    print(f"Vitest: {results['numPassedTests']} passed including all local cases", flush=True)


def run_rust(crate, name, ignored=True):
    args = ["cargo", "test", "--locked", "--lib", name, "--"]
    if ignored:
        args.append("--ignored")
    result = subprocess.run(args, cwd=ROOT / crate, stdout=subprocess.PIPE, text=True,
                            encoding="utf8", errors="replace")
    print(result.stdout, flush=True)
    result.check_returncode()
    if "test result: ok. 1 passed;" not in result.stdout:
        raise RuntimeError(f"Expected exactly one passing Rust test for {name}")


def main():
    tmp = ROOT / "tmp"
    tmp.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=tmp, prefix="local-samples-") as folder:
        scratch = Path(folder)
        os.environ.update(
            TEMP=folder, TMP=folder, TMPDIR=folder,
            GIM_VERIFY_SUBSTATION01="1", GIM_VERIFY_SUBSTATION02_LOCAL="1",
            GIM_SUBSTATION01_ROOT=str(scratch / "substation01"),
            GIM_SUBSTATION02_ROOT=str(scratch / "substation02"),
            GIM_DEV_VALIDATION_OUT=str(scratch / "out"),
            GIM_VALIDATION_SAMPLE=str(scratch / "sample.gim"),
            GIM_MOBILE_SOURCE_RECEIPTS=str(scratch / "receipts.json"),
        )
        prepare_samples(scratch)
        run_frontend(scratch)
        run_rust("crates/gim-native-core", "extracts_real_line02_sample")
        run_rust("desktop/src-tauri", "unchanged_registration_remains_read_only_with_reserved_wal_writer", False)
        run_rust("desktop/src-tauri", "local_report_publication_and_cancellation")
        run_rust("app/src-tauri", "six_native_imports_deduplicate_and_remove_all_artifacts")
        run_rust("app/src-tauri", "local_source_ranges_match_independent_decoder")


if __name__ == "__main__":
    main()
