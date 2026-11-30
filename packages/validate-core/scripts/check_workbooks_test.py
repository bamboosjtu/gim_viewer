import copy
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import check_workbooks as c


class WorkbookContract(unittest.TestCase):
    def test_rejects_stale_or_conflicting_mappings(self):
        rule = dict(id="r",check="present",sheet="杆塔",row=30,item="呼高",key="nominalHeight",
                    section="工程属性",level="instance",stages=["construction"])
        entry = dict(entityTypeId="line:TOWER",name="杆塔",requirements=[rule])
        enabled = {("杆塔",30):("line:TOWER","呼高","nominalHeight",["construction"])}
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
