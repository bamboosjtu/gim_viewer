import type { FragmentsModel } from "@thatopen/fragments";
import { Box3, type Matrix4, type Raycaster } from "three";
import { IFC_NEAR_DETAIL_RADIUS_M } from "@gim/gim-primitives/geometry/browseLod.js";
import type { SourceRepresentation } from "@gim/gim-sdk/geometry";
import { IfcDetailSource } from "./ifcDetailSource";
import { drawIfcDetails } from "./ifcDetailDraw";
import type { MobileLodView } from "./devLod";
import type { WorkActivity } from "./workActivity";
import type { GeometryIdentity } from "./sceneBinding";
import { systemMemoryBytes } from "../../native/projectSource";
import { requireMemory } from "../modelMemory";

type Draw = ReturnType<typeof drawIfcDetails>;
type Address = Extract<SourceRepresentation, { kind: "ifc" }>;
type Item = { id: number; guid: string; box: Box3 };
interface Site {
  id: string;
  path: string;
  model: FragmentsModel;
  anchor: Matrix4;
  items: Map<number, Item>;
  fasteners: Set<number>;
  desired: Map<number, 1 | 2>;
  active: Map<number, Draw>;
  failed: Map<number, 1 | 2>;
  selected: Set<number>;
  draws: Set<Draw>;
}

/** Far meshes stay in place until a same-source, uniquely identified replacement is drawable. */
export class IfcTiers {
  private sites = new Map<string, Site>();
  private view?: MobileLodView;
  private pinned?: { modelId: string; expressId: number };
  private busy = false;
  private closed = false;
  private isolated = false;
  private pressure = false;
  private pressureRevision = 0;
  private source: IfcDetailSource;
  constructor(
    private sha: string,
    private activity: WorkActivity,
    read: (path: string, signal: AbortSignal) => Promise<ArrayBuffer>,
    private textureSize: number,
    private visibility: (id: string, ids: number[]) => void,
    private changed: () => void,
    private problem: (reason: string) => void,
  ) {
    this.source = new IfcDetailSource(activity, read);
  }
  async register(
    id: string,
    path: string,
    model: FragmentsModel,
    anchor: Matrix4,
    bindings: Address[],
  ) {
    if (!bindings.length) return;
    const site: Site = {
      id,
      path,
      model,
      anchor,
      items: new Map(),
      fasteners: new Set(),
      desired: new Map(),
      active: new Map(),
      failed: new Map(),
      selected: new Set(),
      draws: new Set(),
    };
    this.sites.set(id, site);
    const [ids, categories] = await Promise.all([
      model.getItemsIdsWithGeometry(),
      model.getItemsOfCategories([/^IFC(?:MECHANICAL)?FASTENER$/i]),
    ]);
    if (this.closed) return;
    for (const list of Object.values(categories))
      for (const n of list) site.fasteners.add(n);
    await this.indexItems(site, ids, bindings);
    if (this.closed) return;
    // Unknown or ambiguous mappings keep their available far geometry.
    if (site.fasteners.size === ids.length) site.fasteners.clear();
    for (const n of site.fasteners)
      if (!site.items.has(n)) site.fasteners.delete(n);
    this.visibility(id, [...site.fasteners]);
    this.evaluate(site);
    this.run();
  }
  private async indexItems(site: Site, ids: number[], bindings: Address[]) {
    const model = site.model;
    const byId = new Map(bindings.map((b) => [b.expressId, b.globalId]));
    const guids = new Map<string, number>();
    for (const guid of byId.values())
      guids.set(guid, (guids.get(guid) ?? 0) + 1);
    model.object.updateWorldMatrix(true, false);
    for (let i = 0; i < ids.length; i += 512) {
      if (this.closed) return;
      const page = ids.slice(i, i + 512);
      const [boxes, names] = await Promise.all([
        model.getBoxes(page),
        model.getGuidsByLocalIds(page),
      ]);
      if (boxes.length !== page.length || names.length !== page.length)
        throw Error("IFC 区域索引与来源不一致");
      for (const [j, number] of page.entries()) {
        const guid = byId.get(number),
          box = boxes[j];
        if (
          guid &&
          guids.get(guid) === 1 &&
          guid === names[j] &&
          !box.isEmpty()
        )
          site.items.set(number, { id: number, guid, box });
      }
    }
  }
  hides(modelId: string, id: number) {
    const s = this.sites.get(modelId);
    return (
      !!s &&
      ((s.fasteners.has(id) && !s.failed.has(id) && !s.selected.has(id)) ||
        s.active.has(id))
    );
  }
  hidden(modelId: string) {
    const s = this.sites.get(modelId);
    return s
      ? [...new Set([...s.fasteners, ...s.active.keys()])].filter((id) =>
          this.hides(modelId, id),
        )
      : [];
  }
  camera(view: MobileLodView) {
    this.view = view;
    for (const s of this.sites.values()) this.evaluate(s);
    this.run();
  }
  fine(id?: { modelId: string; expressId: number }) {
    this.pinned = id;
    for (const s of this.sites.values()) {
      if (s.id === id?.modelId) s.failed.delete(id.expressId);
      this.evaluate(s);
    }
    this.run();
  }
  setMemoryPressure(pressure: boolean) {
    if (this.pressure === pressure) return;
    this.pressure = pressure;
    this.pressureRevision++;
    if (pressure) this.source.release();
    for (const site of this.sites.values()) this.evaluate(site);
    if (!pressure) this.run();
  }
  select(modelId: string, ids: number[], isolated: boolean) {
    this.isolated = isolated;
    const s = this.sites.get(modelId);
    if (!s) return;
    s.selected = new Set(ids);
    this.evaluate(s);
    this.paint(s);
    this.run();
  }
  private evaluate(s: Site) {
    const restore: number[] = [];
    for (const o of s.items.values()) {
      const permitted =
        !this.pressure && (!this.isolated || s.selected.has(o.id));
      const fine =
        this.pinned?.modelId === s.id && this.pinned.expressId === o.id;
      const near =
        this.view &&
        o.box.distanceToPoint(this.view.eye) <= IFC_NEAR_DETAIL_RADIUS_M &&
        this.view.frustum.intersectsBox(o.box);
      const level = permitted ? (fine ? 2 : near ? 1 : 0) : 0;
      if ((s.desired.get(o.id) ?? 0) === level) continue;
      if (level === 1 && s.active.get(o.id)?.lod === 2) {
        s.active.delete(o.id);
        restore.push(o.id);
      }
      s.failed.delete(o.id);
      if (level) s.desired.set(o.id, level);
      else {
        s.desired.delete(o.id);
        if (s.active.delete(o.id)) restore.push(o.id);
      }
    }
    if (restore.length) {
      this.paint(s);
      this.visibility(s.id, restore);
      this.changed();
    }
  }
  private paint(s: Site) {
    for (const group of s.draws) {
      if (![...group.ids].some((id) => s.active.get(id) === group)) {
        group.draw.dispose();
        s.draws.delete(group);
        continue;
      }
      group.draw.update(
        (hit) => s.selected.has(hit.expressId!),
        this.isolated,
        (key) => s.active.get(Number(key)) === group,
      );
    }
  }
  private next() {
    for (const level of [2, 1] as const)
      for (const site of this.sites.values()) {
        const ids: Item[] = [];
        for (const [id, lod] of site.desired) {
          if (
            lod === level &&
            site.failed.get(id) !== lod &&
            site.active.get(id)?.lod !== lod
          )
            ids.push(site.items.get(id)!);
          if (ids.length === 32) break;
        }
        if (ids.length) return { site, level, ids };
      }
  }
  private async load(s: Site, lod: 1 | 2, items: Item[]) {
    if (this.closed) return;
    const revision = this.pressureRevision;
    const current = () => !this.closed && revision === this.pressureRevision;
    const ids = items
      .filter((o) => s.desired.get(o.id) === lod)
      .map((o) => ({ expressId: o.id, globalId: o.guid }));
    if (!ids.length) return;
    try {
      const result = await this.source.objects(s.path, lod, ids);
      if (!current()) return;
      result.objects = result.objects.filter(
        (o) => s.desired.get(o.expressId) === lod,
      );
      if (!result.objects.length) return;
      const bytes = [...result.meshes.values()].reduce(
        (n, g) => n + g.vertices.byteLength + g.indices.byteLength,
        0,
      );
      requireMemory(bytes, await systemMemoryBytes(), "IFC 区域表示");
      if (!current()) return;
      result.objects = result.objects.filter(
        (o) => s.desired.get(o.expressId) === lod,
      );
      const group = drawIfcDetails(
        result,
        s.path,
        s.id,
        this.sha,
        lod,
        s.anchor,
        this.textureSize,
      );
      const failed = result.objects.filter((o) => !group.ids.has(o.expressId));
      for (const o of failed) s.failed.set(o.expressId, lod);
      if (failed.length) {
        this.visibility(
          s.id,
          failed.map((o) => o.expressId),
        );
        this.problem(
          s.path +
            " · #" +
            failed[0].expressId +
            " · " +
            (failed[0].error ?? "细化无可绘制几何"),
        );
      }
      if (!group.ids.size) {
        group.draw.dispose();
        return;
      }
      s.model.object.parent!.add(group.draw.object);
      group.draw.object.updateWorldMatrix(true, true);
      s.draws.add(group);
      for (const id of group.ids) s.active.set(id, group);
      this.paint(s);
      this.visibility(s.id, [...group.ids]);
      this.changed();
    } catch (error) {
      if (current()) {
        for (const o of ids) s.failed.set(o.expressId, lod);
        this.visibility(
          s.id,
          ids.map((o) => o.expressId),
        );
        this.problem(s.path + " · " + String(error));
      }
    }
  }
  private run() {
    if (this.busy || this.closed) return;
    this.busy = true;
    this.drain().then(
      () => {
        this.busy = false;
        if (!this.closed && this.next()) this.run();
      },
      (e) => {
        this.busy = false;
        this.problem(String(e));
      },
    );
  }
  private async drain() {
    while (!this.closed) {
      const work = this.next();
      if (!work) return;
      await this.activity.run(() => this.load(work.site, work.level, work.ids));
    }
  }
  counts() {
    let lod1 = 0,
      lod2 = 0;
    for (const s of this.sites.values())
      for (const g of s.active.values())
        if (g.lod === 2) lod2++;
        else lod1++;
    return { lod1, lod2 };
  }
  pick(ray: Raycaster) {
    let best: { identity: GeometryIdentity; distance: number } | undefined;
    for (const s of this.sites.values())
      for (const g of s.draws) {
        const hit = g.draw.pick(ray);
        if (hit && (!best || hit.distance < best.distance)) best = hit;
      }
    return best;
  }
  dispose() {
    this.closed = true;
    this.source.dispose();
    for (const s of this.sites.values())
      for (const g of s.draws) g.draw.dispose();
    this.sites.clear();
  }
}
