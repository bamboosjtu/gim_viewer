import { readStationScene, writeStationScene } from '../../infrastructure/cache/stationScene.js';
import {
  RANGE,
  STATION_IFC_SEGMENTS,
  type StationRequest,
  type StationResponse,
  type StationScene,
} from '../../shared/stationScene.js';
import { schedulePages } from '../../runtime/geometry/stationQueue.js';
import { stationReceipt } from '../../measurement/stationReceipt.js';
import { StationPack } from '../../viewer/stationPack.js';
import { StationRender } from '../../viewer/stationRender.js';
import { stationFocus } from '../../viewer/stationPick.js';

let renderer: StationRender | undefined;
const pack = new StationPack();
function reply(data: StationResponse) {
  self.postMessage(data);
}
function summary(s: StationScene) {
  const { version, projectId, identity, devRoots, ifcFiles, triangles, lines, min, max, bytes } = s;
  return {
    directory: s.directory,
    receipt: s.receipt,
    version,
    projectId,
    identity,
    devRoots,
    ifcFiles,
    triangles,
    lines,
    min,
    max,
    bytes,
  };
}
async function openScene(m: Extract<StationRequest, { type: 'open' }>) {
  let previewAt = 0;
  const at = performance.now(),
    scene = await readStationScene(m.key, {
      start(h) {
        renderer = new StationRender(m.canvas, { ...h, ...h.focus, blocks: [] }, m.width, m.height);
        // Show both priority lanes in the final camera while the remaining
        // pages stream in. Nothing is marked complete by this first draw.
        if (h.focus && h.pages.length > 2) previewAt = 2;
        return schedulePages(h.pages, renderer.viewPriority());
      },
      add(blocks) {
        renderer!.stage(blocks);
        if (previewAt && --previewAt === 0) {
          const { draws } = renderer!.render(true);
          if (draws > 0) reply({ type: 'preview', draws });
        }
      },
    }),
    readMs = performance.now() - at;
  if (!scene?.directory) {
    reply({ type: 'miss' });
    return;
  }
  if (!renderer) throw Error('场景尚未初始化');
  if (import.meta.env.VITE_GIM_BENCHMARK === '1')
    scene.receipt = stationReceipt(scene, scene.generation, scene.pages.length, RANGE);
  if (!scene.focus) renderer.finish(scene);
  const full = renderer.render();
  if (!full.draws) throw Error('全站场景没有可见图元');
  reply({ type: 'shown', scene: summary(scene), ...full, readMs });
  return;
}
function detail(m: Extract<StationRequest, { type: 'detail' }>) {
  if (!renderer) return;
  try {
    const delta = new StationPack();
    for (const p of m.parts) delta.add(p);
    const model = m.level ? delta.finish({ identity: 'detail', projectId: 0 }) : undefined;
    if (m.level && !model?.blocks.length) throw Error('无精细几何');
    renderer.detail(m.root, model);
    renderer.render();
    reply({ type: 'detail', serial: m.serial, level: m.level, triangles: model?.triangles ?? 0 });
  } catch (e) {
    reply({ type: 'detail', serial: m.serial, level: m.level, triangles: 0, error: String(e) });
  }
}
async function respond(m: StationRequest) {
  switch (m.type) {
    case 'tool':
      return tool(m);
    case 'select':
      if (renderer) {
        renderer.select(m.targets, m.fit);
        reply({ type: 'pose', ...renderer.render() });
      }
      return;
    case 'detail':
      return detail(m);
    case 'open':
      return openScene(m);
    case 'pick':
      return pick(m);
    case 'move':
    case 'size':
      return redraw(m);
    case 'dev':
      for (const part of m.parts) pack.add(part);
      pack.devRoots += m.roots;
      break;
    case 'ifc':
      await captureIfc(m);
      break;
    case 'save':
      return saveScene(m);
  }
  reply({ type: 'ack' });
}
self.onmessage = (e: MessageEvent<StationRequest>) => {
  void respond(e.data).catch((err: unknown) =>
    reply({ type: 'failed', reason: err instanceof Error ? err.message : '场景处理失败' }),
  );
};

async function saveScene(m: Extract<StationRequest, { type: 'save' }>) {
  if (m.devRoots !== pack.devRoots || m.ifcFiles !== pack.ifcFiles) throw Error('工程来源变化');
  const scene = pack.finish(m.key);
  const focus = stationFocus(scene);
  scene.focus = { min: focus.min.toArray(), max: focus.max.toArray() };
  scene.directory = m.directory;
  scene.directory.nonMeshIfc = pack.nonMeshIfc;
  Object.assign(scene.directory.counts, {
    ifcCircleSegments: STATION_IFC_SEGMENTS,
    openingRelations: pack.openRelations,
    deferredOpenings: pack.deferredOpenings,
    unknownOpenings: pack.unknownOpenings,
  });
  await writeStationScene(scene);
  reply({ type: 'saved', scene: summary(scene), draws: scene.blocks.length });
  return;
}

function tool(m: Extract<StationRequest, { type: 'tool' }>) {
  if (!renderer) return;
  const status = renderer.tools.handle(m.command);
  const { pose, frame } = renderer.render();
  reply({ type: 'tool', revision: m.revision, ...status, pose, frame });
}
function redraw(m: Extract<StationRequest, { type: 'move' | 'size' }>) {
  if (!renderer) return;
  if (m.type === 'move') renderer.move(m);
  else renderer.resize(m.width, m.height);
  reply({ type: 'pose', ...renderer.render() });
  return;
}

function pick(m: Extract<StationRequest, { type: 'pick' }>) {
  if (!renderer) return;
  const source = renderer.pick(m.x, m.y, m.part);
  renderer.render();
  reply({ type: 'picked', serial: m.serial, source, part: m.part });
  return;
}

async function captureIfc(m: Extract<StationRequest, { type: 'ifc' }>) {
  const drawable = await (await import('../../viewer/stationIfc.js')).addFile(m, pack);
  if (!drawable) {
    const { nonMeshSource } = await import('../../gim/ifcNonMeshSource.js');
    const kind = nonMeshSource(m);
    if (!kind) throw Error('IFC 网格覆盖无法确认');
    pack.nonMeshIfc.set(m.modelId, kind);
  }
  pack.ifcFiles++;
}
