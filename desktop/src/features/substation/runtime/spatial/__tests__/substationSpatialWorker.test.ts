import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppState } from '../../../../../app/state.js';
import { SubstationSpatialIndexBuilder, buildSubstationSpatialIndexFromFiles,
  type SubstationSpatialIndexObserver } from '../../../../../gim/ifcSpatialParser.js';
import type { CbmNode } from '../../../../../gim/types.js';
import { buildSubstationSpatialIndexInWorker } from '../substationSpatialWorkerClient.js';
import type { SpatialWorkerRequest, SpatialWorkerResponse } from '../substationSpatialWorker.js';
import { isTauri } from '@desktop/runtime.js';
import{encodeSubstationSpatialCache}from'../../../../../infrastructure/cache/substationSpatialCodec.js';
vi.mock('@desktop/runtime.js',()=>({isTauri:vi.fn(()=>false)}));
vi.mock('../../../../../infrastructure/native/projectFiles.js', () => ({ readCachedEntry:vi.fn(), writeCacheFile:vi.fn() }));

class SpatialWorker {
  static instances:SpatialWorker[]=[];
  static hold=false;
  builder!:SubstationSpatialIndexBuilder;
  onmessage:((event:MessageEvent<SpatialWorkerResponse>)=>void)|null=null;
  onerror:null=null;onmessageerror:null=null;
  terminate=vi.fn(); requests:SpatialWorkerRequest[]=[];
  constructor(){SpatialWorker.instances.push(this);}
  postMessage(input:SpatialWorkerRequest,transfer:Transferable[]=[]){
    const blob=input.type==='model'?input.blob:undefined;
    const request=structuredClone(input.type==='model'?{...input,blob:undefined}:input,{transfer}) as SpatialWorkerRequest;
    if(request.type==='model' && blob)request.blob=blob;
    this.requests.push(request);
    if(SpatialWorker.hold)return;
    queueMicrotask(async ()=>{
      const send=(data:SpatialWorkerResponse)=>this.onmessage?.({data} as MessageEvent<SpatialWorkerResponse>);
      if(request.type==='init'){
        const observer:SubstationSpatialIndexObserver={onModelParsed:profile=>send({type:'diagnostic',event:'onModelParsed',profile})};
        this.builder=new SubstationSpatialIndexBuilder(request.tree,request.relations,observer);
      } else if(request.type==='model'){
        send({type:'diagnostic',event:'onModelRead',profile:request.read});
        const bytes=request.blob ? await request.blob.arrayBuffer() : request.bytes;
        this.builder.addIfcModel(request.entry,request.text??(bytes?new TextDecoder().decode(bytes):null),request.read.bytes);
      } else {const index=this.builder.finalize(),cache=request.cacheMetadata?encodeSubstationSpatialCache(index,request.cacheMetadata):undefined;
        send(structuredClone({type:'complete',requestId:request.requestId,index,...(cache?{cache}:{})},{transfer:cache?.bytes?[cache.bytes.buffer]:[]}));return;}
      send({type:'ready',requestId:request.requestId});
    });
  }
}
const entry={modelId:'model',name:'model',path:'CBM/model.ifc'};
const text="#1=IFCPROJECT('p',#99,'Project',$,$,$,$,(#90),$);\n#2=IFCBUILDINGSTOREY('s',#99,'Floor',$,$,$,$,$,.ELEMENT.,0.);\n#10=IFCWALL('wall',#99,'Wall',$,$,$,$,$,$);\n#20=IFCRELAGGREGATES('r1',#99,$,$,#1,(#2));\n#21=IFCRELCONTAINEDINSPATIALSTRUCTURE('r2',#99,$,$,(#10),#2);";
const tree:CbmNode={path:'CBM/wall.cbm',name:'Wall',entityName:'F4System',children:[],famPath:'',devPath:'',ifcFile:'model.ifc',ifcGuid:'wall',classifyName:'',transformMatrix:'',systemNames:[],devSymbolName:'',devType:'',devExpanded:false};
beforeEach(()=>{SpatialWorker.instances=[];SpatialWorker.hold=false;vi.mocked(isTauri).mockReturnValue(false);vi.stubGlobal('Worker',SpatialWorker);});
afterEach(()=>{vi.unstubAllGlobals();});

function owner() {
  const state = new AppState();
  const scope = state.sessionScope(state.activateProject(7, 'source-a'));
  return { state, scope };
}

it('ignores a duplicate ready reply after the worker has received the next command', async () => {
  SpatialWorker.hold = true;
  const { scope } = owner();
  const aborted = expect(
    buildSubstationSpatialIndexInWorker(new Map(), [entry], tree, [], {}, scope),
  ).rejects.toMatchObject({ name: 'AbortError' });
  const [worker] = SpatialWorker.instances;
  const { requestId } = worker.requests[0];
  const reply = { data: { type: 'ready', requestId } } satisfies { data: SpatialWorkerResponse };
  try {
    worker.onmessage?.(reply as MessageEvent<SpatialWorkerResponse>);
    await vi.waitFor(() => expect(worker.requests).toHaveLength(2));
    worker.onmessage?.(reply as MessageEvent<SpatialWorkerResponse>);
    await Promise.resolve();
    expect(worker.requests.map((command) => command.type)).toEqual(['init', 'model']);
  } finally {
    scope.dispose();
    await aborted;
  }
});

it('worker transport preserves the full spatial graph, Maps, direct links and per-file error isolation',async()=>{
  const files=new Map([['cbm/MODEL.IFC',new File([text],'model.ifc')],['CBM/broken.ifc',{arrayBuffer:async()=>{throw new Error('disk failed');},size:123} as unknown as File]]);
  const entries=[entry,{...entry,modelId:'broken',path:'CBM/broken.ifc'},{...entry,modelId:'missing',path:'CBM/missing.ifc'}];
  const expected=await buildSubstationSpatialIndexFromFiles(files,entries,tree);
  const read=vi.fn(),parsed=vi.fn();
  const actual=await buildSubstationSpatialIndexInWorker(files,entries,tree,[],{onModelRead:read,onModelParsed:parsed},owner().scope);
  expect(actual).toEqual(expected);
  const modelRequest=SpatialWorker.instances[0].requests.find(row=>row.type==='model');
  expect(modelRequest?.type==='model' && modelRequest.blob).toBeInstanceOf(Blob);
  expect(modelRequest?.type==='model' && modelRequest.bytes).toBeNull();
  expect(actual.nodeByKey).toBeInstanceOf(Map);
  expect(actual.linksByCbmPath.get(tree.path)?.confidence).toBe('confirmed');
  expect(read).toHaveBeenCalledTimes(3);expect(read.mock.calls[1][0].error).toBe('disk failed');
  expect(parsed).toHaveBeenCalled();
  expect(SpatialWorker.instances[0].terminate).toHaveBeenCalledTimes(1);
});

it('invalidating one project releases its Spatial worker without cancelling a different owner', async () => {
  SpatialWorker.hold=true;
  const first = owner();
  const other = owner();
  const onModelRead = vi.fn();
  const start = (scope: typeof first.scope) =>
    buildSubstationSpatialIndexInWorker(new Map(), [], null, [], { onModelRead }, scope);
  const abandoned = expect(start(first.scope)).rejects.toMatchObject({ name: 'AbortError' });
  const pending = expect(start(other.scope)).rejects.toMatchObject({ name: 'AbortError' });
  const firstWorker = SpatialWorker.instances[0];
  const receive = firstWorker.onmessage;
  try {
    first.state.invalidatePendingLoads();
    await abandoned;
    expect(firstWorker.terminate).toHaveBeenCalledOnce();
    expect(SpatialWorker.instances[1].terminate).not.toHaveBeenCalled();
    receive?.({ data: { type: 'diagnostic', event: 'onModelRead', profile: {} } } as MessageEvent);
    expect(onModelRead).not.toHaveBeenCalled();
    await expect(start(first.scope)).rejects.toMatchObject({ name: 'AbortError' });
    expect(SpatialWorker.instances).toHaveLength(2);
  } finally {
    first.scope.dispose();
    other.scope.dispose();
    await pending;
  }
});
it('returns source-bound encoded cache bytes with the same index in the final Worker response',async()=>{
 const encoded=vi.fn(),index=await buildSubstationSpatialIndexInWorker(new Map([['CBM/model.ifc',new File([text],'model.ifc')]]),[entry],tree,[],{},owner().scope,
  {metadata:{sourceSha256:'source-a'},onEncoded:encoded});
 expect(encoded).toHaveBeenCalledOnce();const cache=encoded.mock.calls[0][0];
 expect(JSON.parse(new TextDecoder().decode(cache.bytes)).sourceSha256).toBe('source-a');
 expect(JSON.parse(new TextDecoder().decode(cache.bytes)).objects).toEqual(index.objects);
 const requests=SpatialWorker.instances[0].requests;
 expect(requests[requests.length-1]).toMatchObject({type:'finish',cacheMetadata:{sourceSha256:'source-a'}});
});
it('rejects an encoded-cache observer error immediately and releases the Worker',async()=>{
 const pending=buildSubstationSpatialIndexInWorker(new Map([['CBM/model.ifc',new File([text],'model.ifc')]]),[entry],tree,[],{},owner().scope,
  {metadata:{sourceSha256:'source-a'},onEncoded:()=>{throw Error('observer failed');}});
 await expect(pending).rejects.toThrow('observer failed');expect(SpatialWorker.instances[0].terminate).toHaveBeenCalled();
});

it('unsupported hosts retain the existing parser contract without changing line behavior',async()=>{
  vi.stubGlobal('Worker',undefined);
  const files=new Map([['CBM/model.ifc',new File([text],'model.ifc')]]);
  expect(await buildSubstationSpatialIndexInWorker(files,[entry],tree,[],{},owner().scope))
    .toEqual(await buildSubstationSpatialIndexFromFiles(files,[entry],tree));
});
