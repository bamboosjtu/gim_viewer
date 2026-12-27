import { UnsupportedPatrolSourceError } from '@gim/patrol-core/spatial';
import { afterEach, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { DevLodRuntime, startDeviceLod } from '../devLodRuntime.js';
import { AppState } from '../../../app/state.js';
import type { ViewerContext } from '../../../viewer/viewerEngine.js';
import { deviceTemplateCacheKey } from '../../../infrastructure/cache/devLodIdentity.js';
import { perfProductMomentSnapshot, perfReset, perfSnapshot } from '../../../utils/perfTimings.js';
import {ByteWorkBudget} from '../../../utils/byteWorkBudget.js';
import {DevGlbTemplate} from '../devGlbTemplateRuntime.js';
import {InvalidDevGeometryError,MissingDevDependencyError} from '../../../gim/geometry/sourceGeometryError.js';
import {createDevWorkerMock} from '../../__tests__/helpers/devWorker.js';
import {SourceGeometryState} from '../../../shared/sourceGeometryState.js';

const ownedRuntimes = new Set<DevLodRuntime>();
vi.mock('../../presentation/geometryPresentationService.js',()=>({observeFirstGeometry:vi.fn(async()=>{})}));

afterEach(() => {
  for (const runtime of ownedRuntimes) runtime.release();
  ownedRuntimes.clear();
  vi.clearAllTimers();
  vi.useRealTimers();
});
function fixture() {
  const status = vi.fn();
  const state = { selection:{representationSelection:null}, sourceGeometry:new SourceGeometryState(),isCurrentSession: () => true, loadedXmlModGroups: new Map(), geometryDiagnostics: new Map(), deviceUnknownBounds: new Set() } as any;
  const runtime = new DevLodRuntime(state, {} as any, { sourceSha256: 'sha', generation: 1 } as any, status);
  (runtime as any).firstModelPresented=true;
  (runtime as any).catalogLookupReady=true;
  ownedRuntimes.add(runtime);
  Object.assign(runtime.diagnostics, { anchorReady: true, catalogReady: true,baseRepresentationsSettled:true });
  return { runtime, internal: runtime as any, status };
}

it('owns a pending DEV startup in its project scope and leaves a replacement runtime alone', async () => {
  const state = new AppState(), session = state.activateProject(1, 'old');
  state.substationResourceMonitor = { release: vi.fn() };
  const ctx = {} as ViewerContext;
  const release = vi.spyOn(DevLodRuntime.prototype, 'release');
  let failOld!: (error: Error) => void;
  const held = new Promise<void>((_resolve, reject) => { failOld = reject; });
  const start = vi.spyOn(DevLodRuntime.prototype, 'start')
    .mockReturnValueOnce(held)
    .mockResolvedValueOnce(undefined);
  try {
    const stale = startDeviceLod(state, ctx, session, vi.fn());
    const old = state.deviceLodRuntime;
    expect(old).toBeInstanceOf(DevLodRuntime);
    expect(release).not.toHaveBeenCalled();
    state.sessionScope(session).dispose();
    expect(release).toHaveBeenCalledOnce();
    expect(release.mock.contexts[0]).toBe(old);
    expect(state.deviceLodRuntime).toBeNull();

    const nextSession = state.activateProject(2, 'new');
    state.substationResourceMonitor = { release: vi.fn() };
    const next = await startDeviceLod(state, ctx, nextSession, vi.fn());
    expect(next).toBeInstanceOf(DevLodRuntime);
    failOld(Error('old startup ended after cancellation'));
    await expect(stale).resolves.toBeUndefined();
    expect(state.deviceLodRuntime).toBe(next);
    expect(release).toHaveBeenCalledOnce();
  } finally {
    state.invalidatePendingLoads();
    start.mockRestore();
    release.mockRestore();
  }
});

it('uses a valid warm template without rehashing bytes, reading sources or recompiling',async()=>{
  const {webcrypto}=await import('node:crypto');vi.stubGlobal('crypto',webcrypto);
  const glb=await import('../glbCacheService.js'),database=await import('../../../infrastructure/native/projectFiles.js');
  const scene=new THREE.Group(),geometry=new THREE.BoxGeometry(1,1,1);geometry.computeBoundingBox();
  scene.add(new THREE.Mesh(geometry,new THREE.MeshBasicMaterial()));
  const parse=vi.spyOn(glb,'parseDevGlbAsset').mockResolvedValue({scene,animations:[]});
  const digest=vi.spyOn(webcrypto.subtle,'digest').mockRejectedValue(Error('Unexpected warm cache hash'));
  const raw=vi.spyOn(database,'batchReadCachedFiles').mockRejectedValue(Error('Unexpected warm source read'));
  const single=vi.spyOn(database,'readCachedEntry').mockRejectedValue(Error('Unexpected warm source entry read'));
  const {internal}=fixture();internal.worker=createDevWorkerMock();
  const prepare=vi.spyOn(internal,'prepareMissingTemplateSources');
  const sha='a'.repeat(64),diagnostics={status:'complete',discoveredModCount:1,discoveredStlCount:0,renderableModCount:1,renderableStlCount:0,emptySourceCount:0,unsupportedSourceCount:0,partialSourceCount:0,unsupportedPrimitiveTypeCounts:{}};
  internal.templateStore.cacheReader.read=vi.fn(async()=>({status:'hit',value:{sha,result:{status:'complete',bytes:new Uint8Array([1,2,3,4]),diagnostics}},release:()=>{}}));
  try{
    const row=await internal.template('cached.dev',0,1);
    expect(row?.sha).toBe(sha);expect(parse).toHaveBeenCalledOnce();expect(digest).not.toHaveBeenCalled();
    expect(raw).not.toHaveBeenCalled();expect(single).not.toHaveBeenCalled();expect(prepare).not.toHaveBeenCalled();expect(internal.worker.compile).not.toHaveBeenCalled();
  }finally{parse.mockRestore();digest.mockRestore();raw.mockRestore();single.mockRestore();prepare.mockRestore();vi.unstubAllGlobals();}
});

it('streams cached catalog rows before later prefetch batches complete',async()=>{
  const {internal,runtime}=fixture();
  const scene=new THREE.Scene(),entries=Array.from({length:130},(_,i)=>({id:'root-'+i,sourceId:'root-'+i,sourceContextId:'scope',devPath:`p${i}.dev`,name:'object',placementMatrix:new THREE.Matrix4().toArray()}));
  internal.state.currentFiles=new Map(entries.map(row=>[row.devPath,new File(['TYPE=Unknown'],row.devPath)]));
  internal.state.sourceGeometry.catalog={occurrences:entries,diagnostics:[]};
  internal.ctx.world={scene:{three:scene},camera:{three:new THREE.PerspectiveCamera(),controls:{addEventListener:vi.fn(),removeEventListener:vi.fn()}}};
  internal.update=vi.fn();internal.schedule=vi.fn();internal.requestReady=vi.fn();internal.notifyCoordinateAnchor=vi.fn();
  const worker=await import('../devGeometryWorkerClient.js'),cache=await import('@desktop/devLodCache.js'),presentation=(await import('../../presentation/projectPresentationPort.js')).projectPresentation();
  const create=vi.spyOn(worker,'createDevGeometryPreprocessor').mockReturnValue(createDevWorkerMock() as never);
  const show=vi.spyOn(presentation,'refreshDeviceBounds').mockResolvedValue(undefined);
  let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});let batch=0;
  const read=vi.spyOn(cache,'readDevArtifactBatch').mockImplementation(async(_domain,keys)=>{
    if(++batch===2)await held;
    return new Map(keys.map(key=>[key,{status:'hit' as const,value:{devPath:key.split('|').pop()!,sourceBounds:[0,0,0,1,1,1],boundsQuality:'conservative',primitiveCounts:{},unsupportedTypes:[]} as never}]));
  });
  let done=false;const started=runtime.start().then(()=>{done=true;});
  try{
    await expect.poll(()=>internal.rows.get('root-0')?.catalogResolved).toBe(true);
    expect(done).toBe(false);expect(internal.rows.get('root-65')?.catalogResolved).toBe(false);
  }finally{release();await started;create.mockRestore();read.mockRestore();show.mockRestore();}
});

it('isolates all engineering member roots and restores ordinary equipment selection',()=>{
  const {runtime,internal}=fixture();const a=new THREE.Group(),b=new THREE.Group(),c=new THREE.Group();
  internal.rows=new Map([['a',{entry:{rootOccurrence:'a'},group:a}],['b',{entry:{rootOccurrence:'b'},group:b}],['c',{entry:{rootOccurrence:'c'},group:c}]]);
  internal.state.selection.representationSelection={devRoots:new Set(['a','c'])};runtime.setOnlySelected(true);
  expect([a.visible,b.visible,c.visible]).toEqual([true,false,true]);
  internal.state.selection.representationSelection=null;internal.selected='b';runtime.setOnlySelected(true);
  expect([a.visible,b.visible,c.visible]).toEqual([false,true,false]);runtime.setOnlySelected(false);
  expect([a.visible,b.visible,c.visible]).toEqual([true,true,true]);
});
function occurrence(id: number, failed = false) {
  const devPath = `DEV/${id}.dev`, key = deviceTemplateCacheKey('sha',devPath,0);
  return { entry: { devPath, templateStatus: failed ? 'failed' : 'ready' }, inView: true,
    desired: 0, browseDesired: 0, displayed: 0, key: failed ? undefined : key,
    failedKey: failed ? key : undefined, group: failed ? undefined : new THREE.Group() };
}

it('commits base geometry during camera motion and bounds refinement deferral', async () => {
  vi.useFakeTimers();
  const clock=vi.spyOn(performance,'now').mockImplementation(()=>Date.now());
  try {
    const {internal}=fixture(),base=vi.fn(),detail=vi.fn();
    internal.cameraMovingUntil=performance.now()+200;
    const refinement=internal.sceneCommits.submit(2,detail,'detail',true);
    const initial=internal.sceneCommits.submit(3,base,'base',false);
    await vi.advanceTimersByTimeAsync(16);
    expect(base).toHaveBeenCalledOnce();
    expect(detail).not.toHaveBeenCalled();
    for(let i=0;i<12;i++) {
      internal.cameraMovingUntil=performance.now()+200;
      await vi.advanceTimersByTimeAsync(100);
    }
    await Promise.all([initial,refinement]);
    expect(detail).toHaveBeenCalledOnce();
  } finally {clock.mockRestore();vi.clearAllTimers();vi.useRealTimers();}
});

it('G11 rebuilds old-policy catalog entries, then restores partial bounds without using them for culling',async()=>{
  const workerApi=await import('../devGeometryWorkerClient.js'),cache=await import('@desktop/devLodCache.js');
  const presentation=(await import('../../presentation/projectPresentationPort.js')).projectPresentation();
  const local={devPath:'p.dev',sourceBounds:[0,0,0,.02,.01,.9] as [number,number,number,number,number,number],boundsQuality:'unknown' as const,primitiveCounts:{Cuboid:1,Future:1},unsupportedTypes:['Future']};
  const records=new Map<string,typeof local>();
  const bounds=vi.fn(async()=>local),worker=createDevWorkerMock({bounds});
  const create=vi.spyOn(workerApi,'createDevGeometryPreprocessor').mockReturnValue(worker as never);
  const refresh=vi.spyOn(presentation,'refreshDeviceBounds').mockResolvedValue(undefined);
  const read=vi.spyOn(cache,'readDevArtifactBatch').mockImplementation(async(_domain,keys)=>new Map(keys.map(key=>[key,records.has(key)?{status:'hit' as const,value:records.get(key) as never}:{status:'miss' as const}])));
  try{
    for(const cold of [true,false]){
      const {runtime,internal}=fixture();
      const placement=new THREE.Matrix4().makeTranslation(1000,0,0).toArray();
      internal.state.currentFiles=new Map([['p.dev',new File(['TYPE=test'],'p.dev')]]);
      internal.state.sourceGeometry.catalog={occurrences:[{id:'root',sourceId:'root',sourceContextId:'scope',devPath:'p.dev',name:'p',placementMatrix:placement}],diagnostics:[]};
      internal.ctx.world={scene:{three:new THREE.Scene()},camera:{three:new THREE.PerspectiveCamera(),controls:{addEventListener:vi.fn(),removeEventListener:vi.fn()}}};
      internal.update=vi.fn();internal.schedule=vi.fn();internal.requestReady=vi.fn();internal.notifyCoordinateAnchor=vi.fn();internal.prepareMissingTemplateSources=vi.fn();
      internal.persistArtifact=vi.fn(async(_domain:string,key:string,value:typeof local)=>{records.set(key,structuredClone(value));});
      const key=internal.catalog.catalogKey('p.dev');
      if(cold){const old=key.replace('+boolean-display-bounds-v1','');expect(old).not.toBe(key);records.set(old,{...local,boundsQuality:'unknown',sourceBounds:[0,0,0,10,10,10]});}
      await runtime.start();
      const row=internal.rows.get('root');
      expect(row.entry.sourceBounds).toEqual(local.sourceBounds);
      expect(row.entry.placementMatrix).toEqual(placement);
      expect(row.box).toBeNull();expect(internal.state.deviceUnknownBounds.has('root')).toBe(true);
      expect(runtime.diagnostics.catalogHits).toBe(cold?0:1);
      expect(bounds).toHaveBeenCalledTimes(1);
      expect(worker.compile).not.toHaveBeenCalled();
    }
  }finally{create.mockRestore();refresh.mockRestore();read.mockRestore();}
});

it('keeps warm cache consumption capacity independent of compacted computation workers', async () => {
  const {internal}=fixture();internal.worker=createDevWorkerMock({cacheConcurrency:32});
  const releases:Array<()=>void>=[];
  const requests=Array.from({length:40},(_,i)=>internal.templateStore.acquireTemplateSlot(`cache-${i}`).then((release:()=>void)=>{releases.push(release);}));
  await Promise.resolve();expect(releases).toHaveLength(32);
  expect(internal.templateStore.templateWaiters.size).toBe(8);
  for(const release of [...releases])release();
  await Promise.all(requests);for(const release of releases)release();
  expect(internal.templateStore.templateWaiters.size).toBe(0);expect(internal.templateStore.templateSlots).toBe(0);
});

it('resolves loaded roots from the live row and never retains a replaced or old-session group',()=>{
  const {runtime,internal}=fixture(),first=new THREE.Group(),second=new THREE.Group();
  internal.rows.set('root',{entry:{instanceKey:'root'},group:first});
  expect(runtime.getLoadedRoot('root')).toBe(first);
  internal.rows.set('root',{entry:{instanceKey:'root'},group:second});expect(runtime.getLoadedRoot('root')).toBe(second);
  internal.rows.delete('root');expect(runtime.getLoadedRoot('root')).toBeUndefined();
  internal.rows.set('root',{entry:{instanceKey:'root'},group:second});internal.state.isCurrentSession=()=>false;
  expect(runtime.getLoadedRoot('root')).toBeUndefined();
});

it('owns optional instance batches across LOD placement, only-selected visibility and project release',async()=>{
  localStorage.setItem('gim-debug-dev-instancing','1');
  const {runtime,internal}=fixture();
  const source=new THREE.Group(),geometry=new THREE.BoxGeometry(1,1,1),material=new THREE.MeshStandardMaterial();
  source.add(new THREE.Mesh(geometry,material));const template=new DevGlbTemplate('DEV/a.dev',source);
  try {
    internal.state.modRootGroup=new THREE.Group();internal.state.currentIfcEntries=[];
    internal.ctx={world:{camera:{controls:{removeEventListener:vi.fn()}}}};
    internal.anchor=new THREE.Matrix4();internal.schedule=vi.fn();internal.requestReady=vi.fn();
    internal.submit=async(_priority:number,run:()=>void)=>run();
    internal.template=async()=>({template,bounds:new THREE.Box3().setFromObject(source),sha:'sha',status:'complete',diagnostics:{}});
    for(let i=0;i<3;i++) {
      const row={...occurrence(i),group:undefined,key:undefined,entry:{...occurrence(i).entry,devPath:'DEV/a.dev',
        rootOccurrence:`root${i}`,instanceKey:`instance${i}`,placementMatrix:new THREE.Matrix4().makeTranslation(i*10000,0,0).toArray()}};
      internal.rows.set(`root${i}`,row);await internal.placement.renderOnce(row,0,0);
    }
    expect(internal.instances.statistics).toMatchObject({groups:3,batches:1,batchedMeshes:3});
    expect(internal.state.loadedXmlModGroups.size).toBe(3);
    internal.selected='root1';runtime.setOnlySelected(true);
    expect(internal.instances.statistics.batchedMeshes).toBe(1);
    expect(runtime.pick(new THREE.Raycaster(new THREE.Vector3(10,0,5),new THREE.Vector3(0,0,-1)))?.instanceKey).toBe('instance1');
    runtime.setOnlySelected(false);expect(internal.instances.statistics.batchedMeshes).toBe(3);
    const adapter=internal.instances;runtime.release();
    expect(adapter.statistics).toMatchObject({groups:0,batches:0,instanceBufferBytes:0});
    expect(internal.state.loadedXmlModGroups.size).toBe(0);
  } finally {runtime.release();template.dispose();localStorage.removeItem('gim-debug-dev-instancing');}
});

it('indexed view candidates preserve visible and selected detail under pressure while unknown sources still request L0', () => {
  const {runtime, internal} = fixture();
  const camera = new THREE.PerspectiveCamera(60, 1, .1, 100); camera.updateMatrixWorld(true);
  internal.ctx = {world: {camera: {three: camera}}};
  internal.anchor = new THREE.Matrix4(); internal.notifyCoordinateAnchor = vi.fn();
  internal.schedule = vi.fn(); internal.requestReady = vi.fn(); internal.render = vi.fn(async () => {});
  const boxes = [new THREE.Box3(new THREE.Vector3(-1,-1,-5),new THREE.Vector3(1,1,-4)),
    new THREE.Box3(new THREE.Vector3(90,90,90),new THREE.Vector3(100,100,100))];
  const rows = [0,1,2,3].map(id => ({...occurrence(id), box: id === 3 ? null : boxes[id === 0 ? 0 : 1],
    entry: {...occurrence(id).entry, rootOccurrence: String(id)}, displayed: 1,
    key: deviceTemplateCacheKey('sha',`dev/${id}.dev`,1), group: id === 3 ? undefined : new THREE.Group()}));
  rows.forEach((row, i) => {internal.rows.set(String(i), row); internal.viewIndex.set(String(i), row.box);});
  internal.selected = '2';
  runtime.setExternalMemoryPressure('critical'); internal.update();
  expect(rows.map(row => row.desired)).toEqual([1,0,1,0]);
  expect(internal.render.mock.calls.map((args:any[]) => [args[0].entry.rootOccurrence,args[1]])).toEqual([['1',0],['3',0]]);
  expect(runtime.diagnostics.viewIndex?.candidates).toBe(1);
});

it('re-evaluates only changed view rows while camera, selection, bounds and explicit detail still invalidate policy', () => {
  const {internal}=fixture(),camera=new THREE.PerspectiveCamera(60,1,.1,100);
  camera.updateMatrixWorld(true);
  internal.ctx={world:{camera:{three:camera}}};internal.anchor=new THREE.Matrix4();
  internal.notifyCoordinateAnchor=vi.fn();internal.schedule=vi.fn();internal.requestReady=vi.fn();
  internal.render=vi.fn(async()=>{});internal.worker=createDevWorkerMock();
  const rows=[0,1].map(i=>({...occurrence(i),box:new THREE.Box3(new THREE.Vector3(-1,-1,-5),new THREE.Vector3(1,1,-4)),
    entry:{...occurrence(i).entry,rootOccurrence:String(i)}}));
  rows.forEach((row,i)=>{internal.rows.set(String(i),row);internal.viewIndex.set(String(i),row.box);});
  const update=vi.spyOn(internal.readiness,'updateReadiness');
  internal.update();expect(update).toHaveBeenCalledTimes(2);expect(rows.map(r=>r.desired)).toEqual([1,1]);
  update.mockClear();internal.update();expect(update).not.toHaveBeenCalled();
  rows[0].box.translate(new THREE.Vector3(100,0,0));internal.viewIndex.set('0',rows[0].box);
  internal.update();expect(update).toHaveBeenCalledOnce();expect(rows[0].inView).toBe(false);expect(rows[0].desired).toBe(0);
  update.mockClear();internal.selected='0';internal.update();expect(update).toHaveBeenCalledOnce();expect(rows[0].inView).toBe(true);
  update.mockClear();internal.fineRequested.add('1');internal.update();expect(update).toHaveBeenCalledOnce();expect(rows[1].desired).toBe(2);
  update.mockClear();camera.position.x=100;camera.updateMatrixWorld(true);internal.update();expect(update).toHaveBeenCalledTimes(2);
  update.mockClear();camera.aspect=2;camera.updateProjectionMatrix();internal.update();expect(update).toHaveBeenCalledTimes(2);
});

it('keeps a pending placement wanted without registering another continuation on each view update', async () => {
  const { internal } = fixture();
  const camera = new THREE.PerspectiveCamera(60, 1, .1, 100);
  camera.updateMatrixWorld(true);
  internal.ctx = { world: { camera: { three: camera } } };
  internal.anchor = new THREE.Matrix4();
  internal.requestReady = vi.fn();
  internal.firstModelPresented = false;
  const row = {
    ...occurrence(1), key: undefined,
    entry: { ...occurrence(1).entry, rootOccurrence: 'one' },
    box: new THREE.Box3(new THREE.Vector3(-1, -1, -5), new THREE.Vector3(1, 1, -4)),
  };
  internal.rows.set(row.entry.rootOccurrence, row);
  internal.viewIndex.set(row.entry.rootOccurrence, row.box);

  let finish!: () => void;
  const start = vi.spyOn(internal.placement, 'renderOnce').mockReturnValueOnce(
    new Promise<void>((resolve) => { finish = resolve; }),
  ).mockResolvedValue(undefined);
  const render = vi.spyOn(internal, 'render');
  const key = internal.key(row.entry.devPath, 0);
  for (let tick = 0; tick < 10; tick++) internal.update();
  expect(internal.wanted.has(key)).toBe(true);
  expect(render).toHaveBeenCalledOnce();
  expect(start).toHaveBeenCalledOnce();
  const pending = internal.rendering.get(row).get(key);
  finish();
  await pending;
  internal.update();
  expect(render).toHaveBeenCalledTimes(2);
});

it('protects the first real model frame, then overlaps automatic L1 with remaining base work without a camera change',()=>{
  const {runtime,internal}=fixture(),camera=new THREE.PerspectiveCamera(60,1,.1,100);camera.updateMatrixWorld(true);
  internal.ctx={world:{camera:{three:camera}}};internal.anchor=new THREE.Matrix4();internal.notifyCoordinateAnchor=vi.fn();
  internal.requestReady=vi.fn();internal.schedule=vi.fn();internal.render=vi.fn(async()=>{});internal.worker=createDevWorkerMock();
  const row={...occurrence(1),box:new THREE.Box3(new THREE.Vector3(-1,-1,-5),new THREE.Vector3(1,1,-4)),entry:{...occurrence(1).entry,rootOccurrence:'one'}};
  internal.rows.set('one',row);internal.viewIndex.set('one',row.box);runtime.diagnostics.baseRepresentationsSettled=false;internal.firstModelPresented=false;
  internal.update();expect(row.desired).toBe(0);expect(internal.render).not.toHaveBeenCalled();
  internal.onModelPresented();expect(internal.schedule).toHaveBeenCalledWith(false);
  internal.update();expect(row.desired).toBe(1);expect(internal.render).toHaveBeenCalledWith(row,1,2);
  expect(runtime.diagnostics.baseRepresentationsSettled).toBe(false);
  internal.firstModelPresented=false;internal.fineRequested.add('one');internal.update();expect(row.desired).toBe(2);
});

it.each([2,3,4])('materializes only exact source lengths in targeted recovery (returned bytes=%s)',async length=>{
  const {internal}=fixture();internal.session.projectId=7;internal.worker=createDevWorkerMock();
  const original={size:3,name:'a.dev',text:vi.fn().mockResolvedValue('SOLIDMODELS.NUM=0')} as unknown as File;
  const files=new Map([['DEV/a.dev',original]]);internal.sources.sourceFiles=files;
  const database=await import('../../../infrastructure/native/projectFiles.js');
  const read=vi.spyOn(database,'batchReadCachedFiles').mockResolvedValue(new Map([['DEV/a.dev',new Uint8Array(length).fill(32)]]));
  try{
    await internal.prepareMissingTemplateSources('DEV/a.dev');
    const installed=internal.worker.installSources.mock.calls[0][0] as Map<string,File>;
    expect(installed.has('DEV/a.dev')).toBe(length===3);
    expect(files.get('DEV/a.dev')===original).toBe(length!==3);
  }finally{read.mockRestore();}
});

it.each([false, true])('batches reachable lazy sources for a cache miss (cold=%s) and shares dependencies and path scans', async (cold) => {
  const {internal}=fixture();internal.session.projectId=7;
  if(cold)internal.state.currentFiles=new Map();
  const texts=new Map([['DEV/a.dev','SOLIDMODELS.NUM=1\nSOLIDMODEL0=a.phm'],
    ['DEV/b.dev','SOLIDMODELS.NUM=1\nSOLIDMODEL0=a.phm'],
    ['PHM/a.phm','SOLIDS.NUM=1\nSOLIDS0=a.mod'],['MOD/a.mod','<Device><Entities/></Device>']]);
  internal.sources.sourceFiles=new Map([...texts].map(([path,text])=>[path,{size:new TextEncoder().encode(text).length}]));
  internal.sources.sourceFiles.set('MOD/unrelated.mod',{size:10});
  const scans=vi.spyOn(internal.sources.sourceFiles,'keys');
  internal.worker=createDevWorkerMock();
  const database=await import('../../../infrastructure/native/projectFiles.js');
  const read=vi.spyOn(database,'batchReadCachedFiles').mockImplementation(async(_id,paths)=>
    new Map(paths.map(path=>[path,new TextEncoder().encode(texts.get(path)!)])));
  try {
    await internal.prepareMissingTemplateSources('DEV/a.dev');
    await internal.prepareMissingTemplateSources('DEV/a.dev');
    expect(read.mock.calls.map(args=>args[1])).toEqual([['DEV/a.dev'],['PHM/a.phm'],['MOD/a.mod']]);
    expect(internal.worker.installSources).toHaveBeenCalledTimes(3);
    expect(internal.worker.installSources.mock.calls.flatMap(([files]:[Map<string,File>])=>[...files.keys()])).toEqual(['DEV/a.dev','PHM/a.phm','MOD/a.mod']);
    await internal.prepareMissingTemplateSources('DEV/b.dev');
    expect(read.mock.calls.map(args=>args[1])).toEqual([['DEV/a.dev'],['PHM/a.phm'],['MOD/a.mod'],['DEV/b.dev']]);
    expect(scans).toHaveBeenCalledOnce();
    internal.memoryPressure='high';
    await internal.prepareMissingTemplateSources('DEV/c.dev');
    expect(read).toHaveBeenCalledTimes(4);
  } finally {read.mockRestore();}
});

it('correlates cold/warm GLB decoding, placement and cache writes without changing geometry identity', async () => {
  const {webcrypto}=await import('node:crypto'); vi.stubGlobal('crypto',webcrypto);
  const {serializeDevToGlbDetailed}=await import('../glbCacheService.js');
  const cache=await import('@desktop/devLodCache.js');
  const sources=new Map(Object.entries({
    'DEV/a.dev':'SOLIDMODELS.NUM=1\nSOLIDMODEL0=body.phm',
    'PHM/body.phm':'SOLIDMODELS.NUM=1\nSOLIDMODEL0=body.mod',
    'MOD/body.mod':'<Device><Entities><Entity ID="1" Visible="TRUE"><Cuboid L="1000" W="1000" H="1000"/></Entity></Entities></Device>',
  }).map(([path,text])=>[path,new File([text],path)]));
  const result=await serializeDevToGlbDetailed('DEV/a.dev',sources,{lod:0});
  let stored:any;
  const write=vi.spyOn(cache,'writeDevArtifactDetailed').mockImplementation(async(_store,_key,value)=>{stored=value;return {ok:true};});
  localStorage.setItem('GIM_PERF_TASK_TRACE','1');
  const boxes:number[][]=[];
  try {
    for (const mode of ['cold','warm']) {
      perfReset(); const {runtime,internal}=fixture();
      internal.ctx={world:{camera:{controls:{removeEventListener:vi.fn()}}}};
      internal.state.modRootGroup=new THREE.Group(); internal.state.currentIfcEntries=[];
      internal.state.deviceUnknownBounds=new Set();
      internal.anchor=new THREE.Matrix4(); internal.state.projectSourceToViewerMatrix=internal.anchor;
      internal.schedule=vi.fn(); internal.requestReady=vi.fn();
      internal.submit=async(_priority:number,run:()=>void)=>run();
      internal.templateStore.cacheReader.read=async()=>({status:mode==='cold'?'miss':'hit',value:mode==='cold'?undefined:stored,release:()=>{}});
      internal.catalogHint=async()=>({status:'miss'});
      internal.worker=createDevWorkerMock({compile:vi.fn(async()=>result),takeWorkerQueueStats:vi.fn(()=>({waitMs:0,dispatches:1}))});
      let releaseWriter: (()=>void)|undefined=mode==='cold'?await internal.artifactWriter.writeBudget.acquire(internal.artifactWriter.writeBudget.limit):undefined;
      const row={...occurrence(1),entry:{devPath:'DEV/a.dev',rootOccurrence:'root',instanceKey:'root-instance',
        placementMatrix:new THREE.Matrix4().toArray(),templateStatus:'unrequested'},group:undefined,key:undefined};
      const key=internal.key('DEV/a.dev',0); internal.wanted.add(key); internal.rows.set('root',row);
      try {
        await internal.placement.renderOnce(row,0,0);
        if(mode==='cold') {
          expect(internal.state.loadedXmlModGroups.has('root-instance')).toBe(true);
          expect(internal.templateStore.inputBudget.bytes).toBe(result.bytes!.byteLength);
          expect(write).not.toHaveBeenCalled();
          expect(runtime.diagnostics.cacheWritesReady).toBe(false);
          releaseWriter?.();releaseWriter=undefined;
        }
        await Promise.all([...internal.artifactWriter.pendingWrites.values()]);
        const phases=perfSnapshot().spans.filter(span=>span.label.startsWith('DEV task'));
        const taskId=phases.find(span=>span.label==='DEV task · cacheRead')?.meta?.taskId;
        expect(typeof taskId).toBe('string');
        for (const name of ['deserialize','templateBuild','templateWall','sceneCommitQueue','placementCommit']) {
          expect(phases.find(span=>span.label===`DEV task · ${name}`)?.meta?.taskId).toBe(taskId);
        }
        if (mode==='cold') {
          expect(internal.worker.compile.mock.calls[0][4]).toBe(taskId);
          expect(phases.find(span=>span.label==='DEV task · cacheWrite')?.meta?.taskId).toBe(taskId);
        } else {
          expect(internal.worker.compile).not.toHaveBeenCalled();
          expect(phases.find(span=>span.label==='DEV task · deserialize')?.meta?.cacheSource).toBe('disk');
        }
        const group=internal.state.loadedXmlModGroups.get('root-instance');
        expect(group.userData.rootOccurrence).toBe('root');
        const box=new THREE.Box3().setFromObject(group); boxes.push([...box.min.toArray(),...box.max.toArray()]);
      } finally {releaseWriter?.();runtime.release();}
    }
    expect(boxes[1]).toEqual(boxes[0]);
  } finally {write.mockRestore();vi.unstubAllGlobals();localStorage.removeItem('GIM_PERF_TASK_TRACE');perfReset();}
});

function cacheWriterFixture() {
  const value=fixture();
  value.internal.ctx={world:{camera:{controls:{removeEventListener:vi.fn()}}}};
  value.internal.state.deviceUnknownBounds=new Set();value.internal.requestReady=vi.fn();
  return value;
}
it('transfers pending serialized buffers between input and write budgets and records a failed native write', async () => {
  const {runtime,internal}=cacheWriterFixture();internal.templateStore.inputBudget=new ByteWorkBudget(1024);internal.artifactWriter.writeBudget=new ByteWorkBudget(1100);
  const cache=await import('@desktop/devLodCache.js');const finish:Array<(value:{ok:boolean;error?:string})=>void>=[];
  const write=vi.spyOn(cache,'writeDevArtifactDetailed').mockImplementation((_store,_key,value,_context,prepared)=>{
    expect(prepared!.data).toBe((value as any).result.bytes);
    return new Promise(resolve=>finish.push(resolve));
  });
  const releaseA=vi.fn(await internal.templateStore.inputBudget.acquire(500)),releaseB=vi.fn(await internal.templateStore.inputBudget.acquire(500));
  const artifact=()=>({result:{status:'complete',bytes:new Uint8Array(500)}});
  try {
    await internal.persistArtifact('templates','a',artifact(),0,'a.dev',undefined,releaseA);
    const b=internal.persistArtifact('templates','b',artifact(),0,'b.dev',undefined,releaseB);
    await vi.waitFor(()=>expect(write).toHaveBeenCalledOnce());
    expect(releaseA).toHaveBeenCalledOnce();expect(releaseB).not.toHaveBeenCalled();
    expect(internal.templateStore.inputBudget.bytes).toBe(500);expect(runtime.diagnostics.cacheWriteWaitingBytes).toBeGreaterThan(500);
    expect(internal.artifactWriter.writeBudget.bytes).toBeLessThanOrEqual(1100);
    finish[0]({ok:true});await b;await vi.waitFor(()=>expect(write).toHaveBeenCalledTimes(2));
    expect(releaseB).toHaveBeenCalledOnce();expect(internal.templateStore.inputBudget.bytes).toBe(0);
    finish[1]({ok:false,error:'disk failure'});await Promise.all([...internal.artifactWriter.pendingWrites.values()]);
    expect(internal.artifactWriter.writeBudget.bytes).toBe(0);expect(internal.artifactWriter.writeBudget.peakBytes).toBeLessThanOrEqual(1100);
    expect(runtime.diagnostics).toMatchObject({cacheWritesSettled:true,cacheWritesReady:false,artifactWriteFailures:1,cacheWritePendingCount:0});
  } finally {finish.forEach(resolve=>resolve({ok:true}));runtime.release();write.mockRestore();}
});

it('cancels an unadmitted write on release but retains the active buffer reservation until native completion', async () => {
  const {runtime,internal}=cacheWriterFixture();internal.templateStore.inputBudget=new ByteWorkBudget(1024);internal.artifactWriter.writeBudget=new ByteWorkBudget(700);
  const cache=await import('@desktop/devLodCache.js');let complete!:(value:{ok:boolean})=>void;
  const write=vi.spyOn(cache,'writeDevArtifactDetailed').mockImplementation(()=>new Promise(resolve=>{complete=resolve;}));
  const a=vi.fn(await internal.templateStore.inputBudget.acquire(500)),b=vi.fn(await internal.templateStore.inputBudget.acquire(500));
  const artifact={result:{status:'complete',bytes:new Uint8Array(500)}};
  try {
    await internal.persistArtifact('templates','a',artifact,0,'a.dev',undefined,a);
    const pending=internal.persistArtifact('templates','b',artifact,0,'b.dev',undefined,b);
    await vi.waitFor(()=>expect(write).toHaveBeenCalledOnce());runtime.release();await pending;
    await vi.waitFor(()=>expect(runtime.diagnostics.cacheWriteCancelled).toBe(1));
    expect(b).toHaveBeenCalledOnce();expect(a).toHaveBeenCalledOnce();expect(write).toHaveBeenCalledOnce();
    expect(internal.templateStore.inputBudget.bytes).toBe(0);expect(internal.artifactWriter.writeBudget.bytes).toBeGreaterThan(500);
    complete({ok:true});await Promise.all([...internal.artifactWriter.pendingWrites.values()]);
    expect(internal.artifactWriter.writeBudget.bytes).toBe(0);expect(runtime.diagnostics.cacheWritePendingCount).toBe(0);
  } finally {complete?.({ok:true});runtime.release();write.mockRestore();}
});

it('releases admitted write-slot waiters on project close without starting additional native writes', async () => {
  const {runtime,internal}=cacheWriterFixture();const cache=await import('@desktop/devLodCache.js');
  const completions:Array<(value:{ok:boolean})=>void>=[];
  const write=vi.spyOn(cache,'writeDevArtifactDetailed').mockImplementation(()=>new Promise(resolve=>completions.push(resolve)));
  try {
    await Promise.all(Array.from({length:10},(_,i)=>internal.persistArtifact('catalog',String(i),{bounds:[0,0,0,1,1,1]})));
    expect(write).toHaveBeenCalledTimes(8);expect(internal.artifactWriter.writeWaiters).toHaveLength(2);
    runtime.release();await vi.waitFor(()=>expect(runtime.diagnostics.cacheWriteCancelled).toBe(2));
    expect(internal.artifactWriter.writeWaiters).toHaveLength(0);expect(write).toHaveBeenCalledTimes(8);
    completions.forEach(resolve=>resolve({ok:true}));await Promise.all([...internal.artifactWriter.pendingWrites.values()]);
    expect(internal.artifactWriter.writeBudget.bytes).toBe(0);expect(internal.artifactWriter.pendingWrites.size).toBe(0);
  } finally {completions.forEach(resolve=>resolve({ok:true}));runtime.release();write.mockRestore();}
});
it('3326 processed includes 34 failures without reporting success or counting an existing coarse group twice', () => {
  perfReset();
  const { runtime, internal, status } = fixture();
  internal.rows = new Map(Array.from({ length: 3326 }, (_, i) => [String(i), occurrence(i, i >= 3292)]));
  internal.ready();
  expect(runtime.diagnostics.currentViewSettled).toBe(true);
  expect(runtime.diagnostics.baseRepresentationsSettled).toBe(true);
  expect(runtime.diagnostics.currentViewReady).toBe(false);
  expect(runtime.diagnostics.baseRepresentationsReady).toBe(false);
  expect(runtime.diagnostics.allStationReady).toBe(false);
  expect(perfProductMomentSnapshot().devCurrentViewSettled?.meta?.failed).toBe(34);
  expect(perfProductMomentSnapshot().devCurrentViewReady).toBeNull();
  expect(status.mock.lastCall![0]).toContain('几何实例已处理 3326/3326 · 已显示 3292');
  expect(status.mock.lastCall![0]).toContain('冷编译 L0 0/L1 0/L2 0 · 缓存命中 L0 0/L1 0/L2 0 · 失败 34');
  expect(status.mock.lastCall![0]).not.toContain('准备中');
  const row = internal.rows.get('3292'); row.group = new THREE.Group();
  internal.ready();
  expect(status.mock.lastCall![0]).toContain('几何实例已处理 3326/3326 · 已显示 3293');
});
it('late failures cannot poison a newer LOD request; explicit refinement retries a transient failure', async () => {
  const { runtime, internal } = fixture();
  const row = occurrence(1, true); row.desired = 2;
  internal.rows.set('root', row);
  internal.failed(row, Error('old LOD0 failure'), row.failedKey);
  expect(row.failedKey).toContain('lod0');
  internal.render = vi.fn(async () => {
    expect(row.failedKey).toBeUndefined();
    row.group = new THREE.Group(); row.entry.templateStatus = 'ready';
    row.key = deviceTemplateCacheKey('sha','dev/1.dev',2);
    internal.ready();
  });
  internal.anchor = new THREE.Matrix4();
  expect(await runtime.refine('root')).toEqual([row.group]);
  expect(runtime.diagnostics.currentViewReady).toBe(true);
  expect(runtime.diagnostics.failedOccurrences).toBe(0);
});

it('retains source evidence when isolating a failed DEV template', () => {
  const {internal}=fixture(),row=occurrence(8,true);
  internal.rows.set('root',row);
  const evidence='source-origin-span-v1: invalid source extent';
  internal.failed(row,new InvalidDevGeometryError(row.entry.devPath,'extent-exceeds-500m',evidence,'warm'),row.failedKey);
  expect(internal.state.geometryDiagnosticsByDevPath.get('dev/8.dev')).toMatchObject({
    status:'failed',reason:'source-invalid',source:'warm',detail:evidence,
  });
});
it('isolates a missing geometry reference with its source evidence',()=>{
  const {internal}=fixture(),row=occurrence(9,true);internal.rows.set('root',row);
  internal.failed(row,MissingDevDependencyError.forPath(row.entry.devPath,'MOD/absent.mod','MOD'),row.failedKey);
  expect(internal.state.geometryDiagnosticsByDevPath.get('dev/9.dev')).toMatchObject({
    status:'failed',reason:'missing-dependency',detail:expect.stringMatching(/^source-reference-missing-v1:/),
  });
});

it('ordinary selection stays at L0/L1 and only explicit refinement requests L2', async () => {
  const { runtime, internal } = fixture();
  const row = occurrence(3);
  row.group = undefined;
  row.key = undefined;
  internal.rows.set('root', row);
  internal.anchor = new THREE.Matrix4();
  const lods: number[] = [];
  internal.render = vi.fn(async (_row: any, lod: 0 | 1 | 2) => {
    lods.push(lod);
    row.group = new THREE.Group();
    row.key = deviceTemplateCacheKey('sha','dev/3.dev',lod);
    row.displayed = lod;
    row.entry.templateStatus = 'ready';
  });
  await runtime.select('root');
  expect(internal.fineRequested.has('root')).toBe(false);
  expect(internal.render).toHaveBeenCalledWith(row, 0, 0);

  internal.render.mockClear();
  await runtime.refine('root');
  expect(internal.fineRequested.has('root')).toBe(true);
  expect(internal.render).toHaveBeenCalledWith(row, 2, 0);
  expect(lods).toEqual([0, 2]);
  runtime.clearSelection();
  expect(internal.fineRequested.has('root')).toBe(false);
});

it('keeps browser readiness settled while an explicit L2 request is pending', () => {
  const { runtime, internal } = fixture();
  const row = occurrence(6);
  row.desired = 2;
  row.browseDesired = 0;
  internal.rows.set('root', row);
  internal.fineRequested.add('root');
  internal.ready();
  expect(runtime.diagnostics.currentViewSettled).toBe(true);
  expect(runtime.diagnostics.baseRepresentationsSettled).toBe(true);
});

it('does not turn a browseable L0/L1 group into a base failure when explicit L2 fails', async () => {
  const { runtime, internal } = fixture();
  const row = occurrence(9);
  row.displayed = 1;
  row.browseDesired = 1;
  row.desired = 1;
  row.key = deviceTemplateCacheKey('sha','dev/9.dev',1);
  internal.rows.set('root', row);
  internal.anchor = new THREE.Matrix4();
  internal.render = vi.fn(async () => { throw new Error('fine CSG failed'); });
  await expect(runtime.refine('root')).rejects.toThrow('fine CSG failed');
  internal.ready();
  expect(row.group).toBeDefined();
  expect(row.entry.templateStatus).toBe('ready');
  expect(runtime.diagnostics.failedOccurrences).toBe(0);
  expect(runtime.diagnostics.currentViewReady).toBe(true);
  expect(runtime.diagnostics.fineFailures).toHaveLength(1);
});

it('retries one failed DEV browser task without clearing other occurrences', async () => {
  const { runtime, internal } = fixture();
  const failed = occurrence(10, true), other = occurrence(11);
  internal.rows.set('failed', failed); internal.rows.set('other', other);
  internal.anchor = new THREE.Matrix4();
  internal.render = vi.fn(async (row: any, lod: 0 | 1 | 2) => {
    row.group = new THREE.Group(); row.key = deviceTemplateCacheKey('sha',row.entry.devPath,lod);
    row.displayed = lod; row.entry.templateStatus = 'ready';
  });
  await runtime.retry('failed');
  expect(failed.group).toBeDefined();
  expect(other.group).toBeDefined();
  expect(failed.entry.templateStatus).toBe('ready');
});

it('moving from one selected device to another releases the old fine request', async () => {
  const { runtime, internal } = fixture();
  const a = occurrence(4), b = occurrence(5);
  internal.rows.set('a', a); internal.rows.set('b', b);
  internal.anchor = new THREE.Matrix4();
  internal.render = vi.fn(async (row: any, lod: 0 | 1 | 2) => {
    row.group = new THREE.Group(); row.key = deviceTemplateCacheKey('sha',row.entry.devPath,lod);
    row.displayed = lod; row.entry.templateStatus = 'ready';
  });
  await runtime.refine('a');
  expect(internal.fineRequested.has('a')).toBe(true);
  await runtime.ensureBase('b');
  expect(internal.fineRequested.has('a')).toBe(false);
  expect(a.desired).toBeLessThanOrEqual(1);
  expect(internal.fineRequested.has('b')).toBe(false);
});

it('focuses scene visibility on the selected DEV and restores the full station', () => {
  const { runtime, internal } = fixture();
  const a = occurrence(7), b = occurrence(8);
  internal.rows.set('a', a); internal.rows.set('b', b); internal.selected = 'a';
  runtime.setOnlySelected(true);
  expect(a.group!.visible).toBe(true);
  expect(b.group!.visible).toBe(false);
  runtime.setOnlySelected(false);
  expect(a.group!.visible).toBe(true);
  expect(b.group!.visible).toBe(true);
});

it('commit queue yields between batches, prioritizes selection and cancels expired work', async () => {
  vi.useFakeTimers();
  try {
    const { internal } = fixture(); const calls: number[] = [];
    internal.cameraMovingUntil = performance.now() + 200;
    const background = internal.sceneCommits.submit(2, () => calls.push(2));
    const selected = internal.sceneCommits.submit(0, () => calls.push(0));
    await vi.advanceTimersByTimeAsync(16); await selected;
    expect(calls).toEqual([0]);
    internal.cameraMovingUntil = 0;
    await vi.advanceTimersByTimeAsync(16); await background;
    expect(calls).toEqual([0, 2]);
    internal.cameraMovingUntil = performance.now() + 200;
    const expired = internal.sceneCommits.submit(2, () => calls.push(9));
    const rejected = expect(expired).rejects.toMatchObject({ name: 'AbortError' });
    internal.state.deviceUnknownBounds = new Map(); internal.ctx.world = { camera: {} };
    internal.release(); await rejected;
    await vi.advanceTimersByTimeAsync(300); expect(calls).toEqual([0, 2]);
  } finally { vi.clearAllTimers();vi.useRealTimers(); }
});

it('current view readiness does not wait for the whole catalog', () => {
  const { runtime, internal } = fixture();
  internal.rows.set('root', occurrence(1));
  runtime.diagnostics.catalogReady = false;
  internal.ready();
  // 视图本身的 ready 仍不等目录；但状态栏不能在整个目录未就绪时宣称“已完成”。
  expect(runtime.diagnostics.currentViewReady).toBe(true);
  expect(runtime.diagnostics.currentViewSettled).toBe(false);
  expect(runtime.diagnostics.baseRepresentationsSettled).toBe(false);
  expect(internal.status.mock.lastCall![0]).toContain('设备范围索引准备中');
  runtime.diagnostics.catalogReady = true;
  internal.ready();
  expect(runtime.diagnostics.currentViewSettled).toBe(true);
  expect(internal.status.mock.lastCall![0]).toContain('当前视图已完成');
});it('records default DEV current-view and base-representation product moments', () => {
  perfReset(); const { internal } = fixture();internal.diagnostics.baseRepresentationsSettled=false;internal.rows.set('root', occurrence(1)); internal.ready();
  const moments = perfProductMomentSnapshot();
  expect(moments.devCurrentViewReady).not.toBeNull();
  expect(moments.devCurrentViewSettled).not.toBeNull();
  expect(moments.devBaseRepresentationsSettled).not.toBeNull();
  expect(moments.devGeometryReady?.meta?.path).toBe('device-lod');
  expect(moments.devAllStationReady).toBeNull();
});

it('persists durable L0, only hot L1 and no generated L2 template', () => {
  const { internal } = fixture();
  expect(internal.persistsTemplate(0, true, 3, 0)).toBe(true);
  expect(internal.persistsTemplate(0, false, 3, 0)).toBe(false);
  expect(internal.persistsTemplate(1, true, 2, 1)).toBe(false);
  expect(internal.persistsTemplate(1, true, 0, 1)).toBe(true);
  expect(internal.persistsTemplate(1, true, 2, 2)).toBe(true);
  expect(internal.persistsTemplate(2, true, 0, 8)).toBe(false);
  internal.session.sourceSha256 = null;
  expect(internal.persistsTemplate(0, true, 3, 0)).toBe(false);
});

it('camera motion invalidates readiness until the new view has been evaluated', () => {
  vi.useFakeTimers();
  try {
    const { internal, runtime } = fixture(); internal.rows.set('root', occurrence(1));
    internal.ready(); expect(runtime.diagnostics.currentViewReady).toBe(true);
    internal.cameraSchedule(); internal.ready();
    expect(runtime.diagnostics.currentViewReady).toBe(false);
    expect(runtime.diagnostics.currentViewSettled).toBe(false);
    clearTimeout(internal.cameraTimer);
  } finally { vi.clearAllTimers();vi.useRealTimers(); }
});

it('reports exact finished counts without pre-incrementing an unfinished station', () => {
  const { internal, status }=fixture(); const ready=occurrence(1), waiting=occurrence(2); waiting.group=undefined as any; waiting.key=undefined as any;
  internal.rows=new Map([['one',ready],['two',waiting]]);internal.ready();
  expect(status.mock.lastCall![0]).toContain('几何实例已处理 1/2');
});
it('renders a partial L0 without persisting a failed source read', async () => {
  const { serializeDevToGlbDetailed } = await import('../glbCacheService.js');
  const files = new Map(
    Object.entries({
      'a.dev': 'SOLIDMODELS.NUM=1\nSOLIDMODEL0=body.phm',
      'body.phm': 'SOLIDS.NUM=2\nSOLIDS0=good.mod\nSOLIDS1=unreadable.mod',
      'good.mod':
        '<Device><Entities><Entity ID="1"><Cuboid L="300" W="300" H="300"/></Entity></Entities></Device>',
      'unreadable.mod': '<Device>',
    }).map(([path, text]) => [path, new File([text], path)]),
  );
  const result = await serializeDevToGlbDetailed('a.dev', files, { lod: 0 });
  const { internal } = fixture();
  internal.templateStore.cacheReader.read = vi.fn(async () => ({
    status: 'miss',
    release: () => {},
  }));
  internal.catalogHint = vi.fn(async () => ({ status: 'miss' }));
  internal.prepareMissingTemplateSources = vi.fn(async () => {});
  internal.worker = createDevWorkerMock({ compile: vi.fn(async () => result) });
  const persist = vi.spyOn(internal, 'persistArtifact').mockResolvedValue(undefined);
  try {
    internal.wanted.add(internal.key('a.dev', 0));
    expect(await internal.template('a.dev', 0, 1)).toMatchObject({ status: 'partial' });
    expect(persist).not.toHaveBeenCalled();
  } finally {
    persist.mockRestore();
  }
});
it('persists a non-selected L1 after eviction, a second cache miss and recompilation',async()=>{
 const {webcrypto}=await import('node:crypto');vi.stubGlobal('crypto',webcrypto);
 const {serializeDevToGlbDetailed}=await import('../glbCacheService.js');
 const files=new Map(Object.entries({
  'DEV/hot.dev':'SOLIDMODELS.NUM=1\nSOLIDMODEL0=body.phm',
  'PHM/body.phm':'SOLIDMODELS.NUM=1\nSOLIDMODEL0=body.mod',
  'MOD/body.mod':'<Device><Entities><Entity ID="1"><Cuboid L="1000" W="1000" H="1000"/></Entity></Entities></Device>',
 }).map(([path,text])=>[path,new File([text],path)]));
 const result=await serializeDevToGlbDetailed('DEV/hot.dev',files,{lod:1});
 const {internal}=fixture(),key=internal.key('DEV/hot.dev',1);
 internal.templateStore.cacheReader.read=vi.fn(async()=>({status:'miss',release:()=>{}}));
 internal.catalogHint=vi.fn(async()=>({status:'miss'}));
 internal.prepareMissingTemplateSources=vi.fn(async()=>{});
 internal.worker=createDevWorkerMock({compile:vi.fn(async()=>result),takeWorkerQueueStats:vi.fn(()=>({waitMs:0,dispatches:1}))});
 const persist=vi.spyOn(internal,'persistArtifact').mockResolvedValue(undefined);
 try{
  internal.wanted.add(key);
  const first=await internal.template('DEV/hot.dev',1,2);
  expect(first).not.toBeNull();expect(internal.templateStore.templateDemand.get(key)).toBe(1);
  expect(persist).not.toHaveBeenCalled();
  internal.templateStore.templates.delete(key); // simulate the L1 memory eviction
  const second=await internal.template('DEV/hot.dev',1,2);
  expect(second).not.toBeNull();
  expect(internal.templateStore.cacheReader.read).toHaveBeenCalledTimes(2);
  expect(internal.worker.compile).toHaveBeenCalledTimes(2);
  expect(internal.templateStore.templateDemand.get(key)).toBe(2);
  await vi.waitFor(()=>expect(persist).toHaveBeenCalledOnce());
  expect(persist.mock.calls[0][0]).toBe('templates');expect(persist.mock.calls[0][1]).toBe(key);
 }finally{persist.mockRestore();vi.unstubAllGlobals();}
});

it('rejects queued commits when the session expires before the timer fires',async()=>{
 vi.useFakeTimers();const {internal}=fixture();let current=true;
 internal.state.isCurrentSession=()=>current;
 const pending=expect(internal.sceneCommits.submit(0,()=>{throw Error('must not run');})).rejects.toMatchObject({name:'AbortError'});
 current=false;await vi.advanceTimersByTimeAsync(16);await pending;
 expect(internal.sceneCommits.size).toBe(0);vi.clearAllTimers();vi.useRealTimers();
});

it('late view callbacks are harmless after renderer disposal and release cancels all timers', async () => {
  vi.useFakeTimers();
  const { runtime, internal } = fixture();
  internal.schedule(); internal.cameraSchedule();
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  await vi.advanceTimersByTimeAsync(200);
  runtime.release(); runtime.release();
  internal.cameraSchedule();
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(1000);
});

it('admits a partially labelled L2 collision source only when empty siblings explain the whole gap', async () => {
  const { runtime, internal } = fixture();
  internal.worker = createDevWorkerMock();
  const matrix = new THREE.Matrix4().toArray(),
    signal = new AbortController().signal;
  internal.rows.set('root', {
    entry: {
      devPath: 'a.dev',
      rootOccurrence: 'root',
      sourceBounds: [0, 0, 0, 1, 1, 1],
      boundsQuality: 'conservative',
      placementMatrix: matrix,
    },
  });
  runtime.diagnostics.directoryCompleted = 1;
  const geometry = new THREE.BoxGeometry(1, 1, 1),
    material = new THREE.MeshBasicMaterial();
  const scene = new THREE.Group();
  scene.add(new THREE.Mesh(geometry, material));
  const diagnostics = {
    status: 'partial',
    discoveredModCount: 9,
    discoveredStlCount: 0,
    renderableModCount: 7,
    renderableStlCount: 0,
    emptySourceCount: 2,
    partialSourceCount: 0,
    unsupportedSourceCount: 0,
    previewShapes: ['PorcelainBushing:preview-only'],
  };
  const template = vi.spyOn(internal, 'template');
  const row = (overrides = {}) => ({
    status: 'partial',
    template: { scene },
    diagnostics: { ...diagnostics, ...overrides },
  });
  try {
    const directory = await runtime.patrolDirectory(signal),
      source = directory.sources[0];
    template.mockResolvedValue(row());
    const parts = await source.load(signal);
    expect(template).toHaveBeenCalledWith('a.dev', 2, 0);
    expect(parts).toHaveLength(1);
    expect(parts[0].indices.length).toBe(36);
    expect(parts[0].previewShapes).toEqual(diagnostics.previewShapes);
    for (const gap of [
      { emptySourceCount: 1 },
      { partialSourceCount: 1 },
      { unsupportedSourceCount: 1 },
      { failedVisibleRootCount: 1 },
      { reason: 'missing-dependency' },
      { sourceDiagnostics: [{ kind: 'invalid-source-matrix' }] },
      { omittedSmallParts: 1 },
      { simplifiedBooleans: 1 },
    ]) {
      template.mockResolvedValue(row(gap));
      await expect(source.load(signal)).rejects.toThrow();
    }
    const failedRoot = (reason: string) => ({
      partialSourceCount: 1,
      failedVisibleRootCount: 1,
      unsupportedPrimitiveTypeCounts: { VendorCurve: 1 },
      failedVisibleRoots: [{ modPath: 'a.mod', rootId: 2, dependencies: [{ id: 1, reason }] }],
    });
    template.mockResolvedValue(row(failedRoot('unsupported-or-invalid:Unsupported')));
    await expect(source.load(signal)).rejects.toBeInstanceOf(UnsupportedPatrolSourceError);
    template.mockResolvedValue(row(failedRoot('invalid-geometry')));
    await expect(source.load(signal)).rejects.not.toBeInstanceOf(UnsupportedPatrolSourceError);
    template.mockRejectedValue(Error('worker disconnected'));
    await expect(source.load(signal)).rejects.toThrow('worker disconnected');
  } finally {
    geometry.dispose();
    material.dispose();
  }
});

it('releases a stale L1 cache miss before source reads and compilation', async () => {
  const {internal} = fixture();
  const dev = 'DEV/stale.dev', key = internal.key(dev, 1);
  const release = vi.fn();
  internal.wanted.add(key);
  internal.worker = createDevWorkerMock({compile:vi.fn()});
  internal.catalogHint = vi.fn(async () => ({status:'miss'}));
  internal.templateStore.cacheReader.read = vi.fn(async () => {
    internal.wanted.delete(key);
    return {status:'miss',release};
  });
  internal.prepareMissingTemplateSources = vi.fn();
  await expect(internal.template(dev,1,2)).rejects.toMatchObject({name:'AbortError'});
  expect(internal.prepareMissingTemplateSources).not.toHaveBeenCalled();
  expect(internal.worker.compile).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
  expect(internal.templateStore.pending.size).toBe(0);
  expect(internal.templateStore.nullResults.size).toBe(0);
});

it('does not decode a stale L1 hit and allows renewed demand for the same key', async () => {
  const {internal} = fixture();
  const dev = 'DEV/cached.dev', key = internal.key(dev, 1);
  const release = vi.fn();
  internal.wanted.add(key);
  internal.worker = createDevWorkerMock({compile:vi.fn()});
  const service = await import('../glbCacheService.js');
  const parse = vi.spyOn(service,'parseDevGlbAsset');
  const value = {result:{status:'complete',bytes:new Uint8Array(12),diagnostics:{status:'complete'}}};
  internal.templateStore.cacheReader.read = vi.fn(async () => {
    internal.wanted.delete(key);
    return {status:'hit',value,release};
  });
  try {
    await expect(internal.template(dev,1,2)).rejects.toMatchObject({name:'AbortError'});
    expect(parse).not.toHaveBeenCalled();
    expect(internal.diagnostics.cacheInvalidCount).toBe(0);
    expect(release).toHaveBeenCalledOnce();
    internal.wanted.add(key);
    internal.templateStore.cacheReader.read.mockResolvedValueOnce({
      status:'hit',value:{result:{status:'empty',diagnostics:{status:'empty'}}}, release,
    });
    expect(await internal.template(dev,1,2)).toBeNull();
    expect(internal.templateStore.cacheReader.read).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledTimes(2);
  } finally {
    parse.mockRestore();
  }
});

it('preserves a source failure reported by a cache hit after the camera moves', async () => {
  const {internal} = fixture();
  const dev = 'DEV/invalid.dev', key = internal.key(dev, 1);
  const release = vi.fn();
  internal.wanted.add(key);
  internal.worker = createDevWorkerMock({compile:vi.fn()});
  internal.templateStore.cacheReader.read = vi.fn(async () => {
    internal.wanted.delete(key);
    return {status:'hit', value:{sourceInvalid:{message:'bad source', evidence:'bad matrix'}}, release};
  });
  await expect(internal.template(dev,1,2)).rejects.toBeInstanceOf(InvalidDevGeometryError);
  expect(release).toHaveBeenCalledOnce();
  expect(internal.templateStore.sourceFailures.has(dev)).toBe(true);
  expect(internal.worker.compile).not.toHaveBeenCalled();
});
