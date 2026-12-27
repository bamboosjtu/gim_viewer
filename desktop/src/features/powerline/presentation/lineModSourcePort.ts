import type { AppState } from '../../../app/state.js';
import type { GimGraphNode } from '@gim/powerline-core/gimGraphTypes.js';
import type { LineTextModGeometrySource } from '../../../gim/geometry/ir.js';
import { createPortBinding } from '../../../shared/portBinding.js';

export interface LineModPlacement {
  owner: string;
  route: string[];
  role: string;
  stringKind?: '耐张串' | '悬垂串' | '跳线串' | '分裂线夹';
  matrix: readonly number[];
  uncertain?: boolean;
}
export interface LineModRuntimeEntry {
  placements?: LineModPlacement[];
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
