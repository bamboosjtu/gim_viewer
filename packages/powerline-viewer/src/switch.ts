/** The map imports this small control only. No runtime rendering imports here. */
export type Point = [number, number, number?];
export type Site = {
  id: string;
  path: string;
  coord: Point;
  angle?: number;
  ground?: number;
  name: string;
};
export type Wire = {
  from?: string;
  to?: string;
  id: string;
  path: string;
  start: Point;
  end: Point;
  fields: Readonly<Record<string, string>>;
  jump: boolean;
  spacing?: number;
  sag?: number;
};
export type LineInput = {
  sites: Site[];
  terrainUrl?: (x: number, y: number, level: number) => string | undefined;
  mobile?: boolean;
  wires: Wire[];
  crosses: { id: string; points: Point[] }[];
  select(id: string): void;
};
export interface Sources {
  resolve(ref: string, owner: string): string | null;
  read(path: string): Promise<Uint8Array>;
}
export interface Display {
  focus(id: string): void;
  dispose(): void;
}
export type Mount = (
  panel: HTMLElement,
  signal: AbortSignal,
  exit: () => void,
) => Promise<Display>;
export function lineSwitch(
  parent: HTMLElement,
  mount: Mount,
  changed: (active: boolean) => void,
) {
  const { bar, map, model } = modeButtons(parent);
  let panel: HTMLElement | undefined,
    request: AbortController | undefined,
    display: Display | undefined,
    selected = "",
    dead = false;
  function exit() {
    request?.abort();
    request = undefined;
    display?.dispose();
    display = undefined;
    panel?.remove();
    panel = undefined;
    paintMode(map, model, !!request);
    changed(false);
  }
  async function enter() {
    if (dead || request) return;
    const task = (request = new AbortController());
    const { area, status } = loadingArea(parent);
    panel = area;
    paintMode(map, model, !!request);
    changed(true);
    try {
      const next = await mount(area, task.signal, () => {
        if (request === task) exit();
      });
      if (task.signal.aborted) {
        next.dispose();
        return;
      }
      status.remove();
      display = next;
      if (selected) display.focus(selected);
    } catch (e) {
      if (task.signal.aborted) return;
      exit();
      status.setAttribute("role", "status");
      status.style.zIndex = "33";
      status.textContent =
        "三维不可用，已保留地图。" + (e instanceof Error ? e.message : "");
      bar.append(status);
      setTimeout(() => status.remove(), 6000);
    }
  }
  map.onclick = () => {
    if (request) exit();
  };
  model.onclick = () =>
    enter().catch((error: unknown) => (bar.title = String(error)));
  paintMode(map, model, false);
  return {
    get active() {
      return !!request;
    },
    focus(id: string) {
      selected = id;
      display?.focus(id);
    },
    back() {
      if (!request) return false;
      exit();
      return true;
    },
    destroy() {
      dead = true;
      if (request) exit();
      bar.remove();
    },
  };
}

function modeButtons(parent: HTMLElement) {
  const bar = document.createElement("div");
  bar.className = "line-mode";
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "线路视图");
  bar.style.cssText =
    "position:absolute;display:flex;gap:3px;top:10px;left:50%;transform:translateX(-50%);z-index:32;padding:3px;background:white;border-radius:8px;box-shadow:0 2px 9px #132b4933";
  const map = document.createElement("button"),
    model = document.createElement("button");
  map.textContent = "二维地图";
  model.textContent = "三维模型";
  bar.append(map, model);
  parent.append(bar);
  return { bar, map, model };
}
function loadingArea(parent: HTMLElement) {
  const area = document.createElement("div");
  area.className = "line-3d";
  area.style.cssText =
    "position:absolute;inset:0;z-index:29;pointer-events:none;color:#20354d";
  const status = document.createElement("div");
  status.style.cssText =
    "position:absolute;top:60px;left:50%;transform:translateX(-50%);background:white;padding:8px;border-radius:6px;pointer-events:auto";
  status.textContent = "准备线路三维模型…";
  area.append(status);
  parent.append(area);
  return { area, status };
}

function paintMode(
  map: HTMLButtonElement,
  model: HTMLButtonElement,
  active3d: boolean,
) {
  for (const button of [map, model]) {
    const active = button === model ? active3d : !active3d;
    button.style.cssText =
      "height:36px;padding:0 10px;border:0;white-space:nowrap;font-size:13px;cursor:pointer;border-radius:6px;background:" +
      (active ? "#205deb;color:white" : "white;color:#254369");
    button.setAttribute("aria-pressed", String(active));
  }
}
