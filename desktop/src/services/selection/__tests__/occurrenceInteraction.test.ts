import { getGeometryDiagnostic } from '../../../gim/geometry/geometryDiagnostics.js';
import { prepareDeviceOccurrence } from '../../dev-geometry/nodeGeometryLoader.js';
import { it, expect, vi, beforeEach } from 'vitest';
import * as THREE from 'three';
import { AppState } from '../../../app/state.js';
import { buildCbmTree } from '../../../gim/cbmParser.js';
import { deviceOccurrenceScope } from '../../../gim/substationEvidence.js';
import { loadModStlForNode, collectDeviceGroups, frameAndHighlightDevice } from '../nodeGeometrySelection.js';
import { serializeDevToGlbDetailed, parseDevGlbAsset } from '../../dev-geometry/glbCacheService.js';
import { DevGlbTemplatePool } from '../../dev-geometry/devGlbTemplateRuntime.js';
import { highlightModGroups, resetModHighlight } from '../../../viewer/highlight.js';
import type { ViewerContext } from '../../../viewer/viewerEngine.js';
import { nestedPartFixture } from '../../dev-geometry/__tests__/nestedPartIndexFixture.js';
import {createDeviceRuntimeMock} from '../../__tests__/helpers/deviceRuntime.js';

const mock = vi.hoisted(() => ({ ctx: null as any, frame: vi.fn(), bytes: null as Uint8Array | null }));
vi.mock('@desktop/devLodCache.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@desktop/devLodCache.js')>()),
  readDevArtifactResult: async () => mock.bytes ? {
    status: 'hit',
    value: { result: { bytes: mock.bytes, status: 'complete', diagnostics: { status: 'complete' } } },
  } : { status: 'miss' },
}));
vi.mock('../../presentation/viewerUIBinding.js', () => ({ getViewerRuntimeWithUI: async () => ({ ctx: mock.ctx }) }));
vi.mock('../../../viewer/camera.js', () => ({ frameBox: (...args: any[]) => mock.frame(...args) }));
const identity = new THREE.Matrix4().toArray();
function fixture() {
  const matrix = [...identity]; matrix[12] = 5000;
  return new Map(Object.entries({
    'CBM/project.cbm': 'ENTITYNAME=F3System\nSUBSYSTEMS.NUM=2\nSUBSYSTEM0=A.cbm\nSUBSYSTEM1=B.cbm',
    'CBM/A.cbm': 'ENTITYNAME=F4System\nOBJECTMODELPOINTER=root.dev\nSUBDEVICES.NUM=2\nSUBDEVICE0=part2.cbm\nSUBDEVICE1=part1.cbm',
    'CBM/B.cbm': `ENTITYNAME=F4System\nOBJECTMODELPOINTER=root.dev\nTRANSFORMMATRIX=${matrix.join(',')}\nSUBDEVICES.NUM=1\nSUBDEVICE0=partB.cbm`,
    'CBM/part1.cbm': 'ENTITYNAME=PARTINDEX\nOBJECTMODELPOINTER=child.dev',
    'CBM/part2.cbm': 'ENTITYNAME=PARTINDEX\nOBJECTMODELPOINTER=other.dev',
    'CBM/partB.cbm': 'ENTITYNAME=PARTINDEX\nOBJECTMODELPOINTER=child.dev',
    'DEV/root.dev': 'SUBDEVICES.NUM=3\nSUBDEVICE0=child.dev\nSUBDEVICE1=other.dev\nSUBDEVICE2=child.dev\nTRANSFORMMATRIX2=1,0,0,0,0,1,0,0,0,0,1,0,100,0,0,1',
    'DEV/child.dev': 'SOLIDMODELS.NUM=1\nSOLIDMODEL0=leaf.phm',
    'DEV/other.dev': 'SOLIDMODELS.NUM=1\nSOLIDMODEL0=leaf.phm',
    'PHM/leaf.phm': 'SOLIDMODELS.NUM=1\nSOLIDMODEL0=leaf.mod',
    'MOD/leaf.mod': '<Device><Entities><Entity ID="1" Visible="true"><Cuboid L="100" W="100" H="100"/></Entity></Entities></Device>',
  }).map(([p,t]) => [p,new File([t],p)]));
}
beforeEach(() => {
  mock.ctx = { world: { scene: { three: new THREE.Scene() } }, fragments: { resetHighlight: vi.fn() } };
  mock.frame.mockReset(); mock.frame.mockResolvedValue(undefined);
  mock.bytes = null;
});

it('scoped runtime selection visits only its current occurrence subtree and preserves assembly filtering',()=>{
  const state=new AppState(),root=new THREE.Group(),other=new THREE.Group();
  root.userData={rootOccurrence:'root',devPath:'DEV/root.dev'};
  const branch=(path:string)=>{const group=new THREE.Group();group.userData={devPath:'DEV/part.dev',assemblyPath:path};root.add(group);return group;};
  const a=branch('sub:0'),b=branch('sub:1');
  const otherTraversal=vi.spyOn(other,'traverse');
  state.loadedXmlModGroups.set('root',root);state.loadedStlGroups.set('other',other);
  const release=vi.fn();state.deviceLodRuntime=createDeviceRuntimeMock({getLoadedRoot:vi.fn(()=>root),release});
  expect(collectDeviceGroups(state,'part.dev',{rootOccurrence:'root',assemblyPaths:['sub:1']})).toEqual([b]);
  expect(otherTraversal).not.toHaveBeenCalled();
  expect(collectDeviceGroups(state,'part.dev',{rootOccurrence:'root'})).toEqual([root]);
  expect(a.parent).toBe(root);
  state.deviceLodRuntime=null;
  expect(release).toHaveBeenCalledOnce();
  expect(collectDeviceGroups(state,'part.dev',{rootOccurrence:'root',assemblyPaths:['sub:1']})).toEqual([b]);
  expect(otherTraversal).toHaveBeenCalled();
});

it.each(['raw','glb'] as const)('nested PARTINDEX uses the real root and parent subtree after %s loading', async (mode) => {
  const {files,tree,root,b}=await nestedPartFixture(2);
  const state=new AppState(); state.currentFiles=files; state.currentCbmTree=tree; state.activateProject(1, 'a'.repeat(64));
  if (mode==='glb') mock.bytes=(await serializeDevToGlbDetailed(root.devPath,files)).bytes!;
  await loadModStlForNode(state,b);
  const scope=deviceOccurrenceScope(tree,b);
  expect(scope.rootOccurrence).toBe(root.path);
  const groups=collectDeviceGroups(state,b.devPath,scope);
  expect(groups.map(g=>g.userData.assemblyPath).sort()).toEqual(['sub:0/sub:0','sub:1/sub:0']);
  expect(state.selection.highlightedModState?.groups).toEqual(groups);
  expect(groups.every(g=>{
    let owner: THREE.Object3D | null=g;
    while (owner && !owner.userData.rootOccurrence) owner=owner.parent;
    return owner?.userData.rootOccurrence===root.path;
  })).toBe(true);
  const count=state.loadedXmlModGroups.size;
  await loadModStlForNode(state,b);
  expect(state.loadedXmlModGroups.size).toBe(count);
  expect([...state.loadedXmlModGroups.values()].every(g=>g.userData.rootOccurrence===root.path)).toBe(true);
});

it('a GLB becoming available after raw loading does not duplicate the same occurrence on repeat click', async () => {
  const files = fixture(), tree = (await buildCbmTree(files))!;
  const state = new AppState(); state.currentFiles=files; state.currentCbmTree=tree; state.activateProject(1, 'a'.repeat(64));
  await loadModStlForNode(state,tree.children[0]);
  expect(state.loadedXmlModGroups.size).toBe(3);
  mock.bytes = (await serializeDevToGlbDetailed('root.dev',files)).bytes!;
  await loadModStlForNode(state,tree.children[0]);
  expect(state.loadedXmlModGroups.size).toBe(3);
});

it('A loaded does not let B PARTINDEX skip loading; reverse aliases and repeated assembly candidates stay scoped', async () => {
  const files = fixture(), tree = (await buildCbmTree(files))!;
  const state = new AppState(); state.currentFiles = files; state.currentCbmTree = tree;
  const a = tree.children[0], b = tree.children[1];
  await Promise.all([loadModStlForNode(state,a),loadModStlForNode(state,a)]);
  const part = b.children.find((n) => n.entityName === 'PARTINDEX')!;
  expect(collectDeviceGroups(state,part.devPath,deviceOccurrenceScope(tree,part))).toHaveLength(0);
  await loadModStlForNode(state,part);
  expect(collectDeviceGroups(state,part.devPath,deviceOccurrenceScope(tree,part))).toHaveLength(2);
  expect(state.loadedXmlModGroups.size).toBe(6);
  await loadModStlForNode(state,part);
  expect(state.loadedXmlModGroups.size).toBe(6);
  expect(state.selection.selectionMessage).toContain('2 条装配路径');
  const boxA = new THREE.Box3(), boxB = new THREE.Box3();
  collectDeviceGroups(state,a.devPath,deviceOccurrenceScope(tree,a)).forEach((g) => boxA.expandByObject(g));
  collectDeviceGroups(state,b.devPath,deviceOccurrenceScope(tree,b)).forEach((g) => boxB.expandByObject(g));
  expect(boxB.min.x-boxA.min.x).toBeCloseTo(5);
});

it('real GLB round trip keeps repeated child assembly paths; highlight clones materials per occurrence', async () => {
  const files = fixture(), tree = (await buildCbmTree(files))!;
  const compiled = await serializeDevToGlbDetailed('root.dev',files);
  const state = new AppState(); state.currentCbmTree = tree;
  const pool = new DevGlbTemplatePool({ session:state.captureProjectSession(),isCurrent:() => true,parse:parseDevGlbAsset });
  const prepared = await pool.prepare('root.dev',compiled.bytes!);
  expect(prepared?.kind).toBe('shared'); if (prepared?.kind !== 'shared') return;
  for (const seed of tree.children) {
    const group = prepared.template.createPlacement({ rootOccurrence:seed.path, placementMatrix:seed.path.includes('B.cbm') ? [...identity.slice(0,12),5000,0,0,1] : identity });
    state.loadedXmlModGroups.set(seed.path,group);
  }
  const part = tree.children[0].children.find((n) => n.path === 'CBM/part1.cbm')!;
  const selected = collectDeviceGroups(state,part.devPath,deviceOccurrenceScope(tree,part));
  expect(selected.map((g) => g.userData.assemblyPath).sort()).toEqual(['sub:0','sub:2']);
  const aMesh = selected[0].children[0] as THREE.Mesh;
  const bMeshes: THREE.Mesh[] = []; state.loadedXmlModGroups.get('CBM/B.cbm')!.traverse((o) => { if ((o as THREE.Mesh).isMesh) bMeshes.push(o as THREE.Mesh); });
  const original = bMeshes[0].material;
  highlightModGroups(state,selected);
  expect(bMeshes[0].material).toBe(original);
  expect(aMesh.material).not.toBe(original);
  resetModHighlight(state); pool.dispose();
});

it('a project switch during camera await cannot reset or highlight the new project', async () => {
  const state = new AppState();
  const group = new THREE.Group(); group.userData.devPath='root.dev'; group.userData.rootOccurrence='CBM/A.cbm';
  group.add(new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial()));
  state.loadedXmlModGroups.set('A',group);
  let finish!: () => void; mock.frame.mockImplementation(() => new Promise<void>((resolve) => { finish=resolve; }));
  const pending = frameAndHighlightDevice(mock.ctx as ViewerContext,state,'root.dev',{ rootOccurrence:'CBM/A.cbm' });
  await vi.waitFor(() => expect(finish).toBeDefined());
  state.activateProject(2,'new');
  finish(); await pending;
  expect(mock.ctx.fragments.resetHighlight).not.toHaveBeenCalled();
  expect(state.selection.highlightedModState).toBeNull();
});

it('a project switch during IFC reset await preserves the new highlight state', async () => {
  const state = new AppState();
  const group = new THREE.Group(); group.userData.devPath='root.dev'; group.userData.rootOccurrence='CBM/A.cbm';
  group.add(new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial()));
  state.loadedXmlModGroups.set('A',group);
  state.selection.highlightedItems = {};
  let finish!: () => void;
  mock.ctx.fragments.resetHighlight.mockImplementation(() => new Promise<void>((resolve) => { finish=resolve; }));
  const pending = frameAndHighlightDevice(mock.ctx as ViewerContext,state,'root.dev',{rootOccurrence:'CBM/A.cbm'});
  await vi.waitFor(() => expect(finish).toBeDefined());
  state.activateProject(2,'new');
  const newItems = {}; state.selection.highlightedItems = newItems;
  highlightModGroups(state,[group]);
  const newHighlight = state.selection.highlightedModState;
  finish(); await pending;
  expect(state.selection.highlightedItems).toBe(newItems);
  expect(state.selection.highlightedModState).toBe(newHighlight);
  resetModHighlight(state);
});

it('raw STL lookup decodes a shared leaf once and places both PHM references independently', async () => {
  const files = fixture();
  files.set(
    'PHM/leaf.phm',
    new File(
      [
        'SOLIDMODELS.NUM=2\nSOLIDMODEL0=leaf.stl\nSOLIDMODEL1=leaf.stl\nTRANSFORMMATRIX1=1,0,0,0,0,1,0,0,0,0,1,0,500,0,0,1',
      ],
      'leaf.phm',
    ),
  );
  const stl = new File(
    [
      'solid part\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid part',
    ],
    'leaf.stl',
  );
  files.set('MOD/leaf.stl', stl);
  const read = vi.spyOn(stl, 'arrayBuffer');
  const tree = (await buildCbmTree(files))!;
  const state = new AppState();
  state.currentFiles = files;
  state.currentCbmTree = tree;
  const root = tree.children[0];
  const session = state.captureProjectSession();
  read.mockRejectedValueOnce(new Error('temporary source read failure'));
  await prepareDeviceOccurrence(state, root, session);
  expect(state.loadedStlGroups.size).toBe(0);
  expect(read).toHaveBeenCalledTimes(1);
  await Promise.all(
    [root, tree.children[1]].map((node) => prepareDeviceOccurrence(state, node, session)),
  );
  const groups = [...state.loadedStlGroups.values()].filter(
    (group) => group.userData.rootOccurrence === root.path,
  );
  expect(groups).toHaveLength(6);
  expect(read).toHaveBeenCalledTimes(2);
  const meshes = groups.map((group) => group.children[0] as THREE.Mesh);
  expect(new Set(meshes.map((mesh) => mesh.geometry)).size).toBe(1);
  expect(new Set(meshes.map((mesh) => mesh.userData.geometryInstanceId)).size).toBe(6);
  for (const mesh of meshes)
    expect(mesh.userData.geometrySourceAddress).toMatchObject({
      rootOccurrence: root.path,
      sourcePath: 'MOD/leaf.stl',
    });
  expect(
    new THREE.Vector3().setFromMatrixPosition(meshes[1].matrix).x -
      new THREE.Vector3().setFromMatrixPosition(meshes[0].matrix).x,
  ).toBeCloseTo(0.5);
  await prepareDeviceOccurrence(state, root, session);
  await prepareDeviceOccurrence(state, tree.children[1], session);
  const bothRoots = [...state.loadedStlGroups.values()].map(
    (group) => group.children[0] as THREE.Mesh,
  );
  expect(new Set(bothRoots.map((mesh) => mesh.geometry)).size).toBe(1);
  expect(
    new Set(bothRoots.map((mesh) => mesh.userData.geometrySourceAddress.rootOccurrence)),
  ).toEqual(new Set([root.path, tree.children[1].path]));
  expect(read).toHaveBeenCalledTimes(2);
});

it.each([true, false])(
  'shares a MOD host retry across placements and reports its outcome (recoverable=%s)',
  async (recoverable) => {
    const files = fixture();
    files.set(
      'DEV/other.dev',
      new File(['SOLIDMODELS.NUM=1\nSOLIDMODEL0=sibling.phm'], 'other.dev'),
    );
    files.set(
      'PHM/sibling.phm',
      new File(['SOLIDMODELS.NUM=1\nSOLIDMODEL0=sibling.mod'], 'sibling.phm'),
    );
    const leaf = files.get('MOD/leaf.mod')!;
    files.set('MOD/sibling.mod', new File([leaf], 'sibling.mod'));
    const read = vi.spyOn(leaf, 'text').mockRejectedValueOnce(new Error('temporary source read'));
    if (!recoverable) read.mockRejectedValue(new Error('host read failed'));
    const tree = (await buildCbmTree(files))!;
    const state = new AppState();
    state.currentCbmTree = tree;
    state.currentFiles = files;
    const root = tree.children[0];
    await prepareDeviceOccurrence(state, root, state.captureProjectSession());
    expect(read).toHaveBeenCalledTimes(2);
    expect(state.loadedXmlModGroups.size).toBe(recoverable ? 3 : 1);
    if (recoverable) {
      const hostGroups = [...state.loadedXmlModGroups.values()].filter(
        (g) => g.userData.modFallbackDetail,
      );
      const positions = hostGroups
        .map((g) => new THREE.Box3().setFromObject(g).min.x)
        .sort((a, b) => a - b);
      expect(positions).toHaveLength(2);
      expect(positions[1] - positions[0]).toBeCloseTo(0.1);
    }
    const diagnostic = getGeometryDiagnostic(state, root.devPath);
    expect(diagnostic?.status).toBe(recoverable ? 'renderable' : 'partial');
    expect(diagnostic?.detail).toContain('leaf.mod');
    expect(diagnostic?.detail).toContain(recoverable ? '已使用宿主回退' : 'host read failed');
  },
);

it('reports a deterministic XML rejection at the source without rereading every placement', async () => {
  const files = fixture();
  const leaf = new File(['<!DOCTYPE Device><Device/>'], 'leaf.mod');
  files.set('MOD/leaf.mod', leaf);
  const read = vi.spyOn(leaf, 'text');
  const tree = (await buildCbmTree(files))!,
    state = new AppState();
  state.currentCbmTree = tree;
  state.currentFiles = files;
  const root = tree.children[0];
  await prepareDeviceOccurrence(state, root, state.captureProjectSession());
  expect(read).toHaveBeenCalledOnce();
  expect(state.loadedXmlModGroups.size).toBe(0);
  expect(getGeometryDiagnostic(state, root.devPath)).toMatchObject({
    status: 'failed',
    reason: 'parse-failed',
    detail: expect.stringMatching(/leaf\.mod.*DOCTYPE/),
  });
});
