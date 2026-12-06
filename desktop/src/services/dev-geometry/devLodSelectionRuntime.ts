/** Owns selection, base representation and explicit fine-model lifecycle. */
import type * as THREE from 'three';
import { perfMarkProductMoment, type PerfSession } from '../../utils/perfTimings.js';
import type { DeviceLod } from '../../viewer/devLodPolicy.js';
import type { DevLodSceneCommits } from './devLodSceneCommits.js';
import type { DevLodDiagnostics } from './devLodDiagnostics.js';
import type { DevLodTemplateStore } from './devLodTemplateStore.js';
import type { MemoryPressure, Occurrence } from './devLodTypes.js';

/** Explicit runtime port; selection code never reaches into runtime fields directly. */
export interface DevLodSelectionHost {
  readonly diagnostics: DevLodDiagnostics;
  readonly perf: PerfSession;
  readonly templateStore: DevLodTemplateStore;
  readonly sceneCommits: DevLodSceneCommits;
  readonly catalogDone: Promise<void>;
  readonly anchorDone: Promise<void>;
  current(): boolean;
  rows(): Map<string, Occurrence>;
  selected(): string;
  setSelected(rootOccurrence: string): void;
  fineRequested(): Set<string>;
  wanted(): Set<string>;
  anchor(): THREE.Matrix4 | null;
  key(dev: string, lod: DeviceLod): string;
  memoryPressure(): MemoryPressure;
  refreshMemoryPressure(): void;
  applyOnlySelected(): void;
  demoteFine(rootOccurrence: string): void;
  render(row: Occurrence, lod: DeviceLod, priority: number): Promise<void>;
  failed(row: Occurrence, error: unknown, requestKey: string): void;
  updateReadiness(row: Occurrence): void;
  requestReady(): void;
  schedule(): void;
}

export class DevLodSelectionRuntime {
  constructor(private readonly host: DevLodSelectionHost) {}

  clearSelection(): void {
    const { host } = this;
    const previous = host.selected();
    host.setSelected('');
    // Fine geometry is tied to the active selection.  Leaving the selection
    // releases its protection; the normal LOD scheduler may then replace it
    // with L0/L1 and the template cache can reclaim the fine representation.
    if (previous) {
      host.fineRequested().delete(previous);
      host.demoteFine(previous);
    }
    host.schedule();
  }

  /** Ensure an occurrence has a browser representation.  Ordinary tree/search/
   * selection flows use this and deliberately never request L2. */
  async ensureBase(rootOccurrence: string): Promise<THREE.Group[]> {
    const { host } = this;
    if (!host.current()) return [];
    const previous = host.selected();
    if (previous && previous !== rootOccurrence) {
      host.fineRequested().delete(previous);
      host.demoteFine(previous);
    }
    host.setSelected(rootOccurrence);
    host.fineRequested().delete(rootOccurrence);
    host.applyOnlySelected();
    host.sceneCommits.promote(rootOccurrence);
    if (!host.rows().has(rootOccurrence)) await host.catalogDone;
    const row = host.rows().get(rootOccurrence);
    if (!row || !host.current() || host.selected() !== rootOccurrence) return [];
    const target: DeviceLod = row.group ? (Math.min(1, row.displayed) as DeviceLod) : 0;
    row.desired = target;
    host.updateReadiness(row);
    host.wanted().add(host.key(row.entry.devPath, target));
    row.failedKey = undefined; // Explicit selection retries transient failures; source-invalid stays isolated.
    host.updateReadiness(row);
    try {
      await host.render(row, target, 0);
    } catch (error) {
      host.failed(row, error, host.key(row.entry.devPath, target));
      throw error;
    }
    if (!host.anchor()) {
      await host.anchorDone;
      if (!host.current() || host.selected() !== rootOccurrence) return [];
      await host.render(row, target, 0);
    }
    return host.current() && row.group ? [row.group] : [];
  }

  /** Retry only the selected DEV's failed browser task.  Source-invalid and
   * deterministic empty/unsupported results remain isolated; they require a
   * source correction rather than an automatic retry loop. */
  async retry(rootOccurrence: string): Promise<THREE.Group[]> {
    const { host } = this;
    if (!host.current()) return [];
    const row = host.rows().get(rootOccurrence);
    if (!row) return [];
    if (host.templateStore.sourceFailures.has(row.entry.devPath))
      throw host.templateStore.sourceFailures.get(row.entry.devPath)!;
    if (row.entry.templateStatus === 'empty' || row.entry.templateStatus === 'unsupported') {
      throw new Error('该设备没有可重试的浏览几何来源');
    }
    host.setSelected(rootOccurrence);
    row.entry.templateStatus = 'unrequested';
    row.failedKey = undefined;
    row.geometryStatus = undefined;
    host.updateReadiness(row);
    for (const lod of [0, 1, 2] as const)
      host.templateStore.nullResults.delete(host.key(row.entry.devPath, lod));
    host.applyOnlySelected();
    if (!row.group) await this.ensureBase(rootOccurrence);
    if (!host.current() || host.selected() !== rootOccurrence) return [];
    const target = row.browseDesired ?? ((row.group ? Math.min(1, row.displayed) : 0) as DeviceLod);
    row.desired = target;
    host.updateReadiness(row);
    host.wanted().add(host.key(row.entry.devPath, target));
    await host.render(row, target, 0);
    host.schedule();
    return host.current() && row.group ? [row.group] : [];
  }

  /** Explicit user request for precise DEV geometry. */
  async refine(rootOccurrence: string): Promise<THREE.Group[]> {
    const { host } = this;
    if (!host.current()) return [];
    host.refreshMemoryPressure();
    if (host.memoryPressure() === 'critical')
      throw new Error('当前内存压力过高，暂不能加载精细模型');
    this.selectFine(rootOccurrence);
    if (!host.rows().has(rootOccurrence)) await host.catalogDone;
    const row = host.rows().get(rootOccurrence);
    if (!row || !host.current() || host.selected() !== rootOccurrence) return [];
    // A direct inspector request can arrive before the automatic browser
    // representation has committed.  Admit L0 first so an exact request
    // never makes the current view blank while it waits for L2.
    if (!(await this.ensureFineBase(rootOccurrence, row))) return [];
    host.fineRequested().add(rootOccurrence);
    row.desired = 2;
    host.wanted().add(host.key(row.entry.devPath, 2));
    row.failedKey = undefined;
    host.updateReadiness(row);
    try {
      await host.render(row, 2, 0);
    } catch (error) {
      // A precise request is an optional browser action.  Preserve a usable
      // L0/L1 group and its successful diagnostic when L2 fails; otherwise a
      // failed refinement would incorrectly turn an already browseable station
      // into a base-view failure.
      this.releaseAfterFineFailure(rootOccurrence, row, error);
      throw error;
    }
    if (!host.current() || host.selected() !== rootOccurrence) return [];
    if (!host.anchor()) {
      await host.anchorDone;
      if (!host.current() || host.selected() !== rootOccurrence) return [];
      await host.render(row, 2, 0);
    }
    if (
      !host.current() ||
      host.selected() !== rootOccurrence ||
      !row.group ||
      row.key !== host.key(row.entry.devPath, 2)
    )
      return [];
    perfMarkProductMoment(
      'selectedFineReady',
      {
        kind: 'dev',
        rootOccurrence,
        devPath: row.entry.devPath,
        lod: 2,
      },
      host.perf,
    );
    return host.current() && row.group ? [row.group] : [];
  }

  /** Release an explicitly refined occurrence back to normal browsing LOD. */
  releaseFine(rootOccurrence: string): void {
    const { host } = this;
    host.fineRequested().delete(rootOccurrence);
    if (host.selected() === rootOccurrence) {
      host.demoteFine(rootOccurrence);
    }
    host.schedule();
  }

  private selectFine(rootOccurrence: string): void {
    const { host } = this;
    const previous = host.selected();
    if (previous && previous !== rootOccurrence) {
      host.fineRequested().delete(previous);
      host.demoteFine(previous);
    }
    host.setSelected(rootOccurrence);
    host.applyOnlySelected();
    host.sceneCommits.promote(rootOccurrence);
  }

  private async ensureFineBase(rootOccurrence: string, row: Occurrence): Promise<boolean> {
    const { host } = this;
    if (
      !row.group &&
      row.entry.templateStatus !== 'empty' &&
      row.entry.templateStatus !== 'unsupported'
    ) {
      await this.ensureBase(rootOccurrence);
      if (!host.current() || host.selected() !== rootOccurrence) return false;
    }
    return true;
  }

  private releaseAfterFineFailure(rootOccurrence: string, row: Occurrence, error: unknown): void {
    const { host } = this;
    const hadBase = !!row.group && row.displayed <= 1;
    if (hadBase) {
      host.diagnostics.fineFailures.push(`${row.entry.devPath}: ${String(error)}`);
      if (host.diagnostics.fineFailures.length > 32) host.diagnostics.fineFailures.shift();
      row.failedKey = undefined;
      row.entry.templateStatus = 'ready';
      host.updateReadiness(row);
      host.requestReady();
    } else {
      host.failed(row, error, host.key(row.entry.devPath, 2));
    }
    host.fineRequested().delete(rootOccurrence);
    host.demoteFine(rootOccurrence);
  }
}
