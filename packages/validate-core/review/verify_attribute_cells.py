"""Recheck the reviewed PDF grid coordinates against the local standard."""

import argparse
import hashlib
import json
from collections import defaultdict
from pathlib import Path
import re
import unicodedata


def norm(value):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", str(value or "")))


def captions(page):
    pattern = re.compile(r"^表\s*([A-F]\s*\.\s*\d+|\d+)(?![\d.])")
    return [(line["top"], norm(match[1])) for line in page.extract_text_lines(return_chars=False)
            if (match := pattern.match(line["text"]))]


def verify(path, register):
    import pdfplumber

    if hashlib.sha256(path.read_bytes()).hexdigest() != register["pdfSha256"]:
        raise ValueError("标准版本与单元格复核记录不匹配")
    pages = defaultdict(list)
    for record in register["cells"]:
        pages[record[3]].append(record)
    with pdfplumber.open(path) as pdf:
        for number, records in pages.items():
            page = pdf.pages[number - 1]
            titles = captions(page)
            previous = captions(pdf.pages[number - 2]) if number > 1 else []
            tables = [(table.bbox[1], table.extract()) for table in page.find_tables()]
            for sheet, row, table, _, ordinal, index, label, marks, *machine in records:
                top, rows = tables[ordinal - 1]
                preceding = [t for y, t in titles if y < top + 2]
                if not preceding and ordinal == 1:
                    preceding = [t for _, t in previous]
                cells = [norm(cell) for cell in rows[index - 1] if cell is not None]
                contract = dict(part.split("=", 1) for part in marks.split("；"))
                at = cells.index(contract["类型"])
                levels = [contract[k] for k in ("通用", "产品", "冻结", "是否必填") if k in contract]
                field = [norm(value) for value in label.split("／")]
                columns_match = (cells[at+2:at+4] == [norm(machine[0]), contract["是否必填"]]
                                 if machine else cells[-len(levels):] == levels)
                if (not preceding or preceding[-1] != table or cells[at-len(field):at] != field
                        or cells[at+1] != norm(contract["单位"]) or not columns_match):
                    raise ValueError(f"{sheet}!{row} 与 PDF {number} 表 {table} 的登记单元格不匹配")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path)
    parser.add_argument("--line", action="store_true", help="Verify the overhead-line standard")
    args = parser.parse_args()
    domain = "line" if args.line else "station"
    data = json.loads(Path(__file__).with_name(domain + "-attribute-cells-v1.json").read_text(encoding="utf8"))
    verify(args.pdf, data)
    print(f"Verified {len(data['cells'])} workbook rows against their PDF cells")
