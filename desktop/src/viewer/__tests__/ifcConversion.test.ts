import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { AppState } from '../../app/state.js';
import { loadIfcEntry } from '../ifcEntryLoader.js';
import { registerModelEvents } from '../ifcLoader.js';
import { cancelIfcConversions, loadRawIfc } from '../ifcConversion.js';
import { IfcConversionWorkerSlot } from '../ifcConversionWorkerSlot.js';
import {geometryWorkSnapshot} from '../../runtime/geometryWorkGate.js';
import type { IfcConversionInput, IfcConversionOutput } from '../ifcConversionWorker.js';
import {perfProductMomentSnapshot,perfReset} from '../../utils/perfTimings.js';

class ConversionWorker {
  static instances: ConversionWorker[]=[];
  onmessage: ((event: MessageEvent<IfcConversionOutput>)=>void) | null=null;
  onerror: ((event: {message:string})=>void) | null=null;
  onmessageerror: (()=>void) | null=null;
  terminate=vi.fn(); input?: IfcConversionInput;
  constructor(public url:URL,public options:unknown) { ConversionWorker.instances.push(this); }
  postMessage(input:IfcConversionInput,transfer:Transferable[]) {
    this.input=structuredClone(input,{transfer});
  }
  reply(data:IfcConversionOutput) { this.onmessage?.({data} as MessageEvent<IfcConversionOutput>); }
}
function event<T>() {
  const listeners: ((value:T)=>void)[]=[];
  return {add:(handler:(value:T)=>void)=>listeners.push(handler),emit:(value:T)=>listeners.forEach(handler=>handler(value))};
}
function context(state:AppState) {
  const onItemSet=event<{value:any}>(),onBeforeDelete=event<{value:any}>(),onItemDeleted=event<string>();
  const models=Object.assign(new Map<string,any>(),{onItemSet,onBeforeDelete,onItemDeleted});
  const scene=new THREE.Scene();
  const ctx:any={world:{scene:{three:scene},camera:{three:{}}},ifcLoader:{
    settings:{wasm:{path:'http://tauri.localhost/wasm/',absolute:true},webIfc:{COORDINATE_TO_ORIGIN:false}},load:vi.fn()},
    fragments:{list:models,core:{settings:{autoCoordinate:false},update:vi.fn(),
      models:{materials:{list:{onItemSet:event()}}},
      load:vi.fn(async (bytes:ArrayBuffer,{modelId}:{modelId:string})=>{
        const model={modelId,object:new THREE.Group(),useCamera:vi.fn(),getBuffer:async()=>bytes};
        models.set(modelId,model);onItemSet.emit({value:model});return model;
      }),disposeModel:vi.fn((id:string)=>{const model=models.get(id);if(model){onBeforeDelete.emit({value:model});models.delete(id);onItemDeleted.emit(id);}})}}};
  registerModelEvents(ctx,state,{onModelAdded:vi.fn(),onModelRemoved:vi.fn()});
  return {ctx,models,scene};
}
const entry={name:'model.ifc',path:'CBM/model.ifc',modelId:'ifc-test'};
beforeEach(()=>{
  ConversionWorker.instances=[];vi.stubGlobal('Worker',ConversionWorker);
  vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>{callback(0);return 0;});
  localStorage.setItem('gim-debug-fragments-cache','false');
});
afterEach(()=>{cancelIfcConversions();vi.unstubAllGlobals();localStorage.clear();});

it('reuses only a successful queue worker and keeps task paths and consumers separate', async () => {
  const state = new AppState(), session = state.activateProject(1, 'sha'), { ctx } = context(state);
  const slot = new IfcConversionWorkerSlot();
  const first = vi.fn(), second = vi.fn();
  const load = (path: string, progress: (amount: number) => void) =>
    loadRawIfc(ctx, state, session, new Uint8Array([1]), path, path, progress, undefined, {
      openingPolicy: 'bim-lod',
      conversionSlot: slot,
    });
  const one = load('first.ifc', first);
  await vi.waitFor(() => expect(ConversionWorker.instances[0]?.input?.path).toBe('first.ifc'));
  const worker = ConversionWorker.instances[0], late = worker.onmessage!;
  worker.reply({ type: 'complete', bytes: new Uint8Array([2]), conversionMs: 1 });
  await one;
  expect(worker.terminate).not.toHaveBeenCalled();
  const two = load('second.ifc', second);
  await vi.waitFor(() => expect(worker.input?.path).toBe('second.ifc'));
  expect(ConversionWorker.instances).toHaveLength(1);
  late({ data: { type: 'progress', progress: 0.2 } } as MessageEvent<IfcConversionOutput>);
  worker.reply({ type: 'progress', progress: 0.6 });
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledOnce();
  expect(second).toHaveBeenCalledWith(0.6);
  worker.reply({ type: 'error', message: 'bad model' });
  await expect(two).rejects.toThrow('bad model');
  expect(worker.terminate).toHaveBeenCalledOnce();
  const three = load('third.ifc', second);
  await vi.waitFor(() => expect(ConversionWorker.instances[1]?.input?.path).toBe('third.ifc'));
  const replacement = ConversionWorker.instances[1];
  replacement.reply({ type: 'complete', bytes: new Uint8Array([3]), conversionMs: 1 });
  await three;
  slot.dispose();
  slot.dispose();
  expect(replacement.terminate).toHaveBeenCalledOnce();
  expect(ctx.fragments.core.load).toHaveBeenCalledTimes(2);
  expect(geometryWorkSnapshot().ifcActive).toBe(0);
});

it('boots the one IFC worker before its deferred source is ready', async () => {
  const state = new AppState(), session = state.activateProject(1, 'sha'), {ctx} = context(state);
  const runtimeId = state.ifc.getRuntimeModelId(entry.modelId, session);
  state.ifc.registerIfcRuntimeModel(entry.modelId, runtimeId, session);
  let supply!: (bytes: Uint8Array) => void;
  const read = vi.fn(() => new Promise<Uint8Array>(resolve => { supply = resolve; }));
  const loading = loadRawIfc(ctx, state, session, read, runtimeId, entry.path, undefined, undefined, {transferInput:true});
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  const worker = ConversionWorker.instances[0];
  expect(worker.input).toBeUndefined();
  expect(geometryWorkSnapshot().ifcActive).toBe(0);
  const bytes = new Uint8Array([1, 2, 3]);
  supply(bytes);
  await vi.waitFor(() => expect(Array.from(worker.input?.bytes ?? [])).toEqual([1, 2, 3]));
  expect(geometryWorkSnapshot().ifcActive).toBe(1);
  expect(bytes.byteLength).toBe(0);
  worker.reply({type:'complete',bytes:new Uint8Array([9]),conversionMs:1});
  await loading;
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(ctx.fragments.core.load).toHaveBeenCalledOnce();
  expect(geometryWorkSnapshot().ifcActive).toBe(0);
});

it('records actual IFC worker start only after input, with its slot wait and source path kind',async()=>{
  vi.stubGlobal('__GIM_MEASUREMENT_CONFIG__',{mode:'benchmark'});
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL=()=> 'blob:http://localhost/ifc-conversion-test';
    static revokeObjectURL=()=>{};
  });
  perfReset();
  try {
    const state=new AppState(),session=state.activateProject(1,'sha'),{ctx}=context(state);
    const runtimeId=state.ifc.getRuntimeModelId(entry.modelId,session);
    state.ifc.registerIfcRuntimeModel(entry.modelId,runtimeId,session);
    let supply!: (bytes:Uint8Array)=>void;
    const read=vi.fn(()=>new Promise<Uint8Array>(resolve=>{supply=resolve;}));
    const loading=loadRawIfc(ctx,state,session,read,runtimeId,entry.path,undefined,undefined,
      {conversionPath:'cache-restore-failed'});
    await vi.waitFor(()=>expect(read).toHaveBeenCalledOnce());
    expect(perfProductMomentSnapshot().ifcFirstConversionStart).toBeNull();
    supply(new Uint8Array([1,2,3]));
    const worker=ConversionWorker.instances[0];
    await vi.waitFor(()=>expect(worker.input?.reportConversionStart).toBe(true));
    expect(perfProductMomentSnapshot().ifcFirstConversionStart).toBeNull();
    worker.reply({type:'progress',progress:0.25,
      conversionStart:{atMs:performance.now(),timeOriginMs:performance.timeOrigin}});
    const milestone=perfProductMomentSnapshot().ifcFirstConversionStart;
    expect(milestone?.atMs).toBeGreaterThan(0);
    expect(milestone?.meta).toMatchObject({slotWaitMs:expect.any(Number),source:'cache-restore-failed'});
    worker.reply({type:'complete',bytes:new Uint8Array([9]),conversionMs:1});
    await loading;
  } finally {
    Reflect.deleteProperty(globalThis,'__GIM_MEASUREMENT_CONFIG__');
    perfReset();
  }
});

it('cancels the session worker during a pending source read and admits the replacement', async () => {
  const state = new AppState(), session = state.activateProject(1, 'sha'), {ctx} = context(state);
  let supply!: (bytes: Uint8Array) => void;
  const read = vi.fn(() => new Promise<Uint8Array>(resolve => { supply = resolve; }));
  const loading = loadRawIfc(ctx, state, session, read, 'old', entry.path, undefined, undefined,
    { transferInput: true, signal: state.sessionScope(session).signal });
  const settled = expect(loading).rejects.toThrow('obsolete project');
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  const worker = ConversionWorker.instances[0];
  const next = state.activateProject(2, 'new-sha');
  await settled;
  const nextId = state.ifc.getRuntimeModelId(entry.modelId, next);
  state.ifc.registerIfcRuntimeModel(entry.modelId, nextId, next);
  const replacement = loadRawIfc(ctx, state, next, new Uint8Array([7]), nextId, entry.path);
  await vi.waitFor(() => expect(ConversionWorker.instances[1]?.input?.bytes[0]).toBe(7));
  ConversionWorker.instances[1].reply({ type: 'complete', bytes: new Uint8Array([9]), conversionMs: 1 });
  await replacement;
  const bytes = new Uint8Array([1]);
  supply(bytes);
  await Promise.resolve();
  expect(worker.input).toBeUndefined();
  expect(bytes.byteLength).toBe(1);
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(ctx.fragments.core.load).toHaveBeenCalledTimes(1);
  expect(ctx.fragments.core.load).toHaveBeenCalledWith(expect.any(ArrayBuffer), { modelId: nextId });
  expect(geometryWorkSnapshot().ifcActive).toBe(0);
});

it('raw entry transfers a dedicated input copy, preserves identity/settings and commits through real model events',async()=>{
  const state=new AppState(),session=state.activateProject(1,'sha'),{ctx,scene}=context(state);
  const input=new Uint8Array([1,2,3]),progress=vi.fn();
  const loading=loadIfcEntry(ctx,state,entry,async()=>input,progress,{session,openingPolicy:'full'});
  await vi.waitFor(()=>expect(ConversionWorker.instances).toHaveLength(1));
  const worker=ConversionWorker.instances[0];
  expect(worker.options).toEqual({type:'module'});
  expect(Array.from(worker.input!.bytes)).toEqual(Array.from(input));expect(input.byteLength).toBe(3);
  expect(worker.input!.webIfcSettings).toEqual(ctx.ifcLoader.settings.webIfc);
  worker.reply({type:'progress',progress:0.4});expect(progress).toHaveBeenCalledWith(0.4);
  state.selection.beginSelection({kind:'cbm',key:'B'}); // Selection cannot cancel reusable project resources.
  worker.reply({type:'complete',bytes:new Uint8Array([9,8]),conversionMs:123});await loading;
  expect(ctx.ifcLoader.load).not.toHaveBeenCalled();
  expect(ctx.fragments.core.load).toHaveBeenCalledWith(new Uint8Array([9,8]).buffer,{modelId:state.ifc.getRuntimeModelId(entry.modelId,session)});
  expect(ctx.fragments.core.settings.autoCoordinate).toBe(true);
  expect(state.ifc.loadedModels.has(entry.modelId)).toBe(true);expect(scene.children).toHaveLength(1);
  expect(worker.terminate).toHaveBeenCalledTimes(1);expect(input).toEqual(new Uint8Array([1,2,3]));
});

it('owned raw input transfers the sole owned input buffer without a second full-size copy',async()=>{
  const state=new AppState(),session=state.activateProject(1,'sha'),{ctx}=context(state);
  const input=new Uint8Array([4,5,6,7]);
  const loading=loadIfcEntry(ctx,state,entry,async()=>input,undefined,{session,transferInput:true,openingPolicy:'omit-rel-voids'});
  await vi.waitFor(()=>expect(ConversionWorker.instances).toHaveLength(1));
  const worker=ConversionWorker.instances[0];
  expect(Array.from(worker.input!.bytes)).toEqual([4,5,6,7]);
  expect(input.byteLength).toBe(0);
  expect(worker.input!.openingPolicy).toBe('omit-rel-voids');
  worker.reply({type:'complete',bytes:new Uint8Array([8]),conversionMs:1});
  await loading;
  expect(state.ifc.loadedModels.has(entry.modelId)).toBe(true);
  expect(ctx.fragments.list.get(state.ifc.getRuntimeModelId(entry.modelId,session)).object.userData.ifcOpeningPolicy).toBe('omit-rel-voids');
});

it('project cleanup terminates pending WASM and old messages cannot register into the new project',async()=>{
  const state=new AppState(),session=state.activateProject(1,'A'),{ctx,scene}=context(state);
  const loading=loadIfcEntry(ctx,state,entry,async()=>new Uint8Array([1]),undefined,{session,openingPolicy:'full'});
  const settled=expect(loading).rejects.toThrow('obsolete project');
  await vi.waitFor(()=>expect(ConversionWorker.instances).toHaveLength(1));
  const worker=ConversionWorker.instances[0],late=worker.onmessage!;
  state.activateProject(2,'B');cancelIfcConversions();await settled;
  late({data:{type:'complete',bytes:new Uint8Array([9]),conversionMs:1}} as MessageEvent<IfcConversionOutput>);
  expect(ctx.fragments.core.load).not.toHaveBeenCalled();expect(scene.children).toHaveLength(0);
  expect(state.ifc.loadedModels.size).toBe(0);
});

it('a conversion failure remains a failed file; the next IFC can load without a blocking fallback',async()=>{
  const state=new AppState(),session=state.activateProject(1,'sha'),{ctx}=context(state);
  const failed=loadIfcEntry(ctx,state,entry,async()=>new Uint8Array([1]),undefined,{session,openingPolicy:'full'});
  const rejected=expect(failed).rejects.toThrow('unsupported source');
  await vi.waitFor(()=>expect(ConversionWorker.instances).toHaveLength(1));
  ConversionWorker.instances[0].reply({type:'error',message:'unsupported source'});await rejected;
  const next={...entry,modelId:'ifc-next',path:'CBM/next.ifc'};
  const loaded=loadIfcEntry(ctx,state,next,async()=>new Uint8Array([2]),undefined,{session,openingPolicy:'full'});
  await vi.waitFor(()=>expect(ConversionWorker.instances).toHaveLength(2));
  ConversionWorker.instances[1].reply({type:'complete',bytes:new Uint8Array([8]),conversionMs:1});await loaded;
  expect(state.ifc.loadedModels.has(entry.modelId)).toBe(false);expect(state.ifc.loadedModels.has(next.modelId)).toBe(true);
  expect(ctx.ifcLoader.load).not.toHaveBeenCalled();
});

it('worker startup failure reports failure instead of retrying synchronous conversion',async()=>{
  vi.stubGlobal('Worker',class {constructor(){throw new Error('worker unavailable');}});
  const state=new AppState(),session=state.activateProject(1,'sha'),{ctx}=context(state);
  await expect(loadIfcEntry(ctx,state,entry,async()=>new Uint8Array([1]),undefined,{session,openingPolicy:'full'})).rejects.toThrow('worker unavailable');
  expect(ctx.ifcLoader.load).not.toHaveBeenCalled();expect(state.ifc.loadedModels.size).toBe(0);
});

it.each(['progress','regional-batch','regional-complete','complete'] as const)(
  '%s consumer failure terminates once and releases the next IFC without waiting for the watchdog',async(type)=>{
    const state=new AppState(),session=state.activateProject(1,'sha');
    const load=vi.fn(async(_bytes:ArrayBuffer,_options:{modelId:string})=>({object:new THREE.Group()}));
    const ctx={ifcLoader:{settings:{wasm:{path:'/',absolute:true},webIfc:{}}},
      fragments:{core:{settings:{},load}}} as any;
    const fail=vi.fn(()=>{throw Error('consumer failed');});
    const first=loadRawIfc(ctx,state,session,new Uint8Array([1]),'failed','CBM/failed.ifc',
      type==='progress'?fail:undefined,undefined,{
        onRegionalBatch:type==='regional-batch'?fail:undefined,
        onRegionalComplete:type==='regional-complete'?fail:undefined,
        onFarArtifact:type==='complete'?fail:undefined,
      });
    const rejected=expect(first).rejects.toThrow('consumer failed');
    await vi.waitFor(()=>expect(ConversionWorker.instances).toHaveLength(1));
    const worker=ConversionWorker.instances[0],late=worker.onmessage!;
    const next=loadRawIfc(ctx,state,session,new Uint8Array([2]),'next','CBM/next.ifc');
    const messages:Record<typeof type,IfcConversionOutput>={
      progress:{type:'progress',progress:0.4},
      'regional-batch':{type:'regional-batch',sequence:0,objects:[],chunks:[],bytes:0,final:false},
      'regional-complete':{type:'regional-complete',sequence:0,objectCount:0},
      complete:{type:'complete',bytes:new Uint8Array([9]),conversionMs:1,regionalIndex:{} as any},
    };
    expect(()=>worker.reply(messages[type])).not.toThrow();await rejected;
    expect(worker.terminate).toHaveBeenCalledTimes(1);expect(worker.onmessage).toBeNull();
    late({data:messages[type]} as MessageEvent<IfcConversionOutput>);
    expect(fail).toHaveBeenCalledTimes(1);expect(load).not.toHaveBeenCalled();
    await vi.waitFor(()=>expect(ConversionWorker.instances).toHaveLength(2));
    const nextWorker=ConversionWorker.instances[1];
    nextWorker.reply({type:'complete',bytes:new Uint8Array([8]),conversionMs:1});await next;
    expect(nextWorker.terminate).toHaveBeenCalledTimes(1);expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0][1]).toEqual({modelId:'next'});
    expect(geometryWorkSnapshot().ifcActive).toBe(0);
    cancelIfcConversions();expect(worker.terminate).toHaveBeenCalledTimes(1);
  });
