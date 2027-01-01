import { disposeGroup } from "./geometry.js";
import * as T from "three";
import { placeGeometrySource } from "@gim/gim-sdk/geometry";
import type { AssemblyReader, Item } from "./assembly.js";
import type { overview } from "./route.js";

function skeleton(items: Item[], id: string) {
  const g = new T.Group();
  const material = new T.LineBasicMaterial({ color: 0x4d6175 });
  let count = 0;
  for (const item of items) {
    const batch = placeGeometrySource(item.source, [
      {
        rootOccurrence: id,
        assemblyPath: item.slot,
        localToParent: item.matrix,
      },
    ]);
    for (const obj of batch.objects)
      for (const part of obj.parts) {
        const template = batch.templates.get(part.templateKey);
        if (template?.kind !== "line-segments") continue;
        const geometry = new T.BufferGeometry();
        geometry.setAttribute(
          "position",
          new T.BufferAttribute(template.positions, 3),
        );
        const lines = new T.LineSegments(geometry, material);
        lines.matrixAutoUpdate = false;
        lines.matrix
          .fromArray(part.localToParent)
          .premultiply(new T.Matrix4().makeScale(0.001, 0.001, 0.001));
        g.add(lines);
        count += template.positions.length / 6;
      }
  }
  if (!g.children.length) material.dispose();
  g.userData.id = id;
  return { g, count };
}
function prepareSite(
  route: ReturnType<typeof overview>,
  i: number,
  items: Item[],
) {
  const site = route.sites[i];
  const ground = items.find((t) => t.slot.startsWith("TOWER0/"))?.ground;
  if (ground != null && site.coord[2] != null)
    route.corridor.add(site.id, route.locations[i], ground - site.coord[2]);
  const model = skeleton(items, site.id);
  model.g.position.copy(route.locations[i]);
  model.g.rotation.z = ((site.angle ?? 0) * Math.PI) / 180;
  model.g.userData.rods = model.count;
  return model;
}
const nextFrame = () =>
  new Promise<void>((done) => requestAnimationFrame(() => done()));
/** Render source skeletons in small turns. The focused assembly owns a separate budget. */
export function surroundings(
  reader: AssemblyReader,
  route: ReturnType<typeof overview>,
  signal: AbortSignal,
  invalidate: () => void,
) {
  const shown = new Map<number, T.Group>();
  let selected = -1,
    disposed = false;
  const current = () => !signal.aborted && !disposed;
  const pending = new Set<number>(route.blocks ? [] : route.sites.keys());
  let wanted = new Set<number>(),
    fixed: number[] = [];
  const max = route.mobile ? 48 : 144;
  const budget = route.mobile ? 70000 : 300000;
  let count = 0;
  const failed = new Set<number>();
  function update(indices: number[]) {
    wanted = new Set([...fixed, ...indices].slice(0, max));
    for (const [i, g] of shown)
      if (!wanted.has(i)) {
        count -= Number(g.userData.rods);
        disposeGroup(g);
        shown.delete(i);
      }
    pending.clear();
    for (const i of wanted) if (!shown.has(i) && !failed.has(i)) pending.add(i);
    if (pending.size) run();
  }
  let preferred: number[] = [];
  async function populate() {
    while (pending.size && current()) {
      const i = preferred.shift() ?? pending.values().next().value!;
      // A camera update can requeue an in-flight read before it settles.
      if (!pending.delete(i) || shown.has(i) || failed.has(i)) continue;
      if (count >= (route.blocks ? budget : 500000) && !fixed.includes(i))
        break;
      if (document.hidden) await nextFrame();
      if (!current()) return;
      try {
        const site = route.sites[i];
        const valid = () => current() && (!route.blocks || wanted.has(i));
        const input = await reader.collect(site, false, valid);
        if (!valid()) continue;
        const model = prepareSite(route, i, input.items);
        model.g.visible = selected !== i;
        route.root.add(model.g);
        shown.set(i, model.g);
        count += model.count;
        invalidate();
      } catch {
        failed.add(i);
        /* Keep the site marker; selection reports the local source issue. */
      }
      await nextFrame();
    }
  }
  const run = queueRunner(populate, current, route.root);
  if (!route.blocks) run();
  return {
    update,
    prioritize(indices: number[]) {
      fixed = indices;
      if (route.blocks) update([...wanted]);
      preferred = indices.filter((i) => pending.has(i));
    },
    replace(i: number) {
      const old = shown.get(selected);
      if (old) old.visible = true;
      selected = i;
      const group = shown.get(i);
      if (group) group.visible = false;
    },
    dispose() {
      disposed = true;
      shown.clear();
    },
  };
}

function queueRunner(
  populate: () => Promise<void>,
  current: () => boolean,
  root: T.Group,
) {
  let working = false;
  function run() {
    if (working) return;
    working = true;
    populate()
      .catch((error: unknown) => {
        if (current()) root.userData.issue = String(error);
      })
      .finally(() => {
        working = false;
      });
  }
  return run;
}
