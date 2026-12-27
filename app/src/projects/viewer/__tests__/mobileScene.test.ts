import { afterEach, it, expect, vi } from "vitest";
import { MobileScene } from "../mobileScene";
import type { IfcProgress } from "../ifcLayer";

const state = vi.hoisted(() => ({
  dev: { expected: 1, processed: 0, visible: 0, diagnostics: [] as string[] },
  ifc: {
    expected: 1,
    processed: 0,
    loaded: 0,
    diagnostics: [],
    cached: 0,
    failed: 0,
    deferred: 0,
    current: undefined,
  } as IfcProgress,
}));
vi.mock("../../../native/projectSource", () => ({
  systemMemoryStatus: async () => ({}),
}));
vi.mock("../viewerHost", () => ({
  ViewerHost: class {
    controls = new EventTarget();
    renderer = { capabilities: { maxTextureSize: 2048 } };
    scene = { add() {} };
    invalidate() {}
    setPaused() {}
    dispose() {}
  },
}));
vi.mock("../devLayer", () => ({
  DevLayer: class {
    progress = state.dev;
    start() {}
    allowPlacement() {}
    select() {}
    dispose() {}
  },
}));
vi.mock("../ifcLayer", () => ({
  ifcRuntimeSupport: () => undefined,
  IfcLayer: class {
    progress = state.ifc;
    start() {}
    bindSources() {}
    select() {}
    setMemoryPressure() {}
    dispose() {
      return Promise.resolve();
    }
  },
}));

class ElementStub extends EventTarget {
  writes = vi.fn();
  dataset = new Proxy({} as Record<string, string>, {
    set: (obj, key: string, value: string) => {
      this.writes(key);
      obj[key] = value;
      return true;
    },
  });
  classList = { add() {}, remove() {} };
  private label = "";
  set textContent(value: string) {
    this.writes("text");
    this.label = value;
  }
  get textContent() {
    return this.label;
  }
  hidden = false;
  title = "";
  setAttribute() {}
  querySelector() {
    return this;
  }
  closest() {
    return null;
  }
  remove() {}
  append() {}
}
afterEach(() => {
  vi.unstubAllGlobals();
});

it("publishes only changed progress, including job names, diagnostics and semantic transitions", async () => {
  const elements: ElementStub[] = [];
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), {
      hidden: false,
      createElement: () => {
        const e = new ElementStub();
        elements.push(e);
        return e;
      },
    }),
  );
  vi.stubGlobal("window", new EventTarget());
  const scene = new MobileScene(
    new ElementStub() as unknown as HTMLElement,
    { kind: "substation", roots: [], ifcPaths: ["a.ifc"] },
    { id: "p", generation: 1, sourceSha256: "sha" },
    [],
    { finish() {} } as never,
    () => {},
  );
  try {
    await vi.dynamicImportSettled();
    scene.semanticSettled();
    const status = elements.find((e) => e.dataset.progress)!;
    const skip = elements.find((e) => e.textContent === "跳过当前 IFC")!;
    expect(skip.hidden).toBe(true);
    expect(status.textContent).toContain("工程语义暂不可用");
    status.writes.mockClear();
    scene.semanticSettled();
    expect(status.writes).not.toHaveBeenCalled();
    state.ifc.current = "a.ifc";
    scene.semanticSettled();
    expect(skip.hidden).toBe(false);
    expect(skip.title).toBe("a.ifc");
    expect(status.writes.mock.calls).toEqual([["ifc"]]);
    state.ifc.current = undefined;
    state.ifc.diagnostics.push("retry");
    scene.semanticSettled();
    expect(skip.hidden).toBe(true);
    expect(skip.title).toBe("");
    expect(status.title).toBe("retry");
    status.writes.mockClear();
    state.dev.processed = 1;
    scene.semanticSettled();
    expect(status.writes.mock.calls).toEqual([["progress"], ["text"]]);
    expect(status.textContent).toContain("DEV L0 1/1");
    expect(JSON.parse(status.dataset.progress).processed).toBe(1);
    scene.bindSemantics({
      bindings: [],
      membership: { entities: [], pending: [], memberships: [] },
      sourceRows: new Map(),
      ownerRows: new Map(),
    });
    expect(status.textContent).not.toContain("工程语义暂不可用");
  } finally {
    await scene.dispose();
  }
});
