import { yieldEngineeringCodec } from './engineeringTableJson.js';
import { engineeringSourceRecords } from '../../gim/engineering/sourceGraph.js';
import { EngineeringQuery } from '../../gim/engineering/projection.js';
import {
  ENGINEERING_NAVIGATION_VERSION,
  type EngineeringNavigationData,
} from '../../gim/engineering/navigation.js';
import { ENGINEERING_COMPOSITION_VERSION } from '../../engineering/composition.js';
import {
  INVENTORY_TEMPLATE_VERSION,
  INVENTORY_TEMPLATE,
} from '../../engineering/inventoryTemplate.js';
import { SOURCE_TREE_TEMPLATE_VERSION } from '../../gim/engineering/sourceProjection.js';
import type { EngineeringSnapshot } from '../../engineering/types.js';
import type { EngineeringSources } from '../../gim/engineering/buildSources.js';
import {
  decodeEngineeringArtifact,
  encodeEngineeringArtifact,
  type EngineeringCacheIdentity,
} from './engineeringCacheCodec.js';

interface CacheTreeNode {
  key: string;
  title: string;
  kind: string;
  parent?: string;
  children: string[];
  targetId?: string;
  entityCount?: number;
  template?: string;
  confirmedCount?: number;
  sourceId?: string;
  declaredContextIds?: string[];
}

const valid = (condition: unknown, reason: string): void => {
  if (!condition) throw Error(`工程视图缓存无效：${reason}`);
};
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const strings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((item) => typeof item === 'string');

/** Only composition refinement returns to the Worker that owns the immutable
 * navigation base. Search rows carry their explicit entity identity and new
 * suffix, rather than cloning unchanged source trees, inventory and text. */
export interface EngineeringNavigationCacheProjection {
  composition: EngineeringNavigationData['composition'];
  compositionComplete?: boolean;
  compositionCoverage?: EngineeringNavigationData['compositionCoverage'];
  search: Array<{ key: string; subtitle: string; append: string }>;
}
export function createNavigationCacheProjection(
  base: EngineeringNavigationData,
  view: EngineeringNavigationData,
): EngineeringNavigationCacheProjection {
  const changed = new Set([
    'composition',
    'compositionComplete',
    'compositionCoverage',
    'compositionSearch',
  ]);
  for (const key of new Set([...Object.keys(base), ...Object.keys(view)]))
    if (!changed.has(key))
      valid(Reflect.get(base, key) === Reflect.get(view, key), 'projection base changed');
  const rows = new Map(base.compositionSearch.map((row) => [row.key, row]));
  valid(
    rows.size === base.compositionSearch.length && view.compositionSearch.length === rows.size,
    'projection search coverage',
  );
  const seen = new Set<string>();
  const search = view.compositionSearch.map((row) => {
    const original = rows.get(row.key);
    valid(
      original &&
        !seen.has(row.key) &&
        row.title === original.title &&
        typeof row.subtitle === 'string' &&
        typeof row.searchText === 'string' &&
        row.searchText.startsWith(original.searchText),
      'projection search identity / prefix',
    );
    seen.add(row.key);
    return {
      key: row.key,
      subtitle: row.subtitle,
      append: row.searchText.slice(original!.searchText.length),
    };
  });
  return {
    composition: view.composition,
    compositionComplete: view.compositionComplete,
    compositionCoverage: view.compositionCoverage,
    search,
  };
}
export function applyNavigationCacheProjection(
  base: EngineeringNavigationData,
  projection: EngineeringNavigationCacheProjection,
): EngineeringNavigationData {
  valid(
    object(projection) &&
      object(projection.composition) &&
      (projection.compositionComplete === undefined ||
        typeof projection.compositionComplete === 'boolean') &&
      (projection.compositionCoverage === undefined ||
        ['full', 'partial'].includes(projection.compositionCoverage)),
    'projection shape',
  );
  const rows = new Map(base.compositionSearch.map((row) => [row.key, row]));
  valid(
    rows.size === base.compositionSearch.length &&
      Array.isArray(projection.search) &&
      projection.search.length === rows.size,
    'projection search coverage',
  );
  const seen = new Set<string>();
  const compositionSearch = projection.search.map((row) => {
    valid(
      object(row) &&
        typeof row.key === 'string' &&
        typeof row.subtitle === 'string' &&
        typeof row.append === 'string',
      'projection search row',
    );
    const original = rows.get(row.key);
    valid(original && !seen.has(row.key), 'projection search identity');
    seen.add(row.key);
    return { ...original!, subtitle: row.subtitle, searchText: original!.searchText + row.append };
  });
  return {
    ...base,
    compositionComplete: projection.compositionComplete,
    compositionCoverage: projection.compositionCoverage,
    composition: projection.composition,
    compositionSearch,
  };
}
/** Cache structure validation checks real source/entity references and complete
 * reachability. A malformed projection is rebuilt independently of facts. */
export function assertEngineeringNavigation(
  view: EngineeringNavigationData,
  sources: EngineeringSources,
  snapshot: EngineeringSnapshot,
  allowPartial = false,
) {
  const work = navigationChecks(view, sources, snapshot, allowPartial);
  while (!work.next().done) {
    /* synchronous cache owner */
  }
}
function* navigationChecks(
  view: EngineeringNavigationData,
  sources: EngineeringSources,
  snapshot: EngineeringSnapshot,
  allowPartial = false,
): Generator<void> {
  snapshot = { ...snapshot, entities: EngineeringQuery.browseEntities(snapshot) };
  valid(
    object(view) &&
      view.version === ENGINEERING_NAVIGATION_VERSION &&
      object(view.composition) &&
      view.composition.version === ENGINEERING_COMPOSITION_VERSION,
    'version',
  );
  const errors = view.projectionErrors;
  valid(
    errors === undefined ||
      (object(errors) &&
        Object.entries(errors).every(
          ([key, value]) =>
            ['composition', 'source', 'inventory', 'inventory-search'].includes(key) &&
            typeof value === 'string' &&
            value.length > 0,
        )),
    'projection errors',
  );
  valid(allowPartial || !Object.keys(errors ?? {}).length, 'partial projection');
  const failed = (key: string) => allowPartial && !!errors?.[key];
  valid(
    view.projectionVersions?.composition === ENGINEERING_COMPOSITION_VERSION &&
      view.projectionVersions?.inventory === INVENTORY_TEMPLATE_VERSION &&
      view.projectionVersions?.source === SOURCE_TREE_TEMPLATE_VERSION &&
      ((failed('inventory') && !view.inventory) ||
        view.inventory?.version === INVENTORY_TEMPLATE_VERSION),
    'projection versions',
  );
  const entities = new Set(snapshot.entities.map((e) => e.id));
  const sourceIds = navigationSourceIds(sources);
  const contexts = new Set(sources.graph.cbmOccurrences.map((node) => node.id));
  const tree = checkTree.bind(null, { entities, sourceIds, contexts });
  yield* tree(view.composition.nodes, view.composition.rootKey, true);
  yield* tree(view.sourceNodes, view.sourceRoot, false);
  valid(
    view.composition.rowsByEntity instanceof Map &&
      (failed('composition') || view.composition.rowsByEntity.size === entities.size),
    'entity coverage',
  );
  yield* checkSearch(view, entities, sourceIds, failed);
  yield* assertCachedInventory(
    view,
    snapshot,
    entities,
    tree,
    failed('inventory'),
    failed('inventory-search'),
  );
  assertPendingDiagnostics(view, snapshot);
  assertCompositionInput(view, snapshot, entities, failed('composition'));
}

function navigationSourceIds(sources: EngineeringSources) {
  return new Set(engineeringSourceRecords(sources.graph, sources.ifcRecords).map((r) => r.id));
}

function* assertCachedInventory(
  view: EngineeringNavigationData,
  snapshot: EngineeringSnapshot,
  entities: ReadonlySet<string>,
  tree: (
    nodes: Map<string, CacheTreeNode>,
    root: string,
    composition: boolean,
    inventory?: boolean,
  ) => Generator<void>,
  inventoryFailed: boolean,
  searchFailed: boolean,
): Generator<void> {
  if (!inventoryFailed || view.inventory) {
    valid(
      view.inventory?.nodes instanceof Map &&
        view.inventory.rowsByEntity instanceof Map &&
        view.inventory.rowsBySource instanceof Map,
      'inventory',
    );
    valid(
      view.inventory!.rowsByEntity.size === entities.size &&
        [...entities].every((id) => view.inventory!.rowsByEntity.has(id)),
      'inventory entity coverage',
    );
    const inventory = view.inventory!;
    yield* tree(inventory.nodes, inventory.rootKey, true, true);
    valid(
      inventory.nodes
        .get(inventory.rootKey)!
        .children.map((key) => inventory.nodes.get(key)?.title)
        .join('|') === INVENTORY_TEMPLATE.groups.join('|'),
      'inventory root groups',
    );
    for (const node of inventory.nodes.values())
      if (node.attachmentCount !== undefined)
        valid(
          Number.isSafeInteger(node.attachmentCount) && node.attachmentCount >= 0,
          'inventory attachment count',
        );
    yield* checkInventoryOwners(snapshot, inventory);
    if (searchFailed)
      valid(
        Array.isArray(view.inventorySearch) && view.inventorySearch.length === 0,
        'failed inventory search',
      );
    else
      valid(
        Array.isArray(view.inventorySearch) &&
          view.inventorySearch.length === entities.size &&
          new Set(view.inventorySearch.map((r) => r.key)).size === entities.size &&
          view.inventorySearch.every(
            (r) =>
              entities.has(r.key) &&
              typeof r.title === 'string' &&
              typeof r.subtitle === 'string' &&
              typeof r.searchText === 'string',
          ),
        'inventory search',
      );
  } else
    valid(
      Array.isArray(view.inventorySearch) && view.inventorySearch.length === 0,
      'failed inventory search',
    );
}

function assertPendingDiagnostics(
  view: EngineeringNavigationData,
  snapshot: EngineeringSnapshot,
): void {
  const pending = view.metadata?.pendingWholes,
    pendingIds = new Set(snapshot.pending.map((p) => p.id));
  valid(
    Array.isArray(pending) &&
      pending.length === pendingIds.size &&
      new Set(pending.map((p: EngineeringSnapshot['pending'][number]) => p.id)).size ===
        pendingIds.size &&
      pending.every(
        (p) =>
          object(p) &&
          typeof p.id === 'string' &&
          pendingIds.has(p.id) &&
          typeof p.reason === 'string' &&
          strings(p.sourceIds),
      ),
    'pending diagnostics',
  );
}

function assertCompositionInput(
  view: EngineeringNavigationData,
  snapshot: EngineeringSnapshot,
  entities: ReadonlySet<string>,
  compositionFailed: boolean,
): void {
  const input = view.compositionInput;
  valid(
    input &&
      Array.isArray(input.facts) &&
      (compositionFailed || input.facts.length === snapshot.entities.length) &&
      new Set(input.facts.map((f) => f.entityId)).size === input.facts.length &&
      input.facts.every(
        (f) =>
          entities.has(f.entityId) &&
          Array.isArray(f.spaces) &&
          Array.isArray(f.declarations) &&
          strings(f.hostEntityIds) &&
          (f.sourceHints === undefined || strings(f.sourceHints)) &&
          (f.deliveryBuildingNames === undefined ||
            (Array.isArray(f.deliveryBuildingNames) &&
              f.deliveryBuildingNames.every(
                (n) => object(n) && typeof n.value === 'string' && typeof n.evidenceId === 'string',
              ))) &&
          (f.positions === undefined ||
            (Array.isArray(f.positions) &&
              f.positions.every(
                (p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite),
              ))),
      ) &&
      Array.isArray(input.declarations),
    'composition input',
  );
}

export const engineeringNavigationToWire = (view: EngineeringNavigationData) => ({
  ...view,
  composition: {
    ...view.composition,
    nodes: [...view.composition.nodes],
    rowsByEntity: [...view.composition.rowsByEntity],
  },
  sourceNodes: [...view.sourceNodes],
  sourceRows: [...view.sourceRows],
  inventory: view.inventory
    ? {
        ...view.inventory,
        nodes: [...view.inventory.nodes],
        rowsByEntity: [...view.inventory.rowsByEntity],
        rowsBySource: [...view.inventory.rowsBySource],
      }
    : undefined,
});
function* map<T>(value: Array<[string, T]>): Generator<void, Map<string, T>> {
  valid(Array.isArray(value), 'map shape');
  const result = new Map<string, T>();
  for (let i = 0; i < value.length; i++) {
    const row = value[i];
    valid(Array.isArray(row) && row.length === 2 && typeof row[0] === 'string', 'map shape');
    result.set(row[0], row[1]);
    if ((i & 2047) === 2047) yield;
  }
  valid(result.size === value.length, 'duplicate map identity');
  return result;
}
export async function encodeEngineeringNavigation(
  view: EngineeringNavigationData,
  sources: EngineeringSources,
  snapshot: EngineeringSnapshot,
  entityDependency: string,
  id: EngineeringCacheIdentity,
): Promise<Uint8Array> {
  assertEngineeringNavigation(view, sources, snapshot);
  return (
    await encodeEngineeringArtifact(
      'navigation',
      engineeringNavigationToWire(view),
      id,
      entityDependency,
    )
  ).bytes;
}
export function engineeringNavigationFromWire(
  payload: unknown,
  sources: EngineeringSources,
  snapshot: EngineeringSnapshot,
  allowPartial = false,
): EngineeringNavigationData {
  const steps = unpackNavigation(payload);
  let next = steps.next();
  while (!next.done) next = steps.next();
  const view = next.value;
  assertEngineeringNavigation(view, sources, snapshot, allowPartial);
  return view;
}
export async function receiveNavigation(
  payload: unknown,
  sources: EngineeringSources,
  snapshot: EngineeringSnapshot,
  current: () => boolean,
  prepared = false,
) {
  if (snapshot.memberships.length > 1024) await yieldEngineeringCodec();
  if (!current()) throw new DOMException('Navigation expired', 'AbortError');
  const build = unpackNavigation(payload);
  let end = performance.now() + 5;
  let next = build.next();
  while (!next.done) {
    if (performance.now() >= end) {
      await yieldEngineeringCodec();
      if (!current()) throw new DOMException('Navigation expired', 'AbortError');
      end = performance.now() + 5;
    }
    next = build.next();
  }
  const view = next.value;
  // A worker-prepared result was already fully checked against the same
  // sources/snapshot before transport. Unmarked payloads (and persisted or
  // external input) still pay for the complete structure check.
  if (prepared) return view;
  const steps = navigationChecks(view, sources, snapshot, true);
  while (!steps.next().done) {
    if (performance.now() < end) continue;
    await yieldEngineeringCodec();
    if (!current()) throw new DOMException('Navigation expired', 'AbortError');
    end = performance.now() + 5;
  }
  return view;
}
function* unpackNavigation(payload: unknown): Generator<void, EngineeringNavigationData> {
  valid(object(payload) && object(payload.composition), 'payload');
  const raw = payload as ReturnType<typeof engineeringNavigationToWire>;
  const view: EngineeringNavigationData = {
    ...raw,
    composition: {
      ...raw.composition,
      nodes: yield* map(raw.composition.nodes),
      rowsByEntity: yield* map(raw.composition.rowsByEntity),
    },
    sourceNodes: yield* map(raw.sourceNodes),
    sourceRows: yield* map(raw.sourceRows),
    inventory: raw.inventory
      ? {
          ...raw.inventory,
          nodes: yield* map(raw.inventory.nodes),
          rowsByEntity: yield* map(raw.inventory.rowsByEntity),
          rowsBySource: yield* map(raw.inventory.rowsBySource),
        }
      : undefined,
  };

  return view;
}
export async function decodeEngineeringNavigation(
  bytes: Uint8Array,
  sources: EngineeringSources,
  snapshot: EngineeringSnapshot,
  entityDependency: string,
  id: EngineeringCacheIdentity,
): Promise<EngineeringNavigationData> {
  const { payload } = await decodeEngineeringArtifact('navigation', bytes, id, entityDependency);
  return engineeringNavigationFromWire(payload, sources, snapshot);
}

function* checkTree(
  {
    entities,
    sourceIds,
    contexts,
  }: { entities: Set<string>; sourceIds: Set<string>; contexts: Set<string> },
  nodes: Map<string, CacheTreeNode>,
  root: string,
  composition: boolean,
  inventory = false,
) {
  valid(nodes instanceof Map && typeof root === 'string' && nodes.has(root), 'root');
  let step = 0;
  for (const [key, node] of nodes) {
    if ((++step & 2047) === 0) yield;
    valid(
      typeof key === 'string' &&
        object(node) &&
        node.key === key &&
        typeof node.title === 'string' &&
        strings(node.children) &&
        new Set(node.children).size === node.children.length,
      'node',
    );
    valid(
      (inventory
        ? ['project', 'group', 'template', 'entity']
        : composition
          ? ['project', 'group', 'entity']
          : ['group', 'cbm', 'record', 'ifc-file', 'spatial']
      ).includes(node.kind),
      'node kind',
    );
    valid(
      key === root
        ? node.parent === undefined
        : typeof node.parent === 'string' && nodes.has(node.parent),
      'parent',
    );
    for (const child of node.children) valid(nodes.get(child)?.parent === key, 'child edge');
    if (composition)
      valid(
        Number.isSafeInteger(node.entityCount) &&
          node.entityCount! >= 0 &&
          (node.targetId === undefined || entities.has(node.targetId)),
        'entity reference',
      );
    if (composition && node.kind === 'entity')
      valid(entities.has(node.targetId!) && node.children.length === 0, 'entity leaf');
    if (inventory && node.kind === 'template')
      valid(typeof node.template === 'string' && node.template.length > 0, 'inventory template');
    if (inventory && node.confirmedCount !== undefined)
      valid(
        Number.isSafeInteger(node.confirmedCount) &&
          node.confirmedCount >= 0 &&
          node.confirmedCount <= node.entityCount!,
        'inventory confirmed count',
      );
    valid(node.sourceId === undefined || sourceIds.has(node.sourceId), 'source reference');
    if (composition && node.declaredContextIds !== undefined)
      valid(
        strings(node.declaredContextIds) &&
          new Set(node.declaredContextIds).size === node.declaredContextIds.length &&
          node.declaredContextIds.every((id: string) => contexts.has(id)),
        'declared context',
      );
  }
  yield* checkReachable(nodes, root);
}
function* checkReachable(nodes: Map<string, CacheTreeNode>, root: string) {
  let step = 0;
  const visited = new Set<string>(),
    stack = [root];
  while (stack.length) {
    if ((++step & 2047) === 0) yield;
    const key = stack.pop()!;
    valid(!visited.has(key), 'cycle or repeated parent');
    visited.add(key);
    for (const child of nodes.get(key)!.children) stack.push(child);
  }
  valid(visited.size === nodes.size, 'unreachable rows');
}

function* checkInventoryOwners(
  snapshot: EngineeringSnapshot,
  inventory: NonNullable<EngineeringNavigationData['inventory']>,
) {
  let count = 0;
  for (const entity of snapshot.entities) {
    if ((++count & 2047) === 0) yield;
    const rows = inventory.rowsByEntity.get(entity.id);
    const node =
      Array.isArray(rows) && rows.length === 1 && typeof rows[0] === 'string'
        ? inventory.nodes.get(rows[0])
        : undefined;
    if (!node || node.targetId !== entity.id)
      throw Error('工程视图缓存无效：inventory entity rows');
    valid(
      [
        'category',
        'subtype',
        'subtypeLabel',
        'classificationStatus',
        'boundaryStatus',
        'unknownReason',
        'grain',
      ].every((key) => node[key as keyof typeof node] === entity[key as keyof typeof entity]) &&
        node.sourceCount === entity.sourceIds.length,
      'inventory entity facts',
    );
  }
  let memberRows = 0;
  for (const member of snapshot.memberships) {
    if ((++count & 2047) === 0) yield;
    const row = member.ownerId ? inventory.rowsByEntity.get(member.ownerId)?.[0] : undefined;
    if (row) memberRows++;
    valid(inventory.rowsBySource.get(member.sourceId) === row, 'inventory source owner row');
  }
  valid(inventory.rowsBySource.size === memberRows, 'inventory source coverage');
}

function* checkSearch(
  view: EngineeringNavigationData,
  entities: Set<string>,
  sourceIds: Set<string>,
  failed: (key: string) => boolean,
) {
  let count = 0;
  for (const [id, rows] of view.composition.rowsByEntity) {
    if ((++count & 2047) === 0) yield;
    valid(
      entities.has(id) &&
        strings(rows) &&
        rows.length &&
        rows.every((key) => view.composition.nodes.get(key)?.targetId === id),
      'entity rows',
    );
  }
  valid(
    view.sourceRows instanceof Map && (failed('source') || view.sourceRows.size === sourceIds.size),
    'source coverage',
  );
  for (const [id, row] of view.sourceRows) {
    if ((++count & 2047) === 0) yield;
    valid(
      sourceIds.has(id) && typeof row === 'string' && view.sourceNodes.get(row)?.sourceId === id,
      'source rows',
    );
  }
  for (const [items, ids] of [
    [view.compositionSearch, entities],
    [view.sourceSearch, new Set(view.sourceNodes.keys())],
  ] as const) {
    valid(
      Array.isArray(items) &&
        items.every(
          (item) =>
            object(item) &&
            typeof item.key === 'string' &&
            ids.has(item.key) &&
            typeof item.title === 'string' &&
            typeof item.subtitle === 'string',
        ),
      'search',
    );
  }
  valid(
    view.compositionSearch.every((item) => typeof item.searchText === 'string'),
    'engineering search text',
  );
}
