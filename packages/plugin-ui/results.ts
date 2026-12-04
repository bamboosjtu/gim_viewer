import type {
  DatasetSnapshot,
  DatasetRow,
  PluginDatasetSchema,
} from "@gim/plugin-api";
import { button, element } from "./controls";

function cell(row: DatasetRow, key: string): string {
  const value = row.values[key];
  return value == null || value === "" ? "—" : String(value);
}

function details(
  schema: PluginDatasetSchema,
  row: DatasetRow,
  back: () => void,
) {
  const pane = element("section", undefined, "gp-detail");
  const heading = element("h4", "记录详情");
  heading.tabIndex = -1;
  const list = element("dl");
  for (const field of schema.details)
    list.append(
      element("dt", field.label),
      element("dd", cell(row, field.key)),
    );
  pane.append(heading, list, button("返回列表", back));
  return { pane, heading };
}

export function resultsView(
  schema: PluginDatasetSchema,
  snapshot: DatasetSnapshot,
): HTMLElement {
  const view = element("div", undefined, "gp-results");
  const table = element("table");
  const header = element("tr");
  for (const field of schema.columns) {
    const th = element("th", field.label);
    th.scope = "col";
    header.append(th);
  }
  table.createTHead().append(header);
  const body = table.createTBody();
  let selected: HTMLButtonElement | undefined;
  let panel: HTMLElement | undefined;
  function close() {
    panel?.remove();
    panel = undefined;
    view.classList.remove("gp-show-detail");
    selected?.removeAttribute("aria-current");
    selected?.focus();
  }
  function show(row: DatasetRow, trigger: HTMLButtonElement) {
    panel?.remove();
    selected?.removeAttribute("aria-current");
    selected = trigger;
    selected.setAttribute("aria-current", "true");
    const detail = details(schema, row, close);
    panel = detail.pane;
    view.classList.add("gp-show-detail");
    view.append(panel);
    detail.heading.focus();
  }
  for (const row of snapshot.rows) {
    const tr = element("tr");
    for (const [i, field] of schema.columns.entries()) {
      const td = element("td");
      td.dataset.label = field.label;
      if (i === 0 && schema.details.length) {
        const trigger = button(cell(row, field.key), () => show(row, trigger));
        trigger.className = "gp-record";
        td.append(trigger);
      } else td.textContent = cell(row, field.key);
      tr.append(td);
    }
    body.append(tr);
  }
  const scroll = element("div", undefined, "gp-table-wrap");
  scroll.append(table);
  view.append(scroll);
  return view;
}
