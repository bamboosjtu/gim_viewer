// ownerId is a whole ID. A physical parent can instead be an occurrence
// within that whole, including an intermediate carrier with no rule type.
export function componentContexts(byId, assemblyRoots = []) {
  const physicalRoots = new Set(assemblyRoots);
  const roots = new Map(),
    cache = new Map();
  function pathFor(e, owner) {
    if (owner?.level !== "instance") return { state: "unowned", path: [] };
    const parent = e.parentId;
    if (!parent) return { state: "missing", path: [] };
    let members = roots.get(owner.id);
    if (!members) {
      // A whole also lists the source IDs of all its components. Only a
      // unique residual source or an explicit physical root can end a path.
      // A bank of single-phase transformers may have several such roots.
      members = new Set((owner.sourceIds ?? []).filter((id) => !byId.has(id)));
      roots.set(owner.id, members);
    }
    let paths = cache.get(owner.id);
    if (!paths) cache.set(owner.id, (paths = new Map()));
    if (!paths.has(parent))
      paths.set(parent, trace(parent, owner, members, byId, physicalRoots));
    return paths.get(parent);
  }
  return (e, owner) => {
    const { state, path } = pathFor(e, owner);
    return {
      ownerTypeId: owner?.entityTypeId ?? null,
      parentTypeId: path[0]?.entityTypeId ?? null,
      ancestorTypes: path.slice(1).map((x) => x.entityTypeId ?? null),
      state,
    };
  };
}

function trace(parent, owner, members, byId, physicalRoots) {
  const path = [],
    seen = new Set();
  let id = parent;
  while (id) {
    if (seen.has(id)) return { state: "cycle", path };
    if (path.length >= 64) return { state: "depth", path };
    seen.add(id);
    const p = byId.get(id);
    if (
      id === owner.id ||
      (!p && members.has(id) && (members.size === 1 || physicalRoots.has(id)))
    ) {
      path.push(owner);
      return { state: "complete", path };
    }
    if (!p) return { state: "missing", path };
    if (p.level !== "component" || p.ownerId !== owner.id)
      return { state: "foreign", path };
    path.push(p);
    id = p.parentId;
  }
  return { state: "missing", path };
}

// Historical parentTypeId always denotes the whole. Narrower rules opt
// into a specific path. No ancestor is a substitute attribute subject.
export function mismatch(rule, context) {
  if (rule.parentTypeId && rule.parentTypeId !== context.ownerTypeId)
    return "owner";
  const { directParentTypeId, ancestorTypeId, role } = rule;
  if (!directParentTypeId && !ancestorTypeId && !role) return null;
  if (context.state !== "complete") return "path";
  if (directParentTypeId && context.parentTypeId !== directParentTypeId)
    return "parent";
  if (ancestorTypeId && !context.ancestorTypes.includes(ancestorTypeId))
    return "ancestor";
  if (role && context.role !== role) return "role";
  return null;
}
