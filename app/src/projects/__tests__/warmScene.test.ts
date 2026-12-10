import { afterEach, expect, it, vi } from "vitest";
import type { ProjectMeta } from "@gim/contracts-native";
import { mountSemanticWorkspace } from "../semanticWorkspace";
import type { SourceInspection } from "../sourceWorkspace";
import type { Input, Output, Ready } from "../semantic/protocol";

const scene = vi.hoisted(() => ({
  create: vi.fn(),
  bind: vi.fn(),
  dispose: vi.fn(),
}));
vi.mock("../viewer/mobileScene", () => ({
  MobileScene: class {
    constructor(...args: unknown[]) {
      scene.create(...args);
    }
    bindSemantics = scene.bind;
    dispose = scene.dispose;
  },
}));
vi.mock("../semanticTree", () => ({
  SemanticTree: class {
    connect() {}
    dispose() {}
  },
}));

class ElementStub {
  classList = { toggle() {} };
  dataset = {};
  querySelector() {
    return new ElementStub();
  }
  querySelectorAll() {
    return [];
  }
  addEventListener() {}
  append() {}
  remove() {}
}
const workers: WorkerStub[] = [];
class WorkerStub {
  constructor() {
    workers.push(this);
  }
  onmessage?: (e: { data: Output }) => void;
  send(data: Output) {
    this.onmessage!({ data });
  }
  postMessage = vi.fn<(data: Input) => void>();
  terminate = vi.fn();
}
const summary: Ready = {
  kind: "substation",
  counts: {},
  diagnostics: [],
  partial: false,
  cache: { reads: ["source"], writes: [], failures: [] },
  io: { bytes: 0, batches: 0 },
};
const plan = { kind: "substation", roots: [], ifcPaths: ["A.ifc"] };
function open(inspection: SourceInspection, generation: number) {
  const control = new AbortController();
  const session = { id: "A", sourceSha256: "A", generation };
  const view = mountSemanticWorkspace(
    new ElementStub() as unknown as HTMLElement,
    { name: "A" } as ProjectMeta,
    session,
    inspection,
    control.signal,
    () => {},
  );
  return { worker: workers.at(-1)!, control, view, session };
}
afterEach(() => {
  workers.length = 0;
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("draws the previously confirmed plan before semantic restore, and binds only the new session", async () => {
  vi.stubGlobal("Worker", WorkerStub);
  vi.stubGlobal("document", { createElement: () => new ElementStub() });
  const inspection: SourceInspection = { kind: "substation", entries: [] };
  const first = open(inspection, 1);
  first.worker.send({ type: "physical", sourceSha256: "A", plan });
  expect(inspection.physical).toBeUndefined();
  first.worker.send({ type: "ready", summary, reusablePhysical: true });
  await vi.waitFor(() =>
    expect(first.worker.postMessage).toHaveBeenCalledWith({
      type: "query",
      id: 1,
      query: { method: "scene-bindings" },
    }),
  );
  expect(inspection.physical).toBe(plan);
  first.control.abort();
  const closing = first.view.dispose();
  expect(first.worker.postMessage).toHaveBeenCalledWith({ type: "close" });
  expect(first.worker.terminate).not.toHaveBeenCalled();
  first.worker.send({ type: "result", id: 1, value: [] });
  first.worker.send({ type: "closed" });
  await closing;
  expect(first.worker.terminate).toHaveBeenCalledOnce();
  expect(scene.bind).not.toHaveBeenCalled();

  const second = open(inspection, 2);
  await vi.waitFor(() => expect(scene.create).toHaveBeenCalledTimes(2));
  expect(scene.create.mock.calls[1].slice(1, 3)).toEqual([
    plan,
    second.session,
  ]);
  second.worker.send({ type: "physical", sourceSha256: "A", plan });
  second.worker.send({ type: "ready", summary, reusablePhysical: true });
  await vi.waitFor(() =>
    expect(second.worker.postMessage).toHaveBeenCalledWith({
      type: "query",
      id: 1,
      query: { method: "scene-bindings" },
    }),
  );
  const bindings = {
    bindings: [],
    membership: { entities: [], pending: [], memberships: [] },
    sourceRows: new Map(),
    ownerRows: new Map(),
  };
  second.worker.send({ type: "result", id: 1, value: bindings });
  await vi.waitFor(() =>
    expect(scene.bind).toHaveBeenCalledWith(bindings, undefined),
  );
  expect(scene.create).toHaveBeenCalledTimes(2);
  second.worker.send({ type: "cache-settled", cache: summary.cache });
  await second.view.dispose();
  expect(second.worker.terminate).toHaveBeenCalledOnce();
});
