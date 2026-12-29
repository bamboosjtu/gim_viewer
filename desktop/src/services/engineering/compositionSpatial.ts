import { recognitionCategory } from '../../engineering/catalogLabels.js';
import type { EngineeringSnapshot } from '../../engineering/types.js';
import type {
  CompositionAssignment,
  CompositionGroup,
  CompositionDeclaration,
} from '../../engineering/composition.js';
import {
  assignEngineeringComposition,
  buildingPaths,
  canonicalBuildingName,
  isRoomBuildingName,
  supportTitle,
} from '@gim/gim-sdk/projection';
import type { SourceCompositionEvidence } from '../../gim/engineering/compositionContexts.js';

/** Projection heuristics, not engineering identity rules. Distances are metres.
 * The projection never changes engineering whole/source identity. */
export const SPATIAL_PROJECTION_POLICY = Object.freeze({
  version: 'composition-spatial-v1',
  maxExtent: 500,
  gridSize: 8,
  joinMargin: 0.6,
  voteMargin: 0.5,
  containmentMargin: 1,
  minMembers: 3,
  minArea: 12,
  minWidth: 2,
  minTop: 2,
  minVotes: 2,
  highVoltageKv: 66,
  areaDistance: 12,
  areaSeparation: 2,
});
const policy = SPATIAL_PROJECTION_POLICY;

/** Absolute source Z-up metres; no scene visibility, mesh identity or F depth. */
export interface CompositionBounds {
  entityId: string;
  bounds: number[];
}
export interface CompositionSpatialDiagnostics {
  footprints: Array<{
    bounds: number[];
    members: number;
    names: string[];
    votes: Array<[string, number]>;
    chosen: string;
  }>;
  firewallStacks?: Array<{ bounds: number[]; members: number }>;
}
type Box = number[];
/** web-ifc/RegionalIndex bounds are absolute Y-up metres. The composition
 * projection consumes the source Z-up metre frame; keep this conversion in one
 * place so static and runtime evidence cannot drift. */
export function fromIfcYUpBounds(
  bounds: readonly number[],
  offset?: readonly [number, number],
): number[] | undefined {
  if (bounds.length !== 6 || !bounds.every(Number.isFinite)) return undefined;
  const [minX, minY, minZ, maxX, maxY, maxZ] = bounds;
  const dx = offset?.[0] ?? 0,
    dy = offset?.[1] ?? 0;
  return [minX + dx, -maxZ + dy, minY, maxX + dx, -minZ + dy, maxY];
}

const center = (b: Box) => [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2];
const contains = (b: Box, p: number[], margin = 0) =>
  p[0] >= b[0] - margin && p[0] <= b[3] + margin && p[1] >= b[1] - margin && p[1] <= b[4] + margin;
const area = (b: Box) => (b[3] - b[0]) * (b[4] - b[1]);
const union = (a: Box, b: Box) => a.map((n, i) => (i < 3 ? Math.min(n, b[i]) : Math.max(n, b[i])));
const valid = (b: Box) =>
  b.length === 6 &&
  b.every(Number.isFinite) &&
  b.slice(0, 3).every((n, i) => b[i + 3] >= n) &&
  b[3] - b[0] < policy.maxExtent &&
  b[4] - b[1] < policy.maxExtent;
const civil: CompositionGroup = { key: 'civil', title: '建筑工程', kind: 'discipline', order: 0 };

type BuildingExtent = {
  group: CompositionGroup;
  box: Box;
  count: number;
  paths: CompositionGroup[][];
};
function overlappingBuildings(a: BuildingExtent, b: BuildingExtent) {
  if (Math.min(a.count, b.count) < policy.minMembers) return false;
  const overlap = (axis: number) =>
    Math.max(0, Math.min(a.box[axis + 3], b.box[axis + 3]) - Math.max(a.box[axis], b.box[axis]));
  const smaller = Math.min(area(a.box), area(b.box));
  return (
    smaller >= policy.minArea &&
    overlap(0) * overlap(1) >= 0.85 * smaller &&
    smaller >= 0.4 * Math.max(area(a.box), area(b.box)) &&
    overlap(2) > 0
  );
}

// Exporters sometimes suffix the structural copy of an architectural model.
// Collapse only the projection path, never the physical objects or their IDs.
function reconcileBuildings(base: CompositionAssignment[], boxes: Map<string, Box>) {
  const named = new Map<string, BuildingExtent>();
  for (const row of base) {
    const box = boxes.get(row.entityId);
    if (!box) continue;
    for (const path of row.paths) {
      const group = path[1];
      if (group?.kind !== 'building') continue;
      const old = named.get(group.title);
      if (old) {
        old.box = union(old.box, box);
        old.count++;
        old.paths.push(path);
      } else named.set(group.title, { group, box, count: 1, paths: [path] });
    }
  }
  const matches = new Map<BuildingExtent, BuildingExtent[]>();
  for (const [title, b] of named) {
    const stem = title.match(/^(.+(?:楼|用房|泵房|配电室))\s*\d+$/)?.[1];
    const a = stem && named.get(stem);
    if (!a || !overlappingBuildings(a, b)) continue;
    const list = matches.get(a) ?? [];
    list.push(b);
    matches.set(a, list);
  }
  for (const [building, peers] of matches) {
    if (peers.length !== 1) continue;
    for (const path of peers[0].paths) path[1] = building.group;
  }
}

function wallBuildingName(walls: EngineeringSnapshot['entities']) {
  const votes = new Map<string, number>();
  for (const wall of walls) {
    if (recognitionCategory(wall) !== 'C-A1') continue;
    const title = canonicalBuildingName(wall.name);
    if (title && !isRoomBuildingName(title)) votes.set(title, (votes.get(title) ?? 0) + 1);
  }
  if (votes.size !== 1) return;
  const [title, count] = [...votes][0];
  if (count >= policy.minVotes)
    return { key: 'building:' + title.toLowerCase(), title, kind: 'building' as const, order: 0 };
}

function buildingPart(e: EngineeringSnapshot['entities'][number]) {
  return (
    /^C-A|^C-B/.test(recognitionCategory(e)) ||
    /钢爬梯/.test(e.name) ||
    ((e.category === 'C02' || e.category === 'C04') && !/主变.*基础|油池|围墙|道路/.test(e.name))
  );
}

/** Spatial evidence refines business ownership only. Wholes, membership and
 * source identities are invariant. Ambiguous footprints remain unassigned. */
export function projectSpatialComposition(
  snapshot: EngineeringSnapshot,
  facts: readonly SourceCompositionEvidence[],
  bounds: readonly CompositionBounds[],
  diagnostics?: CompositionSpatialDiagnostics,
  declarations: readonly CompositionDeclaration[] = [],
): CompositionAssignment[] {
  const base = assignEngineeringComposition(snapshot, facts, declarations),
    assignment = new Map(base.map((a) => [a.entityId, a]));
  const evidence = new Map(facts.map((f) => [f.entityId, f])),
    boxes = new Map<string, Box>();
  for (const row of bounds)
    if (valid(row.bounds)) {
      boxes.set(
        row.entityId,
        boxes.has(row.entityId) ? union(boxes.get(row.entityId)!, row.bounds) : row.bounds.slice(),
      );
    }
  reconcileBuildings(base, boxes);
  applyDistributionAreas(base, boxes, evidence);
  const firewallMembers = collectFirewallStacks(snapshot, boxes, evidence, diagnostics);
  const anchors = snapshot.entities.flatMap((e) => {
    if (!recognitionCategory(e).startsWith('E')) return [];
    const groups = new Map(
      (assignment.get(e.id)?.paths ?? [])
        .flatMap((path) =>
          path.filter(
            (g) => g.kind === 'system' && (g.key === 'main' || g.key.startsWith('distribution:')),
          ),
        )
        .map((g) => [g.key, g]),
    );
    if (groups.size !== 1) return [];
    const points = boxes.has(e.id)
      ? [center(boxes.get(e.id)!)]
      : (evidence.get(e.id)?.positions ?? []);
    return points
      .filter((p) => p.length === 3 && p.every(Number.isFinite))
      .map((point) => ({ point, group: [...groups.values()][0], id: e.id }));
  });
  const areaPath = (
    entity: EngineeringSnapshot['entities'][number],
    group: CompositionGroup,
  ): CompositionGroup[] => {
    const foundation =
      ['C-B2', 'C-B3', 'C-B4'].includes(recognitionCategory(entity)) ||
      (/基础|杯口|承台|垫层/.test(entity.name) && !/支架|构架/.test(entity.name));
    const firewall =
      !foundation &&
      (firewallMembers.has(entity.id) ||
        evidence.get(entity.id)?.deliveryStructureNames?.some((n) => n.value === '防火墙') ||
        (recognitionCategory(entity) === 'C-A1' && /防火墙|防火.*墙|墙.*防火/.test(entity.name)));
    const title = firewall
      ? '防火墙'
      : foundation
        ? '基础'
        : supportTitle(entity, recognitionCategory(entity));
    return [
      civil,
      {
        key: `area:${group.key}`,
        title: group.key === 'main' ? '主变区域' : `${group.title}区域`,
        kind: 'area',
        order: 20,
      },
      {
        key: `area:${group.key}:${firewall ? 'firewall' : foundation ? 'foundation' : title}`,
        title,
        kind: 'structure',
        order: firewall ? 30 : foundation ? 20 : 10,
      },
    ];
  };
  const architecturalSeeds = new Set(['C-A1', 'C-A2', 'C-A3', 'C-A4', 'C-A5', 'C-A6']);
  const seeds = snapshot.entities.filter(
    (e) =>
      architecturalSeeds.has(recognitionCategory(e)) &&
      boxes.has(e.id) &&
      (evidence.get(e.id)?.sourceHints ?? []).some((p) =>
        /建筑|配电.*楼|辅助用房|主控.*楼|警卫|门卫/.test(p),
      ) &&
      boxes.get(e.id)![5] > policy.minTop,
  );
  const parents = seeds.map((_, i) => i),
    find = (i: number): number => (parents[i] === i ? i : (parents[i] = find(parents[i])));
  // Spatial hash keeps large structural files from quadratic all-pairs scans.
  const cells = new Map<string, number[]>(),
    size = policy.gridSize,
    margin = policy.joinMargin;
  seeds.forEach((e, i) => {
    const b = boxes.get(e.id)!,
      seen = new Set<number>();
    for (let x = Math.floor((b[0] - margin) / size); x <= Math.floor((b[3] + margin) / size); x++)
      for (
        let y = Math.floor((b[1] - margin) / size);
        y <= Math.floor((b[4] + margin) / size);
        y++
      ) {
        const key = `${x},${y}`,
          hits = cells.get(key) ?? [];
        for (const j of hits)
          if (!seen.has(j)) {
            seen.add(j);
            const a = boxes.get(seeds[j].id)!;
            if (
              a[0] <= b[3] + margin &&
              a[3] >= b[0] - margin &&
              a[1] <= b[4] + margin &&
              a[4] >= b[1] - margin
            )
              parents[find(i)] = find(j);
          }
        hits.push(i);
        cells.set(key, hits);
      }
  });
  const components = new Map<number, { box: Box; ids: string[] }>();
  seeds.forEach((e, i) => {
    const root = find(i),
      b = boxes.get(e.id)!,
      old = components.get(root);
    if (old) {
      old.box = union(old.box, b);
      old.ids.push(e.id);
    } else components.set(root, { box: b.slice(), ids: [e.id] });
  });
  const footprints = [...components.values()].filter(
    (c) =>
      c.ids.length >= policy.minMembers &&
      area(c.box) >= policy.minArea &&
      Math.min(c.box[3] - c.box[0], c.box[4] - c.box[1]) >= policy.minWidth,
  );
  const buildings = footprints.map((c, index) => {
    const names = new Map<string, CompositionGroup>();
    const contained = snapshot.entities.filter(
      (e) =>
        recognitionCategory(e).startsWith('C-A') &&
        boxes.has(e.id) &&
        contains(c.box, center(boxes.get(e.id)!)),
    );
    for (const e of contained)
      for (const path of assignment.get(e.id)?.paths ?? []) {
        const building = path.find((p) => p.kind === 'building');
        if (building) names.set(building.key, building);
      }
    let name = footprintTitle(names, contained);
    const voteCounts: Array<[string, number]> = [];
    let declaredName = false,
      fallbackName: CompositionGroup | undefined;
    if (!name && names.size === 0) {
      const ranked = buildingVotes(facts, boxes, assignment, c.box);
      voteCounts.push(...ranked.map((v) => [v.group.title, v.count] as [string, number]));
      const chosen = distributionVote(ranked);
      if (chosen && chosen.count >= policy.minVotes) {
        const declared = new Map(
          declarations
            .flatMap((d) =>
              d.path.filter((g) => g.kind === 'building' && /^配电室\d*$/.test(g.title)),
            )
            .map((g) => [g.key, g]),
        );
        const title = `${chosen.group.title}楼`;
        fallbackName = {
          key: `building:${title.toLowerCase()}`,
          title,
          kind: 'building',
          order: 0,
        };
        declaredName = declared.size === 1;
        name = declaredName ? [...declared.values()][0] : fallbackName;
      }
    }
    // Anonymous physical building remains visible, without inventing a use.
    const main = anchors.filter((a) => a.group.key === 'main' && contains(c.box, a.point));
    const roof = contained.some(
      (e) =>
        recognitionCategory(e) === 'C-A6' ||
        (recognitionCategory(e) === 'C-A2' &&
          area(boxes.get(e.id)!) >= area(c.box) * 0.2 &&
          boxes.get(e.id)![2] > policy.minTop),
    );
    const outdoor = !name && names.size === 0 && new Set(main.map((a) => a.id)).size >= 2 && !roof;
    return {
      ...c,
      area: outdoor ? main[0].group : undefined,
      declaredName,
      fallbackName,
      names: [...names.values()].map((n) => n.title),
      votes: voteCounts,
      name: name ?? {
        key: `building:spatial:${c.box
          .slice(0, 2)
          .map((n) => Math.round(n * 10))
          .join(':')}`,
        title: `建筑物${index + 1}`,
        kind: 'building' as const,
        order: 0,
      },
      ambiguous: names.size > 1,
    };
  });
  const reservoirs = attachedReservoirs(snapshot, boxes, buildings);
  const anonymous = buildings.filter(
    (b) => !b.area && !b.ambiguous && b.name.key.startsWith('building:spatial:'),
  );
  if (
    anonymous.length === 1 &&
    buildings.length > 1 &&
    buildings.some((b) => b.name.title.includes('配电装置楼'))
  )
    anonymous[0].name.title = '附属建筑';
  const declaredCounts = new Map<string, number>();
  for (const building of buildings)
    if (building.declaredName)
      declaredCounts.set(building.name.key, (declaredCounts.get(building.name.key) ?? 0) + 1);
  for (const building of buildings) {
    if (building.declaredName && declaredCounts.get(building.name.key)! > 1) {
      building.name = building.fallbackName!;
    }
    diagnostics?.footprints.push({
      bounds: building.box,
      members: building.ids.length,
      names: building.names,
      votes: building.votes,
      chosen: building.area ? '主变区域' : building.name.title,
    });
  }
  for (const e of snapshot.entities) {
    if (!buildingPart(e) || !boxes.has(e.id)) continue;
    const b = boxes.get(e.id)!,
      p = center(b),
      hits = buildings.filter(
        (c) =>
          !c.ambiguous &&
          (fitsFootprint(c.box, b, p, e) ||
            (b[5] <= 0.5 &&
              reservoirs.has(c.box) &&
              fitsFootprint(reservoirs.get(c.box)!, b, p, e))),
      );
    if (hits.length !== 1) continue;
    const building = hits[0],
      old = assignment.get(e.id)!;
    // An explicit building path stays semantic, even when its footprint agrees.
    if (old.paths.some((path) => path[1]?.kind === 'building' || path[1]?.kind === 'facility'))
      continue;
    if (building.area && old.paths.some((path) => path.some((g) => g.kind === 'area'))) continue;
    if (building.area) {
      assignment.set(e.id, { entityId: e.id, paths: [areaPath(e, building.area)], inferred: true });
      continue;
    }
    const floors = (evidence.get(e.id)?.spaces ?? []).flatMap((s) => s.storeys),
      unique = new Map(floors.map((f) => [f.evidenceId, f]));
    const floor = [...unique.values()];
    const path: CompositionGroup[] = [civil, building.name];
    if (floor.length === 1)
      path.push({
        key: `floor:${floor[0].value.normalize('NFKC').trim().toLowerCase()}`,
        title: floor[0].value,
        kind: 'storey',
        order: floor[0].elevationMetres,
      });
    else if (floor.length > 1)
      path.push({ key: 'floor:shared', title: '跨层构件', kind: 'storey' });
    assignment.set(e.id, { entityId: e.id, paths: [path], inferred: true });
  }
  // Room/MEP delivery files which only expose a room name can be placed under a
  // single physical building when their source bounds are fully contained.
  for (const e of snapshot.entities) {
    if (!boxes.has(e.id) || buildingPart(e)) continue;
    const room = (evidence.get(e.id)?.spaces ?? [])
      .map((space) => canonicalBuildingName(space.building.value) || space.building.value)
      .find((name) => isRoomBuildingName(name));
    if (!room) continue;
    const semantic = buildingPaths(evidence.get(e.id));
    if (
      semantic.some((path) =>
        path.some((group) => group.kind === 'building' && !isRoomBuildingName(group.title)),
      )
    )
      continue;
    const b = boxes.get(e.id)!,
      p = center(b),
      hits = buildings.filter(
        (c) =>
          !c.area &&
          !c.ambiguous &&
          contains(c.box, p, policy.joinMargin) &&
          b[0] >= c.box[0] - policy.containmentMargin &&
          b[3] <= c.box[3] + policy.containmentMargin &&
          b[1] >= c.box[1] - policy.containmentMargin &&
          b[4] <= c.box[4] + policy.containmentMargin,
      );
    if (hits.length !== 1) continue;
    const building = hits[0];
    assignment.set(e.id, {
      entityId: e.id,
      paths: [
        [civil, building.name, { key: `room:${room}`, title: room, kind: 'storey', order: 0 }],
      ],
    });
  }
  for (const e of snapshot.entities) {
    const old = assignment.get(e.id)!,
      b = boxes.get(e.id);
    if (
      !b ||
      !/^C-B|^C-A[1345]$/.test(recognitionCategory(e)) ||
      old.paths.some((p) => p[0]?.key !== 'unclassified')
    )
      continue;
    const distances = new Map<string, { distance: number; group: CompositionGroup; id: string }>();
    for (const anchor of anchors) {
      const distance = Math.hypot(
        Math.max(b[0] - anchor.point[0], 0, anchor.point[0] - b[3]),
        Math.max(b[1] - anchor.point[1], 0, anchor.point[1] - b[4]),
      );
      if (distance > policy.areaDistance) continue;
      if (distance < (distances.get(anchor.group.key)?.distance ?? Infinity))
        distances.set(anchor.group.key, { distance, group: anchor.group, id: anchor.id });
    }
    const ranked = [...distances.values()].sort((a, b) => a.distance - b.distance);
    if (
      !ranked.length ||
      (ranked.length > 1 && ranked[1].distance - ranked[0].distance < policy.areaSeparation)
    )
      continue;
    assignment.set(e.id, { entityId: e.id, paths: [areaPath(e, ranked[0].group)], inferred: true });
  }
  for (const e of snapshot.entities) {
    const stack = firewallMembers.get(e.id),
      old = assignment.get(e.id);
    if (!stack || !old || old.paths.some((path) => path.some((group) => group.kind === 'building')))
      continue;
    if (!old.paths.some((path) => path.some((group) => group.key === 'area:main'))) continue;
    assignment.set(e.id, {
      entityId: e.id,
      paths: [areaPath(e, { key: 'main', title: '主变压器系统', kind: 'system' })],
      inferred: true,
    });
  }
  return snapshot.entities.map((e) => assignment.get(e.id)!);
}

function collectFirewallStacks(
  snapshot: EngineeringSnapshot,
  boxes: Map<string, Box>,
  evidence: Map<string, SourceCompositionEvidence>,
  diagnostics?: CompositionSpatialDiagnostics,
) {
  // A mixed "main foundation and fire wall" delivery file is not a wall
  // declaration for every product. A thin, long wall repeated at the same XY
  // footprint across contiguous elevations is a source-backed wall stack.
  const wallStacks = new Map<string, Array<{ id: string; box: Box; file: string }>>();
  for (const entity of snapshot.entities) {
    if (recognitionCategory(entity) !== 'C-A1') continue;
    const box = boxes.get(entity.id);
    if (!box) continue;
    const width = Math.min(box[3] - box[0], box[4] - box[1]),
      length = Math.max(box[3] - box[0], box[4] - box[1]);
    if (width > 0.35 || length < 6 || box[5] - box[2] < 0.5) continue;
    for (const file of evidence.get(entity.id)?.sourceHints ?? []) {
      if (!/主变.*基础.*防火墙/.test(file)) continue;
      const key = JSON.stringify([
        file,
        ...[box[0], box[1], box[3], box[4]].map((n) => Math.round(n * 4)),
      ]);
      const group = wallStacks.get(key) ?? [];
      group.push({ id: entity.id, box, file });
      wallStacks.set(key, group);
    }
  }
  const firewallMembers = new Map<string, string[]>();
  for (const group of wallStacks.values()) {
    if (group.length < 3) continue;
    const ordered = [...group].sort((a, b) => a.box[2] - b.box[2]);
    if (ordered[ordered.length - 1].box[5] - ordered[0].box[2] < 4) continue;
    if (ordered.slice(1).some((row, i) => row.box[2] > ordered[i].box[5] + 0.08)) continue;
    const ids = ordered.map((row) => row.id);
    ids.forEach((id) => firewallMembers.set(id, ids));
    diagnostics?.firewallStacks?.push({
      bounds: ordered.map((row) => row.box).reduce(union),
      members: ids.length,
    });
  }
  return firewallMembers;
}

function footprintTitle(
  names: Map<string, CompositionGroup>,
  contained: EngineeringSnapshot['entities'],
) {
  if (names.size === 0) return wallBuildingName(contained);
  if (names.size === 1) return [...names.values()][0];
}

function distributionVote(ranked: { group: CompositionGroup; count: number }[]) {
  // A delivery building can contain both GIS and 10kV switchgear. The
  // numerous small cabinets do not rename its higher-voltage GIS building.
  const high = ranked.filter(
      (v) =>
        Number(v.group.key.split(':')[1]) >= policy.highVoltageKv && v.count >= policy.minVotes,
    ),
    low = ranked.filter((v) => Number(v.group.key.split(':')[1]) < policy.highVoltageKv);
  const chosen =
    high.length === 1 && low.length + high.length === ranked.length
      ? high[0]
      : ranked.length === 1
        ? ranked[0]
        : undefined;
  return chosen;
}

function fitsFootprint(
  box: Box,
  b: Box,
  point: number[],
  e: EngineeringSnapshot['entities'][number],
) {
  // An entrance canopy or stair can extend outside a wall. Its inner edge
  // still has to touch the building, and a second hit remains ambiguous.
  const entrance = /雨棚|台阶|斜坡道|散水/.test(e.name);
  const margin = entrance ? 3.1 : e.category === 'C04' ? 2 : policy.containmentMargin;
  const touching =
    b[0] <= box[3] + 0.3 && b[3] >= box[0] - 0.3 && b[1] <= box[4] + 0.3 && b[4] >= box[1] - 0.3;
  return (
    (entrance ? touching : contains(box, point, policy.joinMargin)) &&
    b[0] >= box[0] - margin &&
    b[3] <= box[3] + margin &&
    b[1] >= box[1] - margin &&
    b[4] <= box[4] + margin
  );
}

// Physical areas are indexed by voltage, never by every steel member.
// Only enrich a generic distribution group. Do not infer a particular bay.
function applyDistributionAreas(
  rows: CompositionAssignment[],
  boxes: Map<string, Box>,
  evidence: Map<string, SourceCompositionEvidence>,
) {
  const areas = new Map<string, Box>();
  const unresolved: CompositionAssignment[] = [];
  for (const r of rows) {
    const key = r.paths[0]?.[1]?.key;
    if (key === 'distribution' && r.paths.length === 1) unresolved.push(r);
    if (!key?.startsWith('area:distribution:') || r.paths.length !== 1) continue;
    const b = boxes.get(r.entityId);
    if (!b) continue;
    const old = areas.get(key);
    areas.set(key, old ? union(old, b) : b);
  }
  if (!areas.size) return;
  for (const r of unresolved) {
    const positions = evidence.get(r.entityId)?.positions;
    if (!positions?.length) continue;
    const matches = [...areas].filter(([, box]) =>
      positions.every((p) => contains(box, p, policy.voteMargin)),
    );
    if (matches.length !== 1) continue;
    const key = matches[0][0].slice('area:'.length),
      voltage = Number(key.split(':')[1]);
    if (!Number.isFinite(voltage)) continue;
    r.paths[0][1] = {
      key,
      title: voltage + '千伏配电装置',
      kind: 'system',
      order: 20 - voltage / 10000,
    };
    r.inferred = true;
  }
}

function buildingVotes(
  facts: readonly SourceCompositionEvidence[],
  boxes: Map<string, Box>,
  assignment: Map<string, CompositionAssignment>,
  footprint: Box,
) {
  const votes = new Map<string, { group: CompositionGroup; count: number }>();
  for (const fact of facts) {
    const paths = assignment.get(fact.entityId)?.paths ?? [],
      points = boxes.has(fact.entityId)
        ? [center(boxes.get(fact.entityId)!)]
        : (fact.positions ?? []);
    if (!points.length || !points.every((p) => contains(footprint, p, policy.voteMargin))) continue;
    const systems = new Map(
      paths
        .flatMap((p) => p.filter((g) => g.key.startsWith('distribution:')))
        .map((g) => [g.key, g]),
    );
    if (systems.size === 1) {
      const group = [...systems.values()][0],
        vote = votes.get(group.key) ?? { group, count: 0 };
      vote.count++;

      votes.set(group.key, vote);
    }
  }
  const ranked = [...votes.values()].sort((a, b) => b.count - a.count);
  return ranked;
}

// A below-grade tank can project beyond the walls of its connected service
// building. Keep its extension separate from the above-ground footprint.
function attachedReservoirs(
  snapshot: EngineeringSnapshot,
  boxes: Map<string, Box>,
  buildings: Array<{
    box: Box;
    name: CompositionGroup;
    ambiguous: boolean;
    area?: CompositionGroup;
  }>,
) {
  const result = new Map<Box, Box>();
  const anonymous = buildings.filter(
    (b) => !b.area && !b.ambiguous && b.name.key.startsWith('building:spatial:'),
  );
  if (!anonymous.length) return result;
  for (const e of snapshot.entities) {
    if (!/水池顶板|蓄水池盖板/.test(e.name)) continue;
    const roof = boxes.get(e.id);
    if (!roof || roof[5] > 0 || area(roof) < policy.minArea) continue;
    const hits = anonymous.filter(
      (b) =>
        b.box[0] <= roof[3] + 0.3 &&
        b.box[3] >= roof[0] - 0.3 &&
        b.box[1] <= roof[4] + 0.3 &&
        b.box[4] >= roof[1] - 0.3,
    );
    if (hits.length !== 1) continue;
    const building = hits[0];
    result.set(building.box, union(building.box, roof));
    building.name = {
      ...building.name,
      title: '水池及附属用房',
      key: building.name.key.replace('building:spatial:', 'building:reservoir:'),
    };
  }
  return result;
}
