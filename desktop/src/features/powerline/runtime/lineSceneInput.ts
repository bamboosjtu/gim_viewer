import { terrainUrl } from '../../../config/tianditu.js';
import { towerMemberSlots } from '@gim/powerline-core/lineSourceRelations.js';
import { createLineWireTowerResolver, type LineMapData } from '@gim/powerline-core/lineMapData.js';
import type { GimGraph } from '@gim/powerline-core/gimGraphTypes.js';
import type { LineInput } from '@gim/powerline-viewer/switch';
import {
  buildLineAttributeIndex,
  lineBundleSpacing,
  lineAttributeNumber,
} from '../presentation/lineAttributeIndex.js';
import type { AppState } from '../../../app/state.js';
import type { GimGraphNode } from '@gim/powerline-core/gimGraphTypes.js';
export function sceneInput(
  state: AppState,
  map: LineMapData,
  graph: GimGraph,
  select: LineInput['select'],
): LineInput {
  const owner = createLineWireTowerResolver(graph.nodesByPath.values());
  const parents = new Map<string, GimGraphNode>();
  for (const n of graph.nodesByPath.values())
    if (n.rawProps.GROUPTYPE === 'WIRE') for (const child of n.children) parents.set(child.path, n);
  const index = buildLineAttributeIndex(state);
  function ground(parent: GimGraphNode) {
    const slot = towerMemberSlots(parent).find(
      (s) => s.role === 'tower' && s.index === 0 && !s.ambiguous,
    )?.node;
    if (slot) return lineAttributeNumber(index, slot.refs.famFiles, slot.path, 'ELEVATION')?.value;
  }
  return {
    terrainUrl,
    sites: map.towers.map((t) => ({
      id: t.nodeRef.path,
      path: t.nodeRef.path,
      name: t.towerNumber || '杆塔',
      coord: [t.lng, t.lat, t.elev ?? undefined],
      ground: ground(t.nodeRef),
      angle: t.azimuth ?? undefined,
    })),
    wires: map.wires.map((w) => {
      const node = w.nodeRef;
      const group = parents.get(node.path);
      return {
        from: owner(node, 'BACKSTRING', group)?.path,
        to: owner(node, 'FRONTSTRING', group)?.path,
        id: node.path,
        path: node.path,
        start: [w.startLng, w.startLat, w.startElev ?? undefined],
        end: [w.endLng, w.endLat, w.endElev ?? undefined],
        fields: node.rawProps,
        jump:
          w.groupKind === 'same-point' ||
          (node.rawProps.ISJUMPER ?? group?.rawProps.ISJUMPER) === '1',
        spacing: lineBundleSpacing(index, node.refs.famFiles, node.path)?.mm,
        sag: lineAttributeNumber(index, node.refs.famFiles, node.path, 'XDSAG')?.value,
      };
    }),
    crosses: map.crosses.flatMap((c) =>
      c.lat != null && c.lng != null
        ? [{ id: c.nodeRef.path, points: [[c.lng, c.lat] as [number, number]] }]
        : [],
    ),
    select,
  };
}
