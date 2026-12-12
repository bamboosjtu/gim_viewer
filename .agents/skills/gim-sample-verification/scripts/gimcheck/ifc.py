"""Bounded STEP record reader for explicit identities, spatial relations and Psets."""

import re
from collections import defaultdict

from .containers import MIB

MAX_STATEMENT = 8 * MIB
# Explicit product types under investigation. Strings in properties, resources
# and relationship records are never treated as product identity.
PRODUCTS = {
    "IFC" + name
    for name in """
PROJECT SITE BUILDING BUILDINGSTOREY SPACE ZONE BRIDGE FACILITY ROAD RAILWAY
BUILDINGELEMENTPROXY PROXY ELEMENTASSEMBLY DISTRIBUTIONPORT FLOWTERMINAL
COLUMN COLUMNSTANDARDCASE SLAB SLABSTANDARDCASE OPENINGELEMENT OPENINGSTANDARDCASE
FLOWSEGMENT FLOWFITTING FLOWCONTROLLER DISTRIBUTIONCONTROLELEMENT WALL WALLSTANDARDCASE
STAIR STAIRFLIGHT WINDOW DOOR RAMP RAMPFLIGHT RAILING BEAM BEAMSTANDARDCASE
FOOTING PILE MEMBER MEMBERSTANDARDCASE COVERING ROOF PLATE PLATESTANDARDCASE
CURTAINWALL FURNISHINGELEMENT FURNITURE FASTENER MECHANICALFASTENER
REINFORCINGBAR REINFORCINGMESH BUILDINGELEMENTPART CHIMNEY SHADINGDEVICE
CABLESEGMENT CABLECARRIERSEGMENT CABLEFITTING CABLECARRIERFITTING
PIPESEGMENT PIPEFITTING DUCTSEGMENT DUCTFITTING VALVE PUMP FAN AIRTERMINAL
FLOWMOVINGDEVICE FLOWSTORAGEDEVICE FLOWTREATMENTDEVICE ENERGYCONVERSIONDEVICE
ELECTRICALELEMENT DISTRIBUTIONELEMENT DISTRIBUTIONFLOWELEMENT TRANSFORMER
ELECTRICDISTRIBUTIONBOARD SWITCHINGDEVICE PROTECTIVEDEVICE LIGHTFIXTURE
FIRESUPPRESSIONTERMINAL UNITARYEQUIPMENT TANK TRANSPORTELEMENT ANNOTATION
""".split()
}
TOKEN = re.compile(rb"/\*|\*/|'|;")
HEADER = re.compile(rb"\s*#(\d{1,12})\s*=\s*(IFC[A-Z0-9_]+)\s*\((.*)\)\s*$", re.I | re.S)
GUID = re.compile(rb"\s*'([0-3][0-9A-Za-z_$]{21})'\s*,")
ARG = re.compile(rb"'(?:''|[^'])*'|[(),]|#\d{1,12}", re.S)
RELATIONS = {
    "IFCRELAGGREGATES": (4, 5),
    "IFCRELNESTS": (4, 5),
    "IFCRELCONTAINEDINSPATIALSTRUCTURE": (5, 4),
    "IFCRELDEFINESBYPROPERTIES": (5, 4),
    "IFCRELDEFINESBYTYPE": (5, 4),
    "IFCRELVOIDSELEMENT": (4, 5),
    "IFCRELFILLSELEMENT": (4, 5),
}


def statements(stream):
    pending = bytearray()
    quoted = comment = False
    while data := stream.readline(MAX_STATEMENT + 1):
        if len(data) > MAX_STATEMENT:
            raise ValueError("step-line-limit")
        start = 0
        for token in TOKEN.finditer(data):
            part = token[0]
            if comment:
                if part == b"*/":
                    comment = False
                    start = token.end()
            elif part == b"'":
                quoted = not quoted
            elif not quoted and part == b"/*":
                pending.extend(data[start : token.start()] + b" ")
                comment = True
            elif not quoted and part == b";":
                pending.extend(data[start : token.start()])
                if len(pending) > MAX_STATEMENT:
                    raise ValueError("step-statement-limit")
                yield bytes(pending).strip()
                pending.clear()
                start = token.end()
        if not comment:
            pending.extend(data[start:])
        if len(pending) > MAX_STATEMENT:
            raise ValueError("step-statement-limit")
    if quoted or comment or pending.strip():
        raise ValueError("truncated-step")


def argument_refs(body):
    args = [[]]
    level = 0
    for token in ARG.finditer(body):
        value = token[0]
        if value == b"(":
            level += 1
        elif value == b")":
            level -= 1
        elif value == b"," and not level:
            args.append([])
        elif value.startswith(b"#"):
            args[-1].append(int(value[1:]))
    return args


def products_and_relations(stream):
    """Require an intact exchange envelope before any identity can be bound."""
    transitions = {
        ("start", b"ISO-10303-21"): "prologue",
        ("prologue", b"HEADER"): "header",
        ("header", b"ENDSEC"): "ready",
        ("ready", b"DATA"): "data",
        ("data", b"ENDSEC"): "ended",
        ("ended", b"END-ISO-10303-21"): "done",
    }
    phase = "start"
    for item in statements(stream):
        if item.startswith(b"#") and phase == "data":
            match = HEADER.fullmatch(item)
            if not match or int(match[1]) == 0:
                raise ValueError("unparsed-step")
            yield int(match[1]), match[2].decode("ascii").upper(), match[3]
            continue
        token = item.removeprefix(b"\xef\xbb\xbf").upper()
        next_phase = transitions.get((phase, token))
        if next_phase:
            phase = next_phase
        elif phase != "header":
            raise ValueError("invalid-ifc-envelope")
    if phase != "done":
        raise ValueError("invalid-ifc-envelope")


class ExpressIds:
    """One byte per ID in occupied pages. Bound sparse files without a max-ID allocation."""

    def __init__(self):
        self.pages = {}
        self.count = 0

    def add(self, value):
        block, index = divmod(value, 4096)
        page = self.pages.get(block)
        if page is None:
            if len(self.pages) >= 16384:
                raise ValueError("step-id-pages-limit")
            self.pages[block] = page = bytearray(4096)
        if page[index]:
            page[index] = 2
            return False
        page[index] = 1
        self.count += 1
        return True

    def unique(self, value):
        block, index = divmod(value, 4096)
        page = self.pages.get(block)
        return page is not None and page[index] == 1


def inspect_ifc(path, stream, ev):
    guids = defaultdict(list)
    ids = ExpressIds()
    relations = []
    try:
        for eid, name, body in products_and_relations(stream):
            if not ids.add(eid):
                ev.issue("duplicate-express-id", path, expressId=eid)
            if name in PRODUCTS and (guid := GUID.match(body)):
                key = guid[1].decode("ascii")
                guids[key].append(eid)
                ev.fact("ifcIdentity", path=path, expressId=eid, type=name, globalId=key)
            elif name in PRODUCTS:
                ev.issue("invalid-product-guid", path, expressId=eid)
            if name in RELATIONS:
                args = argument_refs(body)
                owner, member = RELATIONS[name]
                if len(args) <= max(owner, member) or len(args[owner]) != 1 or not args[member]:
                    ev.issue("unparsed-ifc-relation", path, expressId=eid)
                else:
                    relations.append((eid, name, args[owner][0], args[member]))
            elif name in ("IFCPROPERTYSET", "IFCELEMENTQUANTITY"):
                fields = argument_refs(body)
                relations.append((eid, name, eid, fields[-1]))
            elif name.startswith(("IFCPROPERTY", "IFCQUANTITY")):
                ev.fact(
                    "ifcProperty",
                    path=path,
                    expressId=eid,
                    type=name,
                    parameters=body.decode("utf-8", "backslashreplace"),
                )
    except ValueError as error:
        ev.issue("incomplete-ifc-scan", path, detail=str(error))
        return {}
    for guid, values in guids.items():
        if len(values) > 1:
            ev.issue("duplicate-guid", path, guid=guid, ids=values)
        if not all(ids.unique(i) for i in values):
            guids[guid] = []
    for eid, name, owner, children in relations:
        missing = [v for v in [owner, *children] if not ids.unique(v)]
        if missing:
            ev.issue("unresolved-ifc-relation", path, expressId=eid, targets=missing)
        ev.fact("ifcRelation", path=path, expressId=eid, type=name, owner=owner, children=children)
    ev.metrics["ifcExpressIds"] += ids.count
    ev.metrics["ifcUniqueGlobalIds"] += sum(len(v) == 1 for v in guids.values())
    return dict(guids)


def associate(doc, models, ev):
    guid = doc.get("IFCGUID")
    if not guid or guid.casefold() in ("null", "-", "/"):
        return
    sources = [e.target for e in doc.edges if e.key == "IFCFILE"]
    hits = models.get(sources[0], {}).get(guid, []) if len(sources) == 1 else []
    if len(hits) != 1:
        ev.issue("unresolved-ifc-guid", doc.path, files=sources, guid=guid, candidates=hits)
    else:
        ev.fact("ifcBinding", path=doc.path, model=sources[0], globalId=guid, expressId=hits[0])
        ev.metrics["ifcBindings"] += 1
