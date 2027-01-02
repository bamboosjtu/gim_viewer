import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { SubstationBackgroundCoordinator } from '../../runtime/substationBackgroundRuntime.js';
import { createDeferredIfcTasks } from '../../runtime/substationIfcDeferred.js';
import { AppState } from '../../../../app/state.js';
import type { GimRuntimeOpenContext, ExtractionResult } from '../../../../services/project/gimOpenCore.js';
import type { CbmNode } from '../../../../gim/types.js';
import { openSubstationProject } from '../substationRuntime.js';
vi.mock('../../../../services/project/gimOpenCore.js', async (original) => ({
  ...(await original<typeof import('../../../../services/project/gimOpenCore.js')>()),
  showLoading: vi.fn(),
  hideLoading: vi.fn(),
}));
const m = vi.hoisted(() => ({
  native: false,
  diskFile: vi.fn((_id: number, path: string) => new File([''], path)),
  validate: vi.fn(),
  index: vi.fn(),
  famRows: vi.fn(),
  restore: vi.fn(),
  load: vi.fn(),
  geometry: vi.fn(),
  build: vi.fn(),
  spatial: vi.fn(),
  documents: vi.fn(),
  render: vi.fn(),
  hydrate: vi.fn(),
  core: vi.fn(),
  rest: vi.fn(),
  cacheIfc: vi.fn(),
  cacheSources: vi.fn(),
  semanticCache: vi.fn(),
}));
vi.mock('@desktop/runtime.js', () => ({ isTauri: () => m.native }));
vi.mock('@desktop/database.js', () => ({
  validateGimCache: m.validate,
  getGimIndex: m.index,
  getGimFamProperties: m.famRows,
  saveGimIndex: vi.fn(),
  saveGeometryRefs: vi.fn(),
  saveSubstationSemanticRest: vi.fn(),
}));
vi.mock('../../runtime/substationIndexPublication.js', () => ({
  publishSubstationCore: m.core,
  publishSubstationRest: m.rest,
}));
vi.mock("../../../../infrastructure/native/archiveFilePersistence.js", () => ({
  cacheIfcEntries: m.cacheIfc,
  cacheExtractedFiles: m.cacheSources,
}));
vi.mock("../../../../infrastructure/native/gimExtract.js", () => ({
  createDiskBackedFile: m.diskFile,
}));
vi.mock('../../runtime/gimIndexRestoreService.js', () => ({
  restoreGimIndexToState: m.restore,
  prepareWarmCore: vi.fn(async () => ({})),
}));
vi.mock('../../../../services/engineering/engineeringService.js', () => ({ beginEngineeringBuild: m.build }));
vi.mock('../../runtime/substationIfcRuntime.js', () => ({ loadAllIfcFiles: m.load }));
vi.mock('../../../../services/dev-geometry/geometryOnlyRuntime.js', () => ({
  startGeometryOnlyView: m.geometry,
}));
vi.mock('../../runtime/substationRuntimeTelemetry.js', () => ({ sampleSubstationMemory: async () => {} }));
vi.mock('../../runtime/substationSpatialSemanticCache.js', () => ({
  readSubstationSpatialSemanticCache: m.semanticCache,
}));
vi.mock('../../runtime/substationSpatialRuntime.js', () => ({
  buildAndCommitSubstationSpatialSemantic: m.spatial,
  commitCachedSubstationSpatialSemantic: vi.fn(),
}));
vi.mock('../../runtime/substationDocumentRuntime.js', () => ({ buildAndCommitSubstationStdSld: m.documents }));
vi.mock('../../../../services/project/nativeSmallFileHydration.js', () => ({ hydrateNativeSmallFiles: m.hydrate }));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function files() {
  return new Map([
    [
      'project.cbm',
      new File(['ENTITYNAME=PROJECT\nSYSTEMNAME=Unit\nSUBSYSTEM0=unit.cbm'], 'project.cbm'),
    ],
    ['unit.cbm', new File(['ENTITYNAME=F4System\nOBJECTMODELPOINTER=unit.dev'], 'unit.cbm')],
    ['unit.dev', new File(['SYMBOLNAME=Unit'], 'unit.dev')],
    ['model.ifc', new File(['IFC'], 'model.ifc')],
  ]);
}
function fixture() {
  const state = new AppState(),
    session = state.activateProject(null, 'a');
  const context: GimRuntimeOpenContext = {
    state,
    session,
    projectId: null,
    projectName: 'A',
    projectTypeName: '变电',
    source: {} as GimRuntimeOpenContext['source'],
    showMessage: vi.fn(),
    getExtracted: vi.fn(async () => ({ status: 'ok' as const, magic: 'GIMPKGS', files: files() })),
  };
  return { state, context };
}
beforeEach(async () => {
  vi.clearAllMocks();
  m.native = false;
  m.spatial.mockResolvedValue(true);
  m.documents.mockResolvedValue(true);
  m.load.mockResolvedValue(undefined);
  m.geometry.mockResolvedValue(undefined);
  m.validate.mockResolvedValue({ valid: true, substation_properties_complete: true });
  m.core.mockResolvedValue(true);
  m.rest.mockResolvedValue(true);
  m.cacheIfc.mockResolvedValue({ pathMap: new Map(), errors: [] });
  m.cacheSources.mockResolvedValue({ pathMap: new Map(), errors: [], cachedCount: 4 });
  m.index.mockResolvedValue({
    entries: [],
    cbm_nodes: [],
    ifc_models: [],
    file_dev_entries: [],
    fam_properties: [],
    dev_properties: [],
  });
  m.famRows.mockResolvedValue([]);
  m.restore.mockImplementation((state: AppState) => {
    state.currentCbmTree = { path: 'cached.cbm', children: [] } as unknown as CbmNode;
    state.currentIfcEntries = [{ path: 'cached.ifc', name: 'cached', modelId: 'cached' }];
  });
  const { bindProjectPresentation } = await import('../../../../services/presentation/projectPresentationPort.js');
  bindProjectPresentation({
    renderNavigation: m.render,
    refreshDeviceBounds: vi.fn(),
    resetIdentity: vi.fn(),
    clearProjectViews: vi.fn(),
    clearSelection: vi.fn(),
    hideEmptyState: vi.fn(),
    expandedTreePaths: vi.fn(),
    restoreExpandedTree: vi.fn(),
    removeModelRows: vi.fn(),
    geometryFeedback: vi.fn(),
    chooseEngineeringRange: vi.fn(),
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});
it('cold open publishes real CBM sources before IFC and defers optional work', async () => {
  const { state, context } = fixture();
  await openSubstationProject(context);
  expect(state.currentCbmTree?.path).toBe('project.cbm');
  expect(state.currentFiles?.size).toBe(4);
  expect(m.render).toHaveBeenCalledOnce();
  expect(m.build).toHaveBeenCalledOnce();
  expect(m.load).toHaveBeenCalledOnce();
  expect(m.spatial).not.toHaveBeenCalled();
  expect(m.documents).not.toHaveBeenCalled();
  const events = dispatchCurrentOpen();
  await vi.waitFor(() => expect(events).toContain('stdSld:completed'));
  expect(m.spatial).toHaveBeenCalledOnce();
  expect(m.documents).toHaveBeenCalledOnce();
});

it('shares an early source request with deferred work across a geometry batch change', async () => {
  const {state,context} = fixture();
  await openSubstationProject(context);
  state.advanceGeometryBatch();
  await m.build.mock.calls[0][2].ensureIfcSemantics();
  const events = dispatchCurrentOpen();
  await vi.waitFor(() => expect(events).toContain('stdSld:completed'));
  expect(m.spatial).toHaveBeenCalledOnce();
  expect(m.documents).toHaveBeenCalledOnce();
});
it('warm open restores the index without extraction and shares deferred source work', async () => {
  const { state, context } = fixture();
  m.native = true;
  context.projectId = 1;
  await openSubstationProject(context);
  expect(context.getExtracted).not.toHaveBeenCalled();
  expect(m.restore).toHaveBeenCalledOnce();
  expect(state.currentCbmTree?.path).toBe('cached.cbm');
  expect(m.render).toHaveBeenCalledOnce();
  expect(m.load.mock.calls[0][1][0].path).toBe('cached.ifc');
});
it('prepares warm navigation while waiting for the scene, without starting a second renderer', async () => {
  const {state,context}=fixture();
  m.native=true;
  context.projectId=1;
  const wait=deferred<void>();
  const {bindProjectOpenPresentation,projectOpenPresentation}=await import('../../../../services/presentation/projectOpenPresentationPort.js');
  const release=bindProjectOpenPresentation({...projectOpenPresentation(),startStationScene:()=>wait.promise});
  try {
    const opened=openSubstationProject(context);
    await vi.waitFor(()=>expect(m.build).toHaveBeenCalledOnce());
    expect(m.render).toHaveBeenCalledOnce();
    expect(m.load).not.toHaveBeenCalled();
    state.activateProject(null,'replaced');
    wait.resolve();
    await opened;
    expect(m.load).not.toHaveBeenCalled();
    expect(context.getExtracted).not.toHaveBeenCalled();
  } finally {
    wait.resolve();
    release();
  }
});
it('wakes a pending projection when the direct scene arrives after semantic publication', async () => {
  const {state,context}=fixture();
  m.native=true;
  context.projectId=1;
  const wait=deferred<void>();
  const {bindProjectOpenPresentation,projectOpenPresentation}=await import('../../../../services/presentation/projectOpenPresentationPort.js');
  const release=bindProjectOpenPresentation({...projectOpenPresentation(),startStationScene:()=>wait.promise});
  const changed=vi.fn(()=>expect(state.engineering.ifcGeometryFinished).toBe(true));
  try {
    const opened=openSubstationProject(context);
    await vi.waitFor(()=>expect(m.build).toHaveBeenCalledOnce());
    state.engineeringGeometryEvidenceChanged=changed;
    state.viewState.station={directory:{models:[['cached','cached.ifc']],diagnostics:new Map(),base:[],counts:{shown:0}},scene:{devRoots:0,ifcFiles:1}} as never;
    wait.resolve();
    await opened;
    expect(changed).toHaveBeenCalledOnce();
    expect(m.load).not.toHaveBeenCalled();
    expect(context.getExtracted).not.toHaveBeenCalled();
  } finally {
    wait.resolve();
    release();
  }
});
it('releases warm viewer owners and does not reparse after core publication', async () => {
  const { state, context } = fixture();
  m.native = true;
  context.projectId = 1;
  const cancelPending = vi.fn(),
    releasePreview = vi.fn(),
    releaseMonitor = vi.fn();
  m.load.mockImplementationOnce(async (current: AppState) => {
    current.substationFineQueue = { enqueueUserIfcFine: vi.fn(), cancelPending } as never;
    current.substationConnectionPreview = { release: releasePreview } as never;
    current.substationResourceMonitor = { release: releaseMonitor };
    current.viewState.stationOverview = vi.fn();
    current.ifcLoading.pending = true;
    throw Error('viewer startup failed');
  });
  await expect(openSubstationProject(context)).rejects.toThrow('viewer startup failed');
  expect(cancelPending).toHaveBeenCalledOnce();
  expect(releasePreview).toHaveBeenCalledOnce();
  expect(releaseMonitor).toHaveBeenCalledOnce();
  expect(state.substationFineQueue).toBeNull();
  expect(state.substationConnectionPreview).toBeNull();
  expect(state.substationResourceMonitor).toBeNull();
  expect(state.viewState.stationOverview).toBeNull();
  expect(state.ifcLoading.pending).toBe(false);
  expect(m.render).toHaveBeenCalledOnce();
  expect(m.load).toHaveBeenCalledOnce();
  expect(context.getExtracted).not.toHaveBeenCalled();
});
it.each(['validation', 'restore'])(
  'falls back to the real cold path after a current %s failure',
  async (stage) => {
    const { state, context } = fixture();
    m.native = true;
    context.projectId = 1;
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    if (stage === 'validation') m.validate.mockRejectedValueOnce(Error('cache validation'));
    else m.index.mockRejectedValueOnce(Error('index unavailable'));
    await openSubstationProject(context);
    expect(context.getExtracted).toHaveBeenCalledOnce();
    expect(state.currentCbmTree?.path).toBe('project.cbm');
    expect(warning).toHaveBeenCalled();
  },
);
it.each(['validation', 'index', 'extraction'])(
  'rejects a late %s result after project replacement',
  async (stage) => {
    const { state, context } = fixture(),
      gate = deferred<unknown>();
    if (stage === 'extraction')
      context.getExtracted = () => gate.promise as Promise<ExtractionResult>;
    else {
      m.native = true;
      context.projectId = 1;
      (stage === 'validation' ? m.validate : m.index).mockReturnValueOnce(gate.promise);
    }
    const opening = openSubstationProject(context);
    if (stage === 'index') await vi.waitFor(() => expect(m.index).toHaveBeenCalled());
    state.activateProject(2, 'b');
    state.projectName = 'B';
    gate.resolve(
      stage === 'validation'
        ? { valid: true }
        : stage === 'index'
          ? {}
          : { status: 'ok' as const, magic: 'GIMPKGS', files: files() },
    );
    await opening;
    expect(state.projectName).toBe('B');
    expect(state.currentCbmTree).toBeNull();
    expect(m.restore).not.toHaveBeenCalled();
    expect(m.render).not.toHaveBeenCalled();
    expect(m.load).not.toHaveBeenCalled();
  },
);
it('rejects a delayed CBM read before semantic publication', async () => {
  const { state, context } = fixture(),
    input = files(),
    read = deferred<ArrayBuffer>();
  vi.spyOn(input.get('project.cbm')!, 'arrayBuffer').mockReturnValue(read.promise);
  context.getExtracted = async () => ({ status: 'ok' as const, magic: 'GIMPKGS', files: input });
  const opening = openSubstationProject(context);
  await vi.waitFor(() => expect(input.get('project.cbm')!.arrayBuffer).toHaveBeenCalled());
  state.activateProject(2, 'b');
  read.resolve(new TextEncoder().encode('ENTITYNAME=PROJECT').buffer);
  await opening;
  expect(state.currentCbmTree).toBeNull();
  expect(m.render).not.toHaveBeenCalled();
});
it('honors explicit extraction cancellation and propagates a current failure for retry', async () => {
  const { context } = fixture();
  context.getExtracted = async () => ({ status: 'cancelled' });
  await openSubstationProject(context);
  expect(m.render).not.toHaveBeenCalled();
  context.getExtracted = async () => {
    throw Error('source unavailable');
  };
  await expect(openSubstationProject(context)).rejects.toThrow('source unavailable');
  context.getExtracted = async () => ({ status: 'ok' as const, magic: 'GIMPKGS', files: files() });
  await openSubstationProject(context);
  expect(m.load).toHaveBeenCalledOnce();
});
it('uses geometry-only opening for a DEV project with no IFC', async () => {
  const { context } = fixture(),
    input = files();
  input.delete('model.ifc');
  context.getExtracted = async () => ({ status: 'ok' as const, magic: 'GIMPKGS', files: input });
  await openSubstationProject(context);
  expect(m.geometry).toHaveBeenCalledOnce();
  expect(m.load).not.toHaveBeenCalled();
});
it.each([true, false])(
  'publishes the captured cold source inputs once (native cache paths = %s)',
  async (nativePaths) => {
    const { context } = fixture(),
      input = files();
    m.native = true;
    context.projectId = 1;
    m.validate.mockResolvedValue({ valid: false });
    context.getExtracted = async () => ({
      status: 'ok',
      magic: 'GIMPKGS',
      files: input,
      cachePaths: nativePaths ? new Map([['model.ifc', 'tmp/model.ifc']]) : undefined,
    });
    await openSubstationProject(context);
    dispatchCurrentOpen();
    await vi.waitFor(() => expect(m.rest).toHaveBeenCalledOnce());
    expect(m.core).toHaveBeenCalledOnce();
    expect(m.rest).toHaveBeenCalledOnce();
    expect(m.core.mock.calls[0][0].files).toBe(input);
    expect(m.core.mock.calls[0][0].sourceSha256).toBe('a');
    expect(m.core.mock.calls[0][1].isCurrent()).toBe(true);
    expect(m.cacheIfc).toHaveBeenCalledTimes(nativePaths ? 0 : 1);
    expect(m.cacheSources).toHaveBeenCalledTimes(nativePaths ? 0 : 1);
  },
);
it('warm open materializes cached engineering and IFC entries without reading FAM rows', async () => {
  const { state, context } = fixture();
  m.native = true;
  context.projectId = 1;
  m.index.mockResolvedValue({
    entries: [
      { entry_path: 'model.ifc', entry_type: 'ifc', file_size: 4 },
      { entry_path: 'unit.dev', entry_type: 'dev', file_size: 4 },
      { entry_path: 'Dev/unit.fam', entry_type: 'fam', file_size: 4 },
    ],
    cbm_nodes: [],
    ifc_models: [],
    file_dev_entries: [],
    fam_properties: [],
    dev_properties: [],
  });
  await openSubstationProject(context);
  expect(m.index).toHaveBeenCalledWith(1, false);
  expect(m.famRows).not.toHaveBeenCalled();
  expect(state.properties.cachedFamProperties.size).toBe(0);
  expect(state.currentIfcEntries[0].path).toBe('cached.ifc');
  expect(m.load).toHaveBeenCalledOnce();
  const options = m.load.mock.calls[0][3] as { ifcSourceSizes: Map<string, number> };
  expect([...options.ifcSourceSizes.keys()]).toEqual(['model.ifc']);
  await state.properties.loadWarmFamProperties(['DEV\\UNIT.fam']);
  expect(m.famRows).toHaveBeenCalledWith(1, 'a', ['Dev/unit.fam']);
});

it('warm property repair clears cached FAM rows when source files are present', async () => {
  const { state, context } = fixture();
  m.native = true;
  context.projectId = 1;
  state.currentFiles = files();
  m.validate.mockResolvedValue({ valid: true, substation_properties_complete: false });
  m.rest.mockImplementationOnce(async (_input, ports) => {
    ports.onPublished({
      fam_properties: [{ source_path: 'unit.fam', raw_property_json: '{"key":"value"}' }],
    });
    return true;
  });
  await openSubstationProject(context);
  await vi.waitFor(() => expect(m.rest).toHaveBeenCalledOnce());
  expect(state.properties.cachedFamSourceProperties.size).toBe(0);
});

it('warm open materializes deferred STD/SLD and spatial callbacks', async () => {
  const { state, context } = fixture();
  m.native = true;
  context.projectId = 1;
  m.semanticCache.mockResolvedValue({ hit: false, reason: 'missing' });
  await openSubstationProject(context);
  const events = dispatchCurrentOpen();
  await vi.waitFor(() => expect(events).toContain('stdSld:completed'));
  expect(m.documents).toHaveBeenCalledOnce();
  expect(m.semanticCache).toHaveBeenCalledOnce();
  expect(m.spatial).toHaveBeenCalledOnce();
  expect(state.currentCbmTree?.path).toBe('cached.cbm');
});

it('warm open with no cached IFC enters geometry-only view', async () => {
  const { context } = fixture();
  m.native = true;
  context.projectId = 1;
  m.restore.mockImplementation((current: AppState) => {
    current.currentCbmTree = { path: 'cached.cbm', children: [] } as unknown as CbmNode;
    current.currentIfcEntries = [];
  });
  await openSubstationProject(context);
  expect(m.geometry).toHaveBeenCalledOnce();
  expect(m.load).not.toHaveBeenCalled();
});

it('warm property repair preserves the warm path and owns publication callbacks', async () => {
  const { state, context } = fixture();
  m.native = true;
  context.projectId = 1;
  m.validate.mockResolvedValue({ valid: true, substation_properties_complete: false });
  m.index.mockResolvedValue({
    entries: [{ entry_path: 'unit.fam', entry_type: 'fam', file_size: 4 }],
    cbm_nodes: [], ifc_models: [], file_dev_entries: [], fam_properties: [], dev_properties: [],
  });
  m.famRows.mockResolvedValue([{ source_path: 'unit.fam', section_name: '设计', prop_key: 'key', prop_value: 'value', raw_property_json: '{"key":"value"}' }]);
  m.rest.mockImplementationOnce(async (_input, ports) => {
    ports.onPublished({
      fam_properties: [{ source_path: 'unit.fam', raw_property_json: '{"key":"value"}' }],
    });
    return true;
  });
  await openSubstationProject(context);
  await vi.waitFor(() => expect(m.rest).toHaveBeenCalledOnce());
  expect(context.getExtracted).not.toHaveBeenCalled();
  expect(m.famRows).not.toHaveBeenCalled();
  await state.properties.loadWarmFamProperties(['unit.fam']);
  expect(state.properties.cachedFamSourceProperties.get('unit.fam')).toEqual([{ key: 'value' }]);
  expect(m.rest.mock.calls[0][1].isCurrent()).toBe(true);
  state.activateProject(2, 'b');
  expect(m.rest.mock.calls[0][1].isCurrent()).toBe(false);
});

it('shares lazy files across warm engineering, spatial misses and interrupted property repair', async () => {
  const { context } = fixture();
  m.native = true;
  context.projectId = 1;
  m.validate.mockResolvedValue({valid: true, substation_properties_complete: false});
  const entries = [
    { entry_path: 'A/Unit.IFC', entry_type: 'IFC', file_size: 11 },
    { entry_path: 'B/unit.ifc', entry_type: 'ifc', file_size: 21 },
    { entry_path: 'C/unit.fam', entry_type: 'FAM', file_size: 5 },
    { entry_path: 'device.dev', entry_type: 'DEV', file_size: 8 },
  ];
  m.index.mockResolvedValue({entries, cbm_nodes:[],ifc_models:[],file_dev_entries:[],fam_properties:[],dev_properties:[]});
  m.semanticCache.mockResolvedValue({ hit: false, reason: 'missing' });
  await openSubstationProject(context);
  await m.build.mock.calls[0][2].ensureIfcSemantics();
  await vi.waitFor(() => expect(m.rest).toHaveBeenCalledOnce());
  const files = m.build.mock.calls[0][1] as Map<string, File>;
  const subset = m.spatial.mock.calls[0][0].files as Map<string, File>;
  expect(m.diskFile).toHaveBeenCalledTimes(entries.length);
  expect(m.rest.mock.calls[0][0].files).toBe(files);
  expect([...subset.keys()]).toEqual(['A/Unit.IFC','B/unit.ifc']);
  for (const [path, file] of subset) expect(file).toBe(files.get(path));
  expect([...m.load.mock.calls[0][3].ifcSourceSizes]).toEqual([['a/unit.ifc',11],['b/unit.ifc',21]]);
  expect(m.famRows).not.toHaveBeenCalled();
});

function dispatchCurrentOpen() {
  const options = m.load.mock.calls[0][3];
  const events: string[] = [];
  const queue = new SubstationBackgroundCoordinator({
    session: { id: 1 }, isCurrent: () => true,
    onEvent: e => events.push(e.task + ':' + e.state),
  });
  const start = createDeferredIfcTasks(options, queue, () => true);
  queue.markInteractive();
  start('interactive');
  start();
  return events;
}

it('does not queue completed native persistence again after paint', async () => {
  const {context} = fixture();
  m.native = true;
  context.projectId = 1;
  m.validate.mockResolvedValue({ valid: false });
  context.getExtracted = async () => ({
    status: 'ok', magic: 'GIMPKGS', files: files(),
    cachePaths: new Map([['model.ifc', 'cached']]),
  });
  await openSubstationProject(context);
  await vi.waitFor(() => expect(m.rest).toHaveBeenCalledOnce());
  const events = dispatchCurrentOpen();
  await vi.waitFor(() => expect(m.documents).toHaveBeenCalledOnce());
  expect(events.filter(x => x === 'cachePersistence:queued')).toHaveLength(0);
  expect(m.core).toHaveBeenCalledOnce();
  expect(m.rest).toHaveBeenCalledOnce();
});

it('keeps a failed deferred cache publication isolated and reports its actual outcome', async () => {
  const {context} = fixture();
  m.native = true;
  context.projectId = 1;
  m.validate.mockResolvedValue({valid:false});
  m.core.mockRejectedValueOnce(Error('index publication failed'));
  await openSubstationProject(context);
  const events = dispatchCurrentOpen();
  await vi.waitFor(() => expect(m.documents).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(events.some(x => x === 'cachePersistence:failed' || x === 'cachePersistence:completed')).toBe(true));
  expect(events).toContain('cachePersistence:failed');
  expect(m.rest).not.toHaveBeenCalled();
  expect(m.load).toHaveBeenCalledOnce();
});
