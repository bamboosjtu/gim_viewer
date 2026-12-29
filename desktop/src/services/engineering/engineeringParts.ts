import { componentDefinition } from '../../engineering/catalogLabels.js';
import type { SourceMembership } from '../../engineering/types.js';
import type { EngineeringQuery } from '../../gim/engineering/projection.js';
import type { SourceRecord } from '../../gim/engineering/sourceEvidence.js';
import type { InspectorPart } from './engineeringInspectorModel.js';

function property(record: SourceRecord | undefined, key: RegExp): string {
  return (
    record?.properties
      .find(
        (p) =>
          p.keys?.some((k) => key.test(k)) &&
          p.value.trim() &&
          !/^(?:-|\/|无|软件自动生成|NULL\d*)$/i.test(p.value.trim()),
      )
      ?.value.trim() ?? ''
  );
}

export function instanceTitle(
  record: SourceRecord | undefined,
  fallback: string,
  resolved?: string,
) {
  const name = property(record, /^(?:工程中名称|PROJECTNAME)$/i) || record?.name || fallback;
  const phase = resolved || property(record, /^(?:相序|相别|PHASELABEL)$/i);
  return /^[ABC]$/i.test(phase) &&
    !name.toUpperCase().includes(phase.toUpperCase() + '相') &&
    !name.endsWith(phase)
    ? name + ' · ' + phase + '相'
    : name;
}

function partNote(member: SourceMembership, record: SourceRecord | undefined, linked: boolean) {
  if (member.disposition === 'pending_whole_member') return '随装配';
  const boundary = member.interpretation.materialBoundary;
  if (linked && boundary?.parentConflict) return '上级声明冲突';
  if (linked && boundary?.quantity === 'separate') return '独立计量';
  if (linked && boundary?.sameType) return '同类单列';
  if (linked) return member.ownerId ? '独立对象' : '仅来源';
  if (record?.attributeOnly) return '仅属性';
  if (
    member.compositionCandidates?.length ||
    member.interpretation.membershipStatus !== 'confirmed'
  )
    return '推测';
  return '';
}

export function materialInfo(query: EngineeringQuery, sourceId?: string, ownerId?: string) {
  const id = sourceId ?? (ownerId && query.tree(ownerId).roots[0]);
  const member = id && query.memberships.get(id);
  if (!member) return;
  const { materialBoundary: boundary, standardClass } = member.interpretation;
  if (!boundary) return;
  const parent = member.parentPartId && query.memberships.get(member.parentPartId);
  const separate = parent && parent.ownerId !== member.ownerId;
  const basis = boundary.parentConflict
    ? '上级声明不一致'
    : boundary.sameType && separate
      ? '本件与上级均声明为' + (standardClass?.label ?? '同类材料')
      : undefined;
  const quantity =
    boundary.quantity === 'separate'
      ? '独立计量'
      : boundary.quantity === 'included'
        ? '随上级计量'
        : boundary.quantity === 'conflict'
          ? '计量声明不一致'
          : separate
            ? '未声明独立计量'
            : undefined;
  if (basis || quantity) return { basis, quantity };
}

/** Walk only this whole and its boundary links, without changing the selection scope. */
export function inspectorParts(
  query: EngineeringQuery,
  ownerId: string,
  read: (id: string) => SourceRecord | undefined,
  branch?: string,
): InspectorPart[] {
  const tree = query.tree(ownerId);
  const result: InspectorPart[] = [];
  const pending = branch ? [branch] : [...tree.roots].reverse();
  const seen = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const member = query.memberships.get(id);
    if (!member) continue;
    const linked = member.ownerId !== ownerId;
    const node = tree.nodes.get(id);
    if (!linked) {
      const children = node?.children ?? [];
      const extra = query.attached(id);
      for (let i = extra.length - 1; i >= 0; i--) pending.push(extra[i].sourceId);
      for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
      if (id === branch || !visibleMember(member)) continue;
    }
    const source = read(id);
    const parentPartId = linked ? member.parentPartId : node?.parentSourceId;
    const parent = parentPartId ? read(parentPartId) : undefined;
    const hint = member.interpretation.assembly;
    const kind =
      componentDefinition(member.interpretation)?.label ??
      member.interpretation.standardClass?.label;
    const code = property(
      source,
      /^(?:位号|装置编号|三维设计模型编码|设备编码|GRIDIDENTIFICATIONSYSTEMCODE|PARTNAME)$/i,
    );
    result.push({
      sourceId: id,
      parentPartId,
      ownerId: member.ownerId,
      linked,
      label:
        member.interpretation.materialBoundary?.localName ||
        instanceTitle(source, hint?.role || kind || '未命名部件', hint?.phase),
      role: hint?.role,
      discipline: hint?.discipline,
      functional: hint?.kind === 'device',
      phase: hint?.phase,
      parent: instanceTitle(parent, ''),
      code: code.startsWith('&') ? '' : code,
      note: partNote(member, source, linked),
    });
  }
  return distinguishPlacements(result, read);
}

function visibleMember(member: SourceMembership) {
  const m = member.interpretation;
  return (
    m.meaning === 'part' ||
    m.meaning === 'neutral_set' ||
    (m.meaning === 'container' && m.assembly?.kind === 'structure')
  );
}

function distinguishPlacements(
  parts: InspectorPart[],
  read: (id: string) => SourceRecord | undefined,
) {
  const key = (p: InspectorPart) => JSON.stringify([p.parentPartId, p.label, p.code]);
  const counts = new Map<string, number>();
  for (const part of parts) {
    const k = key(part);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  for (const part of parts) {
    if (counts.get(key(part)) === 1) continue;
    const r = read(part.sourceId);
    const path = r?.devOccurrence?.assemblyPath.replace(/sub:/g, '');
    if (path) part.code = [part.code, '装配位置 ' + path].filter(Boolean).join(' · ');
  }
  return parts;
}

export function assemblyParent(
  query: EngineeringQuery,
  ownerId: string | undefined,
  read: (id: string) => SourceRecord | undefined,
) {
  if (!ownerId) return;
  const roots = query.tree(ownerId).roots;
  if (roots.length !== 1) return;
  const sourceId = query.memberships.get(roots[0])?.parentPartId;
  if (!sourceId) return;
  const parent = query.memberships.get(sourceId);
  if (!parent?.ownerId || parent.ownerId === ownerId || !parent.interpretation.assembly?.kind)
    return;
  return { sourceId, label: instanceTitle(read(sourceId), parent.interpretation.assembly.role) };
}

/** A functional member may own several physical renderable descendants. */
export function assemblyScope(query: EngineeringQuery, id: string) {
  const member = query.memberships.get(id);
  const selected = new Set([id]);
  if (!member?.ownerId || !member.interpretation.assembly) return selected;
  const tree = query.tree(member.ownerId);
  for (const current of selected)
    for (const child of tree.nodes.get(current)?.children ?? []) selected.add(child);
  return selected;
}

export function assemblyDetails(
  query: EngineeringQuery,
  id: string,
  read: (id: string) => SourceRecord | undefined,
) {
  const member = query.memberships.get(id);
  const hint = member?.interpretation.assembly;
  if (!hint || !member?.ownerId) return {};
  const parentId = query.tree(member.ownerId).nodes.get(id)?.parentSourceId;
  const phase = hint.phase === 'ABC' ? '三相' : hint.phase && hint.phase + '相';
  return {
    memberInfo: {
      role: [hint.role, hint.discipline, hint.roleBasis === 'type' ? '' : '推测']
        .filter(Boolean)
        .join(' · '),
      phase:
        phase &&
        phase +
          (hint.phaseBasis === 'parent'
            ? ' · 随上级'
            : hint.phaseBasis === 'name'
              ? ' · 推测'
              : ''),
      parentId,
      parent: parentId ? instanceTitle(read(parentId), '上级装配') : undefined,
    },
    parts: inspectorParts(query, member.ownerId, read, id),
  };
}

export function inspectorOwner(
  single: SourceRecord | undefined,
  query: EngineeringQuery,
  bySource: ReadonlyMap<string, string | null>,
) {
  if (!single) return;
  const parent = query.memberships.get(single.id)?.parentPartId;
  return bySource.get(single.id) ?? (parent ? bySource.get(parent) : undefined);
}
