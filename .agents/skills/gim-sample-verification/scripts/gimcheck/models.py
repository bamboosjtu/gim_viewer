"""Geometry declarations only. No triangulation, CSG or renderer-dependent verdicts."""

import math
import re
import struct
from collections import Counter
from itertools import product as corners
from xml.etree import ElementTree as ET

from .source import color, numbers, placement, rgba

KNOWN = set(
    """Sphere RotationalEllipsoid Cuboid Table OffsetRectangularTable Cylinder
BendingCylindrical TruncatedCone EccentricTruncatedCone Ring RectangularRing EllipticRing
CircularGasket TableGasket SquareGasket StretchedBody AngleSteel I-shapedsteel ChannelSteel
T-Steels PorcelainBushing ConePorcelainBushing Insulator VTypeInsulator TerminalBlock
RectangularFixedPlate CircularFixedPlate Wire CurveCable Boolean H-beam BeamChannel
LightBeamChannel DoubleChannelSteel Cable""".upper().split()
)


def tag(node):
    return node.tag.split("}")[-1].upper()


def attrs(node):
    return {k.upper(): v for k, v in node.attrib.items()}


def bounds(points):
    return [[min(axis), max(axis)] for axis in zip(*points)]


def transformed(box, matrix):
    if not box:
        return None
    values = [
        [matrix[i] * x + matrix[i + 4] * y + matrix[i + 8] * z + matrix[i + 12] for i in range(3)]
        for x, y, z in corners(*box)
    ]
    if all(math.isfinite(c) for point in values for c in point):
        return bounds(values)


def simple_bounds(kind, attrs):
    dims = {"CUBOID": "LWH", "CYLINDER": "RH", "SPHERE": "R"}.get(kind)
    if not dims:
        return None
    size = numbers(",".join(attrs.get(k, "") for k in dims), len(dims))
    if not size or min(size) <= 0:
        return None
    if kind == "CUBOID":
        length, width, height = size
        return [[-length / 2, length / 2], [-width / 2, width / 2], [0, height]]
    r = size[0]
    return [[-r, r], [-r, r], [-r, r] if kind == "SPHERE" else [0, size[1]]]


def stretch(path, ordinal, source, ev):
    rows = [p for p in source.get("ARRAY", "").split(";") if p.strip()]
    points = [numbers(p, 3) for p in rows]
    normal = numbers(source.get("NORMAL", ""), 3)
    length = numbers(source.get("L", ""), 1)
    magnitude = math.hypot(*normal) if normal else 0
    valid = [p for p in points if p]
    delta = None
    if (
        len(set(valid)) < 3
        or len(valid) != len(rows)
        or not magnitude
        or not math.isfinite(magnitude)
        or not length
        or not length[0]
    ):
        ev.issue("invalid-stretch", path, ordinal=ordinal)
    else:
        delta = [x / magnitude * length[0] for x in normal]
    ev.fact(
        "stretch",
        path=path,
        ordinal=ordinal,
        points=len(rows),
        valid=len(valid),
        range=bounds(valid),
        normal=normal,
        normalLength=magnitude,
        displacement=delta,
    )
    if delta:
        top = [[a + b for a, b in zip(p, delta)] for p in valid]
        if all(math.isfinite(x) for p in top for x in p):
            return bounds(valid + top)
        ev.issue("invalid-stretch-range", path, ordinal=ordinal)


def entity_record(path, ordinal, node, ev, ranges):
    a = attrs(node)
    number = a.get("ID", "")
    entity = int(number) if re.fullmatch(r"[0-9]{1,16}", number) else None
    if entity is None or entity > 2**53 - 1:
        ev.issue("invalid-entity-id", path, ordinal=ordinal, raw=number)
        entity = None
    transform = placement(
        path,
        "Entity:" + str(ordinal),
        [(ordinal, attrs(c).get("VALUE", "")) for c in node if tag(c) == "TRANSFORMMATRIX"],
        ev,
    )
    paints = [attrs(c) for c in node if tag(c) == "COLOR"]
    paint = None
    if paints:
        paint = rgba(numbers(",".join(paints[0].get(x, "") for x in "RGBA"), 4))
        if not paint or len(paints) != 1:
            ev.issue("invalid-color", path, ordinal=ordinal)
            paint = None
    shapes = [c for c in node if tag(c) not in {"TRANSFORMMATRIX", "COLOR", "MATERIAL", "TEXTURE"}]
    primitive = tag(shapes[0]) if shapes else ""
    if primitive not in KNOWN:
        ev.issue("unclassified-primitive", path, ordinal=ordinal, tag=primitive)
    if len(shapes) > 1:
        ev.issue("multiple-primitives", path, ordinal=ordinal)
    params = attrs(shapes[0]) if shapes else {}
    for key, value in params.items():
        numeric = numbers(value, 1)
        if numeric:
            low, high = ranges.setdefault((primitive, key), [numeric[0], numeric[0]])
            ranges[primitive, key] = [min(low, numeric[0]), max(high, numeric[0])]
    box = simple_bounds(primitive, params)
    if primitive == "STRETCHEDBODY":
        box = stretch(path, ordinal, params, ev)
    if primitive in ("CUBOID", "SPHERE", "CYLINDER") and box is None:
        ev.issue("unverified-dimensions", path, ordinal=ordinal)
    texture = any("TEXTURE" in tag(c) or any("TEXTURE" in k for k in attrs(c)) for c in node.iter())
    visible = a.get("VISIBLE", "true").lower() not in ("false", "0")
    ev.metrics["visibleDeclarations"] += int(visible)
    ev.metrics["texturedDeclarations"] += int(texture)
    operands = []
    if primitive == "BOOLEAN":
        if params.get("TYPE", "").upper() not in ("UNION", "DIFFERENCE", "INTERSECTION"):
            ev.issue("unknown-boolean", path, ordinal=ordinal)
        for key in ("ENTITY1", "ENTITY2"):
            value = params.get(key, "")
            if re.fullmatch(r"\d{1,16}", value):
                operands.append(int(value))
            else:
                ev.issue("invalid-operand", path, ordinal=ordinal, field=key)
    return dict(
        id=entity,
        ordinal=ordinal,
        attributes=node.attrib,
        visible=visible,
        primitive=primitive,
        parameters=shapes[0].attrib if shapes else {},
        matrix=transform,
        rgba=paint,
        operands=operands,
        texture=texture,
        localBounds=box,
        materials=[
            dict(tag=c.tag, attributes=c.attrib)
            for c in node.iter()
            if tag(c) in ("MATERIAL", "TEXTURE", "IMAGETEXTURE", "COLOR")
        ],
    )


def boolean_check(path, rows, ev):
    ids = Counter(r["id"] for r in rows if r["id"] is not None)
    graph = {}
    for k, count in ids.items():
        if count > 1:
            ev.issue("duplicate-entity", path, id=k, count=count)
    for r in rows:
        key = r["id"]
        r["uniqueId"] = ids[key] == 1
        if not r["uniqueId"] or not r["operands"]:
            continue
        graph[key] = r["operands"]
        for target in graph[key]:
            if ids[target] != 1:
                ev.issue("unresolved-operand", path, id=key, target=target)
    done = set()
    visiting = set()
    for root in graph:
        stack = [(root, False)]
        while stack:
            key, leave = stack.pop()
            if leave:
                visiting.remove(key)
                done.add(key)
            elif key in visiting:
                ev.issue("boolean-cycle", path, id=key)
            elif key in graph and key not in done:
                visiting.add(key)
                stack.append((key, True))
                stack.extend((child, False) for child in graph[key])


def xml_model(path, text, ev, boxes):
    if re.search(r"<!DOCTYPE\b|<!ENTITY\b", text, re.I):
        ev.issue("xml-declaration-blocked", path)
        return "XML_INVALID"
    try:
        root = ET.fromstring(text)
    except ET.ParseError as exc:
        ev.issue("malformed-xml", path, line=exc.position[0])
        return "XML_INVALID"
    if tag(root) != "DEVICE":
        ev.issue("unknown-xml-root", path, tag=tag(root))
        return "XML_OTHER"
    containers = [c for c in root if tag(c) == "ENTITIES"]
    if len(containers) != 1:
        ev.issue("entities-section-count", path, count=len(containers))
    nodes = [c for group in containers for c in group if tag(c) == "ENTITY"]
    if any(tag(c) != "ENTITY" for group in containers for c in group):
        ev.issue("unknown-entities-child", path)
    ranges = {}
    rows = [entity_record(path, i, c, ev, ranges) for i, c in enumerate(nodes)]
    boolean_check(path, rows, ev)
    boxes[path] = []
    max_a = max((r["rgba"][3] for r in rows if r["rgba"]), default=0)
    for row in rows:
        row["color"] = color(row.pop("rgba"), max_a)
        if row["uniqueId"] and row["visible"]:
            box = transformed(row["localBounds"], row["matrix"])
            if box:
                boxes[path].append(box)
                ev.metrics["boundedEntities"] += 1
            else:
                ev.metrics["unboundedEntities"] += 1
        ev.fact("entity", path=path, **row)
    for (primitive, key), interval in sorted(ranges.items()):
        ev.fact("attributeRange", path=path, primitive=primitive, key=key, interval=interval)
    ev.metrics["entityDeclarations"] += len(rows)
    ev.fact("xml", path=path, primitives=Counter(r["primitive"] for r in rows), maxAlpha=max_a)
    if not rows:
        return (
            "XML_EMPTY_DEVICE" if len(containers) == 1 and not len(containers[0]) else "XML_OTHER"
        )
    return "XML_WITH_ENTITIES"


def stl(path, stream, size, ev, boxes):
    header = stream.read(84)
    count = struct.unpack_from("<I", header, 80)[0] if len(header) == 84 else None
    stream.seek(0)
    low = [math.inf] * 3
    high = [-math.inf] * 3

    def extend(vertex):
        if not all(map(math.isfinite, vertex)):
            raise ValueError("invalid vertex")
        for axis, v in enumerate(vertex):
            low[axis] = min(low[axis], v)
            high[axis] = max(high[axis], v)

    if count is not None and size == 84 + 50 * count:
        fmt = "binary"
        stream.seek(84)
        try:
            while block := stream.read(50 * 4096):
                for vertices in struct.iter_unpack("<12x9f2x", block):
                    for start in (0, 3, 6):
                        extend(vertices[start : start + 3])
        except (ValueError, struct.error):
            fmt = "invalid"
    elif header.lstrip().lower().startswith(b"solid"):
        fmt = "ascii"
        count = ends = vertices = 0
        complete = False
        for line in stream:
            key = line.strip().lower().split(None, 1)[:1]
            if key == [b"facet"]:
                count += 1
            elif key == [b"endfacet"]:
                ends += 1
            elif key == [b"vertex"]:
                vertices += 1
                try:
                    vertex = tuple(map(float, line.split()[1:]))
                    if len(vertex) != 3:
                        raise ValueError("invalid vertex")
                    extend(vertex)
                except ValueError:
                    fmt = "invalid"
            elif key == [b"endsolid"]:
                complete = True
        if count != ends or vertices != count * 3 or not complete:
            fmt = "invalid"
    else:
        fmt = "unknown"
    if fmt in ("unknown", "invalid"):
        ev.issue("invalid-stl", path)
    else:
        ev.metrics["stlTriangles"] += count
        if count:
            boxes[path] = [list(zip(low, high))]
    ev.fact(
        "stl",
        path=path,
        format=fmt,
        triangles=count if fmt in ("ascii", "binary") else None,
        bytes=size,
        header=header[:80].hex(),
        bounds=boxes.get(path),
    )
    return "STL_" + fmt.upper()
