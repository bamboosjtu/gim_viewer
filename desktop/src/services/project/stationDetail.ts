import type { AppState } from '../../app/state.js';
import type { SessionScope } from '../../shared/sessionScope.js';
import type { SceneSource } from '../../shared/stationScene.js';
import { getEngineeringRepresentations } from '../engineering/engineeringRepresentationService.js';
import type { EngineeringSelectionScope } from '../../shared/selectionContracts.js';
export function targetsFor(state: AppState, selection: EngineeringSelectionScope | null) {
  const result: SceneSource[] = [];
  const index = getEngineeringRepresentations(state)?.index;
  if (!selection || !index) return result;
  for (const id of selection.sourceIds) {
    for (const a of index.bySource.get(id) ?? []) {
      if (a.kind === 'dev')
        result.push({
          kind: 'dev',
          placement: { root: a.rootOccurrence },
          devPath: a.devPath,
          assemblyPath: a.assemblyPath,
        });
      if (a.kind === 'ifc')
        result.push({ kind: 'ifc', modelId: a.modelId, expressId: a.expressId });
    }
  }
  return result;
}
export async function createDetail(state: AppState, scope: SessionScope) {
  const [
    { Matrix4 },
    { createDevGeometryPreprocessor },
    { createLazyGeometrySourceFiles },
    { parseDevGlbAsset },
    { DevGlbTemplate, createSourcePlacementMatrix },
    { placedParts },
    { deviceSlices },
  ] = await scope.read(() =>
    Promise.all([
      import('three'),
      import('../dev-geometry/devGeometryWorkerClient.js'),
      import('../dev-geometry/modGeometrySourceFiles.js'),
      import('../dev-geometry/glbCacheService.js'),
      import('../dev-geometry/devGlbTemplateRuntime.js'),
      import('./stationCompile.js'),
      import('../../geometry-compiler/station/deviceBatch.js'),
    ]),
  );
  const directory = state.viewState.station?.directory;
  if (!directory || directory.anchor.length !== 16) throw Error('坐标基准尚未就绪');
  const entries = await scope.read(() => state.sourceGeometry.read(scope.isCurrent));
  const lookup = new Map(entries.map((e) => [e.id, e]));
  const files = createLazyGeometrySourceFiles(
    scope.session.projectId,
    state.substationEntryPaths,
    state.substationEntrySizes,
    scope.isCurrent,
  );
  const client = createDevGeometryPreprocessor(state, scope.session, files, undefined, true);
  scope.own(() => client.cancel());
  return {
    release: () => client.cancel(),
    async parts(root: string, level: 1 | 2) {
      const entry = lookup.get(root);
      if (!entry) throw Error('找不到对应的装配来源');
      const key = 'station-' + level + '-' + entry.devPath;
      try {
        const result = await scope.read(() => client.compile(entry.devPath, level, key, 0));
        if (!result.bytes) throw Error('此设备无可用精细表示');
        const matrix = new Matrix4()
          .fromArray(directory.anchor)
          .multiply(createSourcePlacementMatrix(entry.placementMatrix));
        if (result.directParts) return placedParts(result.directParts, root, matrix, entry.name);
        // Split templates retain the existing merge path.
        const glb = await scope.read(() => parseDevGlbAsset(entry.devPath, result.bytes!));
        if (!glb) throw Error('设备解码失败');
        const template = new DevGlbTemplate(entry.devPath, glb.scene, scope.session);
        try {
          return placedParts(deviceSlices(template.scene, entry.devPath), root, matrix, entry.name);
        } finally {
          template.dispose();
        }
      } finally {
        client.acknowledge(key);
      }
    },
  };
}

/** Property-only requests own one source, never a second renderer or a second station. */
export async function stationProperties(state: AppState, modelId: string, expressId: number) {
  const scope = state.sessionScope(state.captureProjectSession());
  const host = state.viewState.station;
  const file = state.currentIfcEntries.find((e) => e.modelId === modelId);
  if (!host || !file) throw Error('找不到 IFC 来源');
  const [
    { getIfcBufferForEntry },
    { IfcObjectFineRuntime },
    { resolveWebIfcWasmBaseUrl },
    { acquireRegionalSource },
  ] = await scope.read(() =>
    Promise.all([
      import('./ifcGeometrySource.js'),
      import('../../viewer/ifcObjectFineRuntime.js'),
      import('../../viewer/wasmAssets.js'),
      import('../../viewer/ifcRegionalWorkerClient.js'),
    ]),
  );
  const unlock = await acquireRegionalSource();
  try {
    if (!scope.isCurrent() || host !== state.viewState.station) throw Error('工程已切换');
    const path = await scope.read(() => resolveWebIfcWasmBaseUrl());
    const worker = new IfcObjectFineRuntime({
      sourcePath: file.path,
      wasm: { path, absolute: true },
      readBytes: () => getIfcBufferForEntry(file, state, scope.session),
    });
    const dispose = scope.own(() => worker.release());
    try {
      return (await scope.read(() =>
        worker.properties(expressId),
      )) as import('../../shared/inspectorIfcProperties.js').InspectorIfcProperties;
    } finally {
      dispose();
    }
  } finally {
    unlock();
  }
}
