import type { AppState } from '../../../app/state.js';
import type { LineProjectProjection } from './lineProjectProjection.js';
import type { PerfSession } from '../../../utils/perfTimings.js';
import { createPortBinding } from '../../../shared/portBinding.js';
/** Minimal map surface a host probe needs; services stay free of maplibre types. */
export interface LineMapEventTarget {
  on(type: string, listener: () => void): unknown;
  off(type: string, listener: () => void): unknown;
}
export interface LineRenderOptions {
  model?: (
    container: HTMLElement,
    projection: LineProjectProjection,
    select: (id: string) => void,
  ) => import('@gim/powerline-viewer/switch').Mount;
  perfSession?: PerfSession;
  enableCatenary?: boolean;
  /** Injected by the presentation binding so ui never imports measurement. */
  observeMapFrames?: (map: LineMapEventTarget) => void;
}
export interface LineProjectViewHandle {
  destroy(): void;
}
export interface LinePresentation {
  present(
    state: AppState,
    prepare: () => LineProjectProjection,
    message: (text: string) => void,
    options: LineRenderOptions,
    current: () => boolean,
  ): Promise<LineProjectViewHandle | undefined>;
}
const binding = createPortBinding<LinePresentation>();
export function bindLinePresentation(value: LinePresentation): () => void {
  return binding.bind(value);
}
export function linePresentation(): LinePresentation {
  return binding.require('Line presentation missing');
}
