import { LineCompiler } from "./client.js";
import {
  portScale,
  translationUnits,
  stringPlacementScale,
} from "./placement.js";
import {
  parseCbmText,
  parseDev,
  parsePhm,
  SourceMatrixDecoder,
} from "@gim/gim-sdk/parser";
import {
  composePlacement,
  identityPlacement,
  type CompiledGeometrySource,
} from "@gim/gim-sdk/geometry";
import { parseLineFam } from "@gim/powerline-core";
import type { Site, Sources } from "./switch";

type Matrix = readonly number[];
export type Item = {
  source: CompiledGeometrySource;
  path: string;
  matrix: Matrix;
  height?: number;
  slot: string;
  exposure?: number;
  ground?: number;
};
type Document = ReturnType<typeof parseDev> | ReturnType<typeof parsePhm>;
const budget = 20000;
const readText = (b: Uint8Array) => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch {
    return new TextDecoder("gb18030", { fatal: true }).decode(b);
  }
};
function cached<T>(
  map: Map<string, Promise<T>>,
  key: string,
  get: () => Promise<T>,
  limit = 1024,
) {
  const hit = map.get(key);
  if (hit) return hit;
  if (map.size >= limit) map.delete(map.keys().next().value!);
  const value = get().catch((e) => {
    map.delete(key);
    throw e;
  });
  map.set(key, value);
  return value;
}
function famValue(rows: ReturnType<typeof parseLineFam>, key: string) {
  const found = rows.filter((f) => f.prop_key.toUpperCase() === key);
  const v = found.length === 1 ? found[0].prop_value?.trim() : undefined;
  return v && Number.isFinite(+v) ? Number(v) : undefined;
}
type Component = {
  ground?: number;
  slot: string;
  path: string;
  matrix: Matrix;
  height?: number;
  exposure?: number;
  modLeg?: string;
  role?: string;
};
type State = {
  scale: number;
  cache: Map<string, Promise<CompiledGeometrySource>>;
  site: Site;
  items: Item[];
  errors: number;
  edges: number;
  detail: boolean;
  current: () => boolean;
};
export class AssemblyReader {
  private files = new Map<string, Promise<string>>();
  private docs = new Map<string, Promise<Document>>();
  private geometry = new Map<string, Promise<CompiledGeometrySource>>();
  private compiler = new LineCompiler();
  constructor(private store: Sources) {}
  dispose() {
    this.compiler.dispose();
    this.files.clear();
    this.docs.clear();
    this.geometry.clear();
  }
  private text(path: string) {
    return cached(
      this.files,
      path,
      async () => readText(await this.store.read(path)),
      256,
    );
  }
  private resolve(owner: string, value: string) {
    const p = value && this.store.resolve(value, owner);
    if (!p) throw Error("找不到唯一来源 " + value);
    return p;
  }
  async collect(site: Site, detail: boolean, current: () => boolean) {
    const state: State = {
      scale: 1,
      cache: new Map(),
      site,
      items: [],
      errors: 0,
      edges: 0,
      detail,
      current,
    };
    const group = parseCbmText(await this.text(site.path), site.path);
    const fields = Object.entries(group.properties).filter(([k]) =>
      /^(TOWER\d+|STRING\d+\.STRING|BASE\d+(\.BASE)?|SUBDEVICE\d+)$/i.test(k),
    );
    fields.sort(
      ([a], [b]) => Number(!/^TOWER/i.test(a)) - Number(!/^TOWER/i.test(b)),
    );
    let scaleChosen = false;
    for (const [slot, ref] of fields) {
      if (!current() || state.edges >= budget) break;
      if (!detail && !/^TOWER/i.test(slot)) continue;
      if (!scaleChosen && !/^TOWER/i.test(slot)) {
        state.scale = await this.scaleFor(group.properties, state);
        scaleChosen = true;
      }
      try {
        const comp = await this.component(site.path, slot, ref);
        await this.walk(
          state,
          { ...comp, modLeg: group.properties.MODLEG },
          new Set(),
        );
      } catch {
        state.errors++;
      }
    }
    return {
      items: state.items,
      errors:
        state.errors + Number(state.edges >= budget || !state.items.length),
    };
  }
  private async scaleFor(fields: Readonly<Record<string, string>>, s: State) {
    const tower = s.items.find(
      (i) => i.slot.startsWith("TOWER0/") && i.source.format === "line-mod",
    );
    if (!tower) return 1;
    const evidence = new Set<number>();
    const heights = new Set<number>();
    for (const k of Object.keys(fields)
      .filter((k) => /^STRING\d+\.STRING$/.test(k))
      .slice(0, 16)) {
      if (!s.current()) break;
      try {
        const row = await this.component(s.site.path, k, fields[k]);
        const scale = portScale(
          tower.source,
          fields[k.replace(".STRING", ".GPOINT")],
          row.matrix,
        );
        if (scale) evidence.add(scale);
        const inferred = stringPlacementScale(tower.height, row.matrix[14]);
        if (inferred) heights.add(inferred);
      } catch {
        /* The traversal reports unresolved components. */
      }
    }
    const units = evidence.size ? evidence : heights;
    if (units.size > 1) s.errors++;
    return units.size === 1 ? [...units][0] : 1;
  }
  private async component(
    owner: string,
    slot: string,
    ref: string,
  ): Promise<Component> {
    const file = this.resolve(owner, ref);
    const row = parseCbmText(await this.text(file), file);
    const raw = row.properties.TRANSFORMMATRIX;
    const decoder = new SourceMatrixDecoder();
    const matrix = raw == null ? identityPlacement : decoder.read(raw);
    decoder.finish();
    if (
      !matrix ||
      row.diagnostics.some((d) => d.field?.toUpperCase() === "TRANSFORMMATRIX")
    )
      throw Error("部件矩阵无效");
    const path = this.resolve(file, row.objectModelPointer);
    let attrs: ReturnType<typeof parseLineFam> = [];
    if (/^(TOWER|BASE)/i.test(slot) && row.properties.BASEFAMILY) {
      try {
        attrs = parseLineFam(
          await this.text(this.resolve(file, row.properties.BASEFAMILY)),
        );
      } catch {
        /* Optional for skeleton. */
      }
    }
    return {
      slot,
      path,
      matrix,
      height: famValue(attrs, "NOMINALHEIGHT"),
      ground: famValue(attrs, "ELEVATION"),
      exposure: famValue(
        attrs.filter((a) => a.display_key?.trim() === "露高m"),
        "PLP",
      ),
    };
  }
  private async collectLeaf(s: State, c: Component) {
    const { path } = c;
    if (!s.detail && /\.stl$/i.test(path)) return;
    const key = JSON.stringify([
      path,
      s.detail,
      c.height,
      c.modLeg,
      c.role,
      c.slot.split("/")[0].replace(/\d+/g, ""),
    ]);
    let work = s.cache.get(key);
    if (!work) {
      work = cached(this.geometry, key, () => this.compile(c, s.detail), 128);
      s.cache.set(key, work);
    }
    const source = await work;
    if (s.current())
      s.items.push({
        ...c,
        matrix: translationUnits(c.matrix, s.scale),
        source,
      });
  }
  private async walk(
    s: State,
    c: Component,
    stack: Set<string>,
  ): Promise<void> {
    if (!s.current() || ++s.edges > budget) return;
    const { path } = c;
    if (stack.has(path) || stack.size >= 64) throw Error("装配环或深度越限");
    if (/\.(stl|mod)$/i.test(path)) {
      return this.collectLeaf(s, c);
    }
    if (!/\.(dev|phm)$/i.test(path)) throw Error("不支持的来源");
    const doc = await cached(
      this.docs,
      path,
      async () => {
        const text = await this.text(path);
        return /\.dev$/i.test(path)
          ? parseDev(text, path)
          : parsePhm(text, path);
      },
      256,
    );
    const invalid = new Set(
      (doc.sourceDiagnostics ?? [])
        .filter(
          (d) =>
            d.kind === "invalid-source-matrix" || d.kind === "ambiguous-field",
        )
        .map((d) => d.field.toUpperCase()),
    );
    stack.add(path);
    const links = [
      ...doc.solidModels,
      ...("subDevices" in doc
        ? doc.subDevices.map((q) => ({
            sourceSlot: "SUBDEVICE" + q.sourceIndex,
            solidModelPath: q.devPath,
            transformMatrix: q.transformMatrix,
          }))
        : []),
    ];
    for (const link of links) {
      if (!s.current() || s.edges >= budget) break;
      if (s.edges % 256 === 255)
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      try {
        const index = link.sourceSlot?.match(/\d+$/)?.[0];
        if (index != null && invalid.has("TRANSFORMMATRIX" + index)) continue;
        const child = this.resolve(path, link.solidModelPath);
        const matrix = composePlacement(c.matrix, link.transformMatrix);
        await this.walk(
          s,
          {
            ...c,
            role: "type" in doc ? doc.type.toUpperCase() : c.role,
            path: child,
            matrix,
            slot: c.slot + "/" + link.sourceSlot,
          },
          stack,
        );
      } catch {
        s.errors++;
      }
    }
    stack.delete(path);
    if (doc.sourceDiagnostics?.length) s.errors += doc.sourceDiagnostics.length;
  }
  private async compile(c: Component, detail: boolean) {
    const { path, slot, height, modLeg } = c;
    const data = /\.stl$/i.test(path)
      ? await this.store.read(path)
      : await this.text(path);
    return this.compiler.run({
      path,
      slot,
      height,
      modLeg,
      data,
      detail,
      role: c.role,
    });
  }
}
