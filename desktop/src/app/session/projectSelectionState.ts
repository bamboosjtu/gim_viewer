import type { ProjectLoadSession } from '../../shared/projectSession.js';
import type {
  SelectionRequest,
  EngineeringSelectionScope,
  SelectionCommitGuard,
  SelectionGeometryState,
  SelectionVisibilityController,
  ModHighlightState,
  ViewerSelectionState,
} from '../../shared/selectionContracts.js';
import type { DeviceRuntime } from '../../shared/deviceRuntime.js';
import type { IfcRegionalRuntime } from '../../viewer/ifcRegionalRuntime.js';
import type { EngineeringSnapshot } from '../../engineering/types.js';
import { logger } from '../../utils/logger.js';
interface SelectionHost {
  captureSession(): ProjectLoadSession;
  isCurrentSession(session: ProjectLoadSession): boolean;
  cameraNavigationVersion(): number;
  snapshot(): EngineeringSnapshot | null;
  deviceRuntime(): DeviceRuntime | null;
  runtimes(): Iterable<IfcRegionalRuntime>;
  applyGeometryFilter(): void;
  recordVisibility(): void;
  selectionChanged?(): void;
}
/** User selection owns cancellation and feedback independently of project source data. */
export class ProjectSelectionState implements ViewerSelectionState {
  constructor(private readonly host: SelectionHost) {}
  patrolIsolation?: {
    engineering: EngineeringSelectionScope | null;
    representation:
      import('../../shared/representationSelection.js').RepresentationSelectionScope | null;
  };
  onlySelected = false;
  autoLocate = true;
  hoverCleanup: (() => void) | null = null;
  selectionDecorationCleanup: (() => void) | null = null;
  selectionVisibility: SelectionVisibilityController | null = null;
  selectionHighlightRequestId: number | null = null;
  highlightedItems: Readonly<Record<string, Iterable<number>>> | null = null;
  highlightedModState: ModHighlightState | null = null;

  /** The Viewer restores and disposes material clones before project reset. */
  resetHighlightState(): void {
    this.highlightedItems = null;
    this.highlightedModState = null;
  }

  private engineeringScope: EngineeringSelectionScope | null = null;
  get engineeringSelection() {
    return this.engineeringScope;
  }
  set engineeringSelection(scope: EngineeringSelectionScope | null) {
    if (scope === this.engineeringScope) return;
    this.engineeringScope = scope;
    this.host.selectionChanged?.();
  }
  representationSelection:
    import('../../shared/representationSelection.js').RepresentationSelectionScope | null = null;
  engineeringSelectionCleanup: (() => void) | null = null;
  selectionRequest: SelectionRequest | null = null;
  selectionGeometry: SelectionGeometryState | null = null;
  selectionMessage = '';
  private selectionSequence = 0;
  private selectionAbort: AbortController | null = null;
  beginSelection(
    target: SelectionRequest['target'],
    origin: SelectionRequest['origin'] = 'tree',
  ): SelectionRequest {
    const session = this.host.captureSession();
    if (!this.host.isCurrentSession(session)) {
      return {
        id: this.selectionSequence,
        session,
        signal: AbortSignal.abort(),
        target,
        origin,
        cameraNavigationVersion: this.host.cameraNavigationVersion(),
      };
    }
    this.hoverCleanup?.();
    this.selectionAbort?.abort();
    // While a new target is resolving, the previous isolated range remains
    // visible. Its request is obsolete, so it cannot publish any late results.
    const retainRange = this.onlySelected && target !== null;
    if (!retainRange) {
      this.engineeringSelection = null;
      this.representationSelection = null;
      this.host.applyGeometryFilter();
      this.host.deviceRuntime()?.clearSelection();
      for (const runtime of this.host.runtimes()) {
        runtime.clearFineSelection?.();
        runtime.clearSelectionFilter?.();
      }
    }
    this.selectionAbort = new AbortController();
    const request: SelectionRequest = {
      id: ++this.selectionSequence,
      session,
      signal: this.selectionAbort.signal,
      target,
      origin,
      cameraNavigationVersion: this.host.cameraNavigationVersion(),
    };
    this.selectionRequest = request;
    if (!retainRange) {
      this.host.deviceRuntime()?.setOnlySelected?.(this.onlySelected);
      for (const runtime of this.host.runtimes()) runtime.setOnlySelected?.(this.onlySelected);
    }
    this.selectionGeometry = null;
    this.selectionMessage = '';
    this.host.selectionChanged?.();
    return request;
  }
  setGeometry(request: SelectionRequest, geometry: SelectionGeometryState): boolean {
    if (!this.isCurrentSelection(request)) return false;
    this.selectionGeometry = geometry;
    return true;
  }
  isCurrentSelection(request: SelectionRequest): boolean {
    return (
      this.selectionRequest?.id === request.id &&
      !request.signal.aborted &&
      this.host.isCurrentSession(request.session)
    );
  }
  canAutoLocate(request: SelectionRequest): boolean {
    return (
      this.autoLocate &&
      request.origin !== 'viewport' &&
      (request.cameraNavigationVersion === undefined ||
        request.cameraNavigationVersion === this.host.cameraNavigationVersion())
    );
  }
  selectionGuard(request: SelectionRequest): SelectionCommitGuard {
    return {
      isCurrent: () => this.isCurrentSelection(request),
      isSessionCurrent: () => this.host.isCurrentSession(request.session),
      signal: request.signal,
    };
  }
  invalidateSelection(): void {
    const controller = this.selectionAbort;
    this.selectionAbort = null;
    const sequence = ++this.selectionSequence;
    this.selectionRequest = null;
    this.host.selectionChanged?.();
    this.engineeringSelection = null;
    this.representationSelection = null;
    this.selectionGeometry = null;
    this.selectionMessage = '';
    controller?.abort();
    if (this.selectionSequence !== sequence) return;
    for (const runtime of this.host.runtimes()) {
      if (this.selectionSequence !== sequence) return;
      try {
        runtime.clearFineSelection?.();
        runtime.clearSelectionFilter?.();
      } catch (error) {
        logger.error('[Selection] release failed', error);
      }
    }
    if (this.selectionSequence === sequence) this.host.applyGeometryFilter();
  }
  get canIsolateSelection(): boolean {
    const request = this.selectionRequest,
      kind = request?.target?.kind;
    if (!request?.target) return false;
    if (kind !== 'engineering' && kind !== 'engineering-source' && kind !== 'engineering-group')
      return true;
    const scope = this.engineeringSelection;
    return (
      !!scope &&
      scope.requestId === request.id &&
      scope.snapshot === this.host.snapshot() &&
      scope.sourceIds.size > 0
    );
  }
  setOnlySelected(only: boolean): void;
  setOnlySelected(only: boolean, record: false): Promise<void>;
  setOnlySelected(only: boolean, record = true): Promise<void> | void {
    if (only && !this.canIsolateSelection) return Promise.resolve();
    this.onlySelected = only;
    this.host.applyGeometryFilter();
    this.host.deviceRuntime()?.setOnlySelected?.(only);
    for (const runtime of this.host.runtimes()) runtime.setOnlySelected?.(only);
    const pending = this.selectionVisibility?.sync() ?? Promise.resolve();
    if (record) {
      void pending.catch((error) => logger.warn('[Selection visibility]', error));
      this.host.recordVisibility();
    }
    this.host.selectionChanged?.();
    return pending;
  }
  releaseDecorations(current: () => boolean): void {
    for (const key of [
      'hoverCleanup',
      'selectionDecorationCleanup',
      'engineeringSelectionCleanup',
    ] as const) {
      if (!current()) return;
      const cleanup = this[key];
      this[key] = null;
      try {
        cleanup?.();
      } catch (error) {
        logger.error('[Selection] release failed', error);
      }
    }
  }
}
