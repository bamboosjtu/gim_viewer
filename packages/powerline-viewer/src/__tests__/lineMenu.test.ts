import { expect, it, vi } from "vitest";
import * as T from "three";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { packLines, pickedLineIndex } from "../lod.js";
import { disposeGroup } from "../geometry.js";
import { lineMenu } from "../lineMenu.js";
import type { Wire } from "../switch.js";

it("keeps wire identity across mobile strip instances and desktop segment indices", () => {
  const wires: Wire[] = ["a", "b"].map((id) => ({
    id,
    path: id,
    start: [0, 0],
    end: [1, 1],
    jump: false,
    fields: {},
  }));
  const v = new T.Vector3();
  for (const mobile of [true, false]) {
    const object = packLines(
      wires,
      (w) =>
        w.id === "a"
          ? [[v, new T.Vector3(1, 0, 0), new T.Vector3(2, 0, 0)]]
          : [[v, new T.Vector3(3, 0, 0)]],
      false,
      undefined,
      mobile,
    );
    expect(object instanceof LineSegments2).toBe(mobile);
    if (object instanceof LineSegments2) {
      expect(object.geometry.attributes.instanceEnd.count).toBe(3);
      expect(object.geometry.attributes.instanceEnd.getX(2)).toBe(3);
    }
    for (const [i, owner] of [0, 0, 1].entries()) {
      const hit = {
        object,
        faceIndex: mobile ? i : null,
        index: mobile ? undefined : i * 2,
        point: v,
        distance: 1,
      };
      expect(pickedLineIndex(hit)).toBe(owner);
    }
    const release = vi.spyOn(object.geometry, "dispose");
    disposeGroup(object);
    expect(release).toHaveBeenCalledOnce();
  }
});

it("keeps the single-row menus closed by default and exclusive when expanded", () => {
  const owner = new EventTarget();
  const controls: HTMLButtonElement[] = [];
  const make = (tag: string) => {
    const el = Object.assign(new EventTarget(), {
      dataset: {},
      style: {},
      append: vi.fn(),
      setAttribute: vi.fn(),
      remove: vi.fn(),
      ownerDocument: owner,
    }) as unknown as HTMLButtonElement;
    if (tag === "button") controls.push(el);
    return el;
  };
  vi.stubGlobal("document", { createElement: make });
  try {
    const ui = lineMenu(make("div"));
    expect(ui.locate.hidden && ui.display.hidden).toBe(true);
    controls[0].onclick?.call(controls[0], {} as PointerEvent);
    expect(ui.locate.hidden).toBe(false);
    controls[1].onclick?.call(controls[1], {} as PointerEvent);
    expect(ui.locate.hidden).toBe(true);
    expect(ui.display.hidden).toBe(false);
    ui.header.onkeydown?.call(ui.header, { key: "Escape" } as KeyboardEvent);
    expect(ui.display.hidden).toBe(true);
    ui.dispose();
    expect(ui.menu.remove).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
