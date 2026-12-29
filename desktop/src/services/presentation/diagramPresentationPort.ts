import type { AppState } from '../../app/state.js';
import type { StdNode } from '../../gim/stdParser.js';
import { createPortBinding } from '../../shared/portBinding.js';
export interface DiagramPresentation {
  render(state: AppState, current: () => boolean): Promise<void>;
  reveal?(state: AppState, node: object, current: () => boolean): Promise<void>;
  onSelect(
    select: (gridId: string, node?: StdNode) => void | Promise<void>,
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
