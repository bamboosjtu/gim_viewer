import { afterEach, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { compileDevProbe } from '../devProbeCompile';
import { openProbeInput } from '../devProbeInput';
import { loadDevProbe } from '../devProbe';
import { devProbeTransferList, type DevProbeData } from '../devProbeTypes';
import { openDevAsset } from '../probeDevAsset';

vi.mock('../devProbeInput', async imports => ({
  ...await imports<typeof import('../devProbeInput')>(), openProbeInput: vi.fn(),
}));

const identity = '1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1';
const mirrored = '-1,0,0,0,0,1,0,0,0,0,1,0,2000,0,0,1';

function compileTwoPlacements() {
  // In-memory source rows and one triangle isolate traversal, without an engineering archive.
  const rows = {
    'root.cbm': 'OBJECTMODELPOINTER=root.dev',
    'root.dev': ['SUBDEVICES.NUM=3', 'SUBDEVICE0=root.dev', 'SUBDEVICE1=part.dev',
      'TRANSFORMMATRIX1=' + identity, 'SUBDEVICE2=part.dev', 'TRANSFORMMATRIX2=' + mirrored].join('\n'),
    'part.dev': 'SOLIDMODELS.NUM=1\nSOLIDMODEL0=body.phm',
    'body.phm': 'SOLIDS.NUM=1\nSOLIDS0=face.stl',
    'face.stl': 'solid test\nfacet normal 0 -1 0\nouter loop\nvertex 0 0 0\nvertex 1000 0 0\nvertex 0 0 1000\nendloop\nendfacet\nendsolid test',
  };
  const files = new Map(Object.entries(rows).map(([path, text]) => [path, new TextEncoder().encode(text)]));
  vi.mocked(openProbeInput).mockReturnValue({
    files, sourceSha256: 'a'.repeat(64), rootCbm: 'root.cbm', resolve: ref => files.has(ref) ? ref : null,
  });
  return compileDevProbe(new ArrayBuffer(0));
}

class ReplyWorker {
  static latest: ReplyWorker;
  onmessage?: (event: { data: { result: DevProbeData } }) => void;
  terminate = vi.fn();
  postMessage = vi.fn();
  constructor() { ReplyWorker.latest = this; }
}

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('retains both placed addresses across transfer and stops only the cyclic branch', () => {
  const data = compileTwoPlacements();
  expect(data.counts).toMatchObject({ leaves: 2, compiledLeaves: 1, unavailable: 1 });
  expect(data.diagnostics).toEqual([expect.stringContaining('sub:0')]);
  const buffers = devProbeTransferList(data.parts);
  const received = structuredClone(data, { transfer: buffers });
  expect(data.parts[0].positions.byteLength).toBe(0);
  const [a,b] = received.parts;
  expect(a.positions).toBe(b.positions);
  expect(a.templateId).toBe(b.templateId);
  expect(a.address.assemblyPath).toContain('sub:1/');
  expect(b.address.assemblyPath).toContain('sub:2/');
  expect(b.matrix.join(',')).toBe(mirrored);
});

it('cancels its Worker and ignores a delayed result', async () => {
  vi.stubGlobal('Worker', ReplyWorker);
  const controller = new AbortController();
  const pending = loadDevProbe(new ArrayBuffer(8), 'unit', controller.signal);
  const worker = ReplyWorker.latest;
  controller.abort();
  expect(worker.terminate).toHaveBeenCalledOnce();
  worker.onmessage?.({ data: { result: compileTwoPlacements() } });
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
});

it('uploads a shared template once, selects only the hit instance, and releases once', async () => {
  vi.stubGlobal('Worker', ReplyWorker);
  const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 20);
  camera.position.set(.25, .25, 5);
  camera.updateMatrixWorld();
  const pending = openDevAsset(new ArrayBuffer(0), 'unit', camera, new AbortController().signal);
  ReplyWorker.latest.onmessage!({ data: { result: compileTwoPlacements() } });
  const asset = await pending;
  expect(ReplyWorker.latest.terminate).toHaveBeenCalledOnce();
  const [a,b] = asset.object.children as THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>[];
  expect(a.geometry).toBe(b.geometry);
  expect(a.material).toBe(b.material);
  const geomDispose = vi.spyOn(a.geometry, 'dispose');
  const baseDispose = vi.spyOn(a.material, 'dispose');
  const canvas = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) } as HTMLCanvasElement;
  await expect(asset.pick(canvas, 50, 50)).resolves.toMatchObject({ sourceId: a.userData.sourceId });
  expect(a.material).not.toBe(b.material);
  const highlightDispose = vi.spyOn(a.material, 'dispose');
  camera.position.x = 1.75;
  camera.updateMatrixWorld();
  await expect(asset.pick(canvas, 50, 50)).resolves.toMatchObject({ sourceId: b.userData.sourceId });
  expect(a.material.emissive.getHex()).toBe(0);
  await asset.dispose();
  await asset.dispose();
  expect(asset.object.children).toHaveLength(0);
  for (const release of [geomDispose,baseDispose,highlightDispose]) expect(release).toHaveBeenCalledOnce();
});
