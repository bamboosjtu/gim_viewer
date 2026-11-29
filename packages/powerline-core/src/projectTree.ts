import type { BusinessObject, TreeNode } from "./domain.js";
import type { GimGraphNode } from "./gimGraphTypes.js";
import type { ProjectObjects } from "./projectObjects.js";
import { pathKey, type ProjectSources } from "./projectSources.js";

function nameLineGroups(objects: BusinessObject[], lines: BusinessObject[]) {
  lines.forEach((line, i) => {
    if (line.name.toUpperCase() === "F2SYSTEM") line.name = `线路 ${i + 1}`;
  });
  objects
    .filter((o) => o.kind === "strain")
    .forEach((strain, i) => {
      if (strain.name.toUpperCase() === "F3SYSTEM") {
        const towers = objects.filter(
          (o) => o.kind === "tower" && o.strainIds.includes(strain.id),
        );
        strain.name = `耐张段 ${i + 1}${towers.length ? ` · ${towers[0].name}—${towers[towers.length - 1].name}` : ""}`;
      }
    });
}

function occurrenceOrder(
  rootNode: GimGraphNode,
  nodeObjects: Map<string, string>,
  wireSpan: Map<string, string>,
) {
  const order = new Map<string, number>(),
    seen = new Set<string>();
  const visit = (node: GimGraphNode) => {
    if (seen.has(node.path)) return;
    seen.add(node.path);
    const id =
      nodeObjects.get(pathKey(node.path)) ?? wireSpan.get(pathKey(node.path));
    if (id && !order.has(id)) order.set(id, order.size);
    for (const child of node.children) visit(child);
  };
  visit(rootNode);
  return order;
}

export function projectTree(
  { projectObj, objects, nodeObjects }: ProjectObjects,
  resolveNode: ProjectSources["resolveNode"],
  wireSpan: Map<string, string>,
) {
  const tree: TreeNode = {
    id: "root",
    objectId: projectObj.id,
    label: projectObj.name,
    children: [],
  };
  const lines = objects.filter((o) => o.kind === "line");
  nameLineGroups(objects, lines);
  for (const line of lines) {
    const ln: TreeNode = {
      id: line.id,
      objectId: line.id,
      label: line.name,
      children: [],
    };
    tree.children.push(ln);
    for (const strain of objects.filter(
      (o) => o.kind === "strain" && o.lineIds.includes(line.id),
    )) {
      const sn: TreeNode = {
        id: `${line.id}/${strain.id}`,
        objectId: strain.id,
        label: strain.name,
        children: [],
      };
      ln.children.push(sn);
      const strainNode = resolveNode(strain.sourcePath!);
      const order = strainNode
        ? occurrenceOrder(strainNode, nodeObjects, wireSpan)
        : new Map<string, number>();
      for (const obj of objects
        .filter(
          (o) =>
            ["tower", "span", "cross"].includes(o.kind) &&
            o.strainIds.includes(strain.id),
        )
        .sort(
          (a, b) =>
            (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity),
        ))
        sn.children.push({
          id: `${sn.id}/${obj.id}`,
          objectId: obj.id,
          label: obj.name,
          children: [],
        });
    }
    for (const obj of objects.filter(
      (o) =>
        ["tower", "span", "cross"].includes(o.kind) &&
        o.lineIds.includes(line.id) &&
        !o.strainIds.length,
    ))
      ln.children.push({
        id: `${line.id}/${obj.id}`,
        objectId: obj.id,
        label: obj.name,
        children: [],
      });
  }
  appendUnassignedObjects(tree, objects);
  return { tree, lines };
}

function appendUnassignedObjects(tree: TreeNode, objects: BusinessObject[]) {
  const inTree = new Set<string>();
  const collect = (t: TreeNode) => {
    inTree.add(t.objectId);
    t.children.forEach(collect);
  };
  collect(tree);
  for (const obj of objects.filter(
    (o) => o.kind !== "project" && !inTree.has(o.id),
  ))
    tree.children.push({
      id: `unassigned/${obj.id}`,
      objectId: obj.id,
      label: obj.name,
      children: [],
    });
}
