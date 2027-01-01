import type { LineInput, Point } from "./switch.js";
import type { Vector3 } from "three";
import { localFrame } from "@gim/powerline-core/spatial.js";

export type Height = (x: number, y: number) => number | undefined;
const side = 150;
const size = side * side * 2;

async function bounded(stream: ReadableStream<Uint8Array>, max: number) {
  const reader = stream.getReader(),
    out = new Uint8Array(max);
  let n = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (n + part.value.length > max) throw Error("地形响应过大");
      out.set(part.value, n);
      n += part.value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return out.slice(0, n);
}
export async function decodeHeight(stream: ReadableStream<Uint8Array>) {
  const payload = await bounded(stream, 131072);
  const grid = await bounded(
    new Blob([payload])
      .stream()
      .pipeThrough(new DecompressionStream("deflate")),
    size,
  );
  if (grid.byteLength !== size) throw Error("未知高程格式");
  return new DataView(grid.buffer);
}
export function sampleHeight(tile: DataView, u: number, v: number) {
  if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1) || tile.byteLength !== size)
    return;
  const x = u * (side - 1),
    y = v * (side - 1);
  const i = Math.min(side - 2, Math.floor(x)),
    j = Math.min(side - 2, Math.floor(y));
  const values = [0, 1, side, side + 1].map((k) =>
    tile.getInt16(2 * (j * side + i + k), true),
  );
  if (values.some((h) => h < -500 || h > 9000)) return;
  const [a, b, c, d] = values;
  return (
    (a + (b - a) * (x - i)) * (1 - y + j) + (c + (d - c) * (x - i)) * (y - j)
  );
}
// Only transfer local relief. Never substitute the absolute DEM datum for a GIM elevation.
export function residual(
  sample: Height | undefined,
  a: Vector3,
  b: Vector3,
  p: Vector3,
  t: number,
) {
  if (!sample || t <= 0 || t >= 1) return 0;
  const ha = sample(a.x, a.y),
    hb = sample(b.x, b.y),
    hp = sample(p.x, p.y);
  if (ha == null || hb == null || hp == null) return 0;
  const fade = Math.min(1, 8 * t, 8 * (1 - t));
  return (hp - ha * (1 - t) - hb * t) * fade * fade * (3 - 2 * fade);
}
export class Relief {
  private cache = new Map<string, DataView>();
  private pending?: AbortController;
  private level = 12;
  private tile: (x: number, y: number) => [number, number];
  constructor(
    origin: Point,
    private input: LineInput,
  ) {
    const frame = localFrame(origin);
    const sx = frame([origin[0] + 1, origin[1]])[0],
      sy = frame([origin[0], origin[1] + 1])[1];
    const n = 2 ** this.level / 360;
    this.tile = (x, y) => [
      (origin[0] + 180 + x / sx) * n,
      (90 - origin[1] - y / sy) * n,
    ];
  }
  sample: Height = (x, y) => {
    const [u, v] = this.tile(x, y);
    const a = Math.floor(u),
      b = Math.floor(v);
    const grid = this.cache.get(a + "/" + b);
    if (grid) return sampleHeight(grid, u - a, v - b);
  };
  stop() {
    this.pending?.abort();
    this.pending = undefined;
  }
  dispose() {
    this.stop();
    this.cache.clear();
  }
  async load(points: Vector3[]) {
    this.stop();
    if (!this.input.terrainUrl?.(0, 0, this.level))
      return "请先在地图设置中配置天地图密钥";
    const request = (this.pending = new AbortController());
    const jobs = new Map<string, [number, number]>();
    for (const p of points)
      for (const dx of [-80, 0, 80])
        for (const dy of [-80, 0, 80]) {
          const [x, y] = this.tile(p.x + dx, p.y + dy).map(Math.floor);
          if (
            x < 0 ||
            x >= 2 ** this.level ||
            y < 0 ||
            y >= 2 ** (this.level - 1)
          )
            continue;
          const key = x + "/" + y;
          if (jobs.size < 12) jobs.set(key, [x, y]);
        }
    let ready = 0;
    const queue = [...jobs.entries()];
    const worker = async () => {
      while (queue.length && !request.signal.aborted) {
        const [key, [x, y]] = queue.shift()!;
        try {
          const grid =
            this.cache.get(key) ?? (await this.read(x, y, request.signal));
          if (request.signal.aborted) return;
          this.cache.delete(key);
          this.cache.set(key, grid);
          if (this.cache.size > 16)
            this.cache.delete(this.cache.keys().next().value!);
          ready++;
        } catch {
          /* Independent failures keep the engineering surface. */
        }
      }
    };
    await Promise.all([worker(), worker()]);
    if (request.signal.aborted) return;
    if (!ready || points.every((p) => this.sample(p.x, p.y) == null))
      return "天地图不可用 · 保留工程地面";
    return "© 天地图 · 相对起伏参考 " + ready + "/" + jobs.size;
  }
  private async read(x: number, y: number, signal: AbortSignal) {
    const url = this.input.terrainUrl?.(x, y, this.level);
    if (!url) throw Error("密钥不可用");
    const request = new AbortController();
    const cancel = () => request.abort();
    signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(cancel, 10000);
    try {
      const response = await fetch(url, {
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        redirect: "error",
        signal: request.signal,
      });
      if (!response.ok || !response.body) throw Error("瓦片不可用");
      return await decodeHeight(response.body);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    }
  }
}
