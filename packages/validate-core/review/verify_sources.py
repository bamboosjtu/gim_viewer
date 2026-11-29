"""Local evidence reconciliation. Reads the two split workbooks and original standards.
Coordinates and deferrals are audit data; only the separately reviewed catalog executes.
"""
import argparse
from collections import Counter, defaultdict
import hashlib
import json
from pathlib import Path
import re
import unicodedata

from openpyxl import load_workbook
from pypdf import PdfReader


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def norm(value):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", str(value or "")))


def ranges(numbers):
    out = []
    for n in sorted(numbers):
        if out and out[-1][1] == n - 1:
            out[-1][1] = n
        else:
            out.append([n, n])
    return ",".join(str(a) if a == b else f"{a}-{b}" for a, b in out)


TABLE = re.compile(r"表\s*([A-F]\s*\.\s*\d+|\d+)", re.I)
CLAUSE = re.compile(r"(?:§|附录\s*)?\b([A-F]\.\d+(?:\.\d+)*)|§\s*(\d+(?:\.\d+)+)")
HEADER = re.compile(r"(?m)^\s*表\s*([A-F]\s*\.\s*\d+|\d+)(?![\d.])")


class Standard:
    def __init__(self, path, cache):
        self.sha = digest(path)
        tmp = cache / (self.sha + ".txt")
        if not tmp.exists():
            reader = PdfReader(path)
            text = "\f".join(page.extract_text(extraction_mode="layout") for page in reader.pages)
            tmp.write_text(text, encoding="utf8")
        self.pages = tmp.read_text(encoding="utf8").split("\f")
        self.tables = defaultdict(list)
        self.clauses = defaultdict(list)
        active_table=None
        section_break=re.compile(r"(?m)^\s*(?:[A-F]\.\d+(?:\.\d+)*|\d+\.\d+(?:\.\d+)*)\s*(?=[\u3400-\u9fff])")
        for page, text in enumerate(self.pages, 1):
            headers = list(HEADER.finditer(text))
            # Original PDFs often continue a table at the top of the next page
            # without repeating its number. Stop at the next clause or numbered table.
            prefix=text[:headers[0].start()] if headers else text
            if active_table:
                self.tables[active_table].append((page,section_break.split(prefix,maxsplit=1)[0]))
                if section_break.search(prefix):active_table=None
            for i, m in enumerate(headers):
                end = headers[i+1].start() if i+1 < len(headers) else len(text)
                segment=text[m.end():end]
                self.tables[norm(m[1])].append((page,section_break.split(segment,maxsplit=1)[0]))
                active_table=None if section_break.search(segment) else norm(m[1])
            for line in text.splitlines():
                main=re.match(r"^\s*([4-8])\s+([\u3400-\u9fff])",line)
                if main:self.clauses[main[1]].append(page)
                m = re.match(r"^\s*([A-F]\s*\.\s*\d+(?:\s*\.\s*\d+)*|\d+\.\d+(?:\.\d+)*)\s*(?=[\u3400-\u9fff])", line)
                if m and not re.search(r"(?:\.|…){3,}",line):
                    self.clauses[norm(m[1])].append(page)

    def compare(self, row):
        source = str(row[6] or "")
        page_match = re.search(r"PDF\s*(\d+)",source,re.I)
        page = int(page_match[1]) if page_match else None
        tables = list(dict.fromkeys(norm(m) for m in TABLE.findall(source)))
        item = re.split(r"[/／]", str(row[2] or ""))[-1].strip()
        key = str(row[3] or "").strip()
        if key in {"—","-","无","无键"}:
            key = ""
        hits = [(p, text) for t in tables for p, text in self.tables[t] if not page or p == page]
        def matches(text):
            label = bool(item) and norm(item) in norm(text)
            machine = bool(key) and re.search(r"(?<![A-Za-z0-9_])"+re.escape(key)+r"(?![A-Za-z0-9_])", text)
            return label and (machine or not key)
        exact = sorted({p for p,text in hits if matches(text)})
        if exact:
            return "field-located", exact
        if hits:
            return "table-located", sorted({p for p,_ in hits})
        if page and 1 <= page <= len(self.pages):
            return "page-only", [page]
        clauses = [norm(a or b) for a,b in CLAUSE.findall(source)]
        clauses.extend(re.findall(r"§\s*([4-8])(?=[–—~至、\s]|$)",source))
        pages = sorted({p for c in clauses for p in self.clauses[c]})
        return ("clause-located" if pages else "unresolved"), pages


def rule_rows(rules):
    out = defaultdict(list)
    for rule in rules:
        src = rule["sourceRef"]
        out[(src["workbook"], src["sheet"], src["row"])].append(rule["ruleId"])
        for binding in rule.get("bindings", []):
            loc = binding["sourceRef"]
            out[(src["workbook"], loc["sheet"], loc["row"])].append(rule["ruleId"])
    return out


def disposition(row, entity, match, released):
    if released:
        return "catalog"
    state = str(row[9] or "")
    if "冲突" in state:
        return "source-conflict"
    if "仅作映射" in state or "待确认" in state:
        return "identity-unconfirmed"
    if match in {"unresolved", "page-only"}:
        return "original-context-needed"
    if "空白" in state:
        return "original-mark-blank"
    if not entity:
        return "subtype-or-common-clause"
    if row[0] == "几何":
        desc = str(row[2]) + str(row[8] or "")
        if re.search(r"原点|基准|尺寸|精度|走廊|方位",desc):
            return "design-reference-needed"
        if re.search(r"装配|部件|子项|配置",desc):
            return "physical-binding-needed"
        return "geometry-fact-not-certified"
    if "条件" in state or "按条款" in state:
        return "applicability-needed"
    if "模型深度" in state:
        return "model-depth-mark"
    if "选填" in state or "非必填" in state:
        return "optional-value-contract"
    return "attribute-carrier-needed"


def audit_sheet(book, sheet, dim, edition, type_id, released):
    workbook_name=f"GIM实体{dim}细度表.xlsx"
    grouped = {}
    for n,row in enumerate(book[sheet].iter_rows(min_row=4,max_col=10,values_only=True),4):
        if row[0] != dim:
            continue
        status,pages = edition.compare(row)
        note=None
        if sheet=="交流瓷柱式断路器" and dim=="属性" and 41<=n<=45:
            assert "辅助触点数量（常闭）" in norm(edition.pages[49]).replace("(","（").replace(")","）")
            status,pages,note="reviewed-continuation",[50],"表 B.32 从 PDF 48 延续至 PDF 50 顶部，五个部件字段位于 B.16 之前。断行处按原表合读。"
        elif sheet=="SVC" and dim=="几何" and 11<=n<=14:
            assert "B.33.1SVC" in norm(edition.pages[76])
            status,pages,note="reviewed-clause",[77],"B.33.1 分别规定部位、方向、安装基准和表达精度。尚需对应参照，不推导验收容差。"
        elif sheet=="风口" and dim=="属性" and 4<=n<=9:
            assert "F.6风口" in norm(edition.pages[127])
            status,pages,note="reviewed-correction",[128 if n<=5 else 129],"分册同时写 D.15 和表 F.6；原表为附录 F 的风口属性，跨 PDF 128–129。D.15 不作为本项依据。"
        rules=tuple(released.get((workbook_name,sheet,n),[]))
        decision=disposition(row,type_id,status,rules)
        key=(str(row[6] or ""),status,tuple(pages),decision,rules,note)
        grouped.setdefault(key,[]).append(n)
    records=[]
    for (ref,status,pages,decision,rules,note),nums in grouped.items():
        records.append(dict(rows=ranges(nums),count=len(nums),sourceRef=ref,pdfPages=list(pages),
                            sourceMatch=status,decision=decision,ruleIds=list(rules),**({"reviewNote":note} if note else {})))
    return {"count":sum(r["count"] for r in records),"records":records}


def run(args):
    sources=Path(args.workbooks)
    root=Path(__file__).resolve().parents[1]
    rules=json.loads((root/"catalog/v1/rules.json").read_text(encoding="utf8"))["rules"]
    bindings=rule_rows(rules)
    registered={r["id"] for r in json.loads((root/"catalog/v1/types.json").read_text(encoding="utf8"))}
    index=next(sources.glob("*项目索引版*.xlsx"))
    books={k:load_workbook(sources/f"GIM实体{k}细度表.xlsx",read_only=True,data_only=True) for k in ("几何","属性")}
    args.cache.mkdir(parents=True,exist_ok=True)
    refs=Path(args.standards)
    originals={k:Standard(next(refs.glob(pattern)),args.cache) for k,pattern in
               [("substation","*11810.1*.pdf"),("line","*建模规范第2部分*.pdf")]}
    catalog=load_workbook(index,read_only=True,data_only=True)
    entries=[]
    source_rows={}
    for k,b in books.items():
        rows=[(i,r) for i,r in enumerate(b["实体目录"].values,1) if r[0] in ("变电","架空线路")]
        source_rows[k]={(r[0],r[8]):(i,r) for i,r in rows}
        assert len(rows)==len(source_rows[k])==254, k
    for n,row in enumerate(catalog["实体目录"].values,1):
        if row[0] not in ("变电","架空线路"):
            continue
        domain="substation" if row[0]=="变电" else "line"
        sheet=row[8]
        item=dict(indexRow=n,discipline=domain,category=row[1],entity=row[2],indexKey=row[3],sheet=sheet,
                  appendix=row[5],mapping=row[9])
        for k,b in books.items():
            split_row,companion=source_rows[k][(row[0],sheet)]
            assert companion[:3]==row[:3], (sheet,k)
            if row[3] and companion[3] and row[3]!=companion[3]:
                item["keyDifference"]={"index":row[3],"split":companion[3]}
            dim=audit_sheet(b,sheet,k,originals[domain],row[3] or (companion[3] if companion[3] in registered else None),bindings)
            # Split workbooks may contain commentary placeholders on zero-count sheets.
            dim.update(directoryRow=split_row,splitKey=companion[3])
            dim["directoryCount"]=int(companion[6 if k=="几何" else 7] or 0)
            item["geometry" if k=="几何" else "attribute"]=dim
        if sheet in ("二次屏柜","线路故障测量装置"):
            item["reviewNote"]="表 1 的索引引用与附录标题错位，按 B.46 二次屏柜、B.47 线路故障测量装置的标题分别绑定。"
        if sheet in ("消弧线圈","接地变压器成套装置","直流避雷器","直流滤波避雷器","动力箱","照明箱","检修箱"):
            item["reviewNote"]="规范将多个对象合列，保留共享出处和本项目独立类型键。"
        entries.append(item)
    assert Counter(r["discipline"] for r in entries)=={"substation":184,"line":70}
    provenance={"index":digest(index),**{k:digest(sources/f"GIM实体{k}细度表.xlsx") for k,b in books.items()},
                **{k:v.sha for k,v in originals.items()}}
    supporting={"11798.1":("*11798.1*.pdf",[8,9]),"11798.2":("*技术导则第2部分*.pdf",[9,17,18]),"11809":("*11809*.pdf",[14,16,17,26])}
    for edition,(pattern,pages) in supporting.items():
        file=next(refs.glob(pattern))
        provenance[edition]=digest(file)
    out=dict(version=1,sourceSha256=provenance,supportingPages={k:pages for k,(_,pages) in supporting.items()},entries=entries)
    args.output.write_text(json.dumps(out,ensure_ascii=False,indent=2)+"\n",encoding="utf8")
    for dim in ("geometry","attribute"):
        cnt=Counter()
        for item in entries:
            for rec in item[dim]["records"]:
                cnt[(rec["sourceMatch"],rec["decision"])]+=rec["count"]
        print(dim,sum(cnt.values()),dict(cnt))
    for book in [catalog,*books.values()]: book.close()


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--workbooks",required=True,type=Path)
    parser.add_argument("--standards",required=True,type=Path)
    parser.add_argument("--cache",required=True,type=Path)
    parser.add_argument("--output",required=True,type=Path)
    run(parser.parse_args())
