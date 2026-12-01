import { expect, it } from "vitest";
import { Matrix4, Raycaster, Vector3, Scene } from "three";
import type { SourceGeometryOccurrence } from "@gim/gim-sdk/geometry";
import type { DevTemplate } from "../../geometry/devTemplate";
import { DevDrawGroup } from "../devDrawGroups";
import { SceneBinding } from "../sceneBinding";

const identity = new Matrix4().toArray();
const mesh = {positions:new Float32Array([0,0,0,2,0,0,0,2,0]),
  normals:new Float32Array([0,0,1,0,0,1,0,0,1])};
function root(id:string, matrix=new Matrix4()):SourceGeometryOccurrence {
  return {id,sourceId:id,sourceContextId:id,devPath:"x.dev",name:id,placementMatrix:matrix.toArray()};
}
it("picks a visible instance by occurrence, including a reflected placement",()=>{
  const template:DevTemplate={path:"x.dev",lod:0,parts:[{meshKey:"leaf",assemblyPath:"sub:6/solid:0",matrix:identity}],
    meshes:new Map([["leaf",mesh]]),bytes:72,retryable:false,visited:1,diagnostics:[],missing:0};
  const mirrored=new Matrix4().makeScale(-1,1,1).setPosition(10,0,0);
  const group=new DevDrawGroup(template,[root("a"),root("b",new Matrix4().makeTranslation(4,0,0)),root("c",mirrored)]);
  const scene=new Scene();scene.add(group.object);
  scene.updateMatrixWorld(true);
  const ray=(x:number)=>new Raycaster(new Vector3(x,.35,4),new Vector3(0,0,-1));
  expect(group.meshCount).toBe(2);
  expect(group.pick(ray(4.35))?.identity.root).toBe("b");
  expect(group.pick(ray(9.65))?.identity).toEqual({root:"c",assembly:"sub:6/solid:0"});
  group.update(id=>id.root==="c",true);
  expect(group.pick(ray(4.35))).toBeUndefined();
  expect(group.pick(ray(9.65))?.identity.root).toBe("c");
  group.dispose();
  expect(scene.children).toHaveLength(0);
});
it("resolves a child against the exact assembly address with no sibling aliasing",()=>{
  const plan=new SceneBinding({kind:"equipment",roots:[],ifcPaths:[],diagnostics:[],
    bindings:[{kind:"dev",devPath:"x.dev",rootOccurrence:"root",assemblyPath:"sub:6",sourceId:"root/sub:6"}],
    membership:{entities:[],pending:[],memberships:[]},ownerRows:new Map(),
    sourceRows:new Map([["root/sub:6",{view:"assembly",key:"root/sub:6",title:"A",sourceId:"root/sub:6"}]])});
  expect(plan.pick({root:"root",assembly:"sub:6/solid:0/solid:0"})?.key).toBe("root/sub:6");
  expect(plan.pick({root:"root",assembly:"sub:16/solid:0"})).toBeUndefined();
});
