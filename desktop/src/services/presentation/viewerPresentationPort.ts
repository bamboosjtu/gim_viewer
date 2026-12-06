import type { AppState, SelectionRequest } from '../../app/state.js';
import type { ViewerContext } from '../../viewer/viewerEngine.js';
import type { IfcRegionalRuntime } from '../../viewer/ifcRegionalRuntime.js';
import type { RegionalObject } from '../../viewer/ifcRegionalData.js';
import { createPortBinding } from '../../shared/portBinding.js';

/** A prepared properties/model view owns its DOM listeners and can detach them. */
export interface ViewerPresentation {
  bindProperties(ctx: ViewerContext): () => void;
  openProperties(ctx: ViewerContext): void;
  showElement(
    ctx: ViewerContext,
    state: AppState,
    modelId: string,
    localId: number,
    request: SelectionRequest,
  ): Promise<void>;
  showRegional(
    ctx: ViewerContext,
    state: AppState,
    runtime: IfcRegionalRuntime,
    object: RegionalObject,
    request: SelectionRequest,
  ): Promise<void>;
  addModel(ctx: ViewerContext, state: AppState, modelId: string, runtimeModelId: string): void;
  removeModel(modelId: string): void;
}
interface ViewerBindings extends ViewerPresentation {
  loadTools: () => Promise<typeof import('./viewerToolBinding.js')>;
  loadEngineeringPick: () => Promise<
    typeof import('../engineering/engineeringViewportSelection.js')
  >;
  loadDevPick: () => Promise<typeof import('../selection/devViewportSelection.js')>;
}
const binding = createPortBinding<() => Promise<ViewerBindings>>();
export function bindViewerPresentation(factory: () => Promise<ViewerBindings>): () => void {
  return binding.bind(factory);
}
export function prepareViewerPresentation(): Promise<ViewerBindings> {
  return binding.require('Viewer presentation missing')();
}
