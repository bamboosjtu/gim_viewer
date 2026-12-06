import type { AppState } from '../../app/state.js';
import { createPortBinding } from '../../shared/portBinding.js';
export interface DiagramPresentation {
  render(state: AppState, current: () => boolean): Promise<void>;
  onSelect(
    select: (gridId: string) => void | Promise<void>,
    current: () => boolean,
  ): Promise<() => void>;
}
const binding = createPortBinding<DiagramPresentation>();
export function bindDiagramPresentation(value: DiagramPresentation): () => void {
  return binding.bind(value);
}
export function diagramPresentation(): DiagramPresentation {
  return binding.require('Diagram presentation missing');
}
