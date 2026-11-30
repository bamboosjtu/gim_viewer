import { engineeringInventory } from '@gim/gim-sdk/source-adapter';
import { lineInventory } from '@gim/powerline-core/lineMapData.js';
import type { AppState } from '../state.js';

import { validationReady } from '../../shared/validationReadiness.js';

export function validationInventory(state: AppState) {
  if (!validationReady(state)) throw Error('请等待当前工程加载完成');
  const current = state.projectSession;
  const facts =
    state.currentProjectType === 'transmission_line'
      ? lineInventory(state.currentGimGraph!, current.lineMap!)
      : engineeringInventory(state.engineering.snapshot!, state.engineering.sources!);
  return { sha256: state.currentSourceSha256, magic: current.currentSourceMagic, ...facts };
}
