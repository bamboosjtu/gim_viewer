/** O(1) per tick. Scene-only redraws yield time to import/IPC; camera/input bypass the cooldown.
 * This limits drawing, not camera updates, Fragments updates or business scheduling. */
export class RenderDemand {
  private dirty = true;
  private urgent = true;
  private nextSceneAt = -Infinity;
  private startedAt = 0;
  private released = false;
  constructor(
    private renderer: { needsUpdate: boolean },
    private now: () => number = () => performance.now(),
    private minimumBackgroundInterval = 80,
  ) {}
  request = (urgent = false): void => {
    if (this.released) return;
    this.dirty = true;
    this.urgent ||= urgent;
    this.tick();
  };
  tick = (): void => {
    if (
      !this.released &&
      (this.urgent || (this.dirty && this.now() >= this.nextSceneAt))
    )
      this.renderer.needsUpdate = true;
  };
  before = (): void => {
    this.dirty = false;
    this.urgent = false;
    this.startedAt = this.now();
  };
  after = (): void => {
    const now = this.now(),
      elapsed = Math.max(0, now - this.startedAt);
    // Let geometry decoding and IFC commits run between expensive background
    // renders. Camera and explicit visibility changes still draw immediately.
    this.nextSceneAt =
      now +
      Math.min(1500, Math.max(this.minimumBackgroundInterval, elapsed * 3));
  };
  delay(): number | undefined {
    if (this.released || !this.dirty) return undefined;
    return this.urgent ? 0 : Math.max(0, this.nextSceneAt - this.now());
  }
  dispose(): void {
    this.released = true;
  }
}

/** Immutable local placement. World matrices still follow reparenting and anchors. */
export function freezeContainerLocalMatrix(container: {
  matrixAutoUpdate: boolean;
  updateMatrix(): void;
}): void {
  if (container.matrixAutoUpdate) container.updateMatrix();
  container.matrixAutoUpdate = false;
}

type Attribute = { version: number } | { data: { version: number } };
interface TileGeometry {
  index: { version: number } | null;
  drawRange: { start: number; count: number };
  groups: ReadonlyArray<{
    start: number;
    count: number;
    materialIndex?: number;
  }>;
  attributes: Record<string, Attribute>;
}
type Color = { r: number; g: number; b: number };
interface TileMaterial {
  version: number;
  visible: boolean;
  opacity: number;
  color?: Color;
  emissive?: Color;
  side: number;
  transparent: boolean;
  depthTest: boolean;
  depthWrite: boolean;
}
interface Tile {
  visible: boolean;
  layers: { mask: number };
  renderOrder: number;
  geometry: TileGeometry;
  matrix: { elements: readonly number[] };
  material: TileMaterial | TileMaterial[];
}
interface FragmentVisualModel {
  tiles: ReadonlyMap<unknown, Tile>;
  onViewUpdated: {
    add(callback: () => void): void;
    remove(callback: () => void): void;
  };
}
type Check = (value: unknown) => void;
function checkGeometry(geometry: TileGeometry, check: Check) {
  check(geometry);
  check(geometry.index);
  check(geometry.index?.version);
  check(geometry.drawRange.start);
  check(geometry.drawRange.count);
  for (const group of geometry.groups) {
    check(group.start);
    check(group.count);
    check(group.materialIndex);
  }
  check(null);
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    check(name);
    check(attribute);
    if ("data" in attribute) {
      check(attribute.data);
      check(attribute.data.version);
    } else check(attribute.version);
  }
  check(null);
}
function checkMaterial(material: TileMaterial, check: Check) {
  check(material);
  check(material.version);
  check(material.visible);
  check(material.opacity);
  check(material.color?.r);
  check(material.color?.g);
  check(material.color?.b);
  check(material.emissive?.r);
  check(material.emissive?.g);
  check(material.emissive?.b);
  check(material.side);
  check(material.transparent);
  check(material.depthTest);
  check(material.depthWrite);
}
function updateTile(mesh: Tile, previous: unknown[]) {
  let index = 0,
    changed = false;
  const check: Check = (value) => {
    if (previous[index] !== value) {
      previous[index] = value;
      changed = true;
    }
    index++;
  };
  check(mesh.visible);
  check(mesh.layers.mask);
  check(mesh.renderOrder);
  for (const value of mesh.matrix.elements) check(value);
  checkGeometry(mesh.geometry, check);
  for (const material of Array.isArray(mesh.material)
    ? mesh.material
    : [mesh.material])
    checkMaterial(material, check);
  if (previous.length !== index) {
    previous.length = index;
    changed = true;
  }
  return changed;
}
/** Fragments reports completions for unchanged views. Only inspect tile metadata and Three versions. */
export function observeFragmentVisualChanges(
  model: FragmentVisualModel,
  request: () => void,
) {
  const snapshots = new WeakMap<Tile, unknown[]>();
  let size = -1;
  const update = () => {
    let changed = size !== model.tiles.size;
    size = model.tiles.size;
    for (const mesh of model.tiles.values()) {
      let previous = snapshots.get(mesh);
      if (!previous) {
        previous = [];
        snapshots.set(mesh, previous);
        changed = true;
      }
      if (updateTile(mesh, previous)) changed = true;
    }
    if (changed) request();
  };
  model.onViewUpdated.add(update);
  return () => model.onViewUpdated.remove(update);
}
