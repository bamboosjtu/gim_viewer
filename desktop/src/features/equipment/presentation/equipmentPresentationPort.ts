import type { CbmNode } from '../../../gim/types.js';
import type { AppState } from '../../../app/state.js';
import { createPortBinding } from '../../../shared/portBinding.js';

export interface EquipmentPresentationPort {
  navigation(input: {
    name: string;
    tree: CbmNode;
    onSelect: (node: CbmNode) => void;
    signal: AbortSignal;
  }): () => void;
}
const binding = createPortBinding<(state: AppState) => EquipmentPresentationPort>();
/** Bound once by the application composition root; the port exposes no UI modules or DOM. */
export function bindEquipmentPresentation(
  factory: (state: AppState) => EquipmentPresentationPort,
): () => void {
  return binding.bind(factory);
}
export function equipmentPresentationFor(state: AppState): EquipmentPresentationPort {
  return binding.require('Equipment presentation port missing')(state);
}
