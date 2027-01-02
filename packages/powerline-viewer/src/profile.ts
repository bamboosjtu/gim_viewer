import { floatingProfile } from "./floatingProfile.js";
import type { Wire } from "./switch.js";
import { type overview } from "./route.js";
type Route = ReturnType<typeof overview>;
type Station = { index: number; distance: number; wires: Wire[] };
type Segment = { list: Station[]; distance: number };
export function profiles(route: Route) {
  const index = new Map(route.sites.map((s, i) => [s.id, i]));
  const ahead = new Map<number, Map<number, Wire[]>>(),
    incoming = new Map<number, number>();
  for (const w of route.wires) {
    if (w.jump || !w.from || !w.to) continue;
    const a = index.get(w.from),
      b = index.get(w.to);
    if (a == null || b == null || a === b) continue;
    const edges = ahead.get(a) ?? new Map<number, Wire[]>();
    if (!edges.has(b)) {
      edges.set(b, []);
      incoming.set(b, (incoming.get(b) ?? 0) + 1);
    }
    edges.get(b)!.push(w);
    ahead.set(a, edges);
  }
  const result: Segment[] = [];
  function walk(start: number, end: number) {
    let a = start,
      b = end,
      distance = 0;
    const list: Station[] = [];
    while (ahead.get(a)?.has(b)) {
      const edges = ahead.get(a)!;
      list.push({ index: a, distance, wires: edges.get(b)! });
      edges.delete(b);
      const p = route.locations[a],
        q = route.locations[b];
      distance += Math.hypot(p.x - q.x, p.y - q.y);
      a = b;
      if (incoming.get(a) !== 1 || outgoing.get(a) !== 1 || !ahead.get(a)?.size)
        break;
      b = ahead.get(a)!.keys().next().value!;
    }
    list.push({ index: a, distance, wires: [] });
    if (distance > 0) result.push({ list, distance });
  }
  const outgoing = new Map([...ahead].map(([a, links]) => [a, links.size]));
  for (const [a, links] of ahead)
    if (incoming.get(a) !== 1 || outgoing.get(a) !== 1)
      for (const b of links.keys()) walk(a, b);
  for (const [a, links] of ahead) for (const b of links.keys()) walk(a, b);
  return result.sort((a, b) => b.distance - a.distance);
}
type XY = [number, number];
function series(route: Route, list: Station[]) {
  const origin = route.origin[2] ?? 0;
  const ground: XY[][] = [],
    conductors: XY[][] = [],
    bases: XY[] = [];
  const levels: number[] = [];
  for (const [i, s] of list.entries()) {
    const a = route.sites[s.index],
      x = s.distance;
    if (a.coord[2] != null) bases.push([x, a.coord[2]]);
    const next = list[i + 1];
    if (!next) break;
    const b = route.sites[next.index],
      span = next.distance - x;
    const g = route.corridor.height(a.id),
      h = route.corridor.height(b.id);
    if (g != null && h != null) {
      const start = route.locations[s.index],
        end = route.locations[next.index];
      const samples = route.corridor
        .trace(a.id, b.id)
        .map(
          (p) =>
            [
              x + Math.min(span, Math.hypot(p.x - start.x, p.y - start.y)),
              p.z + origin,
            ] as XY,
        );
      if (start.distanceTo(end) > 0)
        ground.push([[x, g + origin], ...samples, [next.distance, h + origin]]);
    }
    for (const wire of s.wires) {
      if (wire.start[2] == null || wire.end[2] == null) continue;
      for (const line of route.build(wire))
        conductors.push(
          line.map((p, k) => [
            x + (span * k) / (line.length - 1),
            p.z + origin,
          ]),
        );
    }
  }
  for (const line of [bases, ...ground, ...conductors])
    for (const [, h] of line) levels.push(h);
  let low = Infinity,
    high = -Infinity;
  for (const h of levels) {
    low = Math.min(low, h);
    high = Math.max(high, h);
  }
  return { ground, conductors, bases, low, high };
}
function element<K extends keyof HTMLElementTagNameMap>(
  parent: HTMLElement,
  kind: K,
  label = "",
  css = "",
) {
  const el = document.createElement(kind);
  el.textContent = label;
  el.style.cssText = css;
  parent.append(el);
  return el;
}
export class ProfilePanel {
  private readonly el: HTMLElement;
  private readonly chart: HTMLCanvasElement;
  private readonly caption: HTMLElement;
  private readonly picker: HTMLSelectElement;
  private readonly slider: HTMLInputElement;
  private readonly lines: Segment[];
  private readonly resize: ResizeObserver;
  private segment = 0;
  private offset = 0;
  private size = 9;
  private active = -1;
  private marks: { x: number; s: Station }[] = [];
  constructor(
    parent: HTMLElement,
    private route: Route,
    private select: (id: string) => void,
    private trigger?: HTMLButtonElement,
  ) {
    this.lines = profiles(route);
    this.el = element(
      parent,
      "section",
      "",
      "position:absolute;box-sizing:border-box;width:calc(100% - 16px);max-width:840px;pointer-events:auto;background:#fffffff7;color:#17334b;box-shadow:0 5px 22px #10284a24;border:1px solid #c5d5df;border-radius:12px;padding:7px 10px;overflow:auto;font:12px system-ui;z-index:3",
    );
    this.el.className = "line-profile";
    this.el.setAttribute("aria-label", "线路纵断面");
    trigger?.setAttribute("aria-expanded", "true");
    const row = element(
      this.el,
      "div",
      "",
      "display:flex;align-items:center;gap:4px;flex-wrap:wrap;position:sticky;top:0;background:white",
    );
    const title = element(row, "strong", "线路纵断面");
    this.picker = this.toolbar(row);
    this.chart = element(
      this.el,
      "canvas",
      "",
      "width:100%;height:clamp(90px,14vh,150px);display:block;cursor:crosshair",
    );
    this.chart.ariaLabel = "水平累计距离与高程，点击塔位定位";
    this.slider = element(
      this.el,
      "input",
      "",
      "width:100%;accent-color:#1468ac;height:14px;margin:3px 0 0",
    );
    this.slider.type = "range";
    this.slider.min = "0";
    this.slider.ariaLabel = "移动里程窗口";
    this.slider.oninput = () => {
      this.offset = +this.slider.value;
      this.draw();
    };
    this.caption = element(
      this.el,
      "div",
      "",
      "padding:2px 0;color:#425c70;line-height:16px;font-size:11px",
    );
    this.chart.onpointermove = (e) => this.point(e, false);
    this.chart.onclick = (e) => this.point(e, true);
    this.resize = floatingProfile(this.el, title, parent, () => this.draw());
    this.resize.observe(this.chart);
  }
  private toolbar(row: HTMLElement) {
    const picker = element(
      row,
      "select",
      "",
      "min-width:64px;flex:1;color:inherit;background:#f1f6fa;padding:4px;border:0;border-radius:5px",
    );
    picker.ariaLabel = "连续区段";
    this.lines.forEach(({ list, distance }, i) => {
      const label = (n: number) => this.route.sites[list[n].index].name;
      element(
        picker,
        "option",
        label(0) +
          " — " +
          label(list.length - 1) +
          " · " +
          (distance / 1000).toFixed(2) +
          " km",
      ).value = String(i);
    });
    picker.onchange = () => {
      this.segment = Number(picker.value);
      this.offset = 0;
      this.draw();
    };
    const action = (name: string, fn: () => void) => {
      const el = element(
        row,
        "button",
        name,
        "padding:4px 8px;border:1px solid #cbd9e3;background:white;color:#17334b;cursor:pointer;border-radius:5px",
      );
      el.type = "button";
      el.onclick = fn;
    };
    action("−", () => this.zoom(4));
    action("+", () => this.zoom(-4));
    action("关闭", () => this.toggle(this.active));
    const legend = element(
      this.el,
      "div",
      "",
      "margin:3px 0;display:flex;gap:10px;flex-wrap:wrap;font-size:11px",
    );
    element(legend, "span", "●  塔位原点", "color:#bd6315");
    element(legend, "span", "━  工程地面 / 融合面", "color:#197450");
    element(legend, "span", "━  导地线示意", "color:#285eac");
    return picker;
  }
  get visible() {
    return !this.el.hidden;
  }
  toggle(i: number) {
    this.el.hidden = !this.el.hidden;
    this.trigger?.setAttribute("aria-expanded", String(this.visible));
    if (this.visible) this.focus(i);
  }
  dispose() {
    this.resize.disconnect();
    this.el.remove();
  }
  private zoom(delta: number) {
    this.size = Math.min(65, Math.max(3, this.size + delta));
    this.draw();
  }
  focus(i: number) {
    this.active = i;
    if (!this.visible) return;
    const contains = (seg: Segment) => seg.list.some((s) => s.index === i);
    if (this.lines.length && !contains(this.lines[this.segment])) {
      const n = this.lines.findIndex(contains);
      if (n >= 0) this.segment = n;
    }
    const pos =
      this.lines[this.segment]?.list.findIndex((s) => s.index === i) ?? -1;
    if (pos >= 0) this.offset = Math.max(0, pos - Math.floor(this.size / 2));
    this.draw();
  }
  private point(e: MouseEvent, select: boolean) {
    const x = e.clientX - this.chart.getBoundingClientRect().left;
    if (!this.marks.length) return;
    const { s } = this.marks.reduce((p, q) =>
      Math.abs(p.x - x) < Math.abs(q.x - x) ? p : q,
    );
    this.describe(s);
    if (select) this.select(this.route.sites[s.index].id);
  }
  private describe(s: Station) {
    const a = this.route.sites[s.index],
      g = this.route.corridor.height(a.id);
    const fmt = (n?: number) => (n == null ? "缺失" : n.toFixed(2) + " m");
    this.caption.textContent =
      a.name +
      "  ·  累计 " +
      fmt(s.distance) +
      "  ·  原点 " +
      fmt(a.coord[2]) +
      "  ·  地面 " +
      fmt(g == null ? undefined : g + (this.route.origin[2] ?? 0)) +
      "  ·  仅供浏览";
  }
  draw() {
    if (!this.visible) return;
    const line = this.lines[this.segment];
    if (!line) {
      this.caption.textContent = "没有可确认的跨塔引用，无法生成连续纵断面";
      return;
    }
    const max = Math.max(0, line.list.length - this.size);
    this.offset = Math.min(this.offset, max);
    this.picker.value = String(this.segment);
    this.slider.max = String(max);
    this.slider.value = String(this.offset);
    this.slider.hidden = !max;
    const list = line.list.slice(this.offset, this.offset + this.size);
    const { chart } = this,
      w = chart.clientWidth,
      h = chart.clientHeight;
    if (!w || !h) return;
    const d = Math.min(2, window.devicePixelRatio || 1);
    chart.width = w * d;
    chart.height = h * d;
    const ctx = chart.getContext("2d")!;
    ctx.scale(d, d);
    const { ground, conductors, bases, low, high } = series(this.route, list);
    this.marks = [];
    if (!Number.isFinite(low)) {
      this.caption.textContent = "高程缺失";
      return;
    }
    const min = list[0].distance,
      span = Math.max(1, list[list.length - 1].distance - min);
    const x = (v: number) => 50 + ((w - 82) * (v - min)) / span;
    const y = (v: number) =>
      h - 30 - ((h - 58) * (v - low)) / Math.max(high - low, 1);
    ctx.font = "11px system-ui";
    ctx.fillStyle = "#5b7288";
    ctx.strokeStyle = "#dbe5eb";
    for (let n = 0; n <= 4; n++) {
      const val = low + ((high - low) * n) / 4;
      ctx.fillText(val.toFixed(1), 2, y(val) + 3);
      ctx.beginPath();
      ctx.moveTo(44, y(val));
      ctx.lineTo(w - 12, y(val));
      ctx.stroke();
    }
    ctx.fillText("m", 1, 12);
    const stroke = (line: XY[], color: string, width: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      for (const [a, b] of line) ctx.lineTo(x(a), y(b));
      ctx.stroke();
    };
    ground.forEach((p) => stroke(p, "#177651", 2));
    conductors.forEach((p) => stroke(p, "#3468af99", 0.85));
    ctx.fillStyle = "#be6615";
    for (const [a, b] of bases) {
      ctx.beginPath();
      ctx.arc(x(a), y(b), 3, 0, Math.PI * 2);
      ctx.fill();
    }
    let last = -100;
    ctx.textAlign = "center";
    for (const s of list) {
      const u = x(s.distance),
        active = s.index === this.active;
      this.marks.push({ x: u, s });
      ctx.fillStyle = active ? "#b85100" : "#425c70";
      ctx.fillRect(u, 19, active ? 2 : 0.5, h - 40);
      if (u - last > 65 || active) {
        ctx.fillText(this.route.sites[s.index].name, u, 12, 63);
        ctx.fillText((s.distance / 1000).toFixed(2) + " km", u, h - 5);
        last = u;
      }
    }
    this.describe(list.find((s) => s.index === this.active) ?? list[0]);
  }
}
