import { mountScene } from "@gim/powerline-viewer";
import type {
  Mount,
  LineInput,
  Sources,
  Wire,
} from "@gim/powerline-viewer/switch";
import { getFileEntryIndex } from "@gim/gim-sdk/source";
import type { PowerlineProject } from "@gim/powerline-core";
import { ViewerHost } from "./viewerHost";
import { native, readEntries } from "../../native/bridge";
import {
  prepareSourceCatalog,
  sourcePage,
  sourceBytes,
  systemMemoryBytes,
  type SourceEntry,
  type MobileSourceSession,
} from "../../native/projectSource";

export function mobileSceneInput(
  project: PowerlineProject,
  select: (id: string) => void,
): LineInput {
  const spans = new Map<string, string>();
  const data: LineInput = { sites: [], wires: [], crosses: [], select };
  for (const o of project.objects) {
    if (o.kind === "tower" && o.coordinate && o.sourcePath) {
      const heights = new Set(
        o.attributes
          .filter((a) => a.key.toUpperCase() === "ELEVATION" && a.value.trim())
          .map((a) => Number(a.value))
          .filter(Number.isFinite),
      );
      data.sites.push({
        ground: heights.size === 1 ? [...heights][0] : undefined,
        id: o.id,
        path: o.sourcePath,
        coord: o.coordinate,
        angle: o.azimuth,
        name: o.name,
      });
    }
    if (o.kind === "span")
      for (const id of o.rawWireIds ?? []) spans.set(id, o.id);
    if (o.kind === "cross") {
      for (const p of o.crossingPaths ?? [])
        data.crosses.push({ id: o.id, points: p.points });
      if (!o.crossingPaths?.length && o.coordinate)
        data.crosses.push({ id: o.id, points: [o.coordinate] });
    }
  }
  for (const w of project.rawWires) {
    if (!w.start || !w.end) continue;
    const fields: Record<string, string> = {};
    for (const a of w.attributes) fields[a.key.toUpperCase()] = a.value;
    const row: Wire = {
      from: w.startTowerId,
      to: w.endTowerId,
      id: spans.get(w.id) ?? w.startTowerId ?? w.id,
      path: w.sourcePath,
      start: w.start,
      end: w.end,
      jump: w.jumper,
      fields,
      spacing: Number(fields.BUNDLESPACING) || undefined,
      sag: fields.XDSAG?.trim() ? Number(fields.XDSAG) : undefined,
    };
    data.wires.push(row);
  }
  return data;
}
async function sources(
  project: PowerlineProject,
  session: MobileSourceSession | undefined,
  signal: AbortSignal,
): Promise<Sources> {
  if (!native) {
    const texts = new Map(
      (await readEntries(project.id)).map((e) => [e.path, e.text]),
    );
    return {
      resolve: getFileEntryIndex(texts).resolve,
      read(path) {
        const text = texts.get(path);
        if (text == null) throw Error("来源缺失");
        return Promise.resolve(new TextEncoder().encode(text));
      },
    };
  }
  if (
    session?.id !== project.id ||
    session.sourceSha256 !== project.sourceSha256
  )
    throw Error("工程来源已失效");
  await prepareSourceCatalog(session);
  const files = new Map<string, SourceEntry>();
  let cursor = 0;
  while (!signal.aborted) {
    const page = await sourcePage(session, cursor, 256);
    if (!page.length) break;
    for (const entry of page) files.set(entry.path, entry);
    const next = page[page.length - 1].id;
    if (next <= cursor) throw Error("来源游标错误");
    cursor = next;
  }
  return {
    resolve: getFileEntryIndex(files).resolve,
    async read(path) {
      const f = files.get(path);
      if (
        !f ||
        f.bytes > 64 * 1024 * 1024 ||
        f.bytes > ((await systemMemoryBytes()) ?? Infinity)
      )
        throw Error("来源缺失或过大");
      const bytes = new Uint8Array(f.bytes);
      for (let start = 0; start < f.bytes; start += 4194304) {
        if (signal.aborted) throw Error("已取消");
        bytes.set(
          new Uint8Array(
            await sourceBytes(
              session,
              f.id,
              start,
              Math.min(4194304, f.bytes - start),
            ),
          ),
          start,
        );
      }
      return bytes;
    },
  };
}
export function mobileLineScene(
  project: PowerlineProject,
  session: MobileSourceSession | undefined,
  select: (id: string) => void,
  key: () => string = () => "",
): Mount {
  return async (panel, signal, exit) => {
    const store = await sources(project, session, signal);
    if (signal.aborted) throw Error("已取消");
    const canvas = document.createElement("canvas");
    canvas.style.cssText =
      "width:100%;height:100%;display:block;pointer-events:auto;touch-action:none";
    canvas.setAttribute("aria-label", "线路三维模型");
    panel.prepend(canvas);
    const viewer = new ViewerHost(canvas, () => {}, undefined, exit);
    const pause = () => viewer.setPaused(document.hidden);
    try {
      const scene = mountScene(
        mobileHost(viewer, canvas),
        panel,
        {
          ...mobileSceneInput(project, select),
          mobile: true,
          terrainUrl(x, y, l) {
            const token = key().trim();
            return token
              ? "https://t0.tianditu.gov.cn/mapservice/swdx?T=elv_c&x=" +
                  x +
                  "&y=" +
                  y +
                  "&l=" +
                  l +
                  "&tk=" +
                  encodeURIComponent(token)
              : undefined;
          },
        },
        store,
        signal,
      );
      document.addEventListener("visibilitychange", pause);
      canvas.addEventListener("webglcontextlost", exit);
      pause();
      return {
        focus: (id) => scene.focus(id),
        dispose() {
          document.removeEventListener("visibilitychange", pause);
          canvas.removeEventListener("webglcontextlost", exit);
          scene.dispose();
          viewer.dispose();
        },
      };
    } catch (e) {
      viewer.dispose();
      throw e;
    }
  };
}

function mobileHost(
  viewer: ViewerHost,
  canvas: HTMLCanvasElement,
): Parameters<typeof mountScene>[0] {
  return {
    scene: viewer.scene,
    canvas,
    camera: () => viewer.camera,
    invalidate: viewer.invalidateScene,
    observeDistance(listener) {
      const update = () => listener(viewer.controls.getDistance());
      viewer.controls.addEventListener("change", update);
      return () => viewer.controls.removeEventListener("change", update);
    },
    remember() {
      const eye = viewer.camera.position.clone(),
        center = viewer.controls.target.clone();
      return () => {
        viewer.camera.position.copy(eye);
        viewer.controls.target.copy(center);
        viewer.controls.update();
      };
    },
    look(eye, target, d) {
      viewer.camera.position.copy(eye);
      viewer.camera.far = Math.max(200000, d * 4);
      viewer.camera.near = 0.1;
      viewer.camera.updateProjectionMatrix();
      viewer.controls.target.copy(target);
      viewer.controls.update();
    },
  };
}
