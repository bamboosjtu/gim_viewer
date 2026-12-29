import type { AppState, SelectionRequest } from '../../app/state.js';
import type { StdNode } from '../../gim/stdParser.js';
import { engineeringQuery, type LogicalAssemblyIndex } from '../../gim/engineering/projection.js';
import { selectionPresentation } from '../presentation/selectionPresentationPort.js';
import { reportBackgroundError } from '../../utils/backgroundErrors.js';
import { engineeringSourceRecord } from './engineeringViewService.js';
import { instanceTitle } from './engineeringParts.js';

import { assemblyIndex } from './assemblyNavigation.js';
import { selectEngineeringTarget, clearEngineeringHighlight } from './engineeringSelection.js';
type Link = ReturnType<LogicalAssemblyIndex['targets']>[number];
function physicalTitle(state: AppState, link: Link) {
  const record = engineeringSourceRecord(state, link.sourceId);
  const query = engineeringQuery(state.engineering.snapshot!);
  const member = query.memberships.get(link.sourceId);
  const owner = member?.ownerId && query.entities.get(member.ownerId);
  const name = instanceTitle(record, link.node.desc || link.node.name);
  return [owner && owner.name !== name && owner.name, name, link.ambiguous && record?.source]
    .filter(Boolean)
    .join(' · ');
}

/** Give the actual occurrence precedence over a CBM system alias. A Bay or
 * non-unique key offers a choice without ever selecting the first match. */
export async function presentLogicalTarget(
  state: AppState,
  request: SelectionRequest,
  input: string | StdNode,
) {
  const index = assemblyIndex(state);
  if (!index) return false;
  const links = index.targets(input);
  const valid = () => state.selection.isCurrentSelection(request) && assemblyIndex(state) === index;
  if (!valid()) return true;
  if (!links.length) {
    if (!index.blocksFallback(input)) return false;
    await clearEngineeringHighlight(state, request);
    if (valid())
      await selectionPresentation().unlinkedDiagram(
        state,
        typeof input === 'string' ? input : input.gridId,
        request,
      );
    return true;
  }
  const choices = new Map(links.map((link) => [link.sourceId, link]));
  const open = (key: string) =>
    selectEngineeringTarget(state, { kind: 'engineering-source', key }, request);
  if (choices.size === 1) {
    await open(links[0].sourceId);
    return true;
  }
  await clearEngineeringHighlight(state, request);
  if (valid())
    await selectionPresentation().chooseSources(
      '选择实物 · ' + choices.size,
      [...choices.values()].map((link) => ({
        label: physicalTitle(state, link),
        choose: () => {
          if (valid())
            void selectEngineeringTarget(state, {
              kind: 'engineering-source',
              key: link.sourceId,
            }).catch(reportBackgroundError);
        },
      })),
      valid,
    );
  return true;
}
