import { expect,it } from "vitest";
import {BoxGeometry,Matrix4,Vector3} from "three";
import { buildPatrolAsset } from "../collision/patrolGeometry.js";
import type { PatrolPart } from "../patrolSpatialAsset.js";

function part(width:number,height:number,depth:number,x:number,alpha:number,role:NonNullable<PatrolPart['display']>['role']='window'):PatrolPart{
  const geom=new BoxGeometry(width,height,depth),p=geom.attributes.position;
  const vertices=new Float32Array(p.count*6);
  for(let i=0;i<p.count;i++) vertices.set([p.getX(i),p.getY(i),p.getZ(i),0,0,1],i*6);
  const matrix=new Matrix4().makeRotationY(Math.PI/6).multiply(new Matrix4().makeTranslation(x,1.5,0)).toArray();
  return {positions:Float32Array.from(p.array),indices:Uint32Array.from(geom.index!.array),matrix,
    display:{role,vertices,color:[.2,.4,.6,alpha]}};
}
it('uses placed window geometry and keeps opaque frame members when inferring missing pane transparency',()=>{
 const panel=part(1.2,1.4,.012,0,1),post=part(.04,1.4,.06,-.63,1);
 const result=buildPatrolAsset([panel,post]);
 expect(result.displayParts!.map(p=>p.color[3])).toEqual([.25,1]);
 expect(panel.display!.color[3]).toBe(1);
 const normal=new Vector3(...result.window!.normal);
 expect(Math.abs(normal.dot(new Vector3(Math.cos(Math.PI/6),Math.sin(Math.PI/6),0)))).toBeLessThan(.04);
 expect(buildPatrolAsset([part(1,1.4,.01,0,.18)]).displayParts![0].color[3]).toBe(.18);
 expect(buildPatrolAsset([part(1,1.4,.01,0,1,'window-frame')]).displayParts![0].color[3]).toBe(1);
 expect(buildPatrolAsset([part(1,1.4,.01,0,1,'window-host')]).window).toBeUndefined();
});
