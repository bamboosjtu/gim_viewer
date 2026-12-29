import type { AppState } from '../../app/state.js';
import type { StdNode } from '../../gim/stdParser.js';
import { engineeringQuery, LogicalAssemblyIndex } from '../../gim/engineering/projection.js';
import { diagramPresentation } from '../presentation/diagramPresentationPort.js';
import { reportBackgroundError } from '../../utils/backgroundErrors.js';

const indexes = new WeakMap<
  object,
  { root: StdNode; sources: object; index: LogicalAssemblyIndex }
>();

export function assemblyIndex(state: AppState) {
  const root = state.currentStdDoc?.substation;
  const { sources, snapshot } = state.engineering;
  if (!root || !sources || !snapshot) return;
  const cached = indexes.get(snapshot);
  if (cached?.root === root && cached.sources === sources) return cached.index;
  const index = new LogicalAssemblyIndex(engineeringQuery(snapshot), sources.graph.records, root);
  indexes.set(snapshot, { root, sources, index });
  return index;
}

type Link = ReturnType<LogicalAssemblyIndex['targets']>[number];

function caption(link: Link) {
  const { node, bay } = link;
  const label = node.desc || node.name || node.gridId;
  const location = node !== bay && (bay?.desc || bay?.name || bay?.gridId);
  const tag = link.ambiguous
    ? '候选'
    : link.via === 'parent'
      ? '随上级'
      : link.via === 'group'
        ? '所属组合'
        : '';
  return [location, label, tag].filter(Boolean).join(' · ');
}

export function logicalControls(
  state: AppState,
  sourceId: string | undefined,
  ownerId: string | undefined,
  current: () => boolean,
) {
  if (!sourceId && !ownerId) return;
  const index = assemblyIndex(state);
  if (!index) return;
  const links = sourceId ? index.forSource(sourceId) : index.forOwner(ownerId!);
  if (!links.length) return;
  const valid = () => current() && assemblyIndex(state) === index;
  const unique = new Map(links.map((link) => [link.node, link]));
  return [...unique.values()].map((link) => ({
    label: caption(link),
    open: () => {
      if (valid())
        void Promise.resolve(diagramPresentation().reveal?.(state, link.node, valid)).catch(
          reportBackgroundError,
        );
    },
  }));
}
