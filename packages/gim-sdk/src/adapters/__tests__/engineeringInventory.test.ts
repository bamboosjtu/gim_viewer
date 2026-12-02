import { expect, it } from 'vitest';
import { collectEngineeringSources } from '../../source/buildSources.js';
import { extractEngineeringSourceGraph } from '../../source/sourceGraph.js';
import { engineeringInventory, normalizeEngineeringSources } from '../semanticAdapter.js';

async function project(missingFamily: boolean) {
  const entries: Record<string, string> = {
    'project.cbm': 'NAME=主变压器\nOBJECTMODELPOINTER=main.dev\nBASEFAMILYPOINTER=main.fam',
    'main.dev': 'TYPE=OilImmersedTransformer\nSYMBOLNAME=主变压器\nSUBDEVICE0=box.dev',
    'box.dev': 'TYPE=TerminalBox\nOBJECTROLE=part\nSYMBOLNAME=端子箱',
    'main.fam': '[设备]\n工程中名称=PROJECTNAME=1号主变',
  };
  if (missingFamily) delete entries['main.fam'];
  const reads:string[]=[];
  const graph = await extractEngineeringSourceGraph({
    paths: Object.keys(entries), readText: async (path) => {reads.push(path);return entries[path]},
  });
  const sources = collectEngineeringSources(graph, [], []);
  return { reads, sources, snapshot: normalizeEngineeringSources('p', sources) };
}

it('exports exactly the published entities, part identities, parents and source assignments', async () => {
  const { sources, snapshot, reads } = await project(false);
  const before=reads.slice();
  const list = engineeringInventory(snapshot, sources);
  expect(reads).toEqual(before);
  const parts = snapshot.memberships.filter(m => m.interpretation.meaning === 'part');
  expect(parts.length).toBeGreaterThan(0);
  expect(list.entities.map(e => e.id)).toEqual([...snapshot.entities.map(e => e.id), ...parts.map(p => p.sourceId)]);
  for (const part of parts) {
    expect(list.entities.find(e => e.id === part.sourceId)).toMatchObject({
      ownerId: part.ownerId, parentId: part.parentPartId ?? part.ownerId, sourceIds: [part.sourceId],
      name: part.interpretation.sourceName, level: 'component',
    });
  }
  expect(list.entities[0].entityTypeId).toBe(snapshot.entities[0].standardClass?.id);
  expect(list.hierarchy.graph.documents[0]).toMatchObject({path: 'project.cbm', fields: [{keys: ['NAME'], value: '主变压器'}]});
  expect(list.families).toEqual(sources.graph.familyAssignments);
  expect(list.ownership).toEqual(snapshot.memberships.map(m => [m.sourceId, m.ownerId]));
  expect(list.blockedSources).toEqual([]);
  expect(list.complete).toBe(true);
});

it('retains incomplete family sources without losing a recognized entity or part', async () => {
  const { sources, snapshot } = await project(true);
  const list = engineeringInventory(snapshot, sources);
  expect(list.complete).toBe(false);
  expect(list.blockedSources).toContain(sources.graph.records[0].id);
  expect(list.entities[0].id).toBe(snapshot.entities[0].id);
});
