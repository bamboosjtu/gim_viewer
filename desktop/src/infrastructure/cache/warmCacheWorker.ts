import { createWorkerProbe } from '../../measurement/workerProbe.js';
import { parsePhysicalTable } from './sourceGeometryCache.js';
import {
  validateSubstationSpatialSnapshot,
  type SubstationSpatialSemanticSnapshot,
} from './substationSpatialCodec.js';

export interface CacheRequest {
  type: 'spatial' | 'physical';
  bytes: Uint8Array;
  scope: string;
  parserVersion?: string;
}
export type CacheReply =
  { page: string; values: unknown[] } | { done: true; header: object } | { error: string };
function pages(key: string, rows: readonly unknown[]) {
  for (let i = 0; i < rows.length; i += 384) {
    self.postMessage({ page: key, values: rows.slice(i, i + 384) } satisfies CacheReply);
  }
}
function spatial({ bytes, scope, parserVersion }: CacheRequest) {
  const raw: unknown = JSON.parse(new TextDecoder().decode(bytes));
  const validation = validateSubstationSpatialSnapshot(raw, { sourceSha256: scope, parserVersion });
  if (!validation.valid) throw Error(validation.reason);
  const {
    models,
    nodes,
    objects,
    links,
    identityPlacementLinks,
    placementGroups,
    rootNodeKeys,
    ...header
  } = raw as SubstationSpatialSemanticSnapshot;
  pages('models', models);
  pages('nodes', nodes);
  pages('objects', objects);
  pages('links', links);
  // The canonical link objects are restored by cbmPath in hydrateSubstationSpatialIndex.
  pages(
    'identityPlacementLinks',
    identityPlacementLinks.map(({ cbmPath }) => ({ cbmPath })),
  );
  pages(
    'placementGroups',
    placementGroups.map((g) => ({ ...g, links: g.links.map(({ cbmPath }) => ({ cbmPath })) })),
  );
  pages('rootNodeKeys', rootNodeKeys);
  return header;
}
function physical({ bytes, scope }: CacheRequest) {
  const { occurrences, diagnostics, ...header } = parsePhysicalTable(bytes, scope);
  pages('occurrences', occurrences);
  pages('diagnostics', diagnostics);
  return header;
}
self.onmessage = createWorkerProbe().wrap<CacheRequest>(({ data }, trace) => {
  try {
    const header = data.type === 'physical' ? physical(data) : spatial(data);
    trace.produced();
    trace.reply({ done: true, header } satisfies CacheReply);
  } catch (error) {
    trace.fail(error);
    self.postMessage({ error: String(error) } satisfies CacheReply);
  }
});
