import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { AppState } from '../../../app/state.js';
import { collectDeviceGroups } from '../nodeGeometrySelection.js';

describe('device occurrence selection', () => {
  it('isolates two F4 placements of a shared DEV template', () => {
    const state = new AppState();
    for (const path of ['CBM/A.cbm', 'CBM/B.cbm']) {
      const group = new THREE.Group();
      group.userData.devPath = 'DEV/shared.dev';
      group.userData.rootOccurrence = path;
      group.userData.instanceKey = `dev:DEV/shared.dev#${path}`;
      state.loadedXmlModGroups.set(group.userData.instanceKey, group);
    }
    for (const path of ['CBM/A.cbm', 'CBM/B.cbm']) {
      expect(collectDeviceGroups(state, 'shared.dev', { rootOccurrence: path })).toEqual([
        state.loadedXmlModGroups.get('dev:DEV/shared.dev#' + path),
      ]);
    }
  });
});
