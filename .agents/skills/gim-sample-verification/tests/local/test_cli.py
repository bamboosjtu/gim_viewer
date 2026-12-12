"""Black-box checks for archive input, CLI statuses and privacy."""

import hashlib
import importlib.util
import io
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

SKILL = Path(__file__).resolve().parents[2]
ROOT = next(p for p in SKILL.parents if (p / "AGENTS.md").is_file())
CLI = SKILL / "scripts/verify.py"
PRIVATE_NAME = "ConfidentialFixture"
CONTENT = {
    "project.cbm": "ENTITYNAME=F1System\nNAME=" + PRIVATE_NAME + "\nOBJECTMODELPOINTER=a.dev",
    "a.dev": "SOLIDMODELS.NUM=1\nSOLIDMODEL0=b.phm",
    "b.phm": "SOLIDS.NUM=1\nSOLIDS0=c.mod",
    "c.mod": '<Device><Entities><Entity ID="1"><Sphere R="12"/></Entity></Entities></Device>',
}


def zipped(entries=CONTENT):
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as archive:
        for path, content in entries.items():
            archive.writestr(path, content)
    return data.getvalue()


class CLIContracts(unittest.TestCase):
    def setUp(self):
        (ROOT / "tmp").mkdir(exist_ok=True)
        temp = tempfile.TemporaryDirectory(dir=ROOT / "tmp")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.gim = self.root / (PRIVATE_NAME + ".gim")
        self.gim.write_bytes(b"GIMPKGS".ljust(776, b"\0") + zipped())

    def command(self, *args, code=0, exe=None):
        env = dict(
            os.environ,
            TEMP=str(self.root),
            TMP=str(self.root),
            TMPDIR=str(self.root),
            GIM_AUDIT_PYTHON=sys.executable,
            PYTHONIOENCODING="utf-8",
        )
        prefix = exe or [sys.executable, "-B", str(CLI)]
        p = subprocess.run(
            [*prefix, *map(str, args)], cwd=self.root, env=env, capture_output=True, timeout=45
        )
        self.assertEqual(p.returncode, code, (p.stdout, p.stderr))
        result = json.loads(p.stdout)
        self.assertNotIn(PRIVATE_NAME, p.stdout.decode())
        if "summary" in result:
            text = (ROOT / result["summary"]).read_text(encoding="utf-8")
            self.assertNotIn(PRIVATE_NAME, text)
            self.assertNotIn(str(self.root), text)
            result["data"] = json.loads(text)
        return result

    def test_prefix_and_bare_zip_and_partial(self):
        probe = self.command("probe", self.gim)
        self.assertEqual(probe["data"]["source"]["offset"], 776)
        s = self.command("scan", self.gim)
        self.assertEqual(s["status"], "PASS")
        self.assertEqual(
            s["data"]["source"]["sha256"], hashlib.sha256(self.gim.read_bytes()).hexdigest()
        )
        self.gim.write_bytes(zipped())
        other = self.command("scan", self.gim)
        self.assertEqual(other["data"]["source"]["offset"], 0)
        self.assertEqual(s["data"]["inventorySha256"], other["data"]["inventorySha256"])
        self.gim.write_bytes(
            b"GIMPKGT".ljust(784, b"\0") + zipped({"project.cbm": "SUBSYSTEM=missing.cbm"})
        )
        row = self.command("scan", self.gim, code=2)
        self.assertEqual(row["data"]["project"], "line")
        self.assertEqual(row["data"]["gaps"], {"missing-reference": 1})
        p = ROOT / row["private"]
        self.assertEqual(self.command("compare", p, p, code=2)["status"], "MATCH_PARTIAL")

    def test_mismatched_sha_and_structural_errors(self):
        r = self.command("scan", self.gim, "--expect-sha256", "0" * 64, code=1)
        self.assertEqual(r["reason"], "source-sha-mismatch")
        self.assertFalse((ROOT / r["private"] / "snapshot.json").exists())
        for invalid in [
            b"",
            b"GIMPKGS",
            b"GIMPKGTPK\x03\x04bad",
            zipped({"a.dev": "", "A.DEV": ""}),
            zipped({"../outside": ""}),
            zipped({"a\\..\\out": ""}),
        ]:
            self.gim.write_bytes(invalid)
            self.assertEqual(self.command("scan", self.gim, code=1)["status"], "ERROR")
        link = zipfile.ZipInfo("link")
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        self.gim.write_bytes(zipped({link: "target"}))
        self.assertEqual(self.command("scan", self.gim, code=1)["reason"], "unsupported-zip-entry")

    def test_compare_expectations_and_truncated_detail(self):
        baseline = self.command("scan", self.gim)
        candidate = self.command("scan", self.gim)
        left = ROOT / baseline["private"]
        right = ROOT / candidate["private"]
        self.assertEqual(self.command("compare", left, right / "snapshot.json")["status"], "MATCH")
        expected = self.root / "oracle.json"
        source = baseline["data"]["source"]
        oracle = {
            "version": "gim-static-v1",
            "project": "substation",
            "source": source,
            "status": "PASS",
            "metrics": {"uniqueDev": 1, "leafOccurrences": 1, "entityDeclarations": 1},
            "gaps": {},
        }
        expected.write_text(json.dumps(oracle), encoding="utf-8")
        self.assertEqual(self.command("check", left, expected)["status"], "MATCH")
        oracle["metrics"]["uniqueDev"] = 2
        expected.write_text(json.dumps(oracle), encoding="utf-8")
        self.assertEqual(self.command("check", left, expected, code=1)["status"], "DIFFERENT")
        self.gim.write_bytes(zipped())
        other = ROOT / self.command("scan", self.gim)["private"]
        self.assertEqual(self.command("compare", left, other, code=3)["status"], "INCOMPARABLE")
        (right / "facts.jsonl").write_text("", encoding="utf-8")
        self.assertEqual(self.command("compare", left, right, code=1)["reason"], "facts-damaged")
        snapshot = left / "snapshot.json"
        snapshot.write_text(snapshot.read_text().replace('"PASS"', '"PARTIAL"'))
        self.assertEqual(self.command("compare", left, right, code=1)["reason"], "snapshot-damaged")

    def test_no_reuse_or_output_within_input(self):
        result = self.command("scan", self.gim)
        existing = (ROOT / result["summary"]).parent
        self.assertEqual(
            self.command("scan", self.gim, "--out", existing, code=1)["reason"],
            "output-already-exists",
        )
        self.assertEqual(
            self.command("scan", self.gim, "--out", self.root / "bad", code=1)["reason"],
            "invalid-output-location",
        )
        self.assertEqual(
            self.command("scan", ROOT / "tmp", code=1)["reason"], "overlapping-input-output"
        )

    def test_batch_continues_after_bad_entry(self):
        registry = self.root / "registry.json"
        sha = hashlib.sha256(self.gim.read_bytes()).hexdigest()
        registry.write_text(
            json.dumps(
                {
                    "samples": [
                        {"path": "missing.gim", "sourceSha256": sha},
                        {"path": self.gim.name, "sourceSha256": sha},
                    ]
                }
            ),
            encoding="utf-8",
        )
        report = self.command("batch", registry, code=1)
        self.assertEqual([r["status"] for r in report["data"]["results"]], ["ERROR", "PASS"])

    @unittest.skipUnless(importlib.util.find_spec("py7zr"), "py7zr required for 7z coverage")
    def test_embedded_and_bare_7z(self):
        import py7zr

        buffer = io.BytesIO()
        with py7zr.SevenZipFile(buffer, "w") as archive:
            for file, text in CONTENT.items():
                archive.writestr(text.encode(), file)
        for offset in (0, 784):
            head = b"GIMPKGS".ljust(offset, b"\0") if offset else b""
            self.gim.write_bytes(head + buffer.getvalue())
            report = self.command("scan", self.gim)
            self.assertEqual(report["data"]["source"]["offset"], offset)
            self.assertEqual(report["data"]["metrics"]["files"], 4)

    @unittest.skipUnless(
        shutil.which("pwsh") or shutil.which("powershell"), "PowerShell unavailable"
    )
    def test_powershell_forwards_exit_code_and_paths(self):
        shell = shutil.which("pwsh") or shutil.which("powershell")
        exe = [shell, "-NoProfile", "-NonInteractive", "-File", str(CLI.with_suffix(".ps1"))]
        self.assertEqual(self.command("probe", self.gim, exe=exe)["status"], "DETECTED")
        wrong = self.command("scan", self.gim, "--expect-sha256", "f" * 64, exe=exe, code=1)
        self.assertEqual(wrong["reason"], "source-sha-mismatch")
