import type { AppState } from '../../../app/state.js';
import type { GimGraphNode } from '@gim/powerline-core/gimGraphTypes.js';
import type { LineTextModGeometrySource } from '../../../gim/geometry/ir.js';
import { createPortBinding } from '../../../shared/portBinding.js';

export interface LineModRuntimeEntry {
  path: string;
  source: LineTextModGeometrySource | null;
  error?: string;
  dependencyKind?: 'dev' | 'phm';
}

type LoadSources = (state: AppState, node: GimGraphNode) => Promise<LineModRuntimeEntry[]>;
const binding = createPortBinding<LoadSources>();

export function bindLineModSourceReader(reader: LoadSources): () => void {
  return binding.bind(reader);
}

export async function loadLineModSourcesForNode(
  state: AppState,
  node: GimGraphNode,
): Promise<LineModRuntimeEntry[]> {
  return binding.require('Line MOD source reader has not been bound')(state, node);
}
