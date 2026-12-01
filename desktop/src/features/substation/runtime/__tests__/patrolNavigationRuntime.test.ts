import { describe, it, expect, vi } from 'vitest';
import { Box3, Matrix4, Vector3 } from 'three';
import { PatrolNavigationRuntime } from '../patrolNavigationRuntime.js';
import { DEV_SHAPE_POLICY } from '../../../../infrastructure/cache/devLodIdentity.js';
import type { AppState } from '../../../../app/state.js';
import type { ProjectLoadSession } from '../../../../shared/projectSession.js';
import type { PatrolPart, PatrolSource } from '@gim/patrol-core/navigation';

import { UnsupportedPatrolSourceError } from '@gim/patrol-core/spatial';
import * as cache from '../../../../infrastructure/cache/navigation/patrolCache.js';
import { PatrolAssetBuilder } from '../../../../infrastructure/workers/patrolAssetBuilder.js';

const records = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../../../../infrastructure/cache/navigation/patrolCache.js', async (actual) => ({
  ...await actual<typeof import('../../../../infrastructure/cache/navigation/patrolCache.js')>(),
  enterPatrolCache: async () => {},
  discardPatrolEntry: async (domain:string,key:string) => {records.delete(domain+key);},
  readPatrolCache: async (domain: string, key: string) => records.get(domain + key),
  writePatrolCache: async (domain: string, key: string, value: unknown) => {
    records.set(domain + key, value);
    return true;
  },
}));
vi.mock('../../../../infrastructure/workers/patrolAssetBuilder.js', async () => {
  const { buildPatrolAsset } =
    await import('@gim/patrol-core/collision');
  return {
    PatrolAssetBuilder: class {
      async build(parts: PatrolPart[]) {
        return buildPatrolAsset(parts);
      }
      dispose() {}
    },
  };
});
const identity = new Matrix4();
function source(
  id: string,
  bounds: Box3,
  support: boolean,
  load: PatrolSource['load'],
): PatrolSource {
  return { id, assetKey: id, bounds, matrix: identity, support, load };
}
function fixture(
  id: string,
  sources: PatrolSource[],
  unknown: string[] = [],
  occurrences = [{ id: 'dev', name: '' }],
  ifc?: {path: string; bindPatrolDoor: ReturnType<typeof vi.fn>},
) {
  const session = { sourceSha256: id, geometryToken: 1 } as ProjectLoadSession;
  const state = {
    geometryLoadToken: 1,
    ifc: { regionalRuntimes: new Map(ifc ? [[1, {bindPatrolDoor: ifc.bindPatrolDoor, patrolSource: async () => ({products: [], unknown: []})}]] : []) },
    currentIfcEntries: ifc ? [{modelId: 1, path: ifc.path}] : [],
    projectSourceToViewerMatrix: identity,
    sourceGeometry: { catalog: { occurrences } },
    deviceLodRuntime: { patrolDirectory: async () => ({ sources, unknown }) },
    isCurrentSession: () => true,
  } as unknown as AppState;
  return new PatrolNavigationRuntime(state, session);
}
const p = (x: number, y: number, z = 0) => new Vector3(x, y, z);
const slab = () =>
  source('floor', new Box3(p(0, 0), p(8, 8)), true, async () => [
    {
      positions: new Float32Array([0, 0, 0, 8, 0, 0, 0, 8, 0, 8, 8, 0]),
      indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
      matrix: identity.toArray(),
    },
  ]);
describe('source coverage and navigation cache', () => {
  it('uses real ground on the gate approach and can use the inner side if the outside is unmodelled', async () => {
    const gate = source('gate', new Box3(p(0.5, 2, 3.5), p(0.8, 6, 3.8)), false, async () => [
      {
        positions: new Float32Array([0.5, 2, 3.5, 0.5, 6, 3.5, 0.5, 6, 3.8]),
        indices: new Uint32Array([0, 1, 2]),
        matrix: identity.toArray(),
      },
    ]);
    const nav = fixture('gate-inside', [slab(), gate], [], [{ id: 'gate', name: '站区大门' }]);
    try {
      const spawn = await nav.stationEntrance(new AbortController().signal);
      expect(spawn?.sourceId).toBe('floor');
      expect(spawn?.feet.x).toBeCloseTo(2.15);
      expect(spawn?.feet.z).toBeCloseTo(0);
      expect(spawn?.yaw).toBeCloseTo(Math.PI / 2);
    } finally {
      nav.dispose();
    }
  });
  it('falls back to user choice for an unlabelled or unsupported gate', async () => {
    const nav = fixture('no-gate', [slab()]);
    try {
      expect(await nav.stationEntrance(new AbortController().signal)).toBeUndefined();
    } finally {
      nav.dispose();
    }
  });

  it('publishes only after all placements have finished and walks across tiles without loading', async () => {
    const floor = slab();
    floor.matrix = new Matrix4().makeScale(2, 1, 1);
    floor.bounds.max.x = 16;
    let finish!: () => void;
    const load = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      throw Error('no triangles');
    });
    const wall = source('wall', new Box3(p(8.01, 5, 0), p(8.12, 6, 2)), false, load);
    const rt = fixture('whole-scene', [floor, wall]);
    const signal = new AbortController().signal;
    const from = p(7.72, 5.1),
      to = p(7.76, 5.1);
    try {
      const preparing = rt.prepareScene(signal);
      await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
      expect(rt.step(from, to)).not.toHaveProperty('feet');
      finish();
      await preparing;
      expect(rt.step(from, to)).toMatchObject({ sourceId: 'floor', estimated: true });
      expect(rt.metrics.unavailableSources).toBe(1);
      expect(rt.step(p(8.01, 4), p(8.04, 4))).toHaveProperty('feet');
      expect(load).toHaveBeenCalledOnce();
    } finally {
      rt.dispose();
    }
  });
  it('prepares obstacles across tiles before movement and retains real collisions', async () => {
    const floor = slab();
    floor.matrix = new Matrix4().makeScale(2, 1, 1);
    floor.bounds.max.x = 16;
    const distant = source(
      'distant',
      new Box3(p(12, 7), p(13, 7.5, 1)),
      false,
      vi.fn(async () => {
        throw Error('missing');
      }),
    );
    const wall = source(
      'wall',
      new Box3(p(8.1, 3), p(8.1, 5, 2)),
      false,
      vi.fn(async () => [
        {
          matrix: identity.toArray(),
          positions: new Float32Array([8.1, 3, 0, 8.1, 5, 0, 8.1, 4, 2]),
          indices: new Uint32Array([0, 1, 2]),
        },
      ]),
    );
    const rt = fixture('whole-collision', [floor, wall, distant]),
      signal = new AbortController().signal;
    try {
      await rt.prepareScene(signal);
      expect(wall.load).toHaveBeenCalledTimes(1);
      expect(distant.load).toHaveBeenCalledOnce();
      expect(rt.step(p(7.82, 4), p(7.86, 4))).toMatchObject({
        reason: expect.stringContaining('受阻'),
      });
      expect(rt.step(p(8, 2), p(8.05, 2))).toHaveProperty('feet');
    } finally {
      rt.dispose();
    }
  });
  it('stands on and climbs a tread narrower than the body diameter', async () => {
    const tread = source('next-tread', new Box3(p(1, 0, 0), p(1.32, 3, 0.167)), true, async () => [
      {
        matrix: identity.toArray(),
        positions: new Float32Array([
          1, 0, 0.167, 1.32, 0, 0.167, 1.32, 3, 0.167, 1, 3, 0.167, 1, 0, 0, 1, 3, 0,
        ]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3, 4, 0, 3, 4, 3, 5]),
      },
    ]);
    const runtime = fixture('narrow-tread', [slab(), tread]);
    const start = p(0.8, 1);
    await runtime.prepareScene(new AbortController().signal);
    expect(runtime.step(start, start)).toMatchObject({ sourceId: 'floor' });
    const step = runtime.step(p(0.99, 1), p(1.01, 1));
    expect(step).toMatchObject({ sourceId: 'next-tread' });
    if ('feet' in step) expect(step.feet.z).toBeCloseTo(0.167);
    runtime.dispose();
  });
  it('allows a solid tread with an attached nosing but rejects a detached underside', async () => {
    for (const connected of [true, false]) {
      const part = source('tread', new Box3(p(1, 0, 0.15), p(1.32, 3, 0.17)), true, async () => [
        {
          matrix: identity.toArray(),
          positions: new Float32Array([
            1, 0, 0.17, 1.32, 0, 0.17, 1.32, 3, 0.17, 1, 3, 0.17, 1, 0, 0.15, 1.32, 0, 0.15, 1.32,
            3, 0.15, 1, 3, 0.15,
          ]),
          indices: new Uint32Array([
            0,
            1,
            2,
            0,
            2,
            3,
            4,
            7,
            5,
            5,
            7,
            6,
            ...(connected ? [0, 3, 4, 4, 3, 7, 1, 5, 2, 2, 5, 6] : []),
          ]),
        },
      ]);
      const rt = fixture('nosing-' + connected, [slab(), part]);
      try {
        const foot = p(0.82, 1);
        await rt.prepareScene(new AbortController().signal);
        expect(rt.step(foot, foot)).toHaveProperty(connected ? 'feet' : 'reason');
      } finally {
        rt.dispose();
      }
    }
  });
  it('blocks an unrelated low fin in the same mesh as a reachable tread', async () => {
    const step = source('stairs-with-fin', new Box3(p(0.7, 0), p(1.4, 3, 0.2)), true, async () => [
      {
        matrix: identity.toArray(),
        positions: new Float32Array([
          1, 0, 0.2, 1.4, 0, 0.2, 1.4, 3, 0.2, 1, 3, 0.2, 0.82, 0.9, 0, 0.82, 1.1, 0, 0.82, 1, 0.12,
        ]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6]),
      },
    ]);
    const rt = fixture('low-fin', [slab(), step]);
    try {
      await rt.prepareScene(new AbortController().signal);
      expect(rt.step(p(0.75, 1), p(0.8, 1))).toHaveProperty('reason');
      expect(rt.step(p(0.99, 1), p(1.01, 1))).toHaveProperty('reason');
      expect(rt.step(p(1.01, 1, 0.2), p(0.99, 1, 0.2))).toHaveProperty('reason');
      expect(rt.step(p(0.99, 2), p(1.01, 2))).toHaveProperty('feet');
    } finally {
      rt.dispose();
    }
  });
  it.each([true, false])(
    'retains estimated coverage on cold and warm entry (support %s)',
    async (support) => {
      const member = source('steel', new Box3(p(3, 3), p(4, 4, 0.1)), support, async () => [
        {
          matrix: identity.toArray(),
          positions: new Float32Array([3, 3, 0, 4, 3, 0, 3, 4, 0]),
          indices: new Uint32Array([0, 1, 2]),
        },
      ]);
      if (support) member.estimatedSteelSections = 1;
      else { member.approximate = true; member.estimatedGeometryCount = 1; member.approximationReasons = { 'MOD/1.mod': ['Wire / preview-only'] }; }
      const key = 'estimated-' + support;
      for (const hits of [0, 1]) {
        const rt = fixture(key, [slab(), member]);
        try {
          await rt.prepareScene(new AbortController().signal);
          expect(rt.metrics.fromCache).toBe(Boolean(hits));
          expect(rt.metrics.persisted).toBe(true);
          expect(rt.step(p(3, 3), p(3, 3))).toMatchObject({ estimated: true, sourceId: 'floor' });
          expect(rt.step(p(1, 1), p(1, 1))).not.toHaveProperty('estimated', true);
        } finally {
          rt.dispose();
        }
      }
    },
  );
  it('uses actual support in a partially represented scene', async () => {
    const gap = source('failed-equipment', new Box3(p(3, 3), p(4, 4, 2)), false, async () => {
      throw Error('missing triangles');
    });
    const runtime = fixture('partial', [slab(), gap]),
      signal = new AbortController().signal;
    await runtime.prepareScene(signal);
    expect(runtime.step(p(1, 1), p(1.2, 1))).toMatchObject({ sourceId: 'floor' });
    expect(runtime.step(p(2.5, 3.5), p(3.1, 3.5))).toMatchObject({ sourceId: 'floor', estimated: true });
    expect(runtime.step(p(7.99, 8.4), p(7.99, 8.4))).toMatchObject({ reason: '无连续落脚面' });
    const manifest = [...records].find(
      ([key]) => key.startsWith('coveragepartial') && key.endsWith('/scene-v1'),
    );
    expect(manifest?.[1]).toMatchObject({ unavailable: [] });
    runtime.dispose();
  });
  it.each(['load', 'worker', 'no-storage'] as const)(
    'repairs only the failed template on re-entry (%s)',
    async (kind) => {
      const floor = slab(),
        floorLoad = vi.spyOn(floor, 'load');
      const sample = slab();
      sample.id = sample.assetKey = 'recoverable';
      sample.support = false;
      sample.bounds = new Box3(p(3, 3), p(4, 4, 2));
      const load = vi.spyOn(sample, 'load');
      const stable = source(
        'unsupported',
        new Box3(p(6, 6), p(7, 7, 2)),
        false,
        vi.fn(async () => {
          throw new UnsupportedPatrolSourceError('confirmed unsupported source');
        }),
      );
      const write =
        kind === 'no-storage'
          ? vi.spyOn(cache, 'writePatrolCache').mockResolvedValue(false)
          : undefined;
      const builder = PatrolAssetBuilder.prototype.build;
      let failBuild = true;
      const worker =
        kind === 'worker'
          ? vi
              .spyOn(PatrolAssetBuilder.prototype, 'build')
              .mockImplementation(async function (parts) {
                if (parts[0].positions[0] === 3 && failBuild) {
                  failBuild = false;
                  throw Error('worker out of memory');
                }
                return builder.call(this, parts);
              })
          : undefined;
      load.mockImplementation(async () => [
        {
          positions: new Float32Array([3, 3, 0, 4, 3, 0, 3, 4, 0]),
          indices: new Uint32Array([0, 1, 2]),
          matrix: identity.toArray(),
        },
      ]);
      if (kind !== 'worker') load.mockRejectedValueOnce(Error('temporary source read failure'));
      const id = 'retry-' + kind,
        sources = [floor, sample, stable],
        signal = new AbortController().signal;
      let rt = fixture(id, sources);
      try {
        await rt.prepareScene(signal);
        expect(rt.step(p(3, 3), p(3.1, 3))).toMatchObject({ sourceId: 'floor', estimated: true });
        expect(rt.metrics.assetBuilds).toBe(1);
        rt.leave();
        if (kind !== 'no-storage') {
          rt.dispose();
          rt = fixture(id, sources);
        }
        await rt.prepareScene(signal);
        expect(rt.metrics.fromCache).toBe(false); // This entry repaired a missing template.
        expect(rt.step(p(3, 3), p(3.1, 3))).toHaveProperty('feet');
        expect(rt.step(p(6, 6), p(6.1, 6))).toMatchObject({ sourceId: 'floor', estimated: true });
        rt.leave();
        await rt.prepareScene(signal);
        expect(rt.metrics.fromCache).toBe(kind !== 'no-storage'); // Memory reuse alone is not a manifest hit.
        expect(floorLoad).toHaveBeenCalledTimes(1);
        expect(stable.load).toHaveBeenCalledTimes(1);
        expect(load).toHaveBeenCalledTimes(2);
      } finally {
        rt.dispose();
        write?.mockRestore();
        worker?.mockRestore();
      }
    },
  );
  it('finds the gate even when some baked assets are unavailable', async () => {
    const gate = source('gate', new Box3(p(0.5, 2, 3.5), p(0.8, 6, 3.8)), false, async () => [
      {
        positions: new Float32Array([0.5, 2, 3.5, 0.5, 6, 3.5, 0.5, 6, 3.8]),
        indices: new Uint32Array([0, 1, 2]),
        matrix: identity.toArray(),
      },
    ]);
    const load = vi.fn(async () => {
      throw Error('irrelevant geometry');
    });
    const remote = source('equipment', new Box3(p(5, 6), p(7, 7, 2)), false, load);
    const rt = fixture(
      'gate-local',
      [slab(), gate, remote],
      ['unlocated-cabinet'],
      [{ id: 'gate', name: '站区大门' }],
    );
    try {
      const spawn = await rt.stationEntrance(new AbortController().signal);
      expect(spawn).toMatchObject({ sourceId: 'floor' });
      expect(rt.unknownSourceCount).toBe(1);
      expect(rt.step(spawn!.feet, spawn!.feet.clone().add(p(0.03, 0)))).toMatchObject({
        sourceId: 'floor',
      });
      expect(load).toHaveBeenCalledOnce();
      expect(rt.step(p(7.99, 8.4), p(7.99, 8.4))).toMatchObject({ reason: '无连续落脚面' });
    } finally {
      rt.dispose();
    }
  });

  it('retains an actual preview-only template on both entrances when the directory has no estimate',async()=>{
    const floor=slab();
    const load=floor.load;
    floor.load=async signal=>(await load(signal)).map(p=>({...p,previewShapes:['CurveCable:preview-only']}));
    for(const cached of [false,true]){
      const rt=fixture('mesh-quality',cached?[]:[floor]);
      await rt.prepareScene(new AbortController().signal);
      expect(rt.metrics.fromCache).toBe(cached);
      expect(rt.step(p(2,2),p(2,2))).toMatchObject({estimated:true,sourceId:'floor'});rt.dispose();
    }
  });
  it('uses the Z-up IFC hinge with web-ifc Y-up vertices on cold and cached entry',async()=>{
    const leaf=source('ifc#1',new Box3(p(2,3,0),p(2,3.9,2)),false,async()=>[{
      matrix:identity.toArray(),positions:new Float32Array([2,0,-3,2,0,-3.9,2,2,-3.9]),indices:new Uint32Array([0,1,2])
    }]);
    leaf.matrix=new Matrix4().makeRotationX(Math.PI/2);
    leaf.door={sourceId:'1',leafRepresentationId:'7',hingePosition:[2,3,0],hingeAxis:[0,0,1],closedTip:[2,3.9,0],radius:.9,openAngle:Math.PI/2,closedAngle:0,evidence:['IFCDOOR']};
    leaf.doorAddress={path:'example.ifc',expressId:1};
    for (const warm of [false,true]) {
      const rt=fixture('door-space',warm?[]:[slab(),leaf]);await rt.prepareScene(new AbortController().signal);
      expect(rt.metrics.fromCache).toBe(warm);expect(rt.nearestInteraction(p(2,2),0)).toBe(leaf.id);
      rt.dispose();
    }
  });
  it('rebuilds invalid cached bounds and invalid BVH children from their owning sources',async()=>{
    const floor=slab(),signal=new AbortController().signal;
    const id='cache-repair', cold=fixture(id,[floor]); await cold.prepareScene(signal);cold.dispose();
    const manifest=[...records].find(([key])=>key.startsWith('coverage'+id) && key.endsWith('/scene-v1'))![1] as {sources:{bounds:number[]}[]};
    manifest.sources[0].bounds=[NaN];
    const asset=[...records].find(([key])=>key.startsWith('assets'+id))![1] as {nodes:{left?:number}[]};
    asset.nodes[0].left=0;
    const repair=fixture(id,[floor]);
    await repair.prepareScene(signal);
    expect(repair.metrics.fromCache).toBe(false);
    expect(repair.metrics.assetBuilds).toBe(1);
    expect(repair.step(p(2,2),p(2,2))).toMatchObject({sourceId:'floor'});
    repair.dispose();
  });
  it('loads a warm scene without consulting the source directory or rebuilding the mesh', async () => {
    const signal = new AbortController().signal;
    const f = slab(),
      load = vi.spyOn(f, 'load');
    for (const [pass, hits] of [0, 0, 1].entries()) {
      const rt = fixture('warm', hits ? [] : [f]);
      await rt.prepareScene(signal);
      expect(rt.metrics.fromCache).toBe(Boolean(hits));
      expect(rt.metrics.assetBuilds).toBe(1 - hits);
      expect(rt.step(p(2, 2), p(2, 2))).toMatchObject({ sourceId: 'floor' });
      rt.dispose();
      if (pass === 0) {
        const current = [...records].filter(([key]) => key.includes('warm/') && key.includes(DEV_SHAPE_POLICY));
        expect(current.length).toBeGreaterThan(0);
        for (const [key,value] of current) {
          records.set(key.replace(DEV_SHAPE_POLICY,'open-steel-section-v1+sdk-box-cylinder-project-column-major-v1'), value);
          records.delete(key);
        }
      }
    }
    expect(load).toHaveBeenCalledTimes(2);
  });
});

it('finishes each resident IFC before another is admitted and counts shared placements once each',async()=>{
 const order:string[]=[];const projects=['A','B','A','B'];const rows=projects.map((model,i)=>{const row=slab(),read=row.load;return {...row,id:'part'+i,assetKey:'part'+i,residentModel:model,load:async(s:AbortSignal)=>{order.push(model);return read(s);}};});
 rows.push({...rows[0],id:'another occurrence'});
 const runtime=fixture('grouped-model-test',rows);const counts:number[]=[];
 try{await runtime.prepareScene(new AbortController().signal,(_msg,done)=>{if(done!==undefined)counts.push(done);});
 expect(order).toEqual(['A','A','B','B']);expect(counts[counts.length-1]).toBe(5);}
 finally{runtime.dispose();}
});

it('keeps the supported centre path under a low landing when the leading footprint already overlaps the next tread',async()=>{
 const flat=(id:string,lo:number,hi:number,z:number,support:boolean)=>source(id,new Box3(p(lo,0,z),p(hi,3,z)),support,async()=>[{positions:Float32Array.from([lo,0,z,hi,0,z,hi,3,z,lo,3,z]),indices:Uint32Array.from([0,1,2,0,2,3]),matrix:identity.toArray()}]);
 const rt=fixture('low-landing-centre',[slab(),flat('step',1,1.4,.2,true),flat('canopy',0,.8,1.83,false)]);
 try{await rt.prepareScene(new AbortController().signal);expect(rt.step(p(.75,1),p(.8,1))).toMatchObject({feet:p(.8,1,0),sourceId:'floor'});}
 finally{rt.dispose();}
});

it('retains two leaf addresses when mapped parts reuse the same source geometry ID',async()=>{
 const {appendPatrolProduct}=await import('../patrolIfcSources.js');const rows:PatrolSource[]=[];
 const motion={sourceId:'',leafRepresentationId:'19',hingePosition:[0,0,0],closedTip:[1,0,0],hingeAxis:[0,0,1],radius:1,closedAngle:0,openAngle:1.57,evidence:['preview-swing']} as const;
 const part={parts:[0],bounds:[0,0,0,1,.05,2],motion};
 appendPatrolProduct(rows,{patrolSource:vi.fn()} as any,'dir/leaf/site.ifc','dir/leaf/site.ifc#5',{expressId:5,globalId:'g',type:'IFCGATE',label:'平开大门',bounds:[0,0,0,2,.05,2],allPartsMovable:true,leaves:[part,{...part,parts:[1]}]} as any,new Box3(p(0,0),p(2,1,2)),identity);
 expect(rows.map(r=>r.id)).toEqual(['dir/leaf/site.ifc#5/leaf/0','dir/leaf/site.ifc#5/leaf/1']);expect(rows.map(r=>r.door?.sourceId)).toEqual(rows.map(r=>r.id));
});

it('opens both mapped leaves near the gate, keeps the frame solid and closes only into an empty doorway', async () => {
  const path = 'site.ifc';
  function panel(id: string, lo: number, hi: number) {
    return source(id, new Box3(p(lo, 3), p(hi, 3, 2)), false, async () => [{
      matrix: identity.toArray(), indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
      positions: Float32Array.from([lo, 3, 0, hi, 3, 0, hi, 3, 2, lo, 3, 2]),
    }]);
  }
  const leaves = [0, 1].map(i => {
    const leaf = panel(path + '#42/leaf/' + i, i + 1, i + 2);
    leaf.door = {sourceId: leaf.id, leafRepresentationId: '7', hingePosition:[i ? 3 : 1, 3, 0],
      hingeAxis:[0, 0, 1], closedTip:[2, 3, 0], radius:1, closedAngle:0, openAngle:Math.PI/2,
      evidence:['paired-swing-gate', 'preview-swing']};
    leaf.doorAddress = {path, expressId:42, parts:[i]};
    return leaf;
  });
  const close = vi.fn(), bindPatrolDoor = vi.fn(async () => ({close,pose:vi.fn()}));
  const rt = fixture('passable-pair', [slab(), ...leaves, panel('post', 3, 3.5)], [], undefined, {path, bindPatrolDoor});
  const signal = new AbortController().signal;
  let draw:FrameRequestCallback=()=>{};
  vi.stubGlobal('requestAnimationFrame',(cb:FrameRequestCallback)=>{draw=cb;return 1});
  vi.stubGlobal('cancelAnimationFrame',()=>{});
  const cross = (x: number) => rt.step(p(x, 2.8), p(x, 3.2));
  try {
    await rt.prepareScene(signal);
    expect(cross(1.5)).toMatchObject({blockerId:leaves[0].id});
    expect(cross(2.5)).toMatchObject({blockerId:leaves[1].id});
    expect(await rt.toggleDoor(leaves[0].id, p(1.5, 2.72), signal)).toBe('门已开启');
    expect(cross(1.5)).toHaveProperty('blockerId');
    draw(performance.now()+500);
    expect(cross(1.5)).toHaveProperty('feet');
    expect(cross(2.5)).toHaveProperty('feet');
    expect(cross(3.25)).toMatchObject({blockerId:'post'});

    expect(close).not.toHaveBeenCalled();
    expect(await rt.toggleDoor(leaves[0].id, p(1.5,3), signal)).toBe('请走出门洞后关门');
    expect(cross(1.5)).toHaveProperty('feet');
    expect(await rt.toggleDoor(leaves[1].id,p(2,4),signal)).toBe('门已关闭');
    draw(performance.now()+500);
    expect(cross(1.5)).toMatchObject({blockerId:leaves[0].id});
    expect(cross(2.5)).toMatchObject({blockerId:leaves[1].id});
    await rt.toggleDoor(leaves[1].id,p(2,4),signal);
    rt.leave();
    expect(close).toHaveBeenCalledTimes(2);
  } finally { rt.dispose();vi.unstubAllGlobals(); }
});

it('walks through the side of a road junction and stops at an independent wall',async()=>{
  const road=slab();
  const surface=road.load;
  const seam={matrix:identity.toArray(),positions:new Float32Array([2,0,0,2,4,0,2,2,.12]),indices:new Uint32Array([0,1,2])};
  road.surfaceOnly=true;
  road.load=async signal=>[...await surface(signal),seam];
  const wall=source('fixed-wall',new Box3(p(4,0),p(4,4,2)),false,async()=>[{...seam,positions:new Float32Array([4,0,0,4,4,0,4,2,2])}]);
  const rt=fixture('road-junction',[road,wall]);
  try {
    await rt.prepareScene(new AbortController().signal);
    expect(rt.step(p(1.98,2),p(2.02,2))).toHaveProperty('feet');
    expect(rt.step(p(3.7,2),p(3.9,2))).toMatchObject({blockerId:'fixed-wall'});
  }finally{rt.dispose();}
});

it('gives the collision worker its own indices when the visual door reuses prepared IFC geometry', async()=>{
 const {appendPatrolProduct}=await import('../patrolIfcSources.js');
 const indices=new Uint32Array([0,1,2]);
 const mesh={expressId:10,globalId:'prepared',ifcType:'IFCDOOR',parts:[{geometryId:1,indices,
  vertices:new Float32Array([0,0,0,0,1,0,1,0,0,0,1,0,0,1,0,0,1,0]),matrix:new Matrix4().toArray(),color:[.1,.2,.3,1]}],coordinationMatrix:new Matrix4().toArray(),geometryMs:0,wasmHeapBytes:0};
 const rows:PatrolSource[]=[];
 const path='entrance.ifc',box=new Box3(new Vector3(),new Vector3(1,1,1));
 const reopen=vi.fn();
 appendPatrolProduct(rows,{patrolSource:reopen},path,path+'#10',
   {expressId:10,globalId:'prepared',type:'IFCDOOR',label:'门扇',bounds:[0,0,0,1,1,1],preparedDoor:mesh},box,new Matrix4());
 const payload=await rows[0].load(new AbortController().signal);
 structuredClone(payload,{transfer:[payload[0].indices.buffer as ArrayBuffer]});
 expect([...indices]).toEqual([0,1,2]);
 expect(reopen).not.toHaveBeenCalled();
});

it('walks over the wall foot at a raised source sill, but stops at an independent panel', async () => {
  const { doorSill } = await import('@gim/patrol-core/doors');
  const signal = new AbortController().signal;
  const face = (id: string, minZ: number, maxZ: number, y: number) =>
    source(id, new Box3(p(2, y, minZ), p(4, y, maxZ)), false, async () => [{
      positions: Float32Array.of(2, y, minZ, 4, y, minZ, 4, y, maxZ, 2, y, maxZ),
      indices: Uint32Array.of(0, 1, 2, 0, 2, 3), matrix: identity.toArray(),
    }]);
  const base = [slab(), face('wall-foot', -.2, .05, 3)];
  const sill = doorSill('door', new Box3(p(2.5, 2.95, .05), p(3.5, 3.05, 2.15)));
  const scenarios = [
    { id: 'without-sill', sources: base, blocker: 'wall-foot' },
    { id: 'with-sill', sources: [...base, sill], blocker: undefined },
    { id: 'independent-panel', sources: [...base, sill, face('panel', .15, 2, 3)], blocker: 'panel' },
  ];
  for (const { id, sources, blocker } of scenarios) {
    const rt = fixture(id, sources);
    await rt.prepareScene(signal);
    let at = p(3, 2.25), hit: string | undefined;
    for (let tick = 1; tick <= 60; tick++) {
      const step = rt.step(at, p(3, 2.25 + tick * .025, at.z));
      if ('reason' in step) { hit = step.blockerId ?? step.reason; break; }
      at = step.feet;
    }
    expect(hit).toBe(blocker);
    if (!blocker) expect(at.y).toBeCloseTo(3.75);
    rt.dispose();
  }
});
