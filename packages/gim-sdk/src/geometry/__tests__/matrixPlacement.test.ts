import { expect, it, vi } from "vitest";
import { createEntryIndex } from "../../source/entryResolver.js";
import { SourceDocuments } from "../../source/sourceDocuments.js";
import { extractEngineeringSourceGraph } from "../../source/sourceGraph.js";
import { extractPhysicalOccurrences } from "../physicalOccurrences.js";
import { collectSourceGeometryOccurrences } from "../geometryOccurrences.js";

it("resolves earlier ancestors and their children using later CBM evidence on both paths", async () => {
  const files: Record<string, string> = {
    "project.cbm": "SUBSYSTEM0=a.cbm\nSUBSYSTEM1=b.cbm",
    "a.cbm":
      "TRANSFORMMATRIX=0,-1,0,0,1,0,0,0,0,0,1,0,0,0,0,1\nSUBSYSTEM0=c.cbm",
    "b.cbm":
      "TRANSFORMMATRIX=1,0,0,3,0,1,0,0,0,0,1,0,0,0,0,1\nOBJECTMODELPOINTER=b.dev",
    "c.cbm":
      "TRANSFORMMATRIX=1,0,0,5,0,1,0,0,0,0,1,0,0,0,0,1\nOBJECTMODELPOINTER=a.dev",
    "a.dev": "SYMBOLNAME=A",
    "b.dev": "SYMBOLNAME=B",
  };
  const readText = vi.fn(async (p: string) => files[p]);
  const docs = new SourceDocuments(readText);
  const input = {
    paths: Object.keys(files),
    readText,
    readDocument: (p: string) => docs.read(p),
    entryIndex: createEntryIndex(Object.keys(files)),
  };
  const first = await extractPhysicalOccurrences(input);
  const graph = await extractEngineeringSourceGraph(input, {
    deferFamilies: true,
  });
  const second = collectSourceGeometryOccurrences(graph);
  for (const c of [first, second]) {
    expect(c.matrixLayout).toBe("a3-21-example");
    expect(c.matrixEvidence).toMatchObject({ appendix: 2, ambiguous: 1 });
    expect(c.diagnostics).toEqual([]);
    expect(
      c.occurrences.find((o) => o.devPath === "a.dev")!.placementMatrix,
    ).toEqual([0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 5, 0, 1]);
  }
  const forced = collectSourceGeometryOccurrences(
    graph,
    "project-column-major",
  );
  expect(
    forced.diagnostics.filter((d) => d.reason === "invalid-source-matrix"),
  ).toHaveLength(2);
  expect(readText).toHaveBeenCalledTimes(6);
});
