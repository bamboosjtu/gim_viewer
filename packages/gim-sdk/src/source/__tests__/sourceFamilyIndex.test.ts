import {
  extractEngineeringSourceGraph,
  materializeEngineeringFamilies,
} from "../sourceGraph.js";
import { collectEngineeringSources } from "../buildSources.js";
import { expect, it, vi } from "vitest";
import * as famParser from "../famParser.js";

it("shares a FAM read and parse across owners while each owns its mutable property rows", async () => {
  const raw: Record<string, string> = {
    "project.cbm": "SUBSYSTEM0=a.cbm\nSUBSYSTEM1=b.cbm",
    "a.cbm": "OBJECTMODELPOINTER=a.dev",
    "b.cbm": "OBJECTMODELPOINTER=b.dev",
    "a.dev": "BASEFAMILY=base.fam",
    "b.dev": "BASEFAMILY=base.fam",
    "base.fam": "[产品]\n型号=TYPE=ABC",
  };
  const read = vi.fn(async (path: string) => raw[path]),
    parse = vi.spyOn(famParser, "parseFamSectionsWithDiagnostics");
  try {
    const graph = await extractEngineeringSourceGraph({
      paths: Object.keys(raw),
      readText: read,
    });
    const [a, b] = graph.records.map((r) =>
      r.properties.find((p) => p.path === "base.fam")!,
    );
    expect(read.mock.calls.filter(([p]) => p === "base.fam")).toHaveLength(1);
    expect(parse).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    expect(a.keys).not.toBe(b.keys);
  } finally {
    parse.mockRestore();
  }
});

it.each([false, true])(
  "isolates a shared FAM failure in eager and deferred mode (healthy first: %s)",
  async (healthyFirst) => {
    const raw: Record<string, string> = {
      "project.cbm": healthyFirst
        ? "SUBSYSTEM0=b.cbm\nSUBSYSTEM1=a.cbm"
        : "SUBSYSTEM0=a.cbm\nSUBSYSTEM1=b.cbm",
      "a.cbm": "OBJECTMODELPOINTER=a.dev\nBASEFAMILY=bad.fam",
      "b.cbm": "OBJECTMODELPOINTER=b.dev",
      "a.dev": "BASEFAMILY=bad.fam",
      "b.dev": "BASEFAMILY=ok.fam",
      "ok.fam": "[设计]\n设备名称=DEVICENAME=good",
    };
    async function result(deferFamilies: boolean, abort = false) {
      const calls = new Map<string, number>();
      const read = async (path: string) => {
        calls.set(path, (calls.get(path) ?? 0) + 1);
        if (path === "bad.fam")
          throw abort
            ? new DOMException("cancel", "AbortError")
            : Error("missing");
        return raw[path];
      };
      const graph = await extractEngineeringSourceGraph(
        { paths: [...Object.keys(raw), "bad.fam"], readText: read },
        { deferFamilies },
      );
      if (deferFamilies) {
        if (abort) {
          const previous = structuredClone(graph);
          try {
            await materializeEngineeringFamilies(graph, read);
          } finally {
            expect(graph).toEqual(previous);
          }
        } else
          await Promise.all([
            materializeEngineeringFamilies(graph, read),
            materializeEngineeringFamilies(graph, read),
          ]);
      }
      expect(calls.get("bad.fam")).toBe(1);
      expect(calls.get("ok.fam")).toBe(1);
      expect(collectEngineeringSources(graph, [], []).complete).toBe(false);
      return {
        records: graph.records.map((r) => [
          r.id,
          r.name,
          r.properties.filter((p) => p.path?.endsWith(".fam")),
        ]),
        diagnostics: graph.diagnostics,
      };
    }
    const eager = await result(false);
    expect(eager).toEqual(await result(true));
    expect(eager.records).toHaveLength(2);
    expect(eager.diagnostics).toContainEqual({
      kind: "read-failed",
      source: "bad.fam",
    });
    for (const deferred of [false, true])
      await expect(result(deferred, true)).rejects.toMatchObject({
        name: "AbortError",
      });
  },
);
