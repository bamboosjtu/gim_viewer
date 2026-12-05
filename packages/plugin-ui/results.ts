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

/** Add context for rows that otherwise look identical in the declared columns. */
function subtitles(schema: PluginDatasetSchema, rows: readonly DatasetRow[]) {
  const groups = new Map<string, DatasetRow[]>();
  for (const row of rows) {
    const signature = JSON.stringify(
      schema.columns.map((field) => cell(row, field.key)),
    );
    const matches = groups.get(signature);
    if (matches) matches.push(row);
    else groups.set(signature, [row]);
  }
  const result = new Map<string, string>();
  for (const matches of groups.values()) {
    if (matches.length < 2) continue;
    const detail = schema.details.find((field) =>
      matches.some(
        (row) => cell(row, field.key) !== cell(matches[0], field.key),
      ),
    );
    if (detail)
      for (const row of matches) result.set(row.key, cell(row, detail.key));
  }
  return result;
}

function details(
  schema: PluginDatasetSchema,
  row: DatasetRow,
  back: () => void,
) {
  const pane = element("section", undefined, "gp-detail");
  const heading = element("h4", "记录详情");
  heading.tabIndex = -1;
  const header = element("header", undefined, "gp-header");
  header.append(heading, button("关闭详情", back));
  const primary = schema.columns[0];
  const summary = element("p", cell(row, primary.key), "gp-record-title");
  const list = element("dl");
  for (const field of schema.details.filter(
    (field) => field.key !== primary.key,
  ))
    list.append(
      element("dt", field.label),
      element("dd", cell(row, field.key)),
    );
  pane.append(header, summary, list);
  return { pane, heading };
}

export function resultsView(
  schema: PluginDatasetSchema,
  snapshot: DatasetSnapshot,
  detailChanged: (open: boolean) => void,
) {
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
  function close(): boolean {
    if (!panel) return false;
    panel.remove();
    panel = undefined;
    view.classList.remove("gp-show-detail");
    selected?.removeAttribute("aria-current");
    selected?.closest("tr")?.removeAttribute("data-selected");
    detailChanged(false);
    selected?.focus({ preventScroll: true });
    return true;
  }
  function show(row: DatasetRow, trigger: HTMLButtonElement) {
    if (!panel) detailChanged(true);
    panel?.remove();
    selected?.removeAttribute("aria-current");
    selected?.closest("tr")?.removeAttribute("data-selected");
    selected = trigger;
    selected.setAttribute("aria-current", "true");
    selected.closest("tr")?.setAttribute("data-selected", "");
    const detail = details(schema, row, close);
    panel = detail.pane;
    view.classList.add("gp-show-detail");
    view.append(panel);
    detail.heading.focus({ preventScroll: true });
  }
  const context = subtitles(schema, snapshot.rows);
  for (const row of snapshot.rows) {
    const tr = element("tr");
    for (const [i, field] of schema.columns.entries()) {
      const td = element("td");
      td.dataset.label = field.label;
      if (i === 0 && schema.details.length) {
        const trigger = element("button", cell(row, field.key), "gp-record");
        trigger.type = "button";
        tr.className = "gp-selectable";
        tr.addEventListener("click", () => show(row, trigger));
        td.append(trigger);
        const subtitle = context.get(row.key);
        if (subtitle)
          td.append(element("small", subtitle, "gp-record-context"));
      } else td.textContent = cell(row, field.key);
      tr.append(td);
    }
    body.append(tr);
  }
  const scroll = element("div", undefined, "gp-table-wrap");
  scroll.append(table);
  view.append(scroll);
  return { view, close };
}
