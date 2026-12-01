import type { Tab } from "./semanticInspector";
import type { View } from "./semantic/modelTypes";
import type { Expansion } from "./semanticTree";

export interface Selected {
  view: View;
  key: string;
  title: string;
  sourceId?: string;
  entityId?: string;
}
export interface LayoutState {
  tree: boolean;
  inspector: boolean;
  expanded: boolean;
  view: View;
  tab: Tab;
  selected?: Selected;
  expansions: Expansion;
}
export function readLayout(sha: string, device: boolean): LayoutState {
  const defaults: LayoutState = {
    tree: false,
    inspector: false,
    expanded: false,
    view: device ? "assembly" : "inventory",
    tab: "概览",
    expansions: {},
  };
  try {
    const value = JSON.parse(
      localStorage.getItem("gim-mobile-semantic-ui:" + sha) ?? "null",
    );
    if (!value || typeof value !== "object") return defaults;
    const views: View[] = device
      ? ["assembly"]
      : ["inventory", "composition", "source"];
    const expansions: Expansion = {};
    for (const view of views) {
      const saved = value.expansions?.[view];
      if (Array.isArray(saved))
        expansions[view] = saved
          .filter((s: unknown) => typeof s === "string")
          .slice(0, 200);
    }
    const selected = value.selected;
    return {
      tree: value.tree === true,
      inspector: value.inspector === true,
      expanded: value.expanded === true,
      view: views.includes(value.view) ? value.view : defaults.view,
      tab: ["概览", "属性", "关系", "来源"].includes(value.tab)
        ? value.tab
        : "概览",
      expansions,
      selected:
        selected &&
        views.includes(selected.view) &&
        typeof selected.key === "string" &&
        typeof selected.title === "string"
          ? {
              view: selected.view,
              key: selected.key,
              title: selected.title,
              sourceId:
                typeof selected.sourceId === "string"
                  ? selected.sourceId
                  : undefined,
              entityId:
                typeof selected.entityId === "string"
                  ? selected.entityId
                  : undefined,
            }
          : undefined,
    };
  } catch {
    return defaults;
  }
}
export function saveLayout(sha: string, state: LayoutState) {
  try {
    localStorage.setItem(
      "gim-mobile-semantic-ui:" + sha,
      JSON.stringify(state),
    );
  } catch {
    /* Storage may be unavailable. */
  }
}
