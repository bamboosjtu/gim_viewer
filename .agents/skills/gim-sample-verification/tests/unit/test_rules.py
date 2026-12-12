"""Pure contracts. The real archives and directory/CLI fixtures are local-only."""

import io
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))

from gimcheck.containers import (
    HEAD,
    SIGNATURES,
    InvalidInput,
    Inventory,
    locate,
    member,
)
from gimcheck.evidence import VERSION, Evidence, check, compare
from gimcheck.ifc import ExpressIds, argument_refs, statements
from gimcheck.models import transformed
from gimcheck.source import IDENTITY, Index, color, matrix, numbers, product


class Rules(unittest.TestCase):
    def test_signatures_include_seventh_byte_and_last_legal_offset(self):
        for magic in (b"GIMPKGS", b"GIMPKGT", b"GIMPKG"):
            for fmt, sig in SIGNATURES.items():
                for offset in (len(magic), 776, 784, HEAD):
                    result = locate(magic.ljust(offset, b"\0") + sig)
                    self.assertEqual(result, dict(magic=magic.decode(), offset=offset, format=fmt))
        for fmt, sig in SIGNATURES.items():
            self.assertEqual(locate(sig), dict(magic=None, offset=0, format=fmt))
        self.assertEqual(locate(b"GIMPKGS" + SIGNATURES["zip"] + SIGNATURES["7z"])["format"], "zip")
        for invalid in [
            b"",
            b"GIMPK",
            b"GIMPKGS",
            b"noise" + SIGNATURES["zip"],
            b"GIMPKGT".ljust(HEAD + 1, b".") + SIGNATURES["7z"],
        ]:
            with self.assertRaises(InvalidInput):
                locate(invalid)

    def test_entry_names_and_resource_budgets(self):
        for name in [
            "../escape",
            "/absolute",
            "a//b",
            "a/./b",
            "a\\..\\b",
            "x:y",
            "bad\0name",
            "x/" * 260 + "f",
        ]:
            with self.assertRaises(InvalidInput):
                member(name)
        inv = Inventory(1)
        inv.add("nested/file", 2)
        with self.assertRaisesRegex(InvalidInput, "duplicate-entry"):
            inv.add("NESTED\\file", 1)
        with self.assertRaisesRegex(InvalidInput, "unpacked-size-limit"):
            inv.add("other", 999)
        with self.assertRaisesRegex(InvalidInput, "entry-limit"):
            Inventory().add("huge", 2**31)

    def test_owner_relative_and_global_candidates(self):
        index = Index(["a/Many.FAM", "b/many.fam", "else/U.ifc", "X.mod", "b/X.mod"])
        self.assertEqual(index.candidates("a/one.dev", "many.FAM"), ["a/Many.FAM"])
        self.assertEqual(index.candidates("a/one.dev", "..\\b\\Many.FAM"), ["b/many.fam"])
        self.assertEqual(index.candidates("one.dev", "many.FAM"), ["a/Many.FAM", "b/many.fam"])
        self.assertEqual(index.candidates("a/one.dev", "u.ifc$"), ["else/U.ifc"])
        self.assertEqual(index.candidates("b/t.phm", "x.mod"), ["b/X.mod"])
        self.assertEqual(index.candidates("b/t.phm", "missing"), [])

    def test_column_major_composition_and_singular_inputs(self):
        parent = (*IDENTITY[:12], 10, 0, 0, 1)
        child = (-2, *IDENTITY[1:])
        self.assertEqual(product(parent, child)[12], 10)
        self.assertEqual(product(child, parent)[12], -20)
        self.assertEqual(
            transformed([[0, 1], [0, 1], [0, 1]], product(parent, child)), [[8, 10], [0, 1], [0, 1]]
        )
        self.assertEqual(matrix(",".join(map(str, child))), child)
        self.assertIsNone(matrix(",".join(["0"] * 16)))
        self.assertIsNone(numbers("1,nan,0", 3))
        self.assertIsNone(numbers("inf,1,2", 3))

    def test_alpha_uses_file_scale_and_zero_sentinel(self):
        self.assertEqual(color([1, 2, 3, 0], 255)["opacity"], 1)
        self.assertEqual(color([1, 2, 3, 50], 100)["opacity"], 0.5)
        self.assertAlmostEqual(color([1, 2, 3, 50], 128)["opacity"], 50 / 255)

    def test_step_quoted_references_are_not_links(self):
        data = io.BytesIO(b"/*skip;*/ #1=IFCTEXT('x;''y');\n#2=IFCTEXT('/*;*/');")
        self.assertEqual(list(statements(data)), [b"#1=IFCTEXT('x;''y')", b"#2=IFCTEXT('/*;*/')"])
        self.assertEqual(argument_refs(b"'#1',(#2,#3),$,#4"), [[], [2, 3], [], [4]])
        with self.assertRaises(ValueError):
            list(statements(io.BytesIO(b"#1=IFCTEXT('bad")))

    def test_sparse_express_ids_do_not_mask_duplicates_or_unseen_ids(self):
        ids = ExpressIds()
        for key in [1, 4095, 4096, 9_999_999_999]:
            self.assertTrue(ids.add(key))
            self.assertTrue(ids.unique(key))
        self.assertFalse(ids.add(4096))
        self.assertFalse(ids.unique(4096))
        self.assertFalse(ids.unique(42))
        self.assertEqual(len(ids.pages), 3)
        self.assertEqual(ids.count, 4)

    def test_digest_detects_equal_counts_changed_evidence(self):
        def snap(m):
            ev = Evidence(io.BytesIO())
            ev.fact("placement", matrix=m)
            return ev.snapshot({"kind": "directory", "sha256": "a" * 64}, "equipment")

        self.assertEqual(compare(snap([1]), snap([2]))["status"], "DIFFERENT")
        self.assertEqual(compare(snap([1]), snap([1]))["status"], "MATCH")
        self.assertEqual(compare(snap([1]), dict(snap([1]), source={}))["status"], "INCOMPARABLE")
        partial = dict(snap([1]), status="PARTIAL", gaps={"missing-reference": 1})
        self.assertEqual(compare(partial, partial)["status"], "MATCH_PARTIAL")
        self.assertEqual(
            compare(partial, dict(partial, gaps={"reference-cycle": 1}))["status"], "DIFFERENT"
        )

    def test_oracle_needs_identity_gaps_and_explicit_assertions(self):
        source = dict(kind="archive", sha256="a" * 64)
        snapshot = Evidence(io.BytesIO()).snapshot(source, "line")
        snapshot["metrics"] = {"files": 4}
        oracle = {
            "version": VERSION,
            "status": "PASS",
            "source": source,
            "gaps": {},
            "metrics": {"files": 4},
        }
        self.assertEqual(check(snapshot, oracle)["status"], "MATCH")
        self.assertEqual(check(snapshot, dict(oracle, metrics={"files": 3}))["status"], "DIFFERENT")
        self.assertEqual(
            check(snapshot, dict(oracle, source={"kind": "archive"}))["status"], "INCOMPARABLE"
        )
        with self.assertRaises(InvalidInput):
            check(snapshot, dict(oracle, metrics={}))
        with self.assertRaises(InvalidInput):
            check(snapshot, dict(oracle, metrics={"files": True}))
        self.assertEqual(
            check(snapshot, dict(oracle, source=dict(source, sha256="A" * 64)))["status"], "MATCH"
        )
        self.assertEqual(
            check(snapshot, dict(oracle, source=dict(source, format="7z", bytes=0)))["status"],
            "DIFFERENT",
        )
        with self.assertRaises(InvalidInput):
            check(snapshot, dict(oracle, domains={"placement": {"rows": True, "sha256": "b" * 64}}))
