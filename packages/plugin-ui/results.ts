import type {
  DatasetSnapshot,
  DatasetRow,
  PluginDatasetSchema,
} from "@gim/plugin-api";
import { element } from "./controls";

import { cell, displayed, recordDetails, recordLayout } from "./recordDetails";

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

export function resultsView(
  schema: PluginDatasetSchema,
  snapshot: DatasetSnapshot,
  host: HTMLElement,
  detailChanged: (open: boolean) => void,
) {
  const view = element("div", undefined, "gp-results");
  const bar = element("div", undefined, "gp-result-bar");
  bar.append(
    element("h3", "查询结果"),
    element("span", snapshot.rows.length + " 条记录"),
  );
  view.append(bar);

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
    const detail = recordDetails(schema, row, close);
    panel = detail.pane;
    view.classList.add("gp-show-detail");
    host.append(panel);
    detail.heading.focus({ preventScroll: true });
  }
  appendRows(body, schema, snapshot.rows, show);
  const scroll = element("div", undefined, "gp-table-wrap");
  scroll.append(table);
  view.append(scroll);
  return { view, close };
}

function appendRows(
  body: HTMLTableSectionElement,
  schema: PluginDatasetSchema,
  rows: readonly DatasetRow[],
  show: (row: DatasetRow, trigger: HTMLButtonElement) => void,
) {
  const layout = recordLayout(schema);
  const context = layout.related ? undefined : subtitles(schema, rows);
  for (const row of rows) {
    const tr = element("tr");
    if (layout.count) tr.classList.add("gp-count-row");
    for (const [i, field] of schema.columns.entries()) {
      const td = element("td");
      td.dataset.label = field.label;
      if (field === layout.count) td.dataset.count = "";
      if (i === 0 && schema.details.length) {
        const trigger = element("button", cell(row, field.key), "gp-record");
        trigger.type = "button";
        tr.classList.add("gp-selectable");
        tr.addEventListener("click", () => show(row, trigger));
        td.append(trigger);
        const subtitle = layout.related
          ? cell(row, layout.related.key)
          : context?.get(row.key);
        if (subtitle)
          td.append(element("small", subtitle, "gp-record-context"));
      } else {
        td.append(element("span", displayed(row, field)));
        const code = layout.fields.find((f) => f.key === field.key + "Code");
        if (code)
          td.append(
            element("small", cell(row, code.key), "gp-record-context gp-code"),
          );
      }
      tr.append(td);
    }
    body.append(tr);
  }
}
