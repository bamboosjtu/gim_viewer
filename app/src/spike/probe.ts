import { ProbeScene, type ProbeAsset } from "./probeScene";
import { openDevAsset } from "./probeDevAsset";

const source = document.querySelector<HTMLInputElement>("#source")!;
const evidence = document.querySelector<HTMLOutputElement>("#evidence")!;
let canvas = document.querySelector<HTMLCanvasElement>("#viewport")!;
let generation = 0;
let active:
  | { scene: ProbeScene; controller: AbortController; asset?: ProbeAsset }
  | undefined;
let report: Record<string, unknown> = {};

function publish(fields: Record<string, unknown>) {
  Object.assign(report, fields);
  evidence.textContent = JSON.stringify(report, null, 2);
}

async function release() {
  const previous = active;
  active = undefined;
  if (!previous) return;
  previous.controller.abort();
  previous.asset = undefined;
  return previous.scene.dispose();
}

function readInput(file: File): Promise<ArrayBuffer> {
  const reader = new FileReader();
  return new Promise((resolve, reject) => {
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });
}

async function openAsset(
  file: File,
  bytes: ArrayBuffer,
  scene: ProbeScene,
  signal: AbortSignal,
): Promise<ProbeAsset> {
  if (/\.devprobe$/i.test(file.name))
    return openDevAsset(bytes, file.name, scene.camera, signal);
  if (!/\.ifc$/i.test(file.name)) throw Error("请选择 DEV 来源包或 IFC 条目");
  if (
    document.querySelector<HTMLSelectElement>("#ifc-mode")!.value === "object"
  ) {
    const { loadIfcDirectProbe } = await import("./ifcDirectProbe");
    const model = await loadIfcDirectProbe(
      bytes,
      file.name,
      scene.camera,
      signal,
    );
    return {
      ...model,
      summary: { engine: "web-ifc single object", expressId: model.expressId },
    };
  }
  const { loadIfcProbe } = await import("./ifcProbe");
  const model = await loadIfcProbe(bytes, file.name, scene.camera, signal);
  return {
    ...model,
    summary: { engine: "Fragments", fragmentBytes: model.fragmentBytes },
  };
}

async function open(file: File) {
  const id = ++generation;
  await release();
  if (id !== generation) return;
  report = {
    source: file.name,
    bytes: file.size,
    userAgent: navigator.userAgent,
  };
  publish({ status: "loading" });
  const start = performance.now();
  const fresh = canvas.cloneNode(false) as HTMLCanvasElement;
  canvas.replaceWith(fresh);
  canvas = fresh;
  try {
    const scene = new ProbeScene(canvas);
    const controller = new AbortController();
    active = { scene, controller };
    attachPicking(canvas);
    publish({
      webgl: scene.renderer
        .getContext()
        .getParameter(WebGL2RenderingContext.VERSION),
    });
    const bytes = await readInput(file);
    if (id !== generation) return;
    const asset = await openAsset(file, bytes, scene, controller.signal);
    if (id !== generation || !active) {
      await asset.dispose();
      return;
    }
    active.asset = asset;
    publish({ status: "prepared", ...asset.summary });
    scene.display(
      asset,
      () => {
        if (id === generation)
          publish({
            status: "drawn",
            drawCalls: scene.renderer.info.render.calls,
            triangles: scene.renderer.info.render.triangles,
            firstDrawMs: Math.round(performance.now() - start),
          });
      },
      (error) => {
        if (id === generation)
          publish({ status: "error", error: String(error) });
      },
    );
  } catch (error) {
    if (id === generation) {
      await release();
      if (id === generation) publish({ status: "error", error: String(error) });
    }
  }
}

function attachPicking(target: HTMLCanvasElement) {
  let down: { x: number; y: number; id: number } | undefined;
  let sequence = 0;
  target.addEventListener("pointerdown", (e) => {
    down = e.isPrimary
      ? { x: e.clientX, y: e.clientY, id: e.pointerId }
      : undefined;
  });
  target.addEventListener("pointercancel", () => {
    down = undefined;
  });
  target.addEventListener("pointerup", async (e) => {
    const press = down;
    down = undefined;
    const session = active,
      request = ++sequence;
    if (
      !session?.asset ||
      !press ||
      e.pointerId !== press.id ||
      Math.hypot(e.clientX - press.x, e.clientY - press.y) > 8
    )
      return;
    try {
      const picked = await session.asset.pick(target, e.clientX, e.clientY);
      if (active === session && request === sequence) publish({ picked });
    } catch (error) {
      if (active === session && request === sequence)
        publish({ pickingError: String(error) });
    }
  });
}

source.addEventListener("change", () => {
  const file = source.files?.[0];
  if (file) void open(file);
  source.value = "";
});
document.querySelector("#release")!.addEventListener("click", async () => {
  const id = ++generation;
  try {
    const resources = await release();
    if (id === generation) publish({ status: "released", resources });
  } catch (error) {
    if (id === generation) publish({ status: "error", error: String(error) });
  }
});
window.addEventListener("pagehide", () => {
  generation++;
  void release();
});
publish({ status: "ready" });
