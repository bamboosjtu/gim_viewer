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

// Closed ramp with real vertical end caps. All vertices are in source metres.
function prism(
  id: string,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z: (x: number, y: number) => number,
  angle = 0,
) {
  const xy = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  const positions = Float32Array.from(
    [0, -0.12].flatMap((d) => xy.flatMap(([x, y]) => [x, y, z(x, y) + d])),
  );
  const indices = Uint32Array.from([
    0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2,
    6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0,
  ]);
  const matrix = new Matrix4().makeRotationZ(angle);
  return {
    id,
    matrix,
    inverse: matrix.clone().invert(),
    mirror: false,
    support: true,
    asset: buildPatrolAsset([
      { positions, indices, matrix: new Matrix4().toArray() },
    ]),
  };
}
function traverse(rows: PlacedAsset[], start: Vector3, end: Vector3) {
  let p = start.clone();
  const delta = end.clone().sub(start).setZ(0);
  const n = Math.ceil(delta.length() / 0.024);
  for (let i = 0; i < n; i++) {
    const hit = step(rows, p, p.clone().addScaledVector(delta, 1 / n));
    if (!("feet" in hit)) return { ...hit, lastFeet: p.toArray() };
    p = hit.feet;
  }
  return { feet: p };
}
it.each([
  [0.1, 0, 0],
  [0.12, 0.05, 0.53],
  [0.11, -0.04, -0.61],
  [0, 0, 0.78],
])(
  "traverses a solid ramp and a matching deck both ways (gap=%f, rise=%f, angle=%f)",
  (gap, rise, angle) => {
    const crossfall = 0.01;
    const ramp = prism(
      "ramp",
      -1,
      0,
      -1,
      1,
      (x, y) => x * 0.15 + y * crossfall,
      angle,
    );
    const landing = prism(
      "deck",
      gap,
      1,
      -1,
      1,
      (_x, y) => rise + y * crossfall,
      angle,
    );
    const a = new Vector3(
      -0.45,
      -0.1,
      -0.45 * 0.15 - 0.1 * crossfall,
    ).applyMatrix4(ramp.matrix);
    const b = new Vector3(0.47, 0.11, rise + 0.11 * crossfall).applyMatrix4(
      ramp.matrix,
    );
    for (const [from, to] of [
      [a, b],
      [b, a],
    ]) {
      const h = traverse([ramp, landing], from, to);
      expect(h, JSON.stringify(h)).toHaveProperty("feet");
      if ("feet" in h) expect(h.feet.distanceTo(to)).toBeLessThan(1e-5);
    }
  },
);
it("permits small height mismatches at ordinary narrow seams and stair landings", () => {
  for (const [gap, stairs] of [
    [0.025, false],
    [0.08, true],
  ] as const) {
    const left = floor("a", -1, 0, 0),
      right = floor("b", gap, 1, 0.04);
    left.stairs = stairs;
    const a = new Vector3(-0.4, 0, 0),
      b = new Vector3(0.4, 0, 0.04);
    for (const [from, to] of [
      [a, b],
      [b, a],
    ])
      expect(traverse([left, right], from, to)).toHaveProperty(
        "feet",
        expect.objectContaining({ z: expect.closeTo(to.z, 5) }),
      );
  }
});
it("requires a reachable, overlapping end joint and full standing clearance", () => {
  const ramp = prism("ramp", -1, 0, -1, 1, (x) => 0.1 * x);
  const a = new Vector3(-0.4, 0, -0.04),
    b = new Vector3(0.45, 0, 0);
  for (const [gap, rise] of [
    [0.14, 0],
    [0.1, 0.065],
  ]) {
    expect(
      traverse([ramp, prism("deck", gap, 1, -1, 1, () => rise)], a, b),
    ).toHaveProperty("reason");
  }
  expect(traverse([ramp], a, b)).toHaveProperty("reason");
  const lip = prism("corner", 0.1, 1, -0.02, 0.02, () => 0);
  expect(traverse([ramp, lip], a, b)).toHaveProperty("reason");
  const side = prism("side", -1, 0, 1.1, 2, (x) => 0.1 * x);
  expect(
    traverse(
      [ramp, side],
      new Vector3(-0.4, 0.7, -0.04),
      new Vector3(-0.4, 1.4, -0.04),
    ),
  ).toHaveProperty("reason");
  const deck = prism("deck", 0.1, 1, -1, 1, () => 0);
  for (const wall of [
    prism("rail", 0.05, 0.1, -1, 1, () => 1),
    prism("ceiling", -0.15, 0.3, -1, 1, () => 1.55),
  ]) {
    wall.support = false;
    expect(traverse([ramp, deck, wall], a, b)).toHaveProperty(
      "blockerId",
      wall.id,
    );
  }
});
