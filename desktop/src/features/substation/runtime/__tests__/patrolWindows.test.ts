import { expect,it,vi } from 'vitest';
import {Box3,BoxGeometry,Matrix4,Vector3} from 'three';
import {buildPatrolAsset,type PlacedAsset} from '@gim/patrol-core/collision';
import type {PatrolPose} from '@gim/patrol-core/navigation';
import { PatrolWindows } from '../patrolWindows.js';
import type {IfcRegionalRuntime} from '../../../../viewer/ifcRegionalRuntime.js';

const pos=(x:number,y:number,z:number)=>new Vector3(x,y,z);
const identity=new Matrix4();
function placedBox(id:string,size:number[],center:Vector3,support=false):PlacedAsset {
 const geom=new BoxGeometry(size[0],size[1],size[2]), attr=geom.attributes.position;
 return {id,matrix:identity,inverse:identity,mirror:false,support,asset:buildPatrolAsset([{
 positions:Float32Array.from(attr.array),indices:Uint32Array.from(geom.index!.array),matrix:new Matrix4().makeTranslation(...center.toArray()).toArray()
 }])};
}
it('restores the window view and crosses only its own aperture to supported, unoccupied space',async()=>{
 const windows=new PatrolWindows();
 const wall=placedBox('model#1',[.25,3,.8],pos(0,0,.4)),glass=placedBox('model#2',[.02,1.3,1.5],pos(0,0,1.65));
 const floor=placedBox('floor',[8,8,.1],pos(0,0,-.05),true);floor.surfaceOnly=true;
 for(const [i,row] of [wall,glass].entries()){
   row.asset.displayParts=[{indices:new Uint32Array([0,1,2]),vertices:new Float32Array(18),matrix:identity.toArray(),color:[.2,.6,.8,1]}];
   const windowRole=i?'window':'window-host';
   if(i)row.asset.window={center:[0,0,1.65],normal:[1,0,0],width:1.3,height:1.5,depth:.2};
   windows.add({id:row.id,assetKey:row.id,support:false,matrix:identity,bounds:new Box3(),windowRole,windowHostId:i?1:undefined,sourceIdentity:{path:'model',expressId:i+1,globalId:'g'+i,ifcType:i?'IFCWINDOW':'IFCWALL'}},row);
 }
 const release=vi.fn(),prepare=vi.fn(async()=>release);
 await windows.activate(new Map([['model',{preparePatrolRepresentation:prepare} as unknown as IfcRegionalRuntime]]),new AbortController().signal,()=>{});
 const rows=new Map([wall,glass,floor].map(r=>[r.id,r]));
 const pose:PatrolPose={feet:pos(-.7,0,0),yaw:Math.PI/2,pitch:0,sourceId:'floor'};
 const land=(p:Vector3)=>({...pose,feet:p,sourceId:'floor'});
 expect(windows.cross(glass.id,pose,()=>rows,land)?.feet.x).toBeGreaterThan(.3);
 rows.set(wall.id,placedBox(wall.id,[.25,3,3],pos(0,0,1.5)));
 expect(windows.cross(glass.id,pose,()=>rows,land)).toBeUndefined();
 rows.set(wall.id,wall);
 expect(windows.cross(glass.id,{...pose,yaw:-Math.PI/2},()=>rows,land)).toBeUndefined();
 rows.delete('floor');
 expect(windows.cross(glass.id,pose,()=>rows,land)).toBeUndefined();
 rows.set('floor',floor);rows.set('other',placedBox('other',[.08,3,3],pos(.2,0,1.5)));
 expect(windows.cross(glass.id,pose,()=>rows,land)).toBeUndefined();
 windows.leave();expect(release).toHaveBeenCalledTimes(2);expect(windows.has(glass.id)).toBe(false);
});
