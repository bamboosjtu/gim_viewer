import { sourceInspectorPresentation } from '../presentation/sourceInspectorPresentationPort.js';
import { readInspectorIfcProperties } from '../presentation/inspectorIfcSelectors.js';
import { projectPresentation } from '../presentation/projectPresentationPort.js';
import {
  assemblyScope,
  assemblyParent,
  materialInfo,
  assemblyDetails,
  inspectorParts,
  instanceTitle,
  inspectorOwner,
} from './engineeringParts.js';
import { logicalControls } from './assemblyNavigation.js';
import { setRenderVisibility } from '../../viewer/demandRendering.js';
import { reportBackgroundError } from '../../utils/backgroundErrors.js';
import { selectionPresentation } from '../presentation/selectionPresentationPort.js';
import type { AppState, EngineeringSelectionScope, SelectionRequest } from '../../app/state.js';
import type * as THREE from 'three';
import { getEngineeringRepresentations } from './engineeringRepresentationService.js';
import { devRepresentationHint } from '../../viewer/devRepresentationIdentity.js';
import type { SourceRecord } from '../../gim/engineering/sourceEvidence.js';
import { engineeringSourceRecord } from './engineeringViewService.js';
import { engineeringQuery } from '../../gim/engineering/projection.js';

function propertyText(value: unknown): string {
  if (value == null) return '—';
  if (Array.isArray(value)) return value.map(propertyText).join('；');
  if (typeof value === 'object') {
    const item = value as Record<string, unknown>;
    if ('value' in item) return propertyText(item.value);
    return Object.entries(item)
      .filter(([key]) => !['expressID', 'type', 'GlobalId'].includes(key))
      .map(([key, v]) => `${key}：${propertyText(v)}`)
      .join('；');
  }
  switch (typeof value) {
    case 'string':
      return value;
    case 'boolean':
    case 'number':
    case 'bigint':
    case 'symbol':
      return String(value);
    case 'function':
      return value.toString();
    default:
      return '—';
  }
}
function propertyRows(value: unknown): [string, string][] {
  if (Array.isArray(value)) return value.flatMap((item) => propertyRows(item));
  if (value && typeof value === 'object') {
    const item = value as Record<string, unknown>;
    if (item.HasProperties) return propertyRows(item.HasProperties);
    if (item.Name && 'NominalValue' in item)
      return [[propertyText(item.Name), propertyText(item.NominalValue)]];
    if (item.name && 'value' in item) return [[propertyText(item.name), propertyText(item.value)]];
    return Object.entries(item)
      .filter(([key]) => !['expressID', 'type', 'GlobalId', 'OwnerHistory'].includes(key))
      .map(([key, v]) => [key, propertyText(v)]);
  }
  return value == null ? [] : [['值', propertyText(value)]];
}

interface Context {
  generation: number;
  meshBaseline: Map<THREE.Mesh, boolean>;
  rootBaseline: Map<THREE.Object3D, boolean>;
  refreshing: boolean;
}
const contexts = new WeakMap<AppState, Context>();
const visible = (object: THREE.Object3D) => {
  for (let p: THREE.Object3D | null = object; p; p = p.parent) if (!p.visible) return false;
  return true;
};
const roots = (state: AppState) => [
  ...new Set([...state.loadedXmlModGroups.values(), ...state.loadedStlGroups.values()]),
];

export async function clearEngineeringHighlight(
  state: AppState,
  request: SelectionRequest,
): Promise<void> {
  if (state.viewState.station && state.selection.isCurrentSelection(request))
    state.viewState.station.focus(null, false);
  if (!state.initialized || !state.selection.isCurrentSelection(request)) return;
  const [{ getViewerRuntimeWithUI }, { commitSelectionHighlight }] = await Promise.all([
    import('../presentation/viewerUIBinding.js'),
    import('../../viewer/highlight.js'),
  ]);
  const guard = state.selection.selectionGuard(request);
  if (!guard.isCurrent()) return;
  const { ctx } = await getViewerRuntimeWithUI(state, () => {});
  if (guard.isCurrent()) await commitSelectionHighlight(ctx, state, guard);
}

function context(state: AppState): Context {
  let value = contexts.get(state);
  if (value?.generation === state.projectGeneration && state.engineeringGeometryFilter)
    return value;
  state.selection.engineeringSelectionCleanup?.();
  value = {
    generation: state.projectGeneration,
    meshBaseline: new Map(),
    rootBaseline: new Map(),
    refreshing: false,
  };
  contexts.set(state, value);
  const owned = value;
  state.selection.engineeringSelectionCleanup = () => {
    for (const [mesh, baseline] of owned.meshBaseline) setRenderVisibility(mesh, baseline);
    for (const [root, baseline] of owned.rootBaseline) setRenderVisibility(root, baseline);
    owned.meshBaseline.clear();
    owned.rootBaseline.clear();
    if (contexts.get(state) === owned) {
      contexts.delete(state);
      state.engineeringGeometryFilter = null;
      state.engineeringRepresentationChanged = null;
      state.selection.engineeringSelectionCleanup = null;
    }
  };
  state.engineeringGeometryFilter = (root) => applyGeometryFilter(state, root);
  state.engineeringRepresentationChanged = (rootOccurrence) => {
    const owned = contexts.get(state)!;
    if (
      state.selection.engineeringSelection &&
      state.selection.engineeringSelection.snapshot !== state.engineering.snapshot &&
      state.selection.selectionRequest
    ) {
      void Promise.resolve(
        reconcileEngineeringSelection(state, state.selection.selectionRequest),
      ).catch(reportBackgroundError);
      return;
    }
    if (rootOccurrence && !state.selection.engineeringSelection?.devRoots.has(rootOccurrence))
      return;
    applyGeometryFilter(state);
    if (
      owned.refreshing ||
      !state.selection.engineeringSelection ||
      !state.selection.selectionRequest ||
      !state.initialized
    )
      return;
    owned.refreshing = true;
    queueMicrotask(() => {
      owned.refreshing = false;
      const request = state.selection.selectionRequest;
      if (request && state.selection.engineeringSelection?.requestId === request.id)
        void Promise.resolve(updateEngineeringHighlight(state, request, false)).catch(
          reportBackgroundError,
        );
    });
  };
  return value;
}

export function refreshToolGeometryFilter(state: AppState): void {
  context(state);
  if (state.deviceLodRuntime?.setOnlySelected)
    state.deviceLodRuntime.setOnlySelected(state.selection.onlySelected);
  else applyGeometryFilter(state);
}
export function applyGeometryFilter(state: AppState, onlyRoot?: THREE.Object3D): void {
  const owned = contexts.get(state);
  if (!owned) return;
  const selection = state.selection.patrolIsolation
    ? state.selection.patrolIsolation.engineering
    : state.selection.engineeringSelection;
  const representation = getEngineeringRepresentations(state);
  if (!state.selection.onlySelected && !state.toolGeometryFilter) {
    for (const [mesh, baseline] of owned.meshBaseline) setRenderVisibility(mesh, baseline);
    for (const [root, baseline] of owned.rootBaseline) setRenderVisibility(root, baseline);
    owned.meshBaseline.clear();
    owned.rootBaseline.clear();
    return;
  }
  const current = selection?.snapshot === state.engineering.snapshot && !!representation;
  for (const root of onlyRoot ? [onlyRoot] : roots(state)) {
    const occurrence = root.userData.rootOccurrence as string;
    if (!state.selection.onlySelected && owned.rootBaseline.has(root)) {
      setRenderVisibility(root, owned.rootBaseline.get(root)!);
      owned.rootBaseline.delete(root);
    }
    if (!state.deviceLodRuntime && state.selection.onlySelected) {
      if (!owned.rootBaseline.has(root)) owned.rootBaseline.set(root, root.visible);
      setRenderVisibility(
        root,
        owned.rootBaseline.get(root)! && !!(current && selection?.devRoots.has(occurrence)),
        !onlyRoot,
      );
    }
    root.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (!owned.meshBaseline.has(mesh)) owned.meshBaseline.set(mesh, mesh.visible);
      setRenderVisibility(
        mesh,
        owned.meshBaseline.get(mesh)! &&
          (state.toolGeometryFilter?.(occurrence, mesh, root) ?? true) &&
          (!state.selection.onlySelected ||
            !!(
              current &&
              selection &&
              representation?.index.includesDev(
                occurrence,
                devRepresentationHint(mesh, root),
                selection.sourceIds,
              )
            )),
        !onlyRoot,
      );
    });
  }
}

function makeScope(
  state: AppState,
  request: SelectionRequest,
  ownerIds: Set<string>,
  sourceIds: Set<string>,
): EngineeringSelectionScope | null {
  const representations = getEngineeringRepresentations(state);
  if (!representations || !state.engineering.snapshot) return null;
  const ifc: EngineeringSelectionScope['ifc'] = [];
  for (const id of sourceIds) {
    for (const binding of representations.index.bySource.get(id) ?? []) {
      if (binding?.kind === 'ifc' && !binding.nonphysical)
        ifc.push({
          modelId: binding.modelId,
          expressId: binding.expressId,
          globalId:
            representations.index.sourcesForIfcGuid(binding.modelId, binding.globalId).length === 1
              ? binding.globalId
              : '',
        });
    }
  }
  return {
    requestId: request.id,
    snapshot: state.engineering.snapshot,
    ownerIds,
    sourceIds,
    devRoots: representations.index.rootsForSources(sourceIds),
    ifc,
  };
}

export async function updateEngineeringHighlight(
  state: AppState,
  request: SelectionRequest,
  fit = true,
  whole = false,
  automatic = false,
): Promise<void> {
  const baseGuard = state.selection.selectionGuard(request),
    scope = state.selection.engineeringSelection;
  const guard = {
    ...baseGuard,
    isCurrent: () =>
      baseGuard.isCurrent() &&
      state.selection.engineeringSelection === scope &&
      state.engineering.snapshot === scope?.snapshot,
  };
  if (scope && guard.isCurrent() && state.viewState.station) {
    state.viewState.station.focus(scope, fit);
    return;
  }
  const representations = getEngineeringRepresentations(state);
  if (
    !guard.isCurrent() ||
    !scope ||
    scope.requestId !== request.id ||
    scope.snapshot !== state.engineering.snapshot ||
    !representations ||
    !state.initialized
  )
    return;
  const [{ getViewerRuntimeWithUI }, graphics, highlight, { frameBox }] = await Promise.all([
    import('../presentation/viewerUIBinding.js'),
    import('three'),
    import('../../viewer/highlight.js'),
    import('../../viewer/camera.js'),
  ]);
  if (!guard.isCurrent()) return;
  const { ctx } = await getViewerRuntimeWithUI(state, () => {});
  if (!guard.isCurrent()) return;
  applyGeometryFilter(state);
  const selected: THREE.Object3D[] = [];
  let ambiguousMeshes = 0;
  for (const root of roots(state)) {
    const occurrence = root.userData.rootOccurrence as string;
    if (!scope.devRoots.has(occurrence)) continue;
    root.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh || !visible(mesh)) return;
      const hint = devRepresentationHint(mesh, root);
      if (representations.index.includesDev(occurrence, hint, scope.sourceIds)) selected.push(mesh);
      else if (representations.index.resolveDev(occurrence, hint).status === 'ambiguous')
        ambiguousMeshes++;
    });
  }
  const items: Record<string, number[]> = {},
    bounds: THREE.Box3[] = [];
  const byModel = new Map<string, Set<string>>();
  const regionalObjects = new Map(
    [...state.ifc.regionalRuntimes].map(([model, runtime]) => [
      model,
      new Map(runtime.index.objects.map((object) => [object.expressId, object])),
    ]),
  );
  for (const ref of scope.ifc) {
    if (ref.globalId) {
      const guids = byModel.get(ref.modelId) ?? new Set();
      guids.add(ref.globalId);
      byModel.set(ref.modelId, guids);
    }
    const runtime = state.ifc.regionalRuntimes.get(ref.modelId);
    const object = regionalObjects.get(ref.modelId)?.get(ref.expressId);
    const box = object && runtime?.worldBounds(object);
    if (box) bounds.push(box);
  }
  for (const [model, guids] of byModel) {
    const runtimeId = state.ifc.getRuntimeModelId(model),
      loaded = ctx.fragments.list.get(runtimeId);
    if (!loaded) continue;
    const ids = (await loaded.getLocalIdsByGuids([...guids])).filter(
      (id): id is number => id !== null,
    );
    if (!guard.isCurrent()) return;
    if (ids.length) {
      items[runtimeId] = ids;
      if (!state.ifc.regionalRuntimes.has(model)) bounds.push(await loaded.getMergedBox(ids));
    }
  }
  let rangeOutlined = false;
  await highlight.commitSelectionHighlight(ctx, state, guard, async () => {
    for (const ref of scope.ifc) {
      const group = state.ifc.regionalRuntimes
        .get(ref.modelId)
        ?.highlightGroup(ref.expressId, true);
      if (group) selected.push(group);
    }
    highlight.highlightModGroups(state, selected);
    if (Object.keys(items).length) {
      const { outlineFragmentItems } = await import('../../viewer/selectionOutline.js');
      await outlineFragmentItems(ctx, state, items, guard);
      if (guard.isSessionCurrent()) state.selection.highlightedItems = items;
    }
    if (guard.isCurrent() && request.target?.kind === 'engineering-group') {
      const range = new graphics.Box3();
      bounds.forEach((box) => range.union(box));
      for (const object of selected) if (visible(object)) range.expandByObject(object);
      if (!range.isEmpty()) {
        const { outlineSelectionRange } = await import('../../viewer/selectionOutline.js');
        if (guard.isCurrent()) {
          outlineSelectionRange(ctx, state, range);
          rangeOutlined = true;
        }
      }
    }
  });
  if (!guard.isCurrent()) return;
  const available =
    selected.length + Object.values(items).reduce((sum, ids) => sum + ids.length, 0);
  const missingBindings = [...scope.sourceIds].filter(
    (id) => !representations.index.bySource.has(id),
  ).length;
  const detail = publishGeometryStatus(
    state,
    request,
    ambiguousMeshes,
    missingBindings,
    rangeOutlined,
    available,
  );
  projectPresentation().geometryFeedback(detail);
  if (fit && (!automatic || state.selection.canAutoLocate(request))) {
    const box = new graphics.Box3();
    for (const object of selected) if (visible(object)) box.expandByObject(object);
    bounds.forEach((value) => box.union(value));
    if (!whole && request.target?.kind !== 'engineering-group' && !box.isEmpty())
      fitLongPart(box, detail, new graphics.Vector3());
    if (!box.isEmpty() && guard.isCurrent()) await frameBox(ctx, box, guard);
  }
}

/** Selects an engineering whole or an explicit source occurrence. Rendering is
 * resolved from membership and source addresses, independently of view nodes.
 */
export async function selectEngineeringTarget(
  state: AppState,
  target: { kind: 'engineering' | 'engineering-source' | 'engineering-group'; key: string },
  existing?: SelectionRequest,
  options: { fit?: boolean; load?: boolean } = {},
): Promise<boolean> {
  const snapshot = state.engineering.snapshot,
    sources = state.engineering.sources;
  const representations = getEngineeringRepresentations(state);
  if (!snapshot || !sources || !representations) return false;
  const query = engineeringQuery(snapshot);
  const entity = query.entities.get(target.key),
    pending = query.pending.get(target.key);
  const single = engineeringSourceRecord(state, target.key);
  const groupNodes = state.engineering.navigation?.inventory?.nodes.has(target.key)
    ? state.engineering.navigation.inventory.nodes
    : state.engineering.navigation?.composition.nodes;
  const groupNode = target.kind === 'engineering-group' ? groupNodes?.get(target.key) : undefined;
  if (
    target.kind === 'engineering'
      ? !entity && !pending
      : target.kind === 'engineering-source'
        ? !single
        : !groupNode || !['group', 'project', 'template'].includes(groupNode.kind)
  )
    return false;
  noteUnboundGroup(state, groupNode);
  const request = existing ?? state.selection.beginSelection(target),
    baseGuard = state.selection.selectionGuard(request);
  const guard = {
    ...baseGuard,
    isCurrent: () => baseGuard.isCurrent() && state.engineering.snapshot === snapshot,
  };
  if (!guard.isCurrent()) return true;
  request.target = target;
  const ownerIds = new Set(target.kind === 'engineering' ? [target.key] : []);
  if (groupNode) {
    const nodes = groupNodes!,
      stack = [groupNode];
    while (stack.length) {
      const node = stack.pop()!;
      if (node.targetId) ownerIds.add(node.targetId);
      for (const key of node.children) stack.push(nodes.get(key)!);
    }
  }
  const sourceIds =
    single && target.kind === 'engineering-source'
      ? assemblyScope(query, single.id)
      : representations.index.sourcesForOwners(ownerIds);
  const scope = makeScope(state, request, ownerIds, sourceIds);
  if (!scope) return false;
  state.selection.engineeringSelection = scope;
  state.viewState.station?.focus(
    scope,
    options.fit ?? (request.origin !== 'viewport' && state.selection.canAutoLocate(request)),
  );
  state.selection.representationSelection = {
    requestId: request.id,
    devRoots: scope.devRoots,
    ifc: scope.ifc,
    isCurrent: () =>
      state.selection.isCurrentSelection(request) &&
      state.selection.engineeringSelection === scope &&
      state.engineering.snapshot === snapshot,
  };
  context(state);
  // A declaration without members has no isolation range. Leave a previous
  // isolation before inspecting it, so the whole scene does not disappear.
  if (groupNode && !sourceIds.size && state.selection.onlySelected)
    state.selection.setOnlySelected(false);
  await selectionPresentation().engineeringTree(
    state,
    target.kind === 'engineering-source' ? target.key : null,
    guard.isCurrent,
  );
  if (!guard.isCurrent()) return true;
  state.deviceLodRuntime?.setOnlySelected?.(state.selection.onlySelected);
  applyGeometryFilter(state);
  const backTo = inspectorOwner(single, query, representations.index.ownerBySource);
  const declaredContexts =
    groupNode && 'declaredContextIds' in groupNode ? groupNode.declaredContextIds : undefined;

  if (!guard.isCurrent()) return true;
  await selectionPresentation().engineeringInspector(
    {
      title:
        groupNode?.title ||
        entity?.browseName ||
        entity?.name ||
        instanceTitle(single, pending?.name || pending?.browseClass?.label || '未命名对象'),
      entity,
      pending,
      ...inspectorSelection(
        state,
        query,
        sourceIds,
        single,
        ownerIds,
        entity?.id ?? pending?.id,
        guard.isCurrent,
      ),
      group: groupNode
        ? {
            entityCount: groupNode.entityCount,
            pendingCount: ownerIds.size - groupNode.entityCount,
            declarations: [
              ...new Set(
                (declaredContexts ?? []).flatMap((id: string) => {
                  const document = representations.contextDocuments.get(id);
                  return document ? [document] : [];
                }),
              ),
            ].map((document) => ({ title: groupNode.title, document })),
          }
        : undefined,
      partial: !sources.complete,
      geometryNote: geometryNote(single),
      onFit: () => {
        if (guard.isCurrent())
          void Promise.resolve(updateEngineeringHighlight(state, request, true, true)).catch(
            reportBackgroundError,
          );
      },
      onIsolate: () => {
        if (guard.isCurrent()) state.viewerCommands.dispatch({ kind: 'isolate' });
      },
      onRestore: () => {
        if (guard.isCurrent()) state.viewerCommands.dispatch({ kind: 'restore' });
      },
      onSource: (sourceId) => {
        if (guard.isCurrent())
          void Promise.resolve(
            selectEngineeringTarget(state, { kind: 'engineering-source', key: sourceId }),
          ).catch(reportBackgroundError);
      },
      onOwner: backTo
        ? () => {
            if (!guard.isCurrent()) return;
            state.viewState.mode =
              state.viewState.mode === 'inventory' ? 'inventory' : 'composition';
            void selectionPresentation()
              .refreshEngineeringTree(state, guard.isCurrent)
              .catch(reportBackgroundError);
            void Promise.resolve(
              selectEngineeringTarget(state, {
                kind: 'engineering',
                key: backTo,
              }),
            ).catch(reportBackgroundError);
          }
        : undefined,
      onDocument: (path) => {
        if (!guard.isCurrent()) return;
        void sourceInspectorPresentation()
          .openDocument(state, path, guard.isCurrent)
          .catch(reportBackgroundError);
      },
      onRefine:
        scope.devRoots.size || scope.ifc.length
          ? (progress) => refineEngineeringRange(state, request, scope, progress)
          : undefined,
      onReleaseFine: () => {
        if (!guard.isCurrent() || state.selection.engineeringSelection !== scope) return;
        releaseSelectedDetail(state, scope);
      },
      onDetails: single?.ifcOccurrence
        ? async () => {
            if (!guard.isCurrent()) throw new DOMException('选择已变化', 'AbortError');
            const properties = await sourceAttributes(state, single.ifcOccurrence!);
            if (!guard.isCurrent()) throw new DOMException('选择已变化', 'AbortError');
            return {
              sections: [
                { title: '基本属性', rows: propertyRows(properties.attributes) },
                { title: '属性集', rows: propertyRows(properties.propertySets) },
                { title: '类型属性', rows: propertyRows(properties.typeProperties) },
                { title: '材料', rows: propertyRows(properties.materials) },
              ],
            };
          }
        : single?.track === 'dev'
          ? (cursor) =>
              sourceInspectorPresentation().readDevDetails(state, single, cursor, guard.isCurrent)
          : undefined,
    },
    guard.isCurrent,
  );
  if (!state.initialized || state.viewState.station) return true;
  await updateEngineeringHighlight(state, request, false);
  if (options.load !== false) {
    // A whole/building can own hundreds of DEV occurrences. Loading them
    // serially made the first coarse highlight wait for every root; keep a
    // small bounded pool so the browser can paint the already-available range.
    const roots = [...scope.devRoots];
    for (let offset = 0; offset < roots.length; offset += 4) {
      if (!guard.isCurrent()) break;
      await Promise.all(
        roots.slice(offset, offset + 4).map(async (root) => {
          try {
            await state.deviceLodRuntime?.ensureBase?.(root);
          } catch (error) {
            if (guard.isCurrent())
              state.selection.selectionMessage = `部分来源表示未能准备：${String(error)}`;
          }
        }),
      );
    }
  }
  if (guard.isCurrent())
    await updateEngineeringHighlight(
      state,
      request,
      options.fit ?? state.selection.canAutoLocate(request),
      false,
      options.fit === undefined,
    );
  return true;
}

function releaseSelectedDetail(state: AppState, scope: EngineeringSelectionScope) {
  if (state.viewState.station)
    void state.viewState.station.refine('', 0).catch(reportBackgroundError);
  for (const root of scope.devRoots) state.deviceLodRuntime?.releaseFine?.(root);
  for (const ref of scope.ifc)
    state.ifc.regionalRuntimes.get(ref.modelId)?.releaseFine(ref.expressId);
}
async function refineEngineeringRange(
  state: AppState,
  request: SelectionRequest,
  scope: EngineeringSelectionScope,
  progress: (message: string) => void,
): Promise<void> {
  const current = () =>
    state.selection.isCurrentSelection(request) &&
    state.selection.engineeringSelection === scope &&
    state.engineering.snapshot === scope.snapshot;
  let count = 0;
  if (state.viewState.station) {
    if (scope.devRoots.size !== 1) {
      state.viewState.station.openTools?.();
      return;
    }
    return state.viewState.station.refine([...scope.devRoots][0], 2);
  }
  const total = scope.devRoots.size + scope.ifc.length;
  const indexed = new Map(
    [...state.ifc.regionalRuntimes].map(([id, runtime]) => [
      id,
      new Map(runtime.index.objects.map((object) => [object.expressId, object])),
    ]),
  );
  for (const root of scope.devRoots) {
    if (!current()) return;
    if (!state.deviceLodRuntime?.refine) throw Error('设备表示尚未准备好，请在加载后重试');
    progress(`正在准备精细模型 ${count + 1}/${total}`);
    await state.deviceLodRuntime.refine(root);
    count++;
  }
  for (const ref of scope.ifc) {
    if (!current()) return;
    const runtime = state.ifc.regionalRuntimes.get(ref.modelId),
      object = indexed.get(ref.modelId)?.get(ref.expressId);
    if (!runtime || !object) throw Error('部分 IFC 表示尚未准备好，请在加载后重试');
    progress(`正在准备精细模型 ${count + 1}/${total}`);
    await runtime.refine(object);
    count++;
  }
  if (current()) {
    await updateEngineeringHighlight(state, request, false);
    if (current()) progress(`精细模型已准备 ${count}/${total}`);
  }
}

/** Rebind by logical identity/source evidence when DEV-only facts are enriched
 * with IFC or rules split/merge wholes. Never submit an old member set against
 * a new snapshot; ambiguous changes require an explicit choice.
 */
export async function reconcileEngineeringSelection(
  state: AppState,
  request: SelectionRequest,
): Promise<void> {
  const previous = state.selection.engineeringSelection,
    snapshot = state.engineering.snapshot,
    target = request.target;
  if (
    !state.selection.isCurrentSelection(request) ||
    !previous ||
    !snapshot ||
    previous.snapshot === snapshot ||
    !target
  )
    return;
  const ownerIds = new Set([...snapshot.entities, ...snapshot.pending].map((entity) => entity.id));
  const validTarget =
    target.kind === 'engineering'
      ? ownerIds.has(target.key)
      : target.kind === 'engineering-source'
        ? snapshot.memberships.some((member) => member.sourceId === target.key)
        : target.kind === 'engineering-group' &&
          (state.engineering.navigation?.composition.nodes.has(target.key) ||
            state.engineering.navigation?.inventory?.nodes.has(target.key));
  if (
    validTarget &&
    (target.kind === 'engineering' ||
      target.kind === 'engineering-source' ||
      target.kind === 'engineering-group')
  ) {
    await selectEngineeringTarget(state, { kind: target.kind, key: target.key }, request, {
      fit: false,
      load: false,
    });
    return;
  }
  const memberships = new Map(
    snapshot.memberships.map((member) => [member.sourceId, member.ownerId]),
  );
  const candidates = new Set<string>();
  let complete = true;
  for (const source of previous.sourceIds) {
    const owner = memberships.get(source);
    if (owner) candidates.add(owner);
    else complete = false;
  }
  if (target.kind === 'engineering' && complete && candidates.size === 1) {
    await selectEngineeringTarget(
      state,
      { kind: 'engineering', key: [...candidates][0] },
      request,
      { fit: false, load: false },
    );
    return;
  }
  state.selection.engineeringSelection = null;
  state.selection.representationSelection = null;
  applyGeometryFilter(state);
  state.deviceLodRuntime?.clearSelection();
  const baseGuard = state.selection.selectionGuard(request),
    guard = {
      ...baseGuard,
      isCurrent: () => baseGuard.isCurrent() && state.engineering.snapshot === snapshot,
    };
  if (state.initialized) {
    const [{ getViewerRuntimeWithUI }, { commitSelectionHighlight }] = await Promise.all([
      import('../presentation/viewerUIBinding.js'),
      import('../../viewer/highlight.js'),
    ]);
    if (!guard.isCurrent()) return;
    const { ctx } = await getViewerRuntimeWithUI(state, () => {});
    if (!guard.isCurrent()) return;
    await commitSelectionHighlight(ctx, state, guard);
  }
  if (!guard.isCurrent()) return;
  state.selection.setOnlySelected(state.selection.onlySelected);
  state.selection.selectionGeometry = {
    status: 'not-loaded',
    detail: '来源更新后，原选择的整体边界需要重新确认。',
  };
  const names = new Map(snapshot.entities.map((entity) => [entity.id, entity.name]));
  await projectPresentation().chooseEngineeringRange(
    state.selection.selectionGeometry.detail,
    [...candidates].map((id) => ({
      label: names.get(id) ?? '待归整体集合',
      choose: () => {
        if (guard.isCurrent())
          void selectEngineeringTarget(state, { kind: 'engineering', key: id }).catch(
            reportBackgroundError,
          );
      },
    })),
    guard.isCurrent,
  );
}

function publishGeometryStatus(
  state: AppState,
  request: SelectionRequest,
  ambiguousMeshes: number,
  missingBindings: number,
  rangeOutlined: boolean,
  available: number,
) {
  state.selection.selectionGeometry = {
    status:
      ambiguousMeshes || missingBindings || (rangeOutlined && !available)
        ? 'partial'
        : available
          ? 'available'
          : 'not-loaded',
    detail: ambiguousMeshes
      ? '部分粗表示包含多个整体，范围尚未分离。'
      : missingBindings
        ? '部分来源尚未映射到可选表示。'
        : available
          ? '按工程整体的来源成员选择可用表示。'
          : '当前来源尚无可用表示；来源与整体仍可查看。',
  };
  if (
    request.target?.kind === 'engineering-source' &&
    engineeringSourceRecord(state, request.target.key)?.attributeOnly
  )
    state.selection.selectionGeometry.detail = '仅属性，无独立几何。';
  if (rangeOutlined && !available)
    state.selection.selectionGeometry.detail = '已标出所选来源的空间范围，构件表示尚在恢复。';
  return state.selection.selectionGeometry.detail;
}

function geometryNote(source: SourceRecord | undefined) {
  return source?.attributeOnly ? '仅属性，无独立几何。' : '可定位或单独显示当前对象。';
}

function inspectorSelection(
  state: AppState,
  query: ReturnType<typeof engineeringQuery>,
  ids: ReadonlySet<string>,
  single: SourceRecord | undefined,
  owners: ReadonlySet<string>,
  ownerId: string | undefined,
  current: () => boolean,
) {
  const read = (id: string) => engineeringSourceRecord(state, id);
  const sources = single ? [single] : [...ids].flatMap((id) => read(id) ?? []);
  const member = single && query.memberships.get(single.id);
  const rootOwner =
    member?.parentPartId &&
    member.ownerId &&
    query.memberships.get(member.parentPartId)?.ownerId !== member.ownerId
      ? member.ownerId
      : ownerId;
  return {
    sources,
    materialInfo: materialInfo(query, single?.id, ownerId),
    ...(member?.interpretation.materialBoundary?.localName && {
      title: member.interpretation.materialBoundary.localName,
    }),
    onRelatedOwner: (key: string) => {
      if (current())
        void selectEngineeringTarget(state, { kind: 'engineering', key }).catch(
          reportBackgroundError,
        );
    },
    assemblyParent: assemblyParent(query, rootOwner, read),
    logical: logicalControls(state, single?.id, ownerId, current),
    ...inspectorComposition(state, query, owners, ownerId),
    ...(single && assemblyDetails(query, single.id, read)),
  };
}

function inspectorComposition(
  state: AppState,
  query: ReturnType<typeof engineeringQuery>,
  owners: ReadonlySet<string>,
  ownerId?: string,
) {
  const relationships = query.snapshot.relationships.filter(
    (r) => owners.has(r.from) || owners.has(r.to),
  );
  const relatedNames = new Map<string, string>();
  for (const { from, to } of relationships)
    for (const id of [from, to]) {
      const entity = query.entities.get(id);
      if (entity) relatedNames.set(id, entity.name);
    }
  return {
    parts: ownerId
      ? inspectorParts(query, ownerId, (id) => engineeringSourceRecord(state, id))
      : undefined,
    relationships,
    relatedNames,
  };
}

function fitLongPart(box: THREE.Box3, detail: string, vector: THREE.Vector3) {
  const widths = box.getSize(vector).toArray(),
    sorted = [...widths].sort((a, b) => b - a);
  if (sorted[0] > 30 && sorted[0] > 10 * Math.max(sorted[1], 0.01)) {
    const axis = widths.indexOf(sorted[0]),
      centre = box.getCenter(vector).getComponent(axis);
    box.min.setComponent(axis, Math.max(box.min.getComponent(axis), centre - 6));
    box.max.setComponent(axis, Math.min(box.max.getComponent(axis), centre + 6));
    projectPresentation().geometryFeedback(detail + ' 长构件当前显示中心局部，可定位整件。', true);
  }
}

function noteUnboundGroup(
  state: AppState,
  groupNode?: {
    kind: string;
    unbound?: boolean;
    declaredContextIds?: readonly string[];
    entityCount?: number;
  },
) {
  const unbound = !!groupNode && 'unbound' in groupNode && groupNode.unbound === true;
  const declaredUnbound =
    !!groupNode &&
    'declaredContextIds' in groupNode &&
    !!groupNode.declaredContextIds?.length &&
    groupNode.entityCount === 0;
  if (groupNode?.kind === 'group' && (unbound || declaredUnbound)) {
    // Keep the empty declaration inspectable; it has no geometry scope, so the
    // normal empty-group path must not create isolation or a fake highlight.
    state.selection.selectionMessage = '该分组来自来源声明，尚未绑定工程整体，暂不可选择空间范围。';
  }
}

async function sourceAttributes(state: AppState, ref: { modelId: string; expressId: number }) {
  const runtime = state.ifc.regionalRuntimes.get(ref.modelId);
  if (runtime) return readInspectorIfcProperties(runtime, ref.expressId);
  if (state.viewState.station)
    return (await import('../project/stationDetail.js')).stationProperties(
      state,
      ref.modelId,
      ref.expressId,
    );
  throw Error('该来源的模型尚未准备好，请在加载后重试');
}
