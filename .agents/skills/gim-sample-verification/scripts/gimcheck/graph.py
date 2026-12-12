"""Resolve roots, instances and source-scoped associations independently of any viewer."""

import math
import posixpath
from collections import defaultdict

from .ifc import associate
from .line import inspect_groups
from .models import transformed
from .source import IDENTITY, product, suffix

LEAVES = {".mod", ".stl", ".gl"}
ASSEMBLY = LEAVES | {".dev", ".phm"}
MAX_VISITS = 500_000


def physical_edges(doc):
    for edge in doc.edges:
        if edge.key.startswith(("SUBDEVICE", "SOLIDMODEL", "SOLIDS")):
            yield edge


def equipment_root(devs, docs, ev):
    """A disconnected library or a cyclic component has no implicit root."""
    children = set()
    for dev in devs:
        children.update(e.target for e in physical_edges(docs[dev]) if suffix(e.target) == ".dev")
    roots = sorted(devs - children)
    if len(roots) != 1:
        ev.issue("no-unique-dev-root", "", roots=roots)
        return None
    seen = set()
    active = set()
    leaf = False
    stack = [(roots[0], False)]
    while stack:
        path, done = stack.pop()
        if done:
            active.remove(path)
            continue
        if path in active:
            ev.issue("assembly-cycle", path)
            return None
        if path in seen:
            continue
        seen.add(path)
        if suffix(path) in LEAVES:
            leaf = True
            continue
        if path in docs:
            active.add(path)
            stack.append((path, True))
            stack.extend((edge.target, False) for edge in physical_edges(docs[path]))
    if (
        not leaf
        or not devs <= seen
        or any(d.unresolved_child for p, d in docs.items() if p in seen)
    ):
        ev.issue("unproven-dev-root", roots[0], detached=sorted(devs - seen))
        return None
    return roots[0]


def roots_for(docs, magic, ev):
    cbms = [d for d in docs.values() if suffix(d.path) == ".cbm"]
    roots = [d.path for d in cbms if posixpath.basename(d.path).lower() == "project.cbm"]
    device = len(cbms) == 1 and cbms[0].entity == "DEVICE"
    line = magic == "GIMPKGT" or (
        magic not in ("GIMPKGT", "GIMPKGS")
        and any(d.get("GROUPTYPE").upper() in {"TOWER", "CROSS", "WIRE"} for d in cbms)
    )
    if device and not line:
        if not any(
            e.key == "OBJECTMODELPOINTER" and suffix(e.target) == ".dev" for e in cbms[0].edges
        ):
            ev.issue("unresolved-device-root", cbms[0].path)
            return "unknown", None
        return "equipment", cbms[0].path
    if not cbms and not line:
        root = equipment_root({p for p in docs if suffix(p) == ".dev"}, docs, ev)
        return ("equipment" if root else "unknown"), root
    if len(roots) != 1:
        ev.issue("project-root-count", "", roots=roots)
        return "unknown", None
    if not docs[roots[0]].values and not docs[roots[0]].edges:
        ev.issue("empty-project-root", roots[0])
        return "unknown", None
    return ("line" if line else "substation"), roots[0]


class Traversal:
    def __init__(self, docs, ev, boxes):
        self.docs = docs
        self.ev = ev
        self.boxes = {
            p: [
                [min(box[i][0] for box in group), max(box[i][1] for box in group)] for i in range(3)
            ]
            for p, group in boxes.items()
            if group
        }
        self.visits = 0
        self.seen = set()
        self.ancestors = set()
        self.truncated = False
        self.depth_limited = False

    def enter(self, path, route):
        if self.truncated:
            return False
        if self.visits >= MAX_VISITS:
            self.ev.issue("occurrence-limit", path)
            self.truncated = True
            return False
        self.visits += 1
        if len(self.ancestors) >= 512 or path in self.ancestors:
            self.ev.issue(
                "reference-cycle" if path in self.ancestors else "depth-limit", path, route=route
            )
            if path not in self.ancestors:
                self.depth_limited = True
            return False
        self.seen.add(path)
        return True

    def assembly(self, path, world, route, owner, scope, paint=None):
        if not self.enter(path, route):
            return
        extension = suffix(path)
        ev = self.ev
        if extension not in ASSEMBLY:
            ev.issue("unknown-assembly-target", path)
            return
        if not all(map(math.isfinite, world)):
            ev.issue("nonfinite-composition", path)
            return
        ev.fact(
            "placement",
            path=path,
            route=route,
            owner=owner,
            matrix=world,
            paint=paint,
            knownPartBounds=transformed(self.boxes.get(path), world),
        )
        if extension in LEAVES:
            ev.metrics["leafOccurrences"] += 1
            if extension == ".stl":
                ev.fact("stlUpstream", path=path, owner=owner, route=route)
            return
        if extension == ".dev":
            ev.metrics["devOccurrences"] += 1
            scope[path].append(route)
        else:
            ev.metrics["phmOccurrences"] += 1
        doc = self.docs.get(path)
        if not doc:
            return
        self.ancestors.add(path)
        for edge in physical_edges(doc):
            if self.truncated:
                break
            child = route + [[edge.key, edge.line, edge.target]]
            self.assembly(
                edge.target,
                product(world, edge.transform),
                child,
                owner,
                scope,
                edge.paint or paint,
            )
        self.ancestors.remove(path)

    def part(self, doc, scope, route, target):
        candidates = scope.get(target, []) if target else []
        if len(candidates) != 1:
            self.ev.issue(
                "ambiguous-part" if candidates else "unbound-part",
                doc.path,
                target=target,
                count=len(candidates),
            )
        self.ev.fact(
            "partBinding",
            path=doc.path,
            route=route,
            target=target,
            candidateCount=len(candidates),
            placement=candidates[0] if len(candidates) == 1 else None,
        )

    def cbm(self, path, world, route, scope):
        if not self.enter(path, route) or path not in self.docs:
            return
        doc = self.docs[path]
        self.ev.metrics["cbmOccurrences"] += 1
        local = product(world, doc.transform)
        if not all(map(math.isfinite, local)):
            self.ev.issue("nonfinite-composition", path)
            return
        self.ev.fact("cbmOccurrence", path=path, route=route, entity=doc.entity, matrix=local)
        self.ancestors.add(path)
        pointer = next((e for e in doc.edges if e.key == "OBJECTMODELPOINTER"), None)
        if doc.entity == "PARTINDEX":
            self.part(doc, scope, route, pointer.target if pointer else None)
        elif pointer and suffix(pointer.target) == ".dev":
            scope = defaultdict(list)
            self.ev.metrics["physicalRoots"] += 1
            child = route + [[pointer.key, pointer.line, pointer.target]]
            self.assembly(pointer.target, local, child, path, scope)
        elif pointer:
            self.ev.issue("unexpected-model-target", path, target=pointer.target)
        for edge in doc.edges:
            if self.truncated:
                break
            if (
                suffix(edge.target) != ".cbm"
                or edge.key in ("BACKSTRING", "FRONTSTRING")
                or edge.key.startswith(("POINT", "FILE"))
            ):
                continue
            self.cbm(edge.target, local, route + [[edge.key, edge.line, edge.target]], scope)
        self.ancestors.remove(path)


def analyze(docs, paths, models, families, identity, ev, boxes):
    project, root = roots_for(docs, identity["magic"], ev)
    traversal = Traversal(docs, ev, boxes)
    traversal.truncated = not root
    ev.fact("root", path=root, kind=project)
    if root and suffix(root) == ".dev":
        ev.metrics["physicalRoots"] += 1
        traversal.assembly(root, IDENTITY, [root], root, defaultdict(list))
    elif root:
        traversal.cbm(root, IDENTITY, [root], {})
    for doc in docs.values():
        if suffix(doc.path) == ".cbm":
            if doc.entity in {"F1SYSTEM", "F2SYSTEM", "F3SYSTEM", "F4SYSTEM", "PARTINDEX"}:
                ev.metrics["nodes." + doc.entity] += 1
            associate(doc, models, ev)
    if project == "line":
        inspect_groups(docs, traversal.seen, families, ev)
    summarize(docs, paths, traversal, ev)
    return project


def summarize(docs, paths, traversal, ev):
    incoming = defaultdict(list)
    for doc in docs.values():
        for edge in doc.edges:
            incoming[edge.target].append([doc.path, edge.line, edge.key])
    for path in sorted(paths):
        ext = suffix(path)
        if ext not in ASSEMBLY | {".cbm"}:
            continue
        reachable = path in traversal.seen
        state = (
            "reachable"
            if reachable
            else ("unknown" if traversal.truncated or traversal.depth_limited else "unreached")
        )
        ev.metrics[state + "." + ext[1:]] += 1
        ev.fact("reachability", path=path, status=state, parents=incoming[path])
        if reachable and ext in LEAVES:
            ev.metrics["uniqueLeaves"] += 1
        if reachable and ext == ".cbm":
            ev.metrics["uniqueCbm"] += 1
            if path in docs and docs[path].entity:
                ev.fact("semanticNode", path=path, entity=docs[path].entity, parents=incoming[path])
        if reachable and ext == ".dev":
            ev.metrics["uniqueDev"] += 1
