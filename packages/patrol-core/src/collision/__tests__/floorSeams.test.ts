import { expect,it } from "vitest";
import {Box3,Matrix4,Vector3} from "three";
import {buildPatrolAsset,type PlacedAsset} from "../patrolGeometry.js";
import {solvePatrolStep} from "../patrolStep.js";
function floor(id:string,x0:number,x1:number,z:number): PlacedAsset {
 const positions=Float32Array.of(x0,-1,z,x1,-1,z,x1,1,z,x0,1,z);
 const matrix=new Matrix4();
 const asset=buildPatrolAsset([{positions,indices:Uint32Array.of(0,1,2,0,2,3),matrix:matrix.toArray()}]);
 return {id,matrix,inverse:matrix,mirror:false,support:true,surfaceOnly:true,asset};
}
function step(rows:PlacedAsset[],a:Vector3,b:Vector3){
 const box=new Box3().setFromPoints([a,b]).expandByScalar(2);
 return solvePatrolStep(new Map(rows.map(r=>[r.id,r])),box,a,b);
}
it("walks incrementally across, along and back over a 2 cm level joint",()=>{
 const rows=[floor("left",-1,-.01,0),floor("right",.01,1,0)];
 let at=new Vector3(-.018,0,0);
 for(const [x,y] of [[-.006,0],[0,0],[0,.024],[.006,.036],[.018,.048],[-.004,.05],[-.018,.05]]){
  const to=new Vector3(x,y,0),next=step(rows,at,to);
  expect(next).toHaveProperty("feet",to); at=to;
 }
});
it("requires both sides, the same level and full body clearance",()=>{
 const left=floor("left",-1,-.01,0), a=new Vector3(-.015,0,0),b=new Vector3(0,0,0);
 for(const other of [[],[floor("wide",.035,1,0)],[floor("lower",.01,1,-.12)]]){
  expect(step([left,...other],a,b)).toHaveProperty("reason");
 }
 const wall=floor("wall",-1,1,0);
 wall.matrix=new Matrix4().makeRotationY(Math.PI/2);wall.inverse=wall.matrix.clone().invert();
 wall.support=wall.surfaceOnly=false;
 expect(step([left,floor("right",.01,1,0),wall],a,b)).toHaveProperty("blockerId","wall");
});

it("bridges a measured 80 mm level stair-to-landing joint but preserves ordinary floor holes",()=>{
 const left=floor("top tread",-1,-.04,6.15),right=floor("landing",.04,1,6.15);
 const centre=new Vector3(0,0,6.15);
 expect(step([left,right],centre,centre)).toHaveProperty("reason");
 left.stairs=true;
 const crossing=step([left,right],centre,centre);
 expect("feet" in crossing && crossing.feet.z).toBeCloseTo(6.15,6);
 expect(step([left,floor("other floor",.04,1,5.9)],centre,centre)).toHaveProperty("reason");
});

it("measures an oblique joint across its source edges",()=>{
 const rows=[floor("a",-1,-.0145,0),floor("b",.0145,1,0)];
 const rotation=new Matrix4().makeRotationZ(Math.PI/8);
 for(const row of rows){row.matrix=rotation;row.inverse=rotation.clone().invert();}
 const p=new Vector3(-.002,0,0).applyMatrix4(rotation);
 expect(step(rows,p,new Vector3())).toHaveProperty("feet",new Vector3());
});
