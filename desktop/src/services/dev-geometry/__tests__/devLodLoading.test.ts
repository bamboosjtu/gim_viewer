import {afterEach,expect,it,vi} from 'vitest';
import * as THREE from 'three';
import {AppState} from '../../../app/state.js';
import {DevLodRuntime} from '../devLodRuntime.js';
const mock=vi.hoisted(()=>({read:vi.fn(),parse:vi.fn(),compile:vi.fn(),cancel:vi.fn(),catalog:vi.fn(),bounds:vi.fn(),workerCount:2}));
vi.mock('@desktop/devLodCache.js',async(importActual)=>({...await importActual<any>(),readDevArtifactResult:mock.catalog,
  readDevArtifactBatch:mock.read,writeDevArtifactDetailed:async()=>({ok:true}),deleteDevArtifact:vi.fn()}));
vi.mock('../glbCacheService.js',()=>({parseDevGlbAsset:mock.parse}));
vi.mock('../devGeometryWorkerClient.js',async()=>{
  const {createDevWorkerMock}=await import('../../__tests__/helpers/devWorker.js');
  return {createDevGeometryPreprocessor:()=>createDevWorkerMock({workerCount:mock.workerCount,
    compile:mock.compile,cancel:mock.cancel,bounds:mock.bounds})};
});
vi.mock('../sourceGeometryService.js',()=>({getSourceGeometryOccurrences:async()=>['a','b'].map(name=>({
  id:`root/${name}`,sourceId:`root/${name}`,sourceContextId:`root/${name}`,devPath:'DEV/shared.dev',name,placementMatrix:new THREE.Matrix4().toArray()}))}));

afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();vi.unstubAllGlobals();vi.resetAllMocks();});
it('initializes workers and base rows while a catalog read waits, and discards a reply after release',async()=>{
  let finish!:(value:any)=>void;
  mock.read.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  const state=new AppState(),session=state.activateProject(1,'sha');state.substationEntryPaths=['DEV/shared.dev'];
  state.substationEntrySizes.set('DEV/shared.dev',3);state.projectSourceToViewerMatrix=new THREE.Matrix4();
  const ctx:any={world:{scene:{three:new THREE.Scene()},camera:{three:new THREE.PerspectiveCamera(),controls:new THREE.EventDispatcher()}}};
  const runtime=new DevLodRuntime(state,ctx,session,()=>{}),start=runtime.start();
  await Promise.resolve(); await Promise.resolve();
  expect((runtime as any).worker).toBeDefined();expect(runtime.diagnostics.occurrences).toBe(2);
  runtime.release();finish(new Map());await start;
  expect(state.loadedXmlModGroups.size).toBe(0);expect(mock.cancel).toHaveBeenCalledOnce();
});
it('a wanted request cancelled during queue turnover retries, places shared warm geometry and reaches completion',async()=>{
  vi.useFakeTimers();vi.stubGlobal('crypto',{subtle:{digest:async()=>new Uint8Array(32).buffer}});
  mock.catalog.mockResolvedValue({status:'hit',value:{devPath:'DEV/shared.dev',sourceBounds:[-5,-5,-5,5,5,5],boundsQuality:'conservative',primitiveCounts:{},unsupportedTypes:[]}});
  const result={result:{status:'complete',bytes:new Uint8Array([1]),diagnostics:{status:'complete'}},sha:'00'.repeat(32)};
  mock.read.mockRejectedValueOnce(new DOMException('queue turnover','AbortError'))
    .mockImplementation(async(_store,keys)=>new Map(keys.map((key:string)=>[key,{status:'hit',value:result}])));
  mock.parse.mockImplementation(async()=>{const scene=new THREE.Group();scene.add(new THREE.Mesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshBasicMaterial()));return {scene,animations:[]};});
  const state=new AppState(),session=state.activateProject(1,'sha');state.currentFiles=new Map();state.projectSourceToViewerMatrix=new THREE.Matrix4();
  const camera=new THREE.PerspectiveCamera(60,1,0.1,1000);camera.position.set(0,0,300);camera.lookAt(0,0,0);
  const ctx:any={world:{scene:{three:new THREE.Scene()},camera:{three:camera,controls:new THREE.EventDispatcher()}}},status=vi.fn();
  const runtime=new DevLodRuntime(state,ctx,session,status);
  try {
    await runtime.start();await vi.advanceTimersByTimeAsync(2000);
    expect(mock.compile).not.toHaveBeenCalled();expect(mock.parse).toHaveBeenCalledOnce();
    expect(state.loadedXmlModGroups.size).toBe(2);expect(runtime.diagnostics.currentViewReady).toBe(true);
    expect(runtime.diagnostics.viewPendingOccurrences).toBe(0);expect(status.mock.lastCall![0]).toContain('当前视图已完成');
    expect(status.mock.lastCall![0]).toContain('冷编译 L0 0/L1 0/L2 0 · 缓存命中 L0 1/L1 0/L2 0');
  }finally{runtime.release();}
  expect(state.loadedXmlModGroups.size).toBe(0);expect(mock.cancel).toHaveBeenCalledOnce();
});

it('a validated empty catalog entry is terminal and never enters compile or template write', async () => {
  vi.useFakeTimers();
  mock.workerCount=2;
  mock.catalog.mockResolvedValue({status:'hit',value:{devPath:'DEV/shared.dev',sourceBounds:null,boundsQuality:'empty',primitiveCounts:{},unsupportedTypes:[]}});
  mock.read.mockImplementation(async(store,keys)=>new Map(await Promise.all(keys.map(async(key:string)=>[key,
    store==='catalog' ? await mock.catalog() : {status:'miss' as const}]))));
  const state=new AppState(),session=state.activateProject(1,'sha');state.currentFiles=new Map();state.projectSourceToViewerMatrix=new THREE.Matrix4();
  const camera=new THREE.PerspectiveCamera(60,1,0.1,1000);camera.position.set(0,0,300);camera.lookAt(0,0,0);
  const ctx:any={world:{scene:{three:new THREE.Scene()},camera:{three:camera,controls:new THREE.EventDispatcher()}}},status=vi.fn();
  const runtime=new DevLodRuntime(state,ctx,session,status);
  try {
    await runtime.start();await vi.advanceTimersByTimeAsync(2000);
    expect(mock.compile).not.toHaveBeenCalled();
    expect(mock.parse).not.toHaveBeenCalled();
    expect(runtime.diagnostics.emptyOccurrences).toBe(2);
    expect(runtime.diagnostics.baseRepresentationsSettled).toBe(true);
    expect(runtime.diagnostics.allStationReady).toBe(true);
    expect(state.loadedXmlModGroups.size).toBe(0);
    expect(status.mock.lastCall![0]).toContain('缓存命中 L0 0/L1 0/L2 0');
  } finally { runtime.release(); }
});

it('an unavailable worker pool or failed catalog task cannot strand warm geometry or report endless preparation',async()=>{
  vi.useFakeTimers();mock.workerCount=0;mock.catalog.mockResolvedValue({status:'miss'});mock.bounds.mockRejectedValue(Error('pool unavailable'));
  mock.read.mockImplementation(async(_store,keys)=>new Map(keys.map((key:string)=>[key,{status:'miss' as const}])));mock.compile.mockRejectedValue(Error('pool unavailable'));
  const state=new AppState(),session=state.activateProject(1,'sha');state.currentFiles=new Map();state.projectSourceToViewerMatrix=new THREE.Matrix4();
  const ctx:any={world:{scene:{three:new THREE.Scene()},camera:{three:new THREE.PerspectiveCamera(),controls:new THREE.EventDispatcher()}}},status=vi.fn();
  const runtime=new DevLodRuntime(state,ctx,session,status);
  try{
    await runtime.start();await vi.advanceTimersByTimeAsync(2000);
    expect(runtime.diagnostics.catalogReady).toBe(true);expect(runtime.diagnostics.unknownBounds).toBe(2);
    expect(runtime.diagnostics.failedOccurrences).toBe(2);expect(runtime.diagnostics.currentViewSettled).toBe(true);
    expect(runtime.diagnostics.currentViewReady).toBe(false);expect(status.mock.lastCall![0]).toContain('当前视图已完成，部分实例失败');
    expect(status.mock.lastCall![0]).not.toContain('准备中');
  }finally{runtime.release();mock.workerCount=2;}
});

it('settles a selection waiting on a catalog when ownership changes during startup',async()=>{
  const state=new AppState(),session=state.activateProject(1,'a');state.currentFiles=new Map();
  const ctx={world:{scene:{three:new THREE.Scene()},camera:{three:new THREE.PerspectiveCamera(),controls:new THREE.EventDispatcher()}}} as unknown as ConstructorParameters<typeof DevLodRuntime>[1];
  const rt=new DevLodRuntime(state,ctx,session,()=>{});
  try{
    const selection=rt.ensureBase('not-yet-admitted'),startup=rt.start();
    state.activateProject(2,'b');
    await startup;
    await expect(selection).resolves.toEqual([]);
  }finally{rt.release();}
});
