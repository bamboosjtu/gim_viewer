import copy
import json
import unittest
from unittest.mock import patch
from pathlib import Path
from tempfile import TemporaryDirectory

import check_workbooks as c


class WorkbookContract(unittest.TestCase):
    def test_only_reviewed_attribute_rows_can_be_enabled(self):
        row = {"检查项": "呼高", "字段键": "nominalHeight", "通用": "—",
               "产品": "√", "是否启用": "是", "设计冻结": ""}
        with TemporaryDirectory() as tmp, patch.object(c, "BOOKS", Path(tmp)):
            for kind, mark, flag, valid in [
                ("属性", "√", "是", True), ("属性", "待核", "是", False),
                ("几何", "√", "是", False), ("几何", "√", "否", True),
            ]:
                with self.subTest(kind=kind, mark=mark, flag=flag):
                    book = Path(tmp, kind + ".xlsx")
                    book.touch()
                    entry = {**row, "产品": mark, "是否启用": flag}
                    with patch.object(c, "read_workbook", return_value=[
                        ("杆塔", "line:TOWER", {30: entry})
                    ]):
                        if valid:
                            enabled, _ = c.reviewed_rows()
                            self.assertEqual(bool(enabled), kind == "属性")
                        else:
                            with self.assertRaisesRegex(ValueError, "尚不可执行"):
                                c.reviewed_rows()
                    book.unlink()

    def test_rejects_stale_or_conflicting_mappings(self):
        rule = dict(id="r",check="present",sheet="杆塔",row=30,item="呼高",key="nominalHeight",
                    section="工程属性",level="instance",stages=["construction"])
        entry = dict(entityTypeId="line:TOWER",name="杆塔",requirements=[rule])
        enabled = {("杆塔",30):("line:TOWER","呼高","nominalHeight",["construction"],None)}
        sheets = {"杆塔":"line:TOWER"}
        with TemporaryDirectory(dir=c.PACKAGE.parents[1] / "tmp") as tmp:
            root=Path(tmp)
            def write(data,name="a"):
                (root/(name+".json")).write_text(json.dumps(data),encoding="utf8")
            write(entry)
            self.assertIn("line:TOWER",c.compile_rules(enabled,sheets,root))
            for change in ({"row":31},{"key":"neighbor"},{"stages":["preliminary"]}):
                write(dict(entry,requirements=[dict(rule,**change)]))
                with self.assertRaises(ValueError): c.compile_rules(enabled,sheets,root)
            write(dict(entry,requirements=[rule,copy.copy(rule)]))
            with self.assertRaises(ValueError): c.compile_rules(enabled,sheets,root)
            write(entry)
            write(entry,"b")
            with self.assertRaises(ValueError): c.compile_rules(enabled,sheets,root)


if __name__ == "__main__":
    unittest.main()
