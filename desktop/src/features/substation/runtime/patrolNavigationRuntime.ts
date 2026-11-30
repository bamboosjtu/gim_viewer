import { inspectPassage, type DoorThreshold } from '../../../viewer/patrol/doorPassage.js';
import { compilePatrolAssets } from './patrolSceneCompiler.js';
import { usableAsset, usableManifest, type PatrolSceneManifest } from './patrolSceneCache.js';
import { Box3, Matrix4, Vector3 } from 'three';
import {
  gateApproaches,
  stationGateRank,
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
import { solvePatrolStep } from '../../../viewer/patrol/collision/patrolStep.js';
import { doorTransform } from '../../../viewer/patrol/doorMotion.js';
import {
  bodyHits,
  supportHeight,
  visitTriangles,
  type PatrolAsset,
  type PlacedAsset,
} from '../../../viewer/patrol/collision/patrolGeometry.js';
import {
  patrolProfile as profile,
  type PatrolPose,
  type PatrolSource,
  type NavigationQueryPort,
  type StepResult,
} from '../../../viewer/patrol/navigationQueryPort.js';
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
  'outdoor-walk-surfaces-v1',
  'door-descriptor-v1',
  'door-geometry-partition-v1',
  'door-collision-v1',
  'door-color-v1',
  'door-clearance-v1',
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
  private siteCenter?: Vector3;
  inwardYaw(feet: Vector3) {
    if (!this.siteCenter) return;
    const d = this.siteCenter.clone().sub(feet);
    if (Math.hypot(d.x, d.y) > 1e-6) return Math.atan2(d.x, d.y);
  }
  private readonly doors = new Map<string, PreparedSource>();
  private readonly opened = new Map<string, { matrix: Matrix4; close: () => void }>();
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
    thresholdSources?: string[];
  };
  private readonly thresholds = new Map<string, DoorThreshold>();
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
      DEV_SHAPE_POLICY,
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
        if (/围墙|周界围栏|\bfence\b/i.test(product.label)) perimeter.union(bounds);
        if (/^(IFCDOOR(STANDARDCASE)?|IFCGATE|IFCBUILDINGELEMENTPROXY)$/.test(product.type)) {
          const rank = stationGateRank(product.label);
          if (rank) gates.push({ rank, bounds });
        }
        appendPatrolProduct(sources, runtime, entry.path, id, product, bounds, toEngineering);
      }
    }
    this.check(signal);
    const usable = sources.filter((row) => {
      if (isUsableAffineMatrix(row.matrix.elements)) return true;
      unknown.push(row.id);
      return false;
    });
    const site = new Box3();
    if (!perimeter.isEmpty()) site.copy(perimeter);
    else for (const row of base?.sources.length ? base.sources : usable) site.union(row.bounds);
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
    for (const occurrence of state.sourceGeometry.catalog.occurrences) {
      const source = byId.get(occurrence.id);
      const rank = source && stationGateRank(occurrence.name);
      if (rank && source) gates.push({ rank, bounds: source.bounds });
    }
    return {
      sources: usable,
      unknown,
      center: site.isEmpty() ? undefined : stationCenter.toArray(),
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
      this.placements.set(row.id, {
        id: row.id,
        matrix,
        inverse: matrix.clone().invert(),
        mirror: matrix.determinant() < 0,
        support: row.support,
        surfaceOnly: row.surfaceOnly,
        groundFitting: row.groundFitting,
        asset,
      });
    }
    this.doorAudit = manifest.doorAudit ?? [];
    this.siteCenter = manifest.center ? new Vector3(...manifest.center) : undefined;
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
          const z = supportHeight(t, point, below, above);
          if (z !== undefined) heights.add(z);
          return false;
        });
      }
      for (const z of [...heights].sort((a, b) => Math.abs(a - point.z) - Math.abs(b - point.z))) {
        const feet = point.clone().setZ(z);
        const result = this.step(feet, feet);
        if ('feet' in result) return { ...result, yaw, pitch: 0 };
      }
    }
  }

  private inBounds(box: Box3, missing?: Set<string>) {
    const rows = new Map<string, PlacedAsset>();
    const include = (row: PreparedSource) => {
      if (!row.bounds.intersectsBox(box) || this.opened.has(row.id)) return;
      const asset = this.placements.get(row.id);
      if (asset) rows.set(row.id, asset);
      else missing?.add(row.id);
    };
    for (let x = Math.floor(box.min.x / size); x <= Math.floor(box.max.x / size); x++)
      for (let y = Math.floor(box.min.y / size); y <= Math.floor(box.max.y / size); y++)
        for (const row of this.grid.get(xy(x, y)) ?? []) include(row);
    for (const row of this.large) include(row);
    for (const t of this.thresholds.values())
      if (t.bounds.intersectsBox(box)) rows.set(t.asset.id, t.asset);
    return rows;
  }

  step(from: Vector3, to: Vector3): StepResult {
    const start = performance.now();
    try {
      if (!this.prepared) return { reason: '请先进入已准备的巡视场景' };
      const box = sweepBounds(from, to);
      const missing = this.unavailable.size ? new Set<string>() : undefined;
      const rows = this.inBounds(box, missing);
      const result = solvePatrolStep(rows, box, from, to);
      if ('reason' in result && result.blockerId) {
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
      if (this.hasEstimatedSources || this.thresholds.size) {
        for (const id of rows.keys()) {
          const source = this.sourcesById.get(id);
          if (
            id.startsWith('threshold:') ||
            source?.estimatedSteelSections ||
            source?.approximate
          ) {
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
            const release = await rt.preparePatrolDoor(product.preparedDoor, signal);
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
    } catch (error) {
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
  canOperate(id: string) {
    return this.trustedDoors.has(id);
  }
  doorReach(id: string) {
    return Math.min(5, Math.max(3.4, (this.doors.get(id)?.door?.radius ?? 0) + 1));
  }
  resolveDoor(id: string, world: Vector3, partIndex?: number) {
    if (this.canOperate(id)) return id;
    const frame = this.state.projectSourceToViewerMatrix;
    if (!frame) return;
    const hit = world.clone().applyMatrix4(frame.clone().invert());
    let distance = 0.2,
      nearest: string | undefined;
    for (const [key, row] of this.doors) {
      if (!this.trustedDoors.has(key) || !key.startsWith(id + '/leaf/')) continue;
      if (partIndex !== undefined) {
        if (row.doorAddress?.parts?.includes(partIndex)) return key;
        continue;
      }
      const placed = this.placements.get(key);
      if (!placed) continue;
      const box = new Box3(
        new Vector3().fromArray(placed.asset.nodes[0].bounds),
        new Vector3().fromArray(placed.asset.nodes[0].bounds, 3),
      ).applyMatrix4(this.opened.get(key)?.matrix ?? placed.matrix);
      const d = box.distanceToPoint(hit);
      if (d < distance) {
        distance = d;
        nearest = key;
      }
    }
    return nearest;
  }
  async toggleDoor(id: string, feet: Vector3, signal: AbortSignal): Promise<string> {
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
    const opened = this.opened.get(id);
    if (opened) {
      const box = sweepBounds(feet, feet);
      if (
        leaves.some((leaf) =>
          visitTriangles(this.placements.get(leaf.id)!, box, (t) => bodyHits(t, feet, feet)),
        )
      )
        return '请离开门洞后关门';
      opened.close();
      for (const leaf of leaves) {
        this.opened.delete(leaf.id);
        this.thresholds.delete(leaf.id);
      }
    } else {
      const poses = leaves.map((leaf) => ({
        motion: doorTransform(leaf.door!, leaf.door!.openAngle),
        parts: leaf.doorAddress!.parts,
      }));
      const close = await runtime.movePatrolDoor(address.expressId, poses, frame, signal);
      try {
        this.check(signal);
        if (frame !== this.state.projectSourceToViewerMatrix) throw Error('巡视坐标框架已变更');
      } catch (error) {
        close();
        throw error;
      }
      leaves.forEach((leaf, i) => {
        this.opened.set(leaf.id, { matrix: poses[i].motion.multiply(leaf.matrix), close });
      });
    }
    this.lastDoorCheck = { id, open: !opened, leafCount: leaves.length };
    if (!opened) this.recordPassage(id, leaves, feet);
    const passage = this.lastDoorCheck?.passage as
      { status?: string; blocker?: { blockerId?: string } } | undefined;
    if (!opened && passage?.status === 'blocked')
      return '门已开启，但门洞仍受阻 [' + (passage.blocker?.blockerId ?? '未知来源') + ']';
    return opened ? '门已关闭' : '门已开启';
  }
  private recordPassage(id: string, leaves: PreparedSource[], feet: Vector3) {
    if (!this.lastDoorCheck) return;
    const test = (from: Vector3, to: Vector3) => {
      const previous = this.lastBlocker;
      const hit = this.step(from, to);
      this.lastBlocker = previous;
      return hit;
    };
    const { threshold, ...initial } = inspectPassage(
      id,
      leaves.map((l) => l.door!),
      feet,
      test,
    );
    this.lastDoorCheck.passage = initial;
    if (!threshold) return;
    const key = leaves[0].id;
    this.thresholds.set(key, threshold);
    const { threshold: unused, ...verified } = inspectPassage(
      id,
      leaves.map((l) => l.door!),
      feet,
      test,
    );
    if (unused || verified.status !== 'collision-verified') {
      this.thresholds.delete(key);
      return;
    }
    this.lastDoorCheck.passage = verified;
    this.lastDoorCheck.thresholdSources = threshold.supportIds;
  }

  leave() {
    const closers = new Set([...this.opened.values()].map((leaf) => leaf.close));
    for (const close of closers) close();
    this.opened.clear();
    this.thresholds.clear();
    this.releasePreparedDoors();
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
    sourceIdentity: row.sourceIdentity,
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
