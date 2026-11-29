import {
  readProjectSources,
  projectPowerlineSources,
} from "@gim/powerline-core";

// Keep only entity identities, their owners and source addresses from the shared
// recognition pass. Measurements and property values are read separately.
export function lineIdentities(files, input) {
  const graph = readProjectSources(files);
  const model = projectPowerlineSources(graph, {
    id: input.sha256,
    name: input.path,
    sha256: input.sha256,
    size: input.size,
  });
  return {
    nodes: graph.nodes,
    resolveNode: graph.resolveNode,
    findings: graph.findings,
    objects: model.objects.map(({ id, kind, name, sourcePath, crossing }) => ({
      id,
      kind,
      name,
      sourcePath,
      crossing: crossing && { kind: crossing.kind, status: crossing.status },
    })),
    rawWires: model.rawWires.map(({ id, sourcePath }) => ({ id, sourcePath })),
  };
}
