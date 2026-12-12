"""Offline integration tests. Every test owns a fresh directory under repository tmp/."""

import json
import struct
import sys
import tempfile
import unittest
from pathlib import Path

BASE = Path(__file__).resolve().parents[2]
ROOT = next(p for p in BASE.parents if (p / "AGENTS.md").is_file())
sys.path.insert(0, str(BASE / "scripts"))
from gimcheck.evidence import load_snapshot
from gimcheck.scan import scan

CUBE = '<Entity ID="1"><TransformMatrix Value="1,0,0,0,0,1,0,0,0,0,1,0,2,0,0,1"/><Color R="3" G="4" B="5" A="50"/><Cuboid L="4" W="2" H="6"/></Entity>'
MESH = "<Device><Entities>" + CUBE + "</Entities></Device>"
ID = "1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1"
GUID = "0" + "a" * 21


def single(target):
    return "SOLIDMODELS.NUM=1\nSOLIDMODEL0=" + target


def model(**updates):
    files = {
        "A/project.cbm": "ENTITYNAME=Device\nOBJECTMODELPOINTER=Part.Dev",
        "odd/PART.dev": single("part.phm"),
        "any/part.phm": single("ok.mod"),
        "shapes/ok.mod": MESH,
    }
    files.update(updates)
    return files


def step(*lines):
    return (
        "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n"
        + "\n".join(lines)
        + "\nENDSEC;\nEND-ISO-10303-21;"
    )


class AuditCase(unittest.TestCase):
    def setUp(self):
        tmp = ROOT / "tmp"
        tmp.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=tmp)
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def directory(self, files):
        source = Path(tempfile.mkdtemp(dir=self.root))
        for path, body in files.items():
            f = source / path
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(body if isinstance(body, bytes) else body.encode())
        return source

    def run_scan(self, files):
        path = self.directory(files)
        dest = self.root / (path.name + ".out")
        meta = scan(path, dest)
        self.assertEqual(load_snapshot(dest), {k: v for k, v in meta.items() if k != "seal"})
        self.rows = [
            json.loads(line)
            for line in (dest / "facts.jsonl").read_text(encoding="utf-8").splitlines()
        ]
        return meta

    def facts(self, domain):
        return [r for r in self.rows if r["domain"] == domain]

    def test_previously_unread_slots_cannot_pass(self):
        data = model()
        data["A/project.cbm"] += "\nSUBSYSTEMS.NUM=1\nSUBSYSTEM0=absent.cbm"
        data["any/part.phm"] += "\nSOLIDS.NUM=1\nSOLIDS0=absent.mod"
        r = self.run_scan(data)
        self.assertEqual(r["status"], "PARTIAL")
        self.assertEqual(r["gaps"], {"missing-reference": 2})
        self.assertEqual(r["metrics"]["leafOccurrences"], 1)
        self.assertEqual({i["key"] for i in self.facts("issue")}, {"SOLIDS0", "SUBSYSTEM0"})

    def test_nested_phm_reuse_matrix_order_and_both_blocks(self):
        data = model()
        data["any/part.phm"] = (
            "SOLIDS.NUM=1\nSOLIDMODELS.NUM=1\nSOLIDS0=inner.phm\n"
            "TRANSFORMMATRIX0=" + ID[:-7] + "10,0,0,1\nCOLOR0=1,2,3,50\n"
            "SOLIDMODEL0=inner.phm\nTRANSFORMMATRIX0=" + ID + "\nCOLOR0=4,5,6,255"
        )
        data["any/inner.phm"] = single("ok.mod") + "\nTRANSFORMMATRIX0=2" + ID[1:]
        r = self.run_scan(data)
        self.assertEqual(r["status"], "PASS")
        self.assertEqual(r["metrics"]["nestedPhmEdges"], 2)
        self.assertEqual(r["metrics"]["leafOccurrences"], 2)
        self.assertEqual(r["metrics"]["uniqueLeaves"], 1)
        leaves = [p for p in self.facts("placement") if p["path"].endswith(".mod")]
        self.assertEqual([p["matrix"][12] for p in leaves], [10, 0])
        self.assertEqual([p["paint"]["rgba"][0] for p in leaves], [1, 4])
        self.assertEqual(leaves[0]["knownPartBounds"][0], [10, 18])
        self.assertEqual(leaves[0]["paint"]["scale"], 255)
        self.assertNotEqual(leaves[0]["route"], leaves[1]["route"])

    def test_nested_cycle_does_not_hide_valid_sibling(self):
        data = model()
        data["any/part.phm"] = "SOLIDS.NUM=2\nSOLIDS0=loop.phm\nSOLIDS1=ok.mod"
        data["any/loop.phm"] = single("part.phm")
        result = self.run_scan(data)
        self.assertEqual(result["gaps"], {"reference-cycle": 1})
        self.assertEqual(result["metrics"]["leafOccurrences"], 1)

    def test_detached_cbm_not_a_geometry_seed(self):
        data = model()
        data["A/unused.cbm"] = data["A/project.cbm"]
        data["A/project.cbm"] = "ENTITYNAME=Project"
        result = self.run_scan(data)
        self.assertEqual(result["metrics"]["unreached.mod"], 1)
        self.assertEqual(result["metrics"].get("physicalRoots", 0), 0)
        self.assertEqual(result["metrics"]["uniqueCbm"], 1)

    def test_no_cbm_equipment_must_be_whole_and_acyclic(self):
        data = model()
        del data["A/project.cbm"]
        self.assertEqual(self.run_scan(data)["project"], "equipment")
        data["other.dev"] = "SUBDEVICES.NUM=1\nSUBDEVICE0=other.dev"
        self.assertEqual(self.run_scan(data)["project"], "unknown")
        data["other.dev"] = single("part.phm")
        self.assertIn("no-unique-dev-root", self.run_scan(data)["gaps"])
        del data["other.dev"]
        data["odd/PART.dev"] += "\nSUBDEVICES.NUM=1\nSUBDEVICE0=absent.dev"
        self.assertIn("unproven-dev-root", self.run_scan(data)["gaps"])

    def test_partindex_uses_dev_identity_within_parent_not_number(self):
        data = model()
        data["A/project.cbm"] += "\nSUBDEVICES.NUM=1\nSUBDEVICE0=child.cbm"
        data["A/child.cbm"] = "ENTITYNAME=PARTINDEX\nOBJECTMODELPOINTER=second.dev"
        data["odd/PART.dev"] = "SUBDEVICES.NUM=2\nSUBDEVICE0=first.dev\nSUBDEVICE1=second.dev"
        data["first.dev"] = data["second.dev"] = single("part.phm")
        r = self.run_scan(data)
        self.assertEqual(r["metrics"]["physicalRoots"], 1)
        self.assertEqual(r["metrics"]["leafOccurrences"], 2)
        self.assertEqual(self.facts("partBinding")[0]["placement"][-1][0], "SUBDEVICE1")
        data["odd/PART.dev"] = data["odd/PART.dev"].replace("first.dev", "second.dev")
        self.assertIn("ambiguous-part", self.run_scan(data)["gaps"])

    def test_conflicting_slots_and_invalid_matrix_remain_diagnostics(self):
        data = model()
        data["odd/PART.dev"] = single("part.phm") + "\nTRANSFORMMATRIX0=1,2"
        result = self.run_scan(data)
        self.assertEqual(result["gaps"], {"invalid-matrix": 1})
        self.assertEqual(result["metrics"]["leafOccurrences"], 1)
        data["odd/PART.dev"] += "\nSOLIDMODEL0=other.phm"
        result = self.run_scan(data)
        self.assertIn("conflicting-field", result["gaps"])
        self.assertEqual(result["metrics"].get("leafOccurrences", 0), 0)

    def test_fam_rows_keep_sections_empty_values_and_encodings(self):
        data = model()
        data["odd/PART.dev"] += "\nBASEFAMILYPOINTER=part.fam"
        data["odd/part.fam"] = "[区段]\r\n材质=M=A=B\n材质=M=\n=Code=0".encode("gb18030")
        data["another/part.fam"] = "unrelated=7"
        r = self.run_scan(data)
        self.assertEqual(r["status"], "PASS")
        rows = [f for f in self.facts("family") if f["path"] == "odd/part.fam"]
        self.assertEqual(
            [(x["line"], x["rawValue"]) for x in rows], [(1, None), (2, "B"), (3, ""), (4, "0")]
        )
        self.assertEqual(rows[1]["lineValue"], "A=B")
        self.assertEqual(rows[1]["section"], "[区段]")
        data["third/part.fam"] = data.pop("odd/part.fam")
        self.assertIn("ambiguous-reference", self.run_scan(data)["gaps"])

    def test_ifc_wrong_directory_case_sensitive_guid_and_properties(self):
        data = model()
        data["A/project.cbm"] += "\nIFCFILE=target.ifc$\nIFCGUID=" + GUID
        data["outside/target.IFC"] = step(
            f"#1=IFCWALL('{GUID}',$,'x;''z');",
            "#2=IFCPROPERTYSINGLEVALUE('key',$,IFCTEXT('val'),$);",
            "#3=IFCPROPERTYSET($,$,$,$,(#2));",
            "#4=IFCRELDEFINESBYPROPERTIES($,$,$,$,(#1),#3);",
        )
        data["outside/extra.ifc"] = step(f"#1=IFCWALL('{GUID}',$,$);")
        result = self.run_scan(data)
        self.assertEqual(result["metrics"]["files.ifc"], 2)
        self.assertEqual(self.facts("ifcBinding")[0]["model"], "outside/target.IFC")
        self.assertEqual(self.facts("ifcBinding")[0]["expressId"], 1)
        self.assertEqual(len(self.facts("ifcRelation")), 2)
        self.assertEqual(len(self.facts("ifcProperty")), 1)
        data["A/project.cbm"] = data["A/project.cbm"].replace(GUID, GUID.upper())
        self.assertIn("unresolved-ifc-guid", self.run_scan(data)["gaps"])
        data["A/project.cbm"] += "\nIFCFILE=extra.ifc"
        self.assertIn("conflicting-field", self.run_scan(data)["gaps"])
        self.assertFalse(self.facts("ifcBinding"))

    def test_ifc_duplicate_guid_does_not_bind(self):
        result = self.run_scan(
            {
                "project.cbm": "IFCFILE=wall.ifc\nIFCGUID=" + GUID,
                "wall.ifc": step(*(f"#{i}=IFCWALL('{GUID}',$,$);" for i in (1, 2))),
            }
        )
        self.assertEqual(result["gaps"], {"duplicate-guid": 1, "unresolved-ifc-guid": 1})
        self.assertFalse(self.facts("ifcBinding"))

    def test_ifc_attribute_names_and_incomplete_exchange_are_not_objects(self):
        for content in (
            step(f"#4=IFCPROPERTYSINGLEVALUE('{GUID}',$,IFCTEXT('x'),$);"),
            f"DATA;#4=IFCWALL('{GUID}',$,$);ENDSEC;",
        ):
            result = self.run_scan(
                {"project.cbm": "IFCFILE=object.ifc\nIFCGUID=" + GUID, "object.ifc": content}
            )
            self.assertIn("unresolved-ifc-guid", result["gaps"])
            self.assertFalse(self.facts("ifcBinding"))

    def test_empty_project_and_device_without_dev_are_unresolved(self):
        for fields in ("", "ENTITYNAME=Device", "ENTITYNAME=Device\nOBJECTMODELPOINTER=part.mod"):
            result = self.run_scan({"project.cbm": fields, "part.mod": MESH})
            self.assertEqual((result["project"], result["status"]), ("unknown", "PARTIAL"))

    def test_same_numeric_slot_is_not_two_placements(self):
        data = model()
        data["odd/PART.dev"] += "\nSOLIDMODEL00=part.phm"
        result = self.run_scan(data)
        self.assertEqual(result["metrics"]["leafOccurrences"], 1)
        self.assertEqual(result["notes"], {"duplicate-slot": 1})
        data["odd/PART.dev"] += "\nSOLIDMODEL000=conflict.phm"
        self.assertIn("conflicting-field", self.run_scan(data)["gaps"])

    def test_mixed_body_ids_cannot_borrow_an_endpoint_from_another_body(self):
        result = self.run_scan(
            {
                "project.cbm": "entityname=f4system\ngrouptype=tower\nBASES.NUM=1\nBASE0.BASE=notfound.cbm",
                "x.mod": "HNum,1\nBody1\nP,1,0,0,0\nP,2,1,0,0\nBody2\nP,1,2,1,0\nR,1,2,A,B",
            }
        )
        self.assertEqual(result["project"], "line")
        self.assertEqual(result["gaps"], {"unresolved-rod-end": 1, "missing-reference": 1})

    def test_wire_endpoints_do_not_duplicate_the_tower_assembly(self):
        data = model()
        data["A/project.cbm"] = (
            "SUBSYSTEM=t1.cbm\nSUBSYSTEM=t2.cbm\nSUBSYSTEM=w.cbm\nSUBSYSTEM=c.cbm"
        )
        for i in (1, 2):
            data[f"t{i}.cbm"] = (
                f"ENTITYNAME=F4System\nGROUPTYPE=TOWER\nSTRINGS.NUM=1\nSTRING0.STRING=s{i}.cbm"
            )
            data[f"s{i}.cbm"] = "ENTITYNAME=Wire_Device\nOBJECTMODELPOINTER=part.dev"
        data["w.cbm"] = (
            "ENTITYNAME=F4System\nGROUPTYPE=WIRE\nPOINT0.STRING=s1.cbm\nPOINT1.STRING=s2.cbm"
        )
        data["c.cbm"] = "ENTITYNAME=CROSS\nBASEFAMILY=c.fam"
        data["c.fam"] = "Formula=Internal=VOLTAGE=1"
        result = self.run_scan(data)
        self.assertEqual(result["metrics"]["physicalRoots"], 2)
        self.assertEqual(result["metrics"]["distinctTowerPairs"], 1)
        self.assertEqual(result["gaps"], {"unresolved-crossing": 1})
        self.assertEqual(self.facts("crossing")[0]["candidates"], [])

    def test_unknown_boolean_operation_retains_operands(self):
        data = model()
        data["shapes/ok.mod"] = MESH.replace(
            "</Entities>",
            '<Entity ID="2"><Boolean Type="BAD" Entity1="1" Entity2="1"/></Entity></Entities>',
        )
        self.assertEqual(self.run_scan(data)["gaps"], {"unknown-boolean": 1})
        self.assertEqual(self.facts("entity")[-1]["operands"], [1, 1])

    def test_xml_empty_duplicate_invalid_hidden_and_boolean_cycle(self):
        data = model()
        data["empty.mod"] = "<Device><Entities/></Device>"
        data["empty.gl"] = "<Device><Entities/></Device>"
        data["invalid.mod"] = "<Device>"
        data["dtd.mod"] = "<!DOCTYPE Device><Device/>"
        data["shapes/ok.mod"] = (
            "<Device><Entities>"
            + CUBE * 2
            + (
                '<Entity ID="2" Visible="false"><Boolean Entity1="1" Entity2="2"/></Entity>'
                '<Entity ID="3"><Unrecognized/><Material><Texture Path="temp"/></Material></Entity>'
                '<Entity ID="4"><StretchedBody Array="0,0,0;2,0,0;2,2,0" Normal="0,0,2" L="5"/></Entity>'
                "</Entities></Device>"
            )
        )
        r = self.run_scan(data)
        self.assertEqual(r["metrics"]["kind.XML_EMPTY_DEVICE"], 2)
        self.assertEqual(r["metrics"]["texturedDeclarations"], 1)
        self.assertEqual(self.facts("stretch")[0]["displacement"], [0, 0, 5])
        self.assertTrue(
            {
                "malformed-xml",
                "unclassified-primitive",
                "duplicate-entity",
                "boolean-cycle",
                "unresolved-operand",
                "xml-declaration-blocked",
            }
            <= r["gaps"].keys()
        )
        self.assertEqual(r["metrics"]["leafOccurrences"], 1)

    def test_binary_stl_solid_prefix_and_ascii(self):
        data = model()
        data["any/part.phm"] = "SOLIDS.NUM=2\nSOLIDS0=one.stl\nSOLIDS1=two.stl"
        data["one.stl"] = b"solid".ljust(80, b"\0") + struct.pack(
            "<I12fH", 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0
        )
        data["two.stl"] = (
            "solid demo\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 2 0\nendloop\nendfacet\nendsolid demo"
        )
        result = self.run_scan(data)
        self.assertEqual(result["metrics"]["stlTriangles"], 2)
        self.assertEqual(len(self.facts("stlUpstream")), 2)
        self.assertEqual({r["format"] for r in self.facts("stl")}, {"binary", "ascii"})
        self.assertEqual(self.facts("stl")[0]["bounds"], self.facts("stl")[1]["bounds"])
        data["one.stl"] = data["one.stl"][:-1]
        self.assertIn("invalid-stl", self.run_scan(data)["gaps"])

    def test_line_formats_and_explicit_wire_ownership(self):
        files = {
            "project.cbm": "SUBSYSTEM=a.cbm\nSUBSYSTEM=b.cbm\nSUBSYSTEM=w.cbm\nSUBSYSTEM=c.cbm",
            "a.cbm": "ENTITYNAME=F4System\nGROUPTYPE=TOWER\nSTRINGS.NUM=1\nSTRING0.STRING=s.cbm",
            "b.cbm": "ENTITYNAME=F4System\nGROUPTYPE=TOWER\nSTRINGS.NUM=1\nSTRING0.STRING=t.cbm",
            "w.cbm": "ENTITYNAME=F4System\nGROUPTYPE=WIRE\nBACKSTRING=s.cbm\nFRONTSTRING=s.cbm",
            "c.cbm": "ENTITYNAME=CROSS\nBASEFAMILY=x.fam",
            "s.cbm": "ENTITYNAME=Wire_Device",
            "t.cbm": "ENTITYNAME=Wire_Device",
            "x.fam": "电压等级=VOLTAGE=",
            "a.mod": "HNum,1\nBody1\nP,1,0,0,0\nBody2\nP,2,1,0,0\nR,1,2,A,B\nG,1,A,1,2,3",
            "b.mod": "CODE=999\nPOINTNUM=1\nLINENUM=1\nPOINT0=9,1,2,3,7\nLINE0=9,9",
            "c.mod": "Bolt\nBoltNum=1\nBolt0=a;b;c",
            "d.mod": "TYPE=X\nH1=1\nd=0",
        }
        result = self.run_scan(files)
        self.assertEqual(result["status"], "PASS")
        self.assertEqual(result["metrics"]["sameTowerGroups"], 1)
        self.assertEqual(result["metrics"]["distinctTowerPairs"], 0)
        self.assertEqual(self.facts("crossing")[0]["candidates"], ["power"])
        self.assertEqual(self.facts("corridor")[0]["code"], "999")
        self.assertEqual(self.facts("bolts")[0]["records"][0][1], ["a", "b", "c"])
        self.assertEqual(len([k for k in result["metrics"] if k.startswith("kind.TEXT")]), 4)
        files["w.cbm"] = files["w.cbm"].replace("FRONTSTRING=s", "FRONTSTRING=t")
        files["b.mod"] = files["b.mod"].replace("LINE0=9,9", "LINE0=0,0")
        files["a.mod"] += "\nP,2,3,4,5\nUnknownRecord,6"
        result = self.run_scan(files)
        self.assertEqual(result["metrics"]["distinctTowerPairs"], 1)
        self.assertTrue(
            {"unresolved-rod-end", "unresolved-corridor-end", "unknown-hnum-row"}
            <= result["gaps"].keys()
        )

    def test_logical_root_and_content_not_extension(self):
        files = model()
        files["A/project.cbm"] += "\nSCH=index.sch"
        files["index.sch"] = "SCH.NUM=2\nSCH0=sheet.std\nSCH1=missing.sld"
        files["x/sheet.std"] = '<svg><rect gridId="a"/></svg>'
        self.assertEqual(self.run_scan(files)["gaps"], {"missing-reference": 1})
        self.assertEqual(self.facts("logical")[0]["root"], "SVG")
