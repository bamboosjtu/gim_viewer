/** Owns DEV readiness accounting, failure isolation and the status snapshot. */
import type { AppState } from '../../app/state.js';
import {
  diagnosticForFailure,
  setGeometryDiagnostic,
} from '../../gim/geometry/geometryDiagnostics.js';
import {
  InvalidDevGeometryError,
  MissingDevDependencyError,
  geometryFailureKind,
} from '../../gim/geometry/sourceGeometryError.js';
import type { PerfSession } from '../../utils/perfTimings.js';
import type { DeviceLod } from '../../viewer/devLodPolicy.js';
import type { DevInstanceBatches } from '../../viewer/devInstanceBatches.js';
import type { DevGeometryPreprocessor } from './devGeometryWorkerClient.js';
import type { DevLodDiagnostics } from './devLodDiagnostics.js';
import { DevLodReadiness, contributionForRow } from './devLodReadiness.js';
import { publishReadinessStatus, publishReadinessTransition } from './devLodReadinessReport.js';
import type { DevLodSceneCommits } from './devLodSceneCommits.js';
import type { DevLodTemplateStore } from './devLodTemplateStore.js';
import type { Occurrence } from './devLodTypes.js';

const READINESS_AUDIT_STORAGE_KEY = 'GIM_READINESS_AUDIT';

function readinessAuditEnabled(): boolean {
  try {
    return window.localStorage.getItem(READINESS_AUDIT_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/** Explicit runtime port; readiness code never reaches into runtime fields directly. */
export interface DevLodReadinessRuntimeHost {
  readonly diagnostics: DevLodDiagnostics;
  readonly state: AppState;
  readonly status: (text: string, detail?: string) => void;
  readonly perf: PerfSession;
  readonly readiness: DevLodReadiness;
  readonly templateStore: DevLodTemplateStore;
  readonly sceneCommits: DevLodSceneCommits;
  current(): boolean;
  rows(): Map<string, Occurrence>;
  key(dev: string, lod: DeviceLod): string;
  worker(): DevGeometryPreprocessor | undefined;
  instances(): DevInstanceBatches | undefined;
  instancingEnabled(): boolean;
  measuresGeometryTracks(): boolean;
  cameraTimerActive(): boolean;
  scheduleTimerActive(): boolean;
  updateReadiness(row: Occurrence): void;
  updateWriteDiagnostics(): void;
  schedule(invalidate?: boolean): void;
  requestReady(): void;
}

export class DevLodReadinessRuntime {
  constructor(private readonly host: DevLodReadinessRuntimeHost) {}

  /** Isolate one failed occurrence without poisoning newer LOD requests. */
  failed(row: Occurrence, error: unknown, requestKey: string): void {
    const { host } = this;
    if (!host.current()) return;
    if (row.entry.templateStatus === 'empty') return;
    if (row.desired === null || host.key(row.entry.devPath, row.desired) !== requestKey) return;
    // A queued request may be cancelled while an earlier evaluation is still
    // unwinding. If the same key is wanted again, it needs another drive.
    if ((error as Error)?.name === 'AbortError') {
      host.schedule();
      return;
    }
    row.entry.templateStatus = 'failed';
    row.failedKey = requestKey;
    host.updateReadiness(row);
    host.diagnostics.errors.push(`${row.entry.devPath}: ${String(error)}`);
    if (host.diagnostics.errors.length > 32) host.diagnostics.errors.shift();
    setGeometryDiagnostic(
      host.state,
      diagnosticForFailure(
        row.entry.devPath,
        geometryFailureKind(error),
        error instanceof InvalidDevGeometryError ? error.source : 'cold',
        error instanceof InvalidDevGeometryError || error instanceof MissingDevDependencyError
          ? (error.sourceEvidence ?? String(error))
          : String(error),
      ),
    );
    host.requestReady();
  }

  /** Publish the current readiness snapshot and recover a stranded scheduling turn. */
  ready(): void {
    const { host } = this;
    const instances = host.instances();
    if (instances)
      host.diagnostics.instancing = { enabled: host.instancingEnabled(), ...instances.statistics };
    if (!host.current()) return;
    // The normal path is O(1): every row transition updates its contribution.
    // Vitest fixtures and diagnostic callers may replace/mutate the private
    // map directly; resync there so readiness remains a trustworthy contract.
    if (!host.readiness.readinessRowsMatch() || import.meta.env?.MODE === 'test')
      host.readiness.syncReadinessCounters();
    const counters = host.readiness.readinessCounters;
    const { viewPending } = counters;
    const samples = this.pendingViewSamples(viewPending);
    host.readiness.auditReadinessCounters(readinessAuditEnabled());
    const stable =
      !host.cameraTimerActive() && !host.scheduleTimerActive() && host.diagnostics.anchorReady;
    const blockers = [
      !host.diagnostics.anchorReady ? '等待坐标锚点' : '',
      !host.diagnostics.catalogReady ? '设备范围索引准备中' : '',
      host.cameraTimerActive() ? '等待相机停稳' : '',
      host.templateStore.pending.size ? `模板处理中 ${host.templateStore.pending.size}` : '',
      host.templateStore.templateWaiters.size
        ? `模板排队 ${host.templateStore.templateWaiters.size}`
        : '',
      host.sceneCommits.size ? `场景待提交 ${host.sceneCommits.size}` : '',
    ].filter(Boolean);
    const startAutomaticDetail = publishReadinessTransition(
      host.diagnostics,
      counters,
      stable,
      host.measuresGeometryTracks(),
      host.perf,
    );
    Object.assign(host.diagnostics, {
      shown: host.state.loadedXmlModGroups.size,
      workerCount: host.worker()?.workerCount ?? 0,
      activeDevices: host.worker()?.activePaths ?? [],
      viewPendingOccurrences: viewPending,
      readinessBlockers: blockers,
      viewPendingSamples: samples,
      cacheReadBatches: host.templateStore.cacheReader.diagnostics.batches,
      cacheReadEntries: host.templateStore.cacheReader.diagnostics.entries,
      cacheReadDeferred: host.templateStore.cacheReader.diagnostics.deferred,
    });
    if (startAutomaticDetail) host.schedule(false);
    host.diagnostics.inputBudgetBytes = host.templateStore.inputBudget.bytes;
    host.diagnostics.inputBudgetPeakBytes = host.templateStore.inputBudget.peakBytes;
    host.updateWriteDiagnostics();
    this.updateWorkerDiagnostics();
    publishReadinessStatus(host.diagnostics, counters, host.status);
    // No work owns a still-wanted row: recover a cancelled scheduling turn.
    if (
      stable &&
      viewPending &&
      !host.templateStore.pending.size &&
      !host.templateStore.templateWaiters.size &&
      !host.sceneCommits.size
    )
      host.schedule();
  }

  private pendingViewSamples(viewPending: number) {
    const { host } = this;
    const samples: string[] = [];
    if (viewPending > 0) {
      for (const row of host.rows().values()) {
        if (!row.inView) continue;
        const contribution = contributionForRow(row, (dev, lod) => host.key(dev, lod));
        if (!contribution.viewPending) continue;
        samples.push(`${row.entry.devPath}: LOD${row.displayed}→${row.desired}`);
        if (samples.length >= 8) break;
      }
    }
    return samples;
  }

  private updateWorkerDiagnostics(): void {
    const { host } = this;
    const ws = host.worker()?.diagnostics;
    if (ws) {
      host.diagnostics.workerReads = ws.reads;
      host.diagnostics.workerRpcReads = ws.rpcReads;
      host.diagnostics.workerSourceHits = ws.sourceHits;
      host.diagnostics.workerDocumentHits = ws.documentHits;
      host.diagnostics.workerReadRpcMs = Math.round(ws.readRpcMs);
      host.diagnostics.workerParseMs = Math.round(ws.parseMs);
      host.diagnostics.workerQueueWaitMs = Math.round(ws.queueWaitMs);
      host.diagnostics.workerSourceAffinityHits = ws.sourceAffinityHits;
      host.diagnostics.workerSourceAffinityDeferrals = ws.sourceAffinityDeferrals;
      host.diagnostics.workerScheduling = host.worker()!.schedulingSnapshot();
      host.diagnostics.workerStages = { ...ws.stages };
      host.diagnostics.workerTimedOutTasks = ws.timedOutTasks;
      host.diagnostics.workerStallSnapshots = ws.stallSnapshots;
    }
    const pressure = host.worker()?.resultPressure;
    host.diagnostics.resultQueuedBytes = pressure?.bytes ?? 0;
    host.diagnostics.resultPeakBytes = pressure?.peakBytes ?? 0;
    host.diagnostics.resultQueueCount = pressure?.count ?? 0;
  }
}
