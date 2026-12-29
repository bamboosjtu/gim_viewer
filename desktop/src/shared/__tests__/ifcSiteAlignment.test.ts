import { describe, expect, it, vi } from 'vitest';
import { IfcRuntimeState } from '../ifcRuntimeState.js';
import { sitePairs } from '../ifcSiteAlignment.js';
import { parseIfcModel } from '@gim/gim-sdk/source';
import type { SubstationSpatialIndex } from '../../gim/ifcSpatialTypes.js';
import type { IfcRegionalRuntime } from '../../viewer/ifcRegionalRuntime.js';

function scan(modelId: string, x: number, y: number, building = 'same') {
  return parseIfcModel(
    { modelId, path: modelId + '.ifc' },
    `
    #1=IFCPROJECT('project',$,'Project',$,$,$,$,$,#9);
    #2=IFCSITE('site',$,'site',$,$,#13,$,$,.ELEMENT.,$,$,0.,$,$);
    #3=IFCBUILDING('${building}',$,'building',$,$,#13,$,$,.ELEMENT.,$,$,$);
    #4=IFCRELAGGREGATES('rel',$,$,$,#2,(#3));
    #5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
    #6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
    #9=IFCUNITASSIGNMENT((#6));
    #11=IFCCARTESIANPOINT((${x},${y},0.));
    #12=IFCAXIS2PLACEMENT3D(#11,$,$);
    #13=IFCLOCALPLACEMENT($,#12);
  `,
  );
}
function spatial(building = 'same') {
  const rows = [scan('walls', 0, 0), scan('frame', 20000, 10000, building)];
  return {
    nodes: rows.flatMap((r) => r.spatialEntities),
    models: rows.map((r) => r.summary),
  } as SubstationSpatialIndex;
}
function layer(ifcType: string, x: number, y: number) {
  const objects = Array.from({ length: 4 }, (_, i) => ({
    ifcType,
    bounds: [x + i, 0, -y - 2, x + i + 1, 3, -y],
  }));
  const data = {
    index: { objects },
    alignSite: vi.fn((dx: number, dy: number) => Object.assign(data, { siteOffset: [dx, dy] })),
  };
  return data as unknown as IfcRegionalRuntime;
}
describe('multi-discipline project coordinates', () => {
  it.each(['architecture first', 'structure first', 'restored index'])(
    'applies a corroborated site shift once, %s',
    (order) => {
      const registry = new IfcRuntimeState({} as never).regionalRuntimes;
      const data = spatial(),
        wall = layer('IFCWALL', 0, 0),
        frame = layer('IFCCOLUMN', 20, 10);
      if (order === 'restored index') registry.installFrames(data);
      if (order === 'structure first') registry.set('frame', frame);
      registry.set('walls', wall);
      registry.set('frame', frame);
      registry.installFrames(data);
      expect(frame.alignSite).toHaveBeenCalledOnce();
      expect(frame.alignSite).toHaveBeenCalledWith(-20, -10);
      expect(wall.alignSite).not.toHaveBeenCalled();
      expect(frame.index.objects[0].bounds).toEqual([20, 0, -12, 21, 3, -10]);
      registry.clear();
      const next = layer('IFCCOLUMN', 20, 10);
      registry.set('walls', wall);
      registry.set('frame', next);
      expect(next.alignSite).not.toHaveBeenCalled();
    },
  );
  it('preserves separate buildings, rotated frames and already aligned columns', () => {
    expect(sitePairs(spatial('different'))).toEqual([]);
    const data = spatial();
    data.nodes.find(n=>n.kind==='site')!.placement!.matrix[0] = -1;
    expect(sitePairs(data)).toEqual([]);
    const registry = new IfcRuntimeState({} as never).regionalRuntimes;
    const frame = layer('IFCCOLUMN', 0, 0);
    registry.set('frame', frame);
    registry.set('walls', layer('IFCWALL', 0, 0));
    registry.installFrames(spatial());
    expect(frame.alignSite).not.toHaveBeenCalled();
  });
});
