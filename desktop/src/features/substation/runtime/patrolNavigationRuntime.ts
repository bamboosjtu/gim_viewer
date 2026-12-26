import { matrixPolicy, matrixPolicySuffix } from '../../../shared/matrixPolicy.js';
import { PatrolBarriers } from './patrolBarriers.js';
import { PatrolWindows } from './patrolWindows.js';
import { DoorAnimation } from '../../../viewer/patrol/doorAnimation.js';
import { inspectPassage } from '@gim/patrol-core/doors';
import { compilePatrolAssets } from './patrolSceneCompiler.js';
import { usableAsset, usableManifest, type PatrolSceneManifest } from './patrolSceneCache.js';
import { Box3, Matrix4, Vector3 } from 'three';
import {
  gateApproaches,
  stationGateRank,
  isGateVehicle,
  type GateApproach,
  type GateBounds,
} from './patrolGate.js';
import type { AppState } from '../../../app/state.js';
import type { ProjectLoadSession } from '../../../shared/projectSession.js';
import {
  readPatrolCache,
  patrolCachePrefix,
  enterPatrolCache,
  discardPatrolEntry,
  writePatrolCache,
} from '../../../infrastructure/cache/navigation/patrolCache.js';
import { appendPatrolProduct } from './patrolIfcSources.js';
import { PatrolAssetBuilder } from '../../../infrastructure/workers/patrolAssetBuilder.js';
import { solvePatrolStep } from '@gim/patrol-core/collision';
import { doorTransform } from '@gim/patrol-core/doors';
import {
  bodyHits,
  supportHeight,
  visitTriangles,
  type PatrolAsset,
  type PlacedAsset,
} from '@gim/patrol-core/collision';
import {
  patrolProfile as profile,
  type PatrolPose,
  type PatrolSource,
  type NavigationQueryPort,
  type StepResult,
} from '@gim/patrol-core/navigation';
import type { IfcNavigationCatalog } from '../../../viewer/patrol/ifcNavigationSource.js';
import { isUsableAffineMatrix } from '../../../gim/geometry/affineMatrix.js';

import { DEV_SHAPE_POLICY } from '../../../infrastructure/cache/devLodIdentity.js';
import { GEOMETRY_CACHE_VERSION } from '@desktop/contracts.js';

const size = 8;
const codec = [
  'nav-v1',
  GEOMETRY_CACHE_VERSION,
  DEV_SHAPE_POLICY,
  'z-up-m-v1',
  'blender-ifc-walk-roles-v1',
  'door-descriptor-v1',
  'door-geometry-partition-v1',
  'door-collision-v1',
  'patrol-window-ground-v1',
  'source-oriented-door-preview-v1',
  'bvh-v1',
  'grid-' + size,
].join('/');
function sweepBounds(from: Vector3, to: Vector3) {
  const box = new Box3().setFromPoints([from, to]).expandByScalar(profile.radius);
  box.min.z = Math.min(from.z, to.z) - profile.stepDown - 0.01;
  box.max.z = Math.max(from.z, to.z) + profile.height + profile.stepUp;
  return box;
}
const xy = (a: number, b: number) => a + ',' + b;
const toEngineering = new Matrix4().makeRotationX(Math.PI / 2);
const abort = (signal: AbortSignal) => signal.throwIfAborted();

type PreparedSource = Omit<PatrolSource, 'load'>;
type Progress = (message: string, done?: number, total?: number) => void;

export class PatrolNavigationRuntime implements NavigationQueryPort {
  private readonly key: string;
  private readonly cachePrefix: string;
  private hasEstimatedSources = false;
  private unknownSources: string[] = [];
  private approaches: GateApproach[] = [];
  private vehicles: Box3[] = [];
  private siteCenter?: Vector3;
  inwardYaw(feet: Vector3) {
    if (!this.siteCenter) return;
    const d = this.siteCenter.clone().sub(feet);
    if (Math.hypot(d.x, d.y) > 1e-6) return Math.atan2(d.x, d.y);
  }
  private readonly windows = new PatrolWindows();
  private readonly doors = new Map<string, PreparedSource>();
  private readonly opened = new Map<string, { animation: DoorAnimation; close: () => void }>();
  private readonly trustedDoors = new Set<string>();
  private prepared = false;
  // If storage is unavailable, keep successful template buffers for the next entrance.
  private memoryRepair?: { assets: Map<string, PatrolAsset>; unavailable: Set<string> };
  private preparation?: Promise<void>;
  private readonly sourcesById = new Map<string, PreparedSource>();
  private readonly unavailable = new Set<string>();
  private readonly grid = new Map<string, PreparedSource[]>();
  private readonly large: PreparedSource[] = [];
  private readonly placements = new Map<string, PlacedAsset>();
  private readonly barriers = new PatrolBarriers(
    (box) => this.inBounds(box),
    (p) => {
      const box = sweepBounds(p, p);
      return solvePatrolStep(this.inBounds(box), box, p, p);
    },
  );
  private readonly builder = new PatrolAssetBuilder();
  doorAudit: NonNullable<PatrolSceneManifest['doorAudit']> = [];
  private readonly doorCatalogs = new Map<string, IfcNavigationCatalog>();
  private readonly doorOwners: Array<() => void> = [];
  lastBlocker?: Record<string, unknown>;
  lastDoorCheck?: {
    id: string;
    open: boolean;
    leafCount: number;
    passage?: unknown;
  };
  readonly metrics = {
    estimatedSectionOccurrences: 0,
    assetHits: 0,
    assetBuilds: 0,
    blocks: 0,
    sourcesPrepared: 0,
    unavailableSources: 0,
    fromCache: false,
    persisted: false,
    queries: 0,
    residentSweepSteps: 0,
    missingSweepSteps: 0,
    queryMs: [] as number[],
  };
  constructor(
    private state: AppState,
    private session: ProjectLoadSession,
  ) {
    this.cachePrefix = patrolCachePrefix(
      session.sourceSha256 ?? '',
      session.projectId ?? null,
      DEV_SHAPE_POLICY + matrixPolicySuffix(matrixPolicy(session, state.sourceGeometry)),
    );
    this.key = this.cachePrefix + codec;
  }
  get unknownSourceCount() {
    return this.unknownSources.length;
  }
  private check(signal: AbortSignal) {
    abort(signal);
    if (!this.state.isCurrentSession(this.session)) throw Error('巡视工程已切换');
    if (this.state.geometryLoadToken !== this.session.geometryToken)
      throw Error('几何批次已改变，请重新进入巡视');
  }
  private async catalog(signal: AbortSignal) {
    const state = this.state,
      dev = state.deviceLodRuntime;
    if (!state.sourceGeometry.catalog) throw Error('导航数据不完整：来源目录尚未就绪');
    const hasDev = state.sourceGeometry.catalog.occurrences.length > 0;
    const base = hasDev ? await dev?.patrolDirectory?.(signal) : undefined;
    const sources = [...(base?.sources ?? [])],
      unknown = [...(base?.unknown ?? [])];
    if (hasDev && !base)
      unknown.push(...state.sourceGeometry.catalog.occurrences.map((row) => row.id));
    const gates: GateBounds[] = [];
    const vehicles: Box3[] = [];
    const perimeter = new Box3();
    for (const entry of state.currentIfcEntries) {
      const runtime = state.ifc.regionalRuntimes.get(entry.modelId);
      if (!runtime) {
        unknown.push(entry.path);
        continue;
      }
      const directory = await this.ifcDoorCatalog(entry.path, runtime, signal);
      if (!directory) {
        unknown.push(entry.path);
        continue;
      }
      for (const id of directory.unknown) unknown.push(entry.path + '#' + id);
      for (const product of directory.products) {
        const b = product.bounds,
          id = entry.path + '#' + product.expressId;
        const bounds = new Box3(
          new Vector3().fromArray(b),
          new Vector3().fromArray(b, 3),
        ).applyMatrix4(toEngineering);
        if (isGateVehicle(product.type, product.label)) vehicles.push(bounds);
        if (/围墙|周界围栏|\bfence\b/i.test(product.label)) perimeter.union(bounds);
        if (/^(IFCDOOR(STANDARDCASE)?|IFCGATE|IFCBUILDINGELEMENTPROXY)$/.test(product.type)) {
          const rank = stationGateRank(product.label);
          if (rank) gates.push({ rank, bounds });
        }
        appendPatrolProduct(sources, runtime, entry.path, id, product, bounds, toEngineering);
      }
    }
    this.check(signal);
    return this.catalogLayout(sources, unknown, gates, vehicles, perimeter, base?.sources ?? []);
  }
  private catalogLayout(
    sources: PatrolSource[],
    unknown: string[],
    gates: GateBounds[],
    vehicles: Box3[],
    perimeter: Box3,
    base: PatrolSource[],
  ) {
    const state = this.state;
    const usable = sources.filter((row) => {
      if (isUsableAffineMatrix(row.matrix.elements)) return true;
      unknown.push(row.id);
      return false;
    });
    const site = new Box3();
    if (!perimeter.isEmpty()) site.copy(perimeter);
    else for (const row of base.length ? base : usable) site.union(row.bounds);
    const stationCenter = site.getCenter(new Vector3());
    for (const source of usable) {
      const door = source.door;
      if (!door?.evidence.includes('preview-swing')) continue;
      const hinge = new Vector3(...door.hingePosition),
        tip = new Vector3(...door.closedTip).sub(hinge);
      const inside = stationCenter.clone().sub(hinge);
      door.openAngle = ((tip.x * inside.y - tip.y * inside.x >= 0 ? 1 : -1) * Math.PI) / 2;
    }
    const byId = new Map(usable.map((row) => [row.id, row]));
    for (const occurrence of state.sourceGeometry.catalog!.occurrences) {
      const source = byId.get(occurrence.id);
      if (source && isGateVehicle('', occurrence.name)) vehicles.push(source.bounds);
      const rank = source && stationGateRank(occurrence.name);
      if (rank && source) gates.push({ rank, bounds: source.bounds });
    }
    return {
      sources: usable,
      unknown,
      center: site.isEmpty() ? undefined : stationCenter.toArray(),
      vehicles: vehicles.map(boxCoordinates),
      approaches: gateApproaches(gates, site),
    };
  }

  private async ifcDoorCatalog(
    path: string,
    runtime: import('../../../viewer/ifcRegionalRuntime.js').IfcRegionalRuntime,
    signal: AbortSignal,
  ) {
    const catalogKey = this.key + '/ifc-directory/' + path;
    let directory = await readPatrolCache<IfcNavigationCatalog>('coverage', catalogKey);
    this.check(signal);
    if (!directory) {
      try {
        directory = await runtime.patrolSource('patrol-catalog', signal);
        this.check(signal);
        await writePatrolCache('coverage', catalogKey, directory, this.cachePrefix);
      } catch {
        this.check(signal);
        return undefined;
      }
    }
    if (directory.products.some((p) => p.doorDescriptor)) this.doorCatalogs.set(path, directory);
    return directory;
  }

  prepareScene(signal: AbortSignal, progress: Progress = () => {}): Promise<void> {
    if (this.prepared) return Promise.resolve();
    if (this.preparation)
      return this.preparation.catch(() => {}).then(() => this.prepareScene(signal, progress));
    this.preparation = this.compileScene(signal, progress).finally(() => {
      this.preparation = undefined;
      this.builder.dispose();
    });
    return this.preparation;
  }

  private async compileScene(signal: AbortSignal, progress: Progress) {
    this.check(signal);
    if (!this.session.sourceSha256) throw Error('缺少工程来源身份，无法打开巡视场景');
    await enterPatrolCache(this.session.projectId ?? null, this.cachePrefix);
    this.check(signal);
    const key = this.key + '/scene-v1';
    const cached = await readPatrolCache<PatrolSceneManifest>('coverage', key);
    this.check(signal);
    this.metrics.fromCache = this.metrics.persisted = false;
    const assets = this.memoryRepair?.assets ?? new Map<string, PatrolAsset>();
    const unavailable = this.memoryRepair?.unavailable ?? new Set<string>();
    if (usableManifest(cached)) {
      progress('正在载入已编译的巡视场景…');
      for (const key of cached.unavailable) unavailable.add(key);
      for (const assetKey of new Set(cached.sources.map((row) => row.assetKey))) {
        if (assets.has(assetKey) || unavailable.has(assetKey)) continue;
        const asset = await readPatrolCache<PatrolAsset>('assets', this.key + '/' + assetKey);
        this.check(signal);
        if (usableAsset(asset)) {
          assets.set(assetKey, asset);
          this.metrics.assetHits++;
        }
      }
      if (
        cached.sources.some((row) => row.support && assets.has(row.assetKey)) &&
        cached.sources.every((row) => assets.has(row.assetKey) || unavailable.has(row.assetKey))
      ) {
        this.memoryRepair = undefined;
        this.publishScene(cached, assets);
        this.metrics.fromCache = this.metrics.persisted = true;
        return;
      }
    } else if (cached) {
      await discardPatrolEntry('coverage', key, this.cachePrefix);
      this.check(signal);
    }
    progress('正在准备工程来源…');
    const catalog = await this.catalog(signal);
    this.check(signal);
    const { needsRetry, stored } = await compilePatrolAssets(
      catalog.sources,
      catalog.approaches[0]?.point,
      assets,
      unavailable,
      this.key,
      this.cachePrefix,
      this.builder,
      this.metrics,
      signal,
      () => this.check(signal),
      progress,
    );
    const manifest: PatrolSceneManifest = {
      doorAudit: [...this.doorCatalogs].flatMap(([path, d]) =>
        d.products.flatMap((p) =>
          p.doorDescriptor ? [{ path, descriptor: p.doorDescriptor }] : [],
        ),
      ),
      sources: catalog.sources.map((row) => cachedPatrolSource(row, assets)),
      unknown: catalog.unknown,
      unavailable: [...unavailable],
      center: catalog.center,
      vehicles: catalog.vehicles,
      approaches: catalog.approaches.map((row) => ({ point: row.point.toArray(), yaw: row.yaw })),
    };
    this.memoryRepair = needsRetry ? { assets, unavailable } : undefined;
    if (!manifest.sources.some((row) => row.support && assets.has(row.assetKey)))
      throw Error('巡视场景缺少可用路面或楼面');
    this.metrics.persisted =
      stored && (await writePatrolCache('coverage', key, manifest, this.cachePrefix));
    this.check(signal);
    if (this.metrics.persisted) this.memoryRepair = undefined;
    this.publishScene(manifest, assets);
  }

  private publishScene(manifest: PatrolSceneManifest, assets: ReadonlyMap<string, PatrolAsset>) {
    const sources: PreparedSource[] = [];
    for (const row of manifest.sources) {
      const bounds = new Box3(
        new Vector3().fromArray(row.bounds),
        new Vector3().fromArray(row.bounds, 3),
      );
      const matrix = new Matrix4().fromArray(row.matrix);
      const source: PreparedSource = { ...row, bounds, matrix };
      sources.push(source);
      this.sourcesById.set(row.id, source);
      const asset = assets.get(row.assetKey);
      if (asset && source.door && source.doorAddress) {
        this.doors.set(row.id, source);
        if (source.doorAddress.parts?.length) this.trustedDoors.add(row.id);
        else this.checkDoorShape(source, asset);
      }
      const x0 = Math.floor(bounds.min.x / size),
        x1 = Math.floor(bounds.max.x / size);
      const y0 = Math.floor(bounds.min.y / size),
        y1 = Math.floor(bounds.max.y / size);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 256) this.large.push(source);
      else
        for (let x = x0; x <= x1; x++)
          for (let y = y0; y <= y1; y++) {
            const tile = xy(x, y);
            const list = this.grid.get(tile);
            if (list) list.push(source);
            else this.grid.set(tile, [source]);
          }
      if (!asset) {
        this.unavailable.add(row.id);
        continue;
      }
      const placed: PlacedAsset = {
        id: row.id,
        matrix,
        inverse: matrix.clone().invert(),
        mirror: matrix.determinant() < 0,
        support: row.support,
        stairs: row.stairs,
        surfaceOnly: row.surfaceOnly,
        groundFitting: row.groundFitting,
        asset,
      };
      this.placements.set(row.id, placed);
      this.windows.add(source, placed);
      this.barriers.add(source);
    }
    this.doorAudit = manifest.doorAudit ?? [];
    this.siteCenter = manifest.center ? new Vector3(...manifest.center) : undefined;
    this.vehicles = (manifest.vehicles ?? []).map(
      (b) => new Box3(new Vector3().fromArray(b), new Vector3().fromArray(b, 3)),
    );
    this.approaches = manifest.approaches.map((row) => ({
      point: new Vector3(...row.point),
      yaw: row.yaw,
    }));
    this.unknownSources = manifest.unknown;
    this.hasEstimatedSources = sources.some((row) => row.approximate || row.estimatedSteelSections);
    this.metrics.estimatedSectionOccurrences = sources.filter(
      (row) => row.estimatedSteelSections,
    ).length;
    this.metrics.blocks = this.grid.size;
    this.metrics.sourcesPrepared = this.placements.size;
    this.metrics.unavailableSources = this.unavailable.size;
    this.prepared = true;
  }

  private checkDoorShape(row: PreparedSource, asset: PatrolAsset) {
    const door = row.door!;
    const hinge = new Vector3(...door.hingePosition);
    const along = new Vector3(...door.closedTip).sub(hinge).setZ(0).normalize();
    const p = new Vector3();
    let min = Infinity,
      max = -Infinity,
      width = 0,
      z0 = Infinity,
      z1 = -Infinity;
    for (let i = 0; i < asset.vertices.length; i += 3) {
      p.fromArray(asset.vertices, i).applyMatrix4(row.matrix).sub(hinge);
      z0 = Math.min(z0, p.z);
      z1 = Math.max(z1, p.z);
      p.z = 0;
      const d = p.dot(along);
      min = Math.min(min, d);
      max = Math.max(max, d);
      width = Math.max(width, p.addScaledVector(along, -d).length());
    }
    if (Math.abs(min) < 0.1 && Math.abs(max - door.radius) < 0.1 && width < 0.14 && z1 - z0 > 1.5)
      this.trustedDoors.add(row.id);
  }

  async stationEntrance(signal: AbortSignal): Promise<PatrolPose | undefined> {
    await this.prepareScene(signal);
    this.check(signal);
    for (const { point, yaw } of this.approaches) {
      const below = 6,
        above = 2;
      const column = new Box3(
        point.clone().setZ(point.z - below),
        point.clone().setZ(point.z + above),
      );
      const heights = new Set<number>();
      for (const row of this.inBounds(column).values()) {
        if (!row.support) continue;
        visitTriangles(row, column, (t) => {
          const z = supportHeight(t, point, below, above, row.stairs);
          if (z !== undefined) heights.add(z);
          return false;
        });
      }
      for (const z of [...heights].sort((a, b) => Math.abs(a - point.z) - Math.abs(b - point.z))) {
        const pose = this.gatePose(point, yaw, z);
        if (pose) return pose;
      }
    }
  }

  private gatePose(point: Vector3, yaw: number, z: number): PatrolPose | undefined {
    const feet = point.clone().setZ(z);
    const hit = this.step(feet, feet);
    if (!('feet' in hit)) return;
    const source = this.sourcesById.get(hit.sourceId);
    if (
      !source ||
      source.stairs ||
      /\/sill$/.test(source.id) ||
      source.sourceIdentity?.ifcType === 'IFCROOF' ||
      (!source.surfaceOnly && hit.feet.z > point.z + profile.stepUp)
    )
      return;
    const body = new Box3(
      hit.feet.clone().add(new Vector3(-profile.radius, -profile.radius, -profile.stepDown)),
      hit.feet.clone().add(new Vector3(profile.radius, profile.radius, profile.height)),
    );
    if (this.vehicles.some((b) => b.intersectsBox(body))) return;
    return { ...hit, yaw, pitch: 0 };
  }

  private inBounds(box: Box3, missing?: Set<string>) {
    const rows = new Map<string, PlacedAsset>();
    const include = (row: PreparedSource) => {
      const animation = this.opened.get(row.id)?.animation;
      if (!row.bounds.intersectsBox(box) || (animation?.open && animation.progress > 0.55)) return;
      const asset = this.placements.get(row.id);
      if (asset) rows.set(row.id, asset);
      else missing?.add(row.id);
    };
    for (let x = Math.floor(box.min.x / size); x <= Math.floor(box.max.x / size); x++)
      for (let y = Math.floor(box.min.y / size); y <= Math.floor(box.max.y / size); y++)
        for (const row of this.grid.get(xy(x, y)) ?? []) include(row);
    for (const row of this.large) include(row);
    return rows;
  }

  step(from: Vector3, to: Vector3): StepResult {
    const start = performance.now();
    try {
      if (!this.prepared) return { reason: '请先进入已准备的巡视场景' };
      const box = sweepBounds(from, to);
      const missing = this.unavailable.size ? new Set<string>() : undefined;
      const rows = this.inBounds(box, missing);
      let result = solvePatrolStep(rows, box, from, to);
      if ('reason' in result && result.blockerId && this.opened.size) {
        const obstacle = rows.get(result.blockerId);
        if (obstacle)
          result = this.barriers.throughDoor(obstacle, from, to, this.openDoorLeaves()) ?? result;
      }
      if (import.meta.env.VITE_GIM_DIAGNOSTICS === '1' && 'reason' in result && result.blockerId) {
        const source = this.sourcesById.get(result.blockerId);
        result.sourceName = source?.sourceIdentity?.name ?? source?.assetKey.replace(/^dev:/, '');
        if (
          this.lastBlocker?.blockerId !== result.blockerId ||
          this.lastBlocker?.triangleIndex !== result.triangleIndex ||
          this.lastBlocker?.door !== this.lastDoorCheck
        )
          this.lastBlocker = {
            ...result,
            source: source?.sourceIdentity ?? {
              occurrence: result.blockerId,
              path: result.sourceName,
            },
            feet: from.toArray(),
            destination: to.toArray(),
            door: this.lastDoorCheck,
          };
      }
      if (missing?.size) {
        this.metrics.missingSweepSteps++;
        result.estimated = true;
      }
      if ('feet' in result) this.metrics.residentSweepSteps++;
      if (this.hasEstimatedSources) {
        for (const id of rows.keys()) {
          const source = this.sourcesById.get(id);
          if (source?.estimatedSteelSections || source?.approximate) {
            result.estimated = true;
            break;
          }
        }
      }
      return result;
    } finally {
      this.metrics.queryMs[this.metrics.queries++ % 4096] = performance.now() - start;
    }
  }
  async activateDoors(signal: AbortSignal) {
    try {
      for (const path of new Set(
        this.doorAudit.filter((d) => d.descriptor.status === 'operable').map((d) => d.path),
      )) {
        const entry = this.state.currentIfcEntries.find((e) => e.path === path);
        const rt = entry && this.state.ifc.regionalRuntimes.get(entry.modelId);
        if (!rt) continue;
        const key = this.key + '/ifc-directory/' + path;
        const catalog =
          this.doorCatalogs.get(path) ??
          (await readPatrolCache<IfcNavigationCatalog>('coverage', key)) ??
          (await rt.patrolSource('patrol-catalog', signal));
        this.check(signal);
        for (const product of catalog.products) {
          if (!product.preparedDoor) continue;
          try {
            const release = await rt.preparePatrolRepresentation(
              product.preparedDoor,
              signal,
              'door',
            );
            this.doorOwners.push(release);
            this.check(signal);
          } catch (error) {
            this.check(signal);
            const id = path + '#' + product.expressId;
            for (const key of this.doors.keys())
              if (key === id || key.startsWith(id + '/leaf/')) this.trustedDoors.delete(key);
            const record = this.doorAudit.find(
              (d) => d.path === path && d.descriptor.expressId === product.expressId,
            );
            if (record)
              record.descriptor = {
                ...record.descriptor,
                status: 'recognized',
                reason: String(error),
              };
          }
        }
      }
      const runtimes = new Map<
        string,
        import('../../../viewer/ifcRegionalRuntime.js').IfcRegionalRuntime
      >();
      for (const entry of this.state.currentIfcEntries) {
        const rt = this.state.ifc.regionalRuntimes.get(entry.modelId);
        if (rt) runtimes.set(entry.path, rt);
      }
      await this.windows.activate(runtimes, signal, () => this.check(signal));
    } catch (error) {
      this.windows.leave();
      this.releasePreparedDoors();
      throw error;
    } finally {
      this.doorCatalogs.clear();
    }
  }
  private releasePreparedDoors() {
    for (const release of this.doorOwners.splice(0)) release();
  }

  get hasDoors() {
    return this.trustedDoors.size > 0;
  }
  nearestInteraction(feet: Vector3, yaw: number, pitch = 0) {
    const fx = Math.sin(yaw),
      fy = Math.cos(yaw);
    let nearest: string | undefined,
      best = Infinity;
    for (const id of this.trustedDoors) {
      const row = this.doors.get(id)!;
      if (feet.z + 1.7 < row.bounds.min.z - 0.1 || feet.z > row.bounds.max.z + 0.1) continue;
      const point = row.bounds.getCenter(new Vector3());
      const state = this.opened.get(id);
      const points = row.door!.openingCenter ? [new Vector3(...row.door!.openingCenter)] : [];
      if (state) {
        const t = state.animation.progress;
        points.push(
          point
            .clone()
            .applyMatrix4(doorTransform(row.door!, row.door!.openAngle * t * t * (3 - 2 * t))),
        );
      } else points.push(point);
      for (const p of points) {
        const dx = p.x - feet.x,
          dy = p.y - feet.y,
          d = Math.hypot(dx, dy);
        const dot = d < 0.05 ? 1 : (dx * fx + dy * fy) / d,
          score = d - dot * 0.4;
        if (d <= 3.8 && dot >= 0.28 && score < best) {
          best = score;
          nearest = id;
        }
      }
    }
    const pose = { feet, yaw, pitch, sourceId: '' };
    const box = new Box3().setFromCenterAndSize(
      feet.clone().setZ(feet.z + profile.eyeHeight),
      new Vector3(4, 4, 5),
    );
    for (const [id, row] of this.inBounds(box)) {
      const rail = this.barriers.railTarget(row, pose);
      if (rail && rail.near - 0.4 < best) {
        nearest = id;
        best = rail.near - 0.4;
      }
      const target = this.windows.aim(id, pose);
      if (target && target.distance - 0.4 < best) {
        nearest = id;
        best = target.distance - 0.4;
      }
    }
    return nearest;
  }
  private *openDoorLeaves() {
    for (const [id, state] of this.opened) {
      const door = this.doors.get(id)?.door;
      if (door && state.animation.open && state.animation.progress > 0.55) yield door;
    }
  }
  isRailing(id: string) {
    return this.barriers.isRailing(id);
  }
  crossRailing(id: string, pose: PatrolPose) {
    const row = this.placements.get(id);
    return row && this.barriers.crossRail(row, pose);
  }
  isWindow(id: string) {
    return this.windows.has(id);
  }
  crossWindow(id: string, pose: PatrolPose) {
    return this.windows.cross(
      id,
      pose,
      (b) => this.inBounds(b),
      (p) => {
        const hit = this.step(p, p);
        return 'feet' in hit ? { ...pose, ...hit } : undefined;
      },
    );
  }
  interactionPrompt(id?: string) {
    if (id && this.barriers.isRailing(id)) return '翻越栏杆';
    if (id && this.windows.has(id)) return '翻窗';
    const door = id && this.doors.get(id)?.door;
    if (!door || !id) return '';
    const open = this.opened.get(id)?.animation.open;
    if (door.assembly === 'gate') return open ? '关闭大门' : '开启大门';
    if (door.kind === 'rollup') return open ? '关闭卷帘门' : '升起卷帘门';
    return open ? '关门' : '开门';
  }
  async toggleDoor(
    id: string,
    feet: Vector3,
    signal: AbortSignal,
    passageChanged = () => {},
  ): Promise<string> {
    const row = this.doors.get(id),
      descriptor = row?.door;
    const address = row?.doorAddress;
    if (!row || !address || !descriptor || !this.trustedDoors.has(id)) return '缺少门扇运动依据';
    const entry = this.state.currentIfcEntries.find((entry) => entry.path === address.path);
    const runtime = entry && this.state.ifc.regionalRuntimes.get(entry.modelId);
    const frame = this.state.projectSourceToViewerMatrix;
    if (!runtime || !frame) return '门扇显示暂不可用';
    this.check(signal);
    const paired = descriptor.evidence.some((e) =>
      ['paired-swing-gate', 'paired-swing-door'].includes(e),
    );
    const leaves =
      paired || descriptor.assembly
        ? [...this.doors.values()].filter(
            (other) =>
              other.doorAddress?.path === address.path &&
              other.doorAddress.expressId === address.expressId &&
              (descriptor.assembly
                ? other.door?.assembly === descriptor.assembly
                : other.door?.evidence.some(
                    (e) => descriptor.evidence.includes(e) && e.startsWith('paired-swing'),
                  )),
          )
        : [row];
    if (paired && leaves.length !== 2) return '双扇门的部件表示不完整';
    let moving = this.opened.get(id);
    if (!moving) {
      const view = await runtime.bindPatrolDoor(
        address.expressId,
        leaves.map((l) => ({ door: l.door!, parts: l.doorAddress!.parts })),
        frame,
        signal,
        address.openingHost,
      );
      try {
        this.check(signal);
      } catch (error) {
        view.close();
        throw error;
      }
      const close = () => {
        animation.dispose();
        view.close();
        for (const l of leaves) {
          this.opened.delete(l.id);
        }
      };
      const animation = new DoorAnimation(
        descriptor.kind === 'rollup',
        view.pose,
        (open) => {
          if (!open) close();
          else if (import.meta.env.VITE_GIM_DIAGNOSTICS === '1')
            this.recordPassage(id, leaves, feet);
        },
        passageChanged,
      );
      moving = { animation, close };
      for (const l of leaves) this.opened.set(l.id, moving);
    }
    if (moving.animation.open && this.occupiesClosedDoor(leaves, feet)) return '请走出门洞后关门';
    moving.animation.toggle();
    if (import.meta.env.VITE_GIM_DIAGNOSTICS === '1')
      this.lastDoorCheck = { id, open: moving.animation.open, leafCount: leaves.length };
    return moving.animation.open ? '门已开启' : '门已关闭';
  }
  private occupiesClosedDoor(leaves: PreparedSource[], feet: Vector3) {
    const box = sweepBounds(feet, feet);
    return leaves.some((leaf) => {
      const row = this.placements.get(leaf.id);
      return row && visitTriangles(row, box, (t) => bodyHits(t, feet, feet));
    });
  }
  private recordPassage(id: string, leaves: PreparedSource[], feet: Vector3) {
    if (!this.lastDoorCheck || this.lastDoorCheck.id !== id) return;
    const test = (from: Vector3, to: Vector3) => {
      const previous = this.lastBlocker;
      const hit = this.step(from, to);
      this.lastBlocker = previous;
      return hit;
    };
    this.lastDoorCheck.passage = inspectPassage(
      leaves.map((l) => l.door!),
      feet,
      test,
    );
  }

  leave() {
    const closers = new Set([...this.opened.values()].map((leaf) => leaf.close));
    for (const close of closers) close();
    this.opened.clear();
    this.releasePreparedDoors();
    this.windows.leave();
    if (this.metrics.persisted || this.memoryRepair) this.clearScene();
  }
  dispose() {
    try {
      this.leave();
    } finally {
      this.builder.dispose();
      this.memoryRepair = undefined;
      this.clearScene();
    }
  }
  private clearScene() {
    this.prepared = false;
    this.windows.clear();
    this.barriers.clear();
    this.doors.clear();
    this.doorCatalogs.clear();
    this.doorAudit = [];
    this.lastBlocker = undefined;
    this.lastDoorCheck = undefined;
    this.trustedDoors.clear();
    this.sourcesById.clear();
    this.unavailable.clear();
    this.placements.clear();
    this.grid.clear();
    this.large.length = 0;
    this.unknownSources = [];
    this.approaches = [];
    this.vehicles = [];
  }
}

function cachedPatrolSource(
  row: PatrolSource,
  assets: ReadonlyMap<string, PatrolAsset>,
): PatrolSceneManifest['sources'][number] {
  return {
    id: row.id,
    assetKey: row.assetKey,
    support: row.support,
    stairs: row.stairs,
    sourceIdentity: row.sourceIdentity,
    windowRole: row.windowRole,
    windowHostId: row.windowHostId,
    surfaceOnly: row.surfaceOnly,
    groundFitting: row.groundFitting,
    estimatedSteelSections: row.estimatedSteelSections,
    approximate: row.approximate || !!assets.get(row.assetKey)?.previewShapes?.length,
    compiledPreviewShapes: assets.get(row.assetKey)?.previewShapes,
    estimatedGeometryCount: row.estimatedGeometryCount,
    approximationReasons: row.approximationReasons,
    matrix: row.matrix.toArray(),
    bounds: [...row.bounds.min.toArray(), ...row.bounds.max.toArray()],
    door: row.door,
    doorAddress: row.doorAddress,
  };
}

function boxCoordinates(box: Box3): [number, number, number, number, number, number] {
  return [...box.min.toArray(), ...box.max.toArray()];
}
