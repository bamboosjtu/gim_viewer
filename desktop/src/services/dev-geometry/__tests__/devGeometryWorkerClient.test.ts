import { afterEach, expect, it, vi } from 'vitest';
import { DevGeometryPreprocessor } from '../devGeometryWorkerClient.js';
import { beginIfcGeometryWork, beginDevGeometryWork, ifcGeometryBusy, geometryWorkSnapshot, resetIfcWorkCompletion } from '../../../runtime/geometryWorkGate.js';
import {perfReset,perfTaskPhaseSnapshot} from '../../../utils/perfTimings.js';
import * as workerMeasurement from '../../../measurement/hostWorker.js';

class ControlledWorker {
  static instances: ControlledWorker[] = [];
  onmessage: ((event: { data: any }) => void) | null = null;
  onerror: ((event: any) => void) | null = null;
  sent: any[] = [];
  terminate = vi.fn();
  constructor() { ControlledWorker.instances.push(this); }
  postMessage(data: any) { this.sent.push(data); }
  complete(error?: string, byteLength = 1, stages: Record<string, unknown> = {}) {
    const task = [...this.sent].reverse().find(data => data.kind === 'compile' || data.kind === 'bounds');
    if (!task) return;
    const result = task.kind === 'bounds'
      ? { devPath: task.path, boundsQuality: 'empty', sourceBounds: null, primitiveCounts: {}, unsupportedTypes: [] }
      : { status: 'complete', bytes: new Uint8Array(byteLength), diagnostics: splitDiagnostics(0) };
    this.onmessage?.({ data: { ...task, kind: 'result', ...(error === undefined ? {result} : {error}), wallMs: 1, stages } });
  }
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  ControlledWorker.instances = [];
  resetIfcWorkCompletion();
  expect(geometryWorkSnapshot()).toMatchObject({ifcActive:0,devActive:0});
});
class SplitWorker {
  static instances:SplitWorker[]=[];
  onmessage:((event:{data:any})=>void)|null=null;
  onerror:((event:any)=>void)|null=null;
  sent:any[]=[];
  terminate=vi.fn();
  constructor(){SplitWorker.instances.push(this);}
  postMessage(data:any){this.sent.push(data);}
  complete(task:any,result:any){this.onmessage?.({data:{kind:'result',id:task.id,key:task.key,path:task.path,
    session:task.session,result,wallMs:1,stages:{}}});}
}
const MiB = 1024 * 1024;
const parentPlan = (name: string) => ({canonicalDevPath:`DEV/${name}.dev`,modCount:4,stlCount:0,
  estimatedBytes:4,estimatedInstanceWork:4,parts:Array.from({length:4},(_,i)=>({key:`solid:${i}`,
    referencePaths:[`solid:0/phm:${i}`],modCount:1,stlCount:0,estimatedBytes:1,estimatedInstanceWork:1,mods:[],stls:[]}))});
function activeSplitTask(internal:any,key:string):[SplitWorker,any] {
  const [worker,row]=[...internal.active].find(([,row]:any)=>row.task.key===key) as [SplitWorker,any];
  return [worker,worker.sent.find(task=>task.id===row.task.id)];
}
async function completeSplitParts(internal:any,parent:string,size:number):Promise<void> {
  for(let i=0;i<4;i++){
    const [,row]=[...internal.active].find(([,row]:any)=>row.task.parent===parent&&row.task.partition) as [SplitWorker,any];
    const [worker,task]=activeSplitTask(internal,row.task.key);
    worker.complete(task,{status:'complete',bytes:new Uint8Array(size),diagnostics:splitDiagnostics(1)});
    await Promise.resolve();await Promise.resolve();
  }
}
it('attaches parent diagnostics exactly once after merging valid split parts', async () => {
  vi.stubGlobal('Worker', SplitWorker);
  vi.stubGlobal('navigator', { hardwareConcurrency: 8, deviceMemory: 8 });
  const client = new DevGeometryPreprocessor([], new Map(), () => true),
    internal = client as any;
  const issues = {
    sourceDiagnostics: [
      {
        kind: 'invalid-source-matrix',
        path: 'a.dev',
        field: 'TRANSFORMMATRIX0',
        lines: [3],
        values: ['1,2'],
      },
    ],
    dependencyFailures: [{ path: 'missing.mod', reason: 'missing-dependency', message: 'missing' }],
  };
  try {
    const pending = client.compile('DEV/a.dev', 0, 'a', 1);
    const [worker, task] = activeSplitTask(internal, 'a');
    worker.complete(task, {
      status: 'empty',
      bytes: null,
      plan: { ...parentPlan('a'), issues },
      diagnostics: { status: 'empty' },
    });
    await completeSplitParts(internal, 'a', 32);
    const [merger, merge] = activeSplitTask(internal, 'a::merge');
    merger.complete(merge, {
      status: 'complete',
      bytes: new Uint8Array(20),
      diagnostics: splitDiagnostics(4),
    });
    const result = await pending;
    expect(result).toMatchObject({
      status: 'partial',
      diagnostics: { status: 'partial', ...issues },
    });
    expect(result.diagnostics.sourceDiagnostics).toHaveLength(1);
    client.acknowledge('a');
  } finally {
    client.cancel();
    SplitWorker.instances = [];
  }
});
it('admits only one split parent, drains its merge and waits for consumption before the next parent',async()=>{
  vi.stubGlobal('Worker',SplitWorker);vi.stubGlobal('navigator',{hardwareConcurrency:8,deviceMemory:8});
  const client=new DevGeometryPreprocessor([],new Map(),()=>true),internal=client as any;
  const a=client.compile('DEV/a.dev',0,'a',1),b=client.compile('DEV/b.dev',0,'b',1);
  try{
    const [aw,at]=activeSplitTask(internal,'a');
    aw.complete(at,{status:'empty',bytes:null,plan:parentPlan('a'),diagnostics:{status:'empty'}});
    expect([...internal.active.values()].some((row:any)=>row.task.parent)).toBe(false); // b analysis must drain
    const [bw,bt]=activeSplitTask(internal,'b');
    bw.complete(bt,{status:'empty',bytes:null,plan:parentPlan('b'),diagnostics:{status:'empty'}});
    expect(client.resultPressure.splitOwner).toBe('a');
    const small=client.compile('DEV/small.dev',0,'small',1);
    await completeSplitParts(internal,'a',16*MiB);
    expect(client.resultPressure).toMatchObject({bytes:192*MiB,admittedBytes:192*MiB});
    expect([...internal.active.values()].map((row:any)=>row.task.key)).toEqual(['a::merge']);
    expect(SplitWorker.instances.flatMap(w=>w.sent).some(task=>task.key?.startsWith('b::'))).toBe(false);
    const [mw,mt]=activeSplitTask(internal,'a::merge');
    mw.complete(mt,{status:'complete',bytes:new Uint8Array(64*MiB),diagnostics:{status:'complete'}});
    await a;
    expect(client.resultPressure.splitOwner).toBeNull();
    expect([...internal.active.values()].some((row:any)=>row.task.parent==='b')).toBe(false);
    client.acknowledge('a');
    expect(client.resultPressure.splitOwner).toBe('b');
    await completeSplitParts(internal,'b',1);
    const [bmw,bmt]=activeSplitTask(internal,'b::merge');
    bmw.complete(bmt,{status:'complete',bytes:new Uint8Array(4),diagnostics:{status:'complete'}});
    await b;client.acknowledge('b');
    const [sw,st]=activeSplitTask(internal,'small');
    sw.complete(st,{status:'complete',bytes:new Uint8Array(1),diagnostics:{status:'complete'}});
    await small;client.acknowledge('small');
    expect(client.resultPressure).toMatchObject({bytes:0,splitReservationBytes:0,admittedBytes:0});
  }finally{client.cancel();SplitWorker.instances=[];}
});
it('subtracts another DEV unconsumed result from a split parent reservation and part quotas',async()=>{
  vi.stubGlobal('Worker',SplitWorker);vi.stubGlobal('navigator',{hardwareConcurrency:8,deviceMemory:8});
  const client=new DevGeometryPreprocessor([],new Map(),()=>true),internal=client as any;
  try{
    const a=client.compile('DEV/a.dev',0,'a',1),[aw,at]=activeSplitTask(internal,'a');
    aw.complete(at,{status:'complete',bytes:new Uint8Array(32*MiB),diagnostics:{status:'complete'}});await a;
    const b=client.compile('DEV/b.dev',0,'b',1),[bw,bt]=activeSplitTask(internal,'b');
    bw.complete(bt,{status:'empty',bytes:null,plan:parentPlan('b'),diagnostics:{status:'empty'}});
    const quota=Math.floor(Math.floor(160*MiB/3)/4);
    expect(activeSplitTask(internal,'b::part0')[1].partition.maxBytes).toBe(quota);
    expect(client.resultPressure).toMatchObject({splitReservationBytes:160*MiB,admittedBytes:192*MiB});
    await completeSplitParts(internal,'b',quota);
    expect(client.resultPressure.bytes).toBeLessThanOrEqual(192*MiB);
    const [mw,mt]=activeSplitTask(internal,'b::merge');
    mw.complete(mt,{status:'complete',bytes:new Uint8Array(1),diagnostics:{status:'complete'}});await b;
    client.acknowledge('a');client.acknowledge('b');
    expect(client.resultPressure.admittedBytes).toBe(0);
  }finally{client.cancel();SplitWorker.instances=[];}
});
it('releases a cancelled parent admission and keeps the next admission through a failed merge fallback',async()=>{
  vi.stubGlobal('Worker',SplitWorker);vi.stubGlobal('navigator',{hardwareConcurrency:8,deviceMemory:8});
  const client=new DevGeometryPreprocessor([],new Map(),()=>true),internal=client as any;
  const a=client.compile('DEV/a.dev',0,'a',1),rejected=expect(a).rejects.toThrow('cancelled');
  const b=client.compile('DEV/b.dev',0,'b',1);
  try{
    for(const key of ['a','b']){
      const [worker,task]=activeSplitTask(internal,key);
      worker.complete(task,{status:'empty',bytes:null,plan:parentPlan(key),diagnostics:{status:'empty'}});
    }
    client.cancelTask('a');await rejected;
    expect(client.resultPressure.splitOwner).toBe('b');
    await completeSplitParts(internal,'b',1);
    const [worker,task]=activeSplitTask(internal,'b::merge');
    worker.onmessage?.({data:{...task,kind:'result',error:'merge failed',session:task.session}});
    await Promise.resolve();await Promise.resolve();
    expect(client.resultPressure).toMatchObject({bytes:0,splitOwner:'b',splitReservationBytes:192*MiB});
    const [fw,ft]=activeSplitTask(internal,'b::fallback');
    fw.complete(ft,{status:'complete',bytes:new Uint8Array(1),diagnostics:{status:'complete'}});await b;
    client.acknowledge('b');
    expect(client.resultPressure).toMatchObject({bytes:0,splitOwner:null,admittedBytes:0});
  }finally{client.cancel();SplitWorker.instances=[];}
});
it('charges each split buffer and merge reservation, then returns the merge SHA without a second scan',async()=>{
  vi.stubGlobal('Worker',SplitWorker);vi.stubGlobal('navigator',{hardwareConcurrency:8,deviceMemory:8});
  const client=new DevGeometryPreprocessor([],new Map(),()=>true),internal=client as any;
  const plan={canonicalDevPath:'DEV/large.dev',modCount:4,stlCount:0,estimatedBytes:4,estimatedInstanceWork:4,
    parts:Array.from({length:4},(_,i)=>({key:`solid:${i}`,referencePaths:[`solid:${i}/mod:0`],modCount:1,stlCount:0,
      estimatedBytes:1,estimatedInstanceWork:1,mods:[],stls:[]}))};
  const pending=client.compile('DEV/large.dev',0,'large',1);
  const partDiagnostics={status:'complete',discoveredModCount:1,discoveredStlCount:0,renderableModCount:1,
    renderableStlCount:0,emptySourceCount:0,unsupportedSourceCount:0,partialSourceCount:0,unsupportedPrimitiveTypeCounts:{}};
  try{
    const root=[...internal.active].find(([,row]:any)=>row.task.key==='large') as [SplitWorker,any];
    const rootInput=root[0].sent.find(row=>row.key==='large');
    root[0].complete(rootInput,{status:'empty',bytes:null,plan,diagnostics:{status:'empty'}});
    let first=true;
    for(let i=0;i<4;i++){
      const active=[...internal.active].find(([,row]:any)=>row.task.parent==='large'&&row.task.kind==='compile') as [SplitWorker,any];
      expect(active).toBeTruthy();
      const task=active[0].sent.find(row=>row.key===active[1].task.key);
      expect(task.partition.maxBytes).toBe(16*1024*1024);
      active[0].complete(task,{status:'complete',bytes:new Uint8Array(8*1024*1024),diagnostics:partDiagnostics});
      await Promise.resolve();await Promise.resolve();
      if(first){expect(client.resultPressure.bytes).toBe(8*1024*1024);first=false;}
    }
    const merge=[...internal.active].find(([,row]:any)=>row.task.kind==='merge') as [SplitWorker,any];
    expect(merge).toBeTruthy();
    expect(client.resultPressure.bytes).toBe(96*1024*1024); // 3x merge reservation
    merge[0].complete(merge[0].sent.find(row=>row.key===merge[1].task.key),
      {status:'complete',bytes:new Uint8Array(16),sha256:'merged-sha',diagnostics:{status:'complete'}});
    const result=await pending;
    expect(result.sha256).toBe('merged-sha');
    expect(client.resultPressure).toMatchObject({bytes:16,count:1});
    client.acknowledge('large');expect(client.resultPressure.bytes).toBe(0);
  }finally{client.cancel();SplitWorker.instances=[];}
});
it('falls back to one compile when a split part exceeds its reserved transfer budget',async()=>{
  vi.stubGlobal('Worker',SplitWorker);vi.stubGlobal('navigator',{hardwareConcurrency:8,deviceMemory:8});
  const client=new DevGeometryPreprocessor([],new Map(),()=>true),internal=client as any;
  const cancelled = vi.spyOn(workerMeasurement, 'markMeasuredWorkerTaskCancellation');
  const plan={canonicalDevPath:'DEV/heavy.dev',modCount:2,stlCount:0,estimatedBytes:2,estimatedInstanceWork:2,
    parts:[0,1].map(i=>({key:`solid:${i}`,referencePaths:[`solid:${i}/mod:0`],modCount:1,stlCount:0,
      estimatedBytes:1,estimatedInstanceWork:1,mods:[],stls:[]}))};
  const pending=client.compile('DEV/heavy.dev',0,'heavy',1);
  try{
    const root=[...internal.active].find(([,row]:any)=>row.task.key==='heavy') as [SplitWorker,any];
    root[0].complete(root[0].sent.find(row=>row.key==='heavy'),{status:'empty',bytes:null,plan,diagnostics:{status:'empty'}});
    const child=[...internal.active].find(([,row]:any)=>row.task.parent==='heavy') as [SplitWorker,any];
    const sibling=[...internal.active].find(([worker,row]:any)=>worker!==child[0]&&row.task.parent==='heavy') as [Worker,{task:{traceId:string}}];
    expect(child[0].sent.find(row=>row.key===child[1].task.key).partition.maxBytes).toBe(32*1024*1024);
    child[0].complete(child[0].sent.find(row=>row.key===child[1].task.key),
      {status:'complete',bytes:new Uint8Array(33*1024*1024),diagnostics:{status:'complete'}});
    await Promise.resolve();await Promise.resolve();
    expect(cancelled).toHaveBeenCalledWith(sibling[0], sibling[1].task.traceId, 'request-superseded');
    const fallback=[...internal.active].find(([,row]:any)=>row.task.key==='heavy::fallback') as [SplitWorker,any];
    expect(fallback).toBeTruthy();
    expect(fallback[0].sent.find(row=>row.key==='heavy::fallback').noSplit).toBe(true);
    expect(client.resultPressure.bytes).toBe(0);
    fallback[0].complete(fallback[0].sent.find(row=>row.key==='heavy::fallback'),
      {status:'complete',bytes:new Uint8Array(3),sha256:'fallback-sha',diagnostics:{status:'complete'}});
    expect((await pending).sha256).toBe('fallback-sha');
    expect(client.diagnostics.splitFallbacks).toBe(1);
  }finally{cancelled.mockRestore();client.cancel();SplitWorker.instances=[];}
});
it.each(['high', 'critical'] as const)('admits a promoted patrol mesh while background detail stays paused at %s pressure', async pressure => {
  vi.stubGlobal('Worker', ControlledWorker);
  vi.stubGlobal('navigator', { hardwareConcurrency: 4, deviceMemory: 4 });
  const client = new DevGeometryPreprocessor([], new Map(), () => true);
  try {
    client.setMemoryPressure(pressure);
    client.setPaused(true);
    const background = client.compile('other.dev', 2, 'other', 2);
    const cancelled = expect(background).rejects.toMatchObject({ name: 'AbortError' });
    const patrol = client.compile('required.dev', 2, 'required', 1);
    const sent = () => ControlledWorker.instances.flatMap(w => w.sent).filter(m => m.kind === 'compile');
    expect(sent()).toHaveLength(0);
    client.promote('required', 0);
    expect(sent().map(m => m.key)).toEqual(['required']);
    ControlledWorker.instances.find(w => w.sent.some(m => m.key === 'required'))!.complete();
    expect((await patrol).status).toBe('complete');
    client.acknowledge('required');
    client.cancelQueued(new Set());
    await cancelled;
    expect(sent()).toHaveLength(1);
  } finally { client.cancel(); }
});

it('disables split planning on a high-memory-pressure compile request',async()=>{
  vi.stubGlobal('Worker',SplitWorker);vi.stubGlobal('navigator',{hardwareConcurrency:4,deviceMemory:4});
  const client=new DevGeometryPreprocessor([],new Map(),()=>true),internal=client as any;
  try{
    client.setMemoryPressure('high');
    const pending=client.compile('DEV/large.dev',0,'large',1);
    const active=[...internal.active].find(([,row]:any)=>row.task.key==='large') as [SplitWorker,any];
    const task=active[0].sent.find(row=>row.key==='large');expect(task.noSplit).toBe(true);
    active[0].complete(task,{status:'complete',bytes:new Uint8Array(2),diagnostics:{status:'complete'}});
    expect((await pending).bytes?.byteLength).toBe(2);
    client.acknowledge('large');
  }finally{client.cancel();SplitWorker.instances=[];}
});
it('wakes the next split parent after a failed monolithic fallback without requiring acknowledgement',async()=>{
  vi.stubGlobal('Worker',SplitWorker);vi.stubGlobal('navigator',{hardwareConcurrency:8,deviceMemory:8});
  const client=new DevGeometryPreprocessor([],new Map(),()=>true),internal=client as any;
  const a=client.compile('DEV/a.dev',0,'a',1),rejected=expect(a).rejects.toThrow('fallback failed');
  const b=client.compile('DEV/b.dev',0,'b',1);
  try{
    for(const key of ['a','b']){
      const [worker,task]=activeSplitTask(internal,key);
      worker.complete(task,{status:'empty',bytes:null,plan:parentPlan(key),diagnostics:{status:'empty'}});
    }
    const [pw,pt]=activeSplitTask(internal,'a::part0');
    pw.complete(pt,{status:'complete',bytes:new Uint8Array(17*MiB),diagnostics:splitDiagnostics(1)});
    await Promise.resolve();await Promise.resolve();
    const [fw,ft]=activeSplitTask(internal,'a::fallback');
    fw.onmessage?.({data:{...ft,kind:'result',error:'fallback failed',session:ft.session}});
    await rejected;
    expect(client.resultPressure.splitOwner).toBe('b');
    await completeSplitParts(internal,'b',1);
    const [mw,mt]=activeSplitTask(internal,'b::merge');
    mw.complete(mt,{status:'complete',bytes:new Uint8Array(1),diagnostics:{status:'complete'}});
    await b;client.acknowledge('b');
    expect(client.resultPressure.admittedBytes).toBe(0);
  }finally{client.cancel();SplitWorker.instances=[];}
});
it.each(['body','all-small'] as const)('uses one DEV-wide outline decision for %s split results',async scenario=>{
  vi.stubGlobal('Worker',SplitWorker);vi.stubGlobal('navigator',{hardwareConcurrency:4,deviceMemory:8});
  const refs=['solid:0/phm:0/mod:0','solid:1/phm:0/mod:0'];
  const plan={canonicalDevPath:'DEV/outlines.dev',modCount:2,stlCount:0,estimatedBytes:2,estimatedInstanceWork:2,
    parts:refs.map((ref,i)=>({key:`solid:${i}`,referencePaths:[ref],modCount:1,stlCount:0,
      estimatedBytes:1,estimatedInstanceWork:1,mods:[{referencePath:ref,modPath:`MOD/${i}.mod`,instanceKey:ref}],stls:[]}))};
  const client=new DevGeometryPreprocessor([],new Map(),()=>true),internal=client as any;
  const pending=client.compile('DEV/outlines.dev',0,'outline-root',1);
  const diagnostic=(status:'empty'|'complete')=>({status,discoveredModCount:1,discoveredStlCount:0,
    renderableModCount:status==='complete'?1:0,renderableStlCount:0,emptySourceCount:0,
    unsupportedSourceCount:0,partialSourceCount:0,unsupportedPrimitiveTypeCounts:{},omittedSmallParts:status==='empty'?1:0});
  try{
    const root=[...internal.active].find(([,row]:any)=>row.task.key==='outline-root') as [SplitWorker,any];
    root[0].complete(root[0].sent.find(row=>row.key==='outline-root'),{status:'empty',bytes:null,plan,diagnostics:diagnostic('empty')});
    for(let i=0;i<2;i++){
      const active=[...internal.active].find(([,row]:any)=>row.task.parent==='outline-root'&&row.task.kind==='compile') as [SplitWorker,any];
      const task=active[0].sent.find(row=>row.key===active[1].task.key);
      const hasBody=scenario==='body'&&i===1;
      active[0].complete(task,{status:hasBody?'complete':'empty',bytes:hasBody?new Uint8Array(2):null,
        smallFallback:hasBody?undefined:{referencePath:refs[i],extent:i===0?20:40},diagnostics:diagnostic(hasBody?'complete':'empty')});
      await Promise.resolve();await Promise.resolve();
    }
    if(scenario==='body'){
      const merge=[...internal.active].find(([,row]:any)=>row.task.kind==='merge') as [SplitWorker,any];
      expect(merge).toBeTruthy();expect(merge[0].sent.find(row=>row.key===merge[1].task.key).parts).toHaveLength(1);
      expect(SplitWorker.instances.flatMap(worker=>worker.sent).some(task=>task.key==='outline-root::outline')).toBe(false);
      merge[0].complete(merge[0].sent.find(row=>row.key===merge[1].task.key),
        {status:'complete',bytes:new Uint8Array(3),sha256:'body-hash',diagnostics:diagnostic('complete')});
    }else{
      const outline=[...internal.active].find(([,row]:any)=>row.task.key==='outline-root::outline') as [SplitWorker,any];
      expect(outline).toBeTruthy();
      const task=outline[0].sent.find(row=>row.key==='outline-root::outline');
      expect(task.partition).toMatchObject({referencePaths:[refs[1]],allowSmallFallback:true});
      expect(SplitWorker.instances.flatMap(worker=>worker.sent).some(row=>row.kind==='merge')).toBe(false);
      outline[0].complete(task,{status:'complete',bytes:new Uint8Array(3),sha256:'outline-hash',diagnostics:diagnostic('complete')});
    }
    const result=await pending;
    expect(result.status).toBe('complete');expect(result.diagnostics.discoveredModCount).toBe(2);
    expect(result.diagnostics.renderableModCount).toBe(1);
    client.acknowledge('outline-root');
  }finally{client.cancel();SplitWorker.instances=[];}
});
it('upgrades immutable sources in active workers and replacement initialization without restarting healthy tasks or accepting stale work', async () => {
  vi.stubGlobal('Worker',ControlledWorker);vi.stubGlobal('navigator',{hardwareConcurrency:4,deviceMemory:8});
  let current=true;
  const files=new Map([['MOD/a.mod',{size:3,arrayBuffer:vi.fn()} as unknown as File]]);
  const client=new DevGeometryPreprocessor([],files,()=>current);
  try {
    const active=client.compile('DEV/a.dev',0,'a',1);
    const source=new File(['abc'],'a.mod'),prepared=new Map([['MOD/a.mod',source]]);
    const [first,second]=ControlledWorker.instances;
    client.installSources(prepared);
    expect(first.sent[first.sent.length-1]).toMatchObject({kind:'sources',files:[['MOD/a.mod',3,source]]});
    expect(first.terminate).not.toHaveBeenCalled();expect(client.schedulingSnapshot().active).toBe(1);
    second.onerror!({message:'idle crash'});
    expect(ControlledWorker.instances[2].sent[0].files).toEqual([['MOD/a.mod',3,source]]);
    first.complete();await active;client.acknowledge('a');
    const calls=first.sent.length;client.installSources(prepared);expect(first.sent).toHaveLength(calls);
    current=false;client.installSources(new Map([['MOD/a.mod',new File(['new'],'a.mod')]]));
    expect(first.sent).toHaveLength(calls);
  } finally {client.cancel();}
});
it('uses the shared source reader for lazy Worker requests and publishes the resident file to peer workers',async()=>{
  vi.stubGlobal('Worker',ControlledWorker);vi.stubGlobal('navigator',{hardwareConcurrency:4,deviceMemory:8});
  const lazyRead=vi.fn(async()=>{throw Error('Unexpected single-entry IPC');});
  const files=new Map([['MOD/a.mod',{size:3,arrayBuffer:lazyRead} as unknown as File]]);
  const source=new File(['abc'],'a.mod');
  const read=vi.fn(async(path:string)=>{client.installSources(new Map([[path,source]]));return source;});
  const client=new DevGeometryPreprocessor([],files,()=>true,read);
  try{
    const [first,second]=ControlledWorker.instances;
    first.onmessage!({data:{kind:'read',id:100,path:'MOD/a.mod'}});
    await expect.poll(()=>first.sent.some(row=>row.kind==='read-result')).toBe(true);
    expect(read).toHaveBeenCalledWith('MOD/a.mod');expect(lazyRead).not.toHaveBeenCalled();
    expect(second.sent[second.sent.length-1]).toMatchObject({kind:'sources',files:[['MOD/a.mod',3,source]]});
    const result=first.sent.find(row=>row.kind==='read-result');
    expect(new TextDecoder().decode(result.bytes)).toBe('abc');
    expect(files.get('MOD/a.mod')).toBe(source);
    second.onmessage!({data:{kind:'read',id:101,path:'MOD/a.mod'}});
    await expect.poll(()=>second.sent.some(row=>row.kind==='read-result')).toBe(true);
    expect(read).toHaveBeenCalledOnce();expect(lazyRead).not.toHaveBeenCalled();
  }finally{client.cancel();}
});
it('does not fall back to stale native reads when cancelled during shared source preparation',async()=>{
  vi.stubGlobal('Worker',ControlledWorker);vi.stubGlobal('navigator',{hardwareConcurrency:4,deviceMemory:8});
  let release!:(file:File|undefined)=>void;
  const lazyRead=vi.fn(async()=>new ArrayBuffer(3));
  const read=vi.fn(()=>new Promise<File|undefined>(resolve=>{release=resolve;}));
  const client=new DevGeometryPreprocessor([],new Map([['MOD/a.mod',{size:3,arrayBuffer:lazyRead} as unknown as File]]),()=>true,read);
  const first=ControlledWorker.instances[0];
  try{
    first.onmessage!({data:{kind:'read',id:100,path:'MOD/a.mod'}});
    expect(read).toHaveBeenCalledOnce();client.cancel();release(undefined);
    await Promise.resolve();await Promise.resolve();
    expect(lazyRead).not.toHaveBeenCalled();
    expect(first.sent.some(row=>row.kind==='read-result')).toBe(false);
  }finally{client.cancel();}
});
it('a crash plus a full shared gate drains queued work without retrying the failed source', async () => {
  vi.stubGlobal('Worker', ControlledWorker);
  vi.stubGlobal('navigator', {hardwareConcurrency: 4, deviceMemory: 8});
  const external = beginDevGeometryWork()!;
  const client = new DevGeometryPreprocessor([], new Map(), () => true);
  try {
    const failed = client.compile('failed', 0, 'failed', 1);
    const rejection = expect(failed).rejects.toThrow('crash');
    const next = client.compile('next', 0, 'next', 1);
    const [broken, idle] = ControlledWorker.instances;
    expect(idle.sent.filter(row => row.kind === 'compile')).toHaveLength(0);
    broken.onerror!({message:'crash'});
    await rejection;
    expect(idle.sent[idle.sent.length-1]).toMatchObject({kind:'compile', path:'next'});
    expect(ControlledWorker.instances.flatMap(worker => worker.sent).filter(row => row.path === 'failed')).toHaveLength(1);
    idle.complete(); await next; client.acknowledge('next');
    expect(client.schedulingSnapshot()).toMatchObject({active:0, queued:0, results:{bytes:0,count:0}});
    expect(client.diagnostics.failedTasks).toBe(1);
  } finally { client.cancel(); external(); }
});

it('bounds drain under output pressure and a full gate, then consumption resumes compiles without retrying failed work', async () => {
  vi.stubGlobal('Worker', ControlledWorker);
  vi.stubGlobal('navigator', {hardwareConcurrency:4, deviceMemory:8});
  const client = new DevGeometryPreprocessor([], new Map(), () => true);
  let external: (()=>void) | undefined;
  try {
    const a = client.compile('a',0,'a',1), b = client.compile('b',0,'b',1);
    const [first, second] = ControlledWorker.instances;
    first.complete(undefined,64*1024*1024); await a;
    external = beginDevGeometryWork()!;
    const next = client.compile('next',0,'next',1);
    const bounds = client.bounds('bounds');
    expect(first.sent[first.sent.length-1]).toMatchObject({kind:'bounds',path:'bounds'});
    first.complete(); await bounds;
    second.complete('source failed',0); await expect(b).rejects.toThrow('source failed');
    expect(client.schedulingSnapshot()).toMatchObject({active:0,queued:1});
    client.acknowledge('a');
    expect(first.sent[first.sent.length-1]).toMatchObject({kind:'compile',path:'next'});
    first.complete(); await next; client.acknowledge('next');
    expect(client.schedulingSnapshot()).toMatchObject({active:0,queued:0,results:{bytes:0,count:0}});
  } finally {client.cancel(); external?.();}
});
it('links worker phases to the caller task without treating a measured read as a failed phase', async () => {
  perfReset({generation:7});
  vi.stubGlobal('Worker',ControlledWorker);vi.stubGlobal('navigator',{hardwareConcurrency:4,deviceMemory:8});
  const client=new DevGeometryPreprocessor([],new Map(),()=>true);
  try {
    const task=client.compile('DEV/a.dev',1,'a',0,'template-request-17');
    const failure=expect(task).rejects.toThrow('geometry failed');
    ControlledWorker.instances[0].complete('geometry failed',0,{readRpcMs:500,primitiveMs:600});
    await failure;
    const phases=perfTaskPhaseSnapshot();
    expect(phases.totals['dev:compile:workerWall'].failed).toBe(1);
    expect(phases.totals['dev:compile:worker.readRpcMs'].failed).toBe(0);
    expect(phases.slowSamples.find(row=>row.phase==='worker.readRpcMs')).toMatchObject({
      taskId:'template-request-17',sourcePath:'DEV/a.dev',lod:1,priority:0,generation:7,workerTaskId:1,
    });
  } finally {client.cancel();}
});
it('selection preempts queued work while old background base requests cannot starve behind fresh visible detail', async () => {
  vi.stubGlobal('Worker', ControlledWorker); vi.stubGlobal('navigator', { hardwareConcurrency: 8, deviceMemory: 8 });
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  const client = new DevGeometryPreprocessor([], new Map(), () => true);
  try {
    const a = client.compile('DEV/a.dev', 0, 'a', 1), b = client.compile('DEV/b.dev', 0, 'b', 1);
    const background = client.compile('DEV/bg.dev', 0, 'bg', 4);
    now = 60000;
    const detail = client.compile('DEV/detail.dev', 2, 'detail', 2);
    const selected = client.compile('DEV/selected.dev', 2, 'selected', 0);
    const [first, second] = ControlledWorker.instances;
    first.complete(); await a; client.acknowledge('a');
    expect(first.sent[first.sent.length - 1]).toMatchObject({ key: 'selected' });
    first.complete(); await selected; client.acknowledge('selected');
    expect(first.sent[first.sent.length - 1]).toMatchObject({ key: 'bg' });
    first.complete(); await background; client.acknowledge('bg');
    expect(first.sent[first.sent.length - 1]).toMatchObject({ key: 'detail' });
    first.complete(); second.complete(); await Promise.all([detail, b]);
    client.acknowledge('detail'); client.acknowledge('b');
  } finally { client.cancel(); clock.mockRestore(); }
});
it('compiles alongside IFC, deduplicates templates, prioritizes queued selection and releases computation slots before downstream parsing', async () => {
  vi.stubGlobal('Worker', ControlledWorker); vi.stubGlobal('navigator', { hardwareConcurrency: 8, deviceMemory: 8 });
  // 固定为 2 个 Worker，保持用例针对双 Worker 调度的既有断言。
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'gim-dev-workers' ? '2' : null, setItem() {}, removeItem() {} });
  const releaseIfc = await beginIfcGeometryWork();
  const source = new File(['<Device/>'], 'a.mod');
  const client = new DevGeometryPreprocessor([], new Map([['MOD/a.mod', source]]), () => true);
  try {
    const a = client.compile('DEV/a.dev', 0, 'a', 3), b = client.compile('DEV/b.dev', 0, 'b', 3);
    expect(client.compile('DEV/b.dev', 0, 'b', 3)).toBe(b);
    const selected = client.compile('DEV/c.dev', 2, 'c', 0);
    const [first, second] = ControlledWorker.instances;
    expect(first.sent[0].files).toEqual([['MOD/a.mod', source.size, source]]);
    expect(ifcGeometryBusy()).toBe(true); expect(client.workerCount).toBe(2);
    expect(first.sent.filter(data => data.kind === 'compile')).toHaveLength(1);
    first.complete(); await a;
    expect(first.sent.filter(data => data.kind === 'compile')).toHaveLength(2);
    client.acknowledge('a');
    expect(first.sent[first.sent.length - 1]).toMatchObject({ kind: 'compile', key: 'c', lod: 2 });
    first.complete(); second.complete(); await Promise.all([selected, b]);
    client.acknowledge('c'); client.acknowledge('b');
    expect(client.activePaths).toEqual([]);
  } finally { client.cancel(); releaseIfc(); }
});
it('a low-memory device caps worker pool and a stale session terminates every worker without another request', async () => {
  vi.stubGlobal('Worker', ControlledWorker); vi.stubGlobal('navigator', { hardwareConcurrency: 16, deviceMemory: 2 });
  let current = true;
  const client = new DevGeometryPreprocessor([], new Map(), () => current);
  const task = client.compile('DEV/a.dev', 0, 'a', 3), rejected = expect(task).rejects.toThrow('cancelled');
  expect(client.workerCount).toBe(2); current = false;
  ControlledWorker.instances[0].complete(); await rejected;
  expect(ControlledWorker.instances[0].terminate).toHaveBeenCalledOnce();
});

it('exported bytes apply backpressure until consumed, while completed templates remain deduplicated', async () => {
  vi.stubGlobal('Worker',ControlledWorker);vi.stubGlobal('navigator',{hardwareConcurrency:8,deviceMemory:8});
  const client=new DevGeometryPreprocessor([],new Map(),()=>true);
  try {
    const a=client.compile('a',0,'a',1), b=client.compile('b',0,'b',1), c=client.compile('c',0,'c',1);
    const [first,second]=ControlledWorker.instances;
    first.complete(undefined,64*1024*1024);await a;
    expect(client.compile('a',0,'a',0)).toBe(a);
    expect(first.sent.filter(row=>row.kind==='compile')).toHaveLength(1);
    expect(client.resultPressure.bytes).toBe(64*1024*1024);
    client.acknowledge('a');expect(first.sent[first.sent.length-1].key).toBe('c');
    first.complete();second.complete();await Promise.all([b,c]);
    client.acknowledge('b');client.acknowledge('c');expect(client.resultPressure.bytes).toBe(0);
  } finally {client.cancel();}
});

it('a crashed worker fails its task, preserves the healthy worker and bounds pool replacement attempts',async()=>{
  vi.stubGlobal('Worker',ControlledWorker);vi.stubGlobal('navigator',{hardwareConcurrency:8,deviceMemory:8});
  vi.stubGlobal('localStorage',{getItem:(key:string)=>key==='gim-dev-workers'?'2':null,setItem(){},removeItem(){}});
  const client=new DevGeometryPreprocessor([],new Map(),()=>true);
  try {
    const a=client.compile('a',0,'a',1),b=client.compile('b',0,'b',1),c=client.compile('c',0,'c',1);
    const rejected=expect(a).rejects.toThrow('crash');const [broken,healthy]=ControlledWorker.instances;
    broken.onerror!({message:'crash'});await rejected;
    expect(healthy.terminate).not.toHaveBeenCalled();expect(client.workerCount).toBe(2);
    const replacement=ControlledWorker.instances[2];replacement.complete();healthy.complete();await Promise.all([b,c]);
    client.acknowledge('b');client.acknowledge('c');
    // Completed work restores one repair attempt. Consecutive crashes without progress exhaust it.
    replacement.onerror!({message:'crash again'});
    expect(client.workerCount).toBe(2);
    healthy.onerror!({message:'pool unavailable'});expect(client.workerCount).toBe(1);
    ControlledWorker.instances[3].onerror!({message:'pool unavailable'});expect(client.workerCount).toBe(0);
    await expect(client.compile('d',0,'d',1)).rejects.toThrow('pool unavailable');
    expect(ControlledWorker.instances).toHaveLength(4);
  }finally{client.cancel();}
});

it('wakes queued compilation when another owner releases the shared gate', async () => {
  vi.stubGlobal('Worker', ControlledWorker);
  vi.stubGlobal('navigator', { hardwareConcurrency: 4, deviceMemory: 8 });
  const first = beginDevGeometryWork()!, second = beginDevGeometryWork()!;
  const client = new DevGeometryPreprocessor([], new Map(), () => true);
  try {
    const task = client.compile('a', 0, 'a', 1);
    expect(client.schedulingSnapshot().queued).toBe(1);
    first(); await Promise.resolve();
    expect(client.schedulingSnapshot().active).toBe(1);
    ControlledWorker.instances[0].complete(); await task; client.acknowledge('a');
  } finally { first(); second(); client.cancel(); }
});

it('aggregates execution phases separately from queue time and rejects invalid timing samples', async () => {
  vi.stubGlobal('Worker', ControlledWorker);
  vi.stubGlobal('navigator', { hardwareConcurrency: 4, deviceMemory: 8 });
  const client = new DevGeometryPreprocessor([], new Map(), () => true);
  try {
    const a = client.compile('a', 0, 'a', 1);
    ControlledWorker.instances[0].complete(undefined, 1, { exportWallMs: 3, decodeMs: 2, reads: 1, badMs: -1, invalidMs: NaN });
    await a; client.acknowledge('a');
    const b = client.compile('b', 0, 'b', 1);
    ControlledWorker.instances[0].complete(undefined, 1, { exportWallMs: 5 });
    await b; client.acknowledge('b');
    expect(client.diagnostics.stages.exportWallMs).toEqual({ count: 2, totalMs: 8, maxMs: 5 });
    expect(client.diagnostics.stages.reads).toBeUndefined();
    expect(client.diagnostics.stages.badMs).toBeUndefined();
    expect(client.diagnostics.stages.invalidMs).toBeUndefined();
  } finally { client.cancel(); }
});

it('keeps successive LODs of one source on a reusable worker when it is idle', async () => {
  vi.stubGlobal('Worker', ControlledWorker);
  vi.stubGlobal('navigator', { hardwareConcurrency: 4, deviceMemory: 8 });
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'gim-dev-workers' ? '2' : null, setItem() {}, removeItem() {} });
  const client = new DevGeometryPreprocessor([], new Map(), () => true);
  try {
    const base = client.compile('DEV/shared.dev', 0, 'base', 1);
    const fine = client.compile('DEV/shared.dev', 2, 'fine', 2);
    const [first] = ControlledWorker.instances;
    first.complete(); await base; client.acknowledge('base');
    expect(first.sent[first.sent.length - 1]).toMatchObject({ key: 'fine', path: 'DEV/shared.dev', lod: 2 });
    first.complete(); await fine; client.acknowledge('fine');
    expect(client.diagnostics.sourceAffinityHits).toBe(1);
  } finally { client.cancel(); }
});

it('pausing background refinement still dispatches L0 and bounds work', async () => {
  vi.stubGlobal('Worker', ControlledWorker);
  vi.stubGlobal('navigator', { hardwareConcurrency: 4, deviceMemory: 8 });
  const client = new DevGeometryPreprocessor([], new Map(), () => true);
  try {
    client.setPaused(true);
    const fine = client.compile('fine', 1, 'fine', 2);
    const base = client.compile('base', 0, 'base', 1);
    expect(ControlledWorker.instances[0].sent.filter(row => row.kind === 'compile')).toHaveLength(1);
    expect(ControlledWorker.instances[0].sent[ControlledWorker.instances[0].sent.length - 1]).toMatchObject({ key: 'base', lod: 0 });
    ControlledWorker.instances[0].complete(); await base; client.acknowledge('base');
    expect(ControlledWorker.instances[0].sent.filter(row => row.key === 'fine')).toHaveLength(0);
    client.setPaused(false);
    expect(ControlledWorker.instances[0].sent[ControlledWorker.instances[0].sent.length - 1]).toMatchObject({ key: 'fine', lod: 1 });
    ControlledWorker.instances[0].complete(); await fine; client.acknowledge('fine');
  } finally { client.cancel(); }
});

it('does not pause an explicit user L2 request', async () => {
  vi.stubGlobal('Worker', ControlledWorker);
  vi.stubGlobal('navigator', { hardwareConcurrency: 4, deviceMemory: 8 });
  const client = new DevGeometryPreprocessor([], new Map(), () => true);
  try {
    client.setPaused(true);
    const fine = client.compile('fine', 2, 'fine', 0);
    const last = ControlledWorker.instances[0].sent[ControlledWorker.instances[0].sent.length - 1];
    expect(last).toMatchObject({ key: 'fine', lod: 2 });
    ControlledWorker.instances[0].complete();
    await fine;
    client.acknowledge('fine');
  } finally { client.cancel(); }
});

it('reports a stalled task and terminates its worker after the fixed deadline without retrying the source', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
  vi.stubGlobal('Worker', ControlledWorker);
  vi.stubGlobal('navigator', { hardwareConcurrency: 4, deviceMemory: 8 });
  const client = new DevGeometryPreprocessor([], new Map(), () => true);
  try {
    const task = client.compile('slow', 0, 'slow', 1);
    const rejected = expect(task).rejects.toThrow('timed out');
    const healthy = client.compile('healthy', 0, 'healthy', 1);
    ControlledWorker.instances[1].complete(); await healthy; client.acknowledge('healthy');
    await vi.advanceTimersByTimeAsync(120_000); await rejected;
    expect(ControlledWorker.instances[0].terminate).toHaveBeenCalledOnce();
    expect(ControlledWorker.instances[1].terminate).not.toHaveBeenCalled();
    expect(client.diagnostics.timedOutTasks).toBe(1);
    expect(client.diagnostics.stallSnapshots).toBeGreaterThan(0);
    expect(client.schedulingSnapshot().queued).toBe(0);
    expect(client.schedulingSnapshot().active).toBe(0);
    expect(ControlledWorker.instances.flatMap(worker => worker.sent).filter(row => row.path === 'slow')).toHaveLength(1);
  } finally { client.cancel(); vi.useRealTimers(); }
});

it('uses up to eight workers on a many-core machine and honors the debug override',()=>{
  vi.stubGlobal('Worker',ControlledWorker);vi.stubGlobal('navigator',{hardwareConcurrency:16,deviceMemory:8});
  vi.stubGlobal('localStorage',{getItem:()=>null,setItem(){},removeItem(){}});
  const auto=new DevGeometryPreprocessor([],new Map(),()=>true);
  expect(auto.workerCount).toBe(8);auto.cancel();
  vi.stubGlobal('localStorage',{getItem:(key:string)=>key==='gim-dev-workers'?'3':null,setItem(){},removeItem(){}});
  const overridden=new DevGeometryPreprocessor([],new Map(),()=>true);
  expect(overridden.workerCount).toBe(3);overridden.cancel();
});

it('cancels an exclusive active fine task without interrupting a healthy base task', async () => {
  vi.stubGlobal('Worker', ControlledWorker);
  vi.stubGlobal('navigator', { hardwareConcurrency: 4, deviceMemory: 8 });
  const client = new DevGeometryPreprocessor([], new Map(), () => true);
  try {
    const fine = client.compile('fine', 2, 'fine', 0);
    const rejected = expect(fine).rejects.toMatchObject({ name: 'AbortError' });
    const base = client.compile('base', 0, 'base', 1);
    const [old, healthy] = ControlledWorker.instances;
    client.cancelTask('fine');
    await rejected;
    expect(old.terminate).toHaveBeenCalledOnce();
    expect(healthy.terminate).not.toHaveBeenCalled();
    old.complete(); // late result cannot settle a replacement request
    healthy.complete(); await base;
    expect(client.diagnostics.failedTasks).toBe(0);
    expect(client.schedulingSnapshot().active).toBe(0);
  } finally { client.cancel(); }
});

it('critical pressure reclaims idle workers, preserves active base work and restores capacity only on new demand', async () => {
  vi.stubGlobal('Worker',ControlledWorker);vi.stubGlobal('navigator',{hardwareConcurrency:8,deviceMemory:8});
  vi.stubGlobal('localStorage',{getItem:()=> '4'});
  const client=new DevGeometryPreprocessor([],new Map(),()=>true);
  try {
    const base=client.compile('base',0,'base',1);const first=ControlledWorker.instances[0];
    client.setMemoryPressure('critical');
    expect(client.workerCount).toBe(1);expect(first.terminate).not.toHaveBeenCalled();
    expect(client.diagnostics.idleWorkerReclaims).toBe(3);
    first.complete();await base;client.acknowledge('base');
    client.setMemoryPressure('normal');expect(client.workerCount).toBe(1);
    const next=client.compile('next',0,'next',1);expect(client.workerCount).toBe(4);
    first.complete();await next;
  }finally{client.cancel();}
});

it('shrinks a quiescent pool after 30s, keeps the latest source cache and restores upgraded sources only on new computation', async () => {
  vi.useFakeTimers({toFake:['setInterval','clearInterval','performance']});
  vi.stubGlobal('Worker',ControlledWorker);vi.stubGlobal('navigator',{hardwareConcurrency:8,deviceMemory:8});
  vi.stubGlobal('localStorage',{getItem:()=> '4'});
  const client=new DevGeometryPreprocessor([],new Map([['MOD/a.mod',new File(['old'],'a.mod')]]),()=>true);
  try {
    const jobs=Array.from({length:4},(_,i)=>client.bounds(`DEV/${i}.dev`));
    const original=[...ControlledWorker.instances];
    for(const i of [0,1,3,2]) original[i].complete();
    await Promise.all(jobs);
    vi.advanceTimersByTime(29_999);expect(client.workerCount).toBe(4);
    vi.advanceTimersByTime(1);expect(client.workerCount).toBe(1);
    expect(original[2].terminate).not.toHaveBeenCalled();
    expect([0,1,3].every(i=>original[i].terminate.mock.calls.length===1)).toBe(true);
    expect(client.schedulingSnapshot()).toMatchObject({targetWorkers:4,idlePoolShrinks:1,active:0,queued:0});
    const source=new File(['new'],'a.mod');client.installSources(new Map([['MOD/a.mod',source]]));
    vi.advanceTimersByTime(60_000);expect(client.workerCount).toBe(1);
    expect(client.cacheConcurrency).toBe(32);
    client.setMemoryPressure('high');expect(client.cacheConcurrency).toBe(8);
    client.setMemoryPressure('normal');expect(client.cacheConcurrency).toBe(32);expect(client.workerCount).toBe(1);
    const next=client.bounds('DEV/0.dev');expect(client.workerCount).toBe(1);
    const extra=[1,2,3].map(i=>client.bounds(`DEV/next-${i}.dev`));expect(client.workerCount).toBe(4);
    for(const worker of ControlledWorker.instances.slice(4)) expect(worker.sent[0].files).toEqual([['MOD/a.mod',3,source]]);
    original[0].complete();expect(client.schedulingSnapshot().active).toBe(4); // retired worker cannot settle new work
    original[2].complete();await next;
    for(const worker of ControlledWorker.instances.slice(4))worker.complete();await Promise.all(extra);
    expect(client.diagnostics.failedTasks).toBe(0);
  }finally{client.cancel();}
});

it('keeps unconsumed results and starts the idle window only after the final acknowledgement', async () => {
  vi.useFakeTimers({toFake:['setInterval','clearInterval','performance']});
  vi.stubGlobal('Worker',ControlledWorker);vi.stubGlobal('navigator',{hardwareConcurrency:8,deviceMemory:8});
  vi.stubGlobal('localStorage',{getItem:()=> '4'});
  const client=new DevGeometryPreprocessor([],new Map(),()=>true);
  try {
    const task=client.compile('DEV/a.dev',0,'a',1);ControlledWorker.instances[0].complete();await task;
    vi.advanceTimersByTime(40_000);expect(client.workerCount).toBe(4);
    expect(client.schedulingSnapshot().results.count).toBe(1);
    client.acknowledge('a');vi.advanceTimersByTime(29_999);expect(client.workerCount).toBe(4);
    vi.advanceTimersByTime(1);expect(client.workerCount).toBe(1);
  }finally{client.cancel();}
});

it('does not regrow a compacted pool for paused detail requests while bounds still advance', async () => {
  vi.useFakeTimers({toFake:['setInterval','clearInterval','performance']});
  vi.stubGlobal('Worker',ControlledWorker);vi.stubGlobal('navigator',{hardwareConcurrency:8,deviceMemory:8});
  vi.stubGlobal('localStorage',{getItem:()=> '4'});
  const client=new DevGeometryPreprocessor([],new Map(),()=>true);
  try {
    vi.advanceTimersByTime(30_000);expect(client.workerCount).toBe(1);client.setPaused(true);
    const detail=[0,1,2].map(i=>client.compile(`DEV/detail-${i}.dev`,1,`detail-${i}`,2));
    expect(client.workerCount).toBe(1);
    const base=client.bounds('DEV/base.dev');expect(client.workerCount).toBe(1);
    const keep=ControlledWorker.instances[3];keep.complete();await base;
    client.setPaused(false);expect(client.workerCount).toBe(3);
    for(let i=0;i<3;i++){keep.complete();for(const worker of ControlledWorker.instances.slice(4))worker.complete();}
    await Promise.all(detail);
  }finally{client.cancel();}
});

it('does not allocate new workers behind result backpressure and resumes computation after consumption', async () => {
  vi.useFakeTimers({toFake:['setInterval','clearInterval','performance']});
  vi.stubGlobal('Worker',ControlledWorker);vi.stubGlobal('navigator',{hardwareConcurrency:8,deviceMemory:8});
  vi.stubGlobal('localStorage',{getItem:()=> '4'});
  const client=new DevGeometryPreprocessor([],new Map(),()=>true);
  try {
    vi.advanceTimersByTime(30_000);const keep=ControlledWorker.instances[3];
    const first=client.compile('DEV/a.dev',0,'a',1);keep.complete(undefined,64*1024*1024);await first;
    const pending=['b','c'].map(key=>client.compile(`DEV/${key}.dev`,0,key,1));
    expect(client.workerCount).toBe(1);
    const bounds=client.bounds('DEV/bounds.dev');keep.complete();await bounds;expect(client.workerCount).toBe(1);
    client.acknowledge('a');expect(client.workerCount).toBe(2);
    keep.complete();ControlledWorker.instances[4].complete();await Promise.all(pending);
    for(const key of ['b','c'])client.acknowledge(key);
    expect(client.schedulingSnapshot()).toMatchObject({active:0,queued:0,results:{count:0,bytes:0}});
  }finally{client.cancel();}
});

it('does not retire active or paused queued work, and a cancelled queue gets a fresh idle window', async () => {
  vi.useFakeTimers({toFake:['setInterval','clearInterval','performance']});
  vi.stubGlobal('Worker',ControlledWorker);vi.stubGlobal('navigator',{hardwareConcurrency:8,deviceMemory:8});
  vi.stubGlobal('localStorage',{getItem:()=> '4'});
  const client=new DevGeometryPreprocessor([],new Map(),()=>true);
  try {
    const active=client.bounds('DEV/a.dev');vi.advanceTimersByTime(40_000);
    expect(client.workerCount).toBe(4);ControlledWorker.instances[0].complete();await active;
    client.setPaused(true);
    const queued=client.compile('DEV/b.dev',1,'b',2), rejected=expect(queued).rejects.toMatchObject({name:'AbortError'});
    vi.advanceTimersByTime(40_000);expect(client.workerCount).toBe(4);
    client.cancelQueued(new Set());await rejected;
    vi.advanceTimersByTime(29_999);expect(client.workerCount).toBe(4);
    vi.advanceTimersByTime(1);expect(client.workerCount).toBe(1);
    const created=ControlledWorker.instances.length;client.cancel();vi.advanceTimersByTime(120_000);
    expect(ControlledWorker.instances.length).toBe(created);
  }finally{client.cancel();}
});

const splitDiagnostics = (mods: number) => ({ status: 'complete' as const, discoveredModCount: mods, discoveredStlCount: 0,
  renderableModCount: mods, renderableStlCount: 0, emptySourceCount: 0, unsupportedSourceCount: 0,
  partialSourceCount: 0, unsupportedPrimitiveTypeCounts: {} });
function sentTasks(predicate: (data: any) => boolean) {
  return ControlledWorker.instances.flatMap(worker => worker.sent.filter(predicate).map(data => ({ worker, data })));
}
function deliver(worker: ControlledWorker, task: any, result: any, error?: string) {
  worker.onmessage?.({ data: { kind: 'result', id: task.id, key: task.key, path: task.path,
    session: task.session, result, error, wallMs: 1, stages: {} } });
}

it('ignores unknown replies and discards late results after a request is cancelled and retried', async () => {
  vi.stubGlobal('Worker', ControlledWorker);
  vi.stubGlobal('navigator', { hardwareConcurrency: 4, deviceMemory: 8 });
  const client = new DevGeometryPreprocessor([], new Map(), () => true);
  try {
    const pending = client.compile('DEV/a.dev', 0, 'a', 0);
    const cancelled = expect(pending).rejects.toMatchObject({name:'AbortError'});
    const original = sentTasks(data => data.kind === 'compile')[0];
    const result = { status:'complete', bytes:new Uint8Array([7]), diagnostics:splitDiagnostics(0) };
    original.worker.onmessage?.({data:null});
    original.worker.onmessage?.({data:{...original.data,kind:'heartbeat',result}});
    deliver(original.worker, {...original.data,path:'DEV/other.dev'}, result);
    expect(client.schedulingSnapshot().active).toBe(1);
    expect(original.worker.terminate).not.toHaveBeenCalled();

    client.cancelTask('a');
    await cancelled;
    const retry = client.compile('DEV/a.dev', 0, 'a', 0);
    const replacement = sentTasks(data => data.kind === 'compile')[1];
    deliver(original.worker, original.data, result);
    deliver(replacement.worker, original.data, result);
    expect(client.schedulingSnapshot().active).toBe(1);
    expect(client.resultPressure.bytes).toBe(0);
    deliver(replacement.worker, replacement.data, result);
    await expect(retry).resolves.toBe(result);
    client.acknowledge('a');
  } finally { client.cancel(); }
});

it('rejects a matching reply that has no transferable compile output or error', async () => {
  vi.stubGlobal('Worker', ControlledWorker);
  vi.stubGlobal('navigator', { hardwareConcurrency: 4, deviceMemory: 8 });
  const client = new DevGeometryPreprocessor([], new Map(), () => true);
  try {
    const pending = client.compile('DEV/a.dev', 0, 'a', 0);
    const rejected = expect(pending).rejects.toThrow('Invalid DEV worker result');
    const { worker, data } = sentTasks(message => message.kind === 'compile')[0];
    deliver(worker, data, { status:'complete', bytes:{byteLength:10}, diagnostics:splitDiagnostics(0) });
    await rejected;
    expect(client.schedulingSnapshot().active).toBe(0);
    expect(client.resultPressure.bytes).toBe(0);
    expect(worker.terminate).toHaveBeenCalledOnce();
  } finally { client.cancel(); }
});

it('runs a large DEV as assembly-subtree parts on the whole pool and merges one template', async () => {
  vi.stubGlobal('Worker', ControlledWorker);
  vi.stubGlobal('navigator', { hardwareConcurrency: 4, deviceMemory: 8 });
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'gim-dev-workers' ? '2' : null, setItem() {}, removeItem() {} });
  const client = new DevGeometryPreprocessor([], new Map(), () => true);
  try {
    const pending = client.compile('DEV/huge.dev', 0, 'key', 0);
    const first = sentTasks(data => data.kind === 'compile')[0];
    const plan = { canonicalDevPath: 'DEV/huge.dev', parts: [
      { key: 'solid:0', referencePaths: ['solid:0/phm:0'], modCount: 12, stlCount: 0, estimatedBytes: 1, mods: [], stls: [] },
      { key: 'solid:1', referencePaths: ['solid:1/phm:0'], modCount: 12, stlCount: 0, estimatedBytes: 1, mods: [], stls: [] },
    ], modCount: 24, stlCount: 0, estimatedBytes: 2 };
    deliver(first.worker, first.data, { status: 'empty', bytes: null, diagnostics: splitDiagnostics(24), plan });
    const parts = sentTasks(data => data.kind === 'compile' && data.key.includes('::part'));
    expect(parts).toHaveLength(2);
    expect(new Set(parts.map(part => part.worker)).size).toBe(2);
    deliver(parts[0].worker, parts[0].data, { status: 'complete', bytes: new Uint8Array([1]), diagnostics: splitDiagnostics(12) });
    deliver(parts[1].worker, parts[1].data, { status: 'complete', bytes: new Uint8Array([2]), diagnostics: splitDiagnostics(12) });
    await Promise.resolve(); await Promise.resolve();
    const merge = sentTasks(data => data.kind === 'merge')[0];
    expect(merge.data.parts).toHaveLength(2);
    deliver(merge.worker, merge.data, { status: 'complete', bytes: new Uint8Array([9, 9]), diagnostics: splitDiagnostics(0) });
    const result = await pending;
    expect(result.bytes).toEqual(new Uint8Array([9, 9]));
    expect(result.diagnostics.discoveredModCount).toBe(24);
    expect(client.diagnostics).toMatchObject({ splitCompiles: 1, splitParts: 2, splitMerges: 1, splitFallbacks: 0 });
    client.acknowledge('key');
  } finally { client.cancel(); }
});

it('falls back once to the monolithic compiler when a split merge fails', async () => {
  vi.stubGlobal('Worker', ControlledWorker);
  vi.stubGlobal('navigator', { hardwareConcurrency: 4, deviceMemory: 8 });
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'gim-dev-workers' ? '2' : null, setItem() {}, removeItem() {} });
  const client = new DevGeometryPreprocessor([], new Map(), () => true);
  try {
    const pending = client.compile('DEV/huge.dev', 0, 'key', 0);
    const first = sentTasks(data => data.kind === 'compile')[0];
    deliver(first.worker, first.data, { status: 'empty', bytes: null, diagnostics: splitDiagnostics(24), plan: { canonicalDevPath: 'DEV/huge.dev', parts: [
      { key: 'a', referencePaths: ['solid:0'], modCount: 12, stlCount: 0, estimatedBytes: 1, mods: [], stls: [] },
      { key: 'b', referencePaths: ['solid:1'], modCount: 12, stlCount: 0, estimatedBytes: 1, mods: [], stls: [] },
    ], modCount: 24, stlCount: 0, estimatedBytes: 2 } });
    const parts = sentTasks(data => data.kind === 'compile' && data.key.includes('::part'));
    deliver(parts[0].worker, parts[0].data, { status: 'complete', bytes: new Uint8Array([1]), diagnostics: splitDiagnostics(12) });
    deliver(parts[1].worker, parts[1].data, { status: 'complete', bytes: new Uint8Array([2]), diagnostics: splitDiagnostics(12) });
    await Promise.resolve(); await Promise.resolve();
    expect(client.resultPressure.bytes).toBe(6); // 2 input bytes, 3x merge reservation
    const merge = sentTasks(data => data.kind === 'merge')[0];
    deliver(merge.worker, merge.data, undefined, 'merge exploded');
    await Promise.resolve(); await Promise.resolve();
    expect(client.resultPressure.bytes).toBe(0);
    const fallback = sentTasks(data => data.kind === 'compile' && data.key.includes('::fallback'))[0];
    expect(fallback.data.noSplit).toBe(true);
    deliver(fallback.worker, fallback.data, { status: 'complete', bytes: new Uint8Array([7]), diagnostics: splitDiagnostics(24) });
    const result = await pending;
    expect(result.bytes).toEqual(new Uint8Array([7]));
    expect(client.diagnostics).toMatchObject({ splitCompiles: 1, splitFallbacks: 1 });
    client.acknowledge('key');
    expect(client.resultPressure.bytes).toBe(0);
  } finally { client.cancel(); }
});
it('releases held split buffers and cancels part workers on project disposal',async()=>{
  vi.stubGlobal('Worker',ControlledWorker);vi.stubGlobal('navigator',{hardwareConcurrency:4,deviceMemory:8});
  const client=new DevGeometryPreprocessor([],new Map(),()=>true);
  const pending=client.compile('DEV/large.dev',0,'large',0);
  const rejection=expect(pending).rejects.toThrow('project switched');
  const first=sentTasks(data=>data.kind==='compile')[0];
  deliver(first.worker,first.data,{status:'empty',bytes:null,diagnostics:splitDiagnostics(2),plan:{
    canonicalDevPath:'DEV/large.dev',parts:[0,1].map(i=>({key:`solid:${i}`,referencePaths:[`solid:${i}/phm:0`],
      modCount:1,stlCount:0,estimatedBytes:1,estimatedInstanceWork:1,mods:[],stls:[]})),
    modCount:2,stlCount:0,estimatedBytes:2,estimatedInstanceWork:2,
  }});
  const part=sentTasks(data=>data.kind==='compile'&&data.key.includes('::part'))[0];
  deliver(part.worker,part.data,{status:'complete',bytes:new Uint8Array(8),diagnostics:splitDiagnostics(1)});
  await Promise.resolve();await Promise.resolve();
  expect(client.resultPressure.bytes).toBe(8);
  client.cancel(new Error('project switched'));await rejection;
  expect(client.resultPressure.bytes).toBe(0);
  expect(client.resultPressure).toMatchObject({splitOwner:null,splitReservationBytes:0,admittedBytes:0});
  expect(ControlledWorker.instances.every(worker=>worker.terminate.mock.calls.length>0)).toBe(true);
});
