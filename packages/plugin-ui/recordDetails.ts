import type {
  DatasetRow,
  PluginDatasetSchema,
  PluginDatasetField,
} from "@gim/plugin-api";
import { button, element } from "./controls";

export function cell(row: DatasetRow, key: string): string {
  const value = row.values[key];
  return value == null || value === "" ? "—" : String(value);
}

// Older manifests declare ordered fields. Pair a name with its matching code or number.
export function recordLayout(schema: PluginDatasetSchema) {
  const fields = schema.details;
  const primary = schema.columns[0];
  const date = fields.find((f) =>
    schema.inputs.some((input) => input.key === f.key && input.type === "date"),
  );
  const count = schema.columns.find(
    (f) => f.type === "number" && /人数/.test(f.label),
  );
  const related = fields.find(
    (f) =>
      f.key.endsWith("Name") &&
      fields.some((other) => other.key === f.key.slice(0, -4) + "No"),
  );
  const number =
    related && fields.find((f) => f.key === related.key.slice(0, -4) + "No");
  const position = fields.find((f) => f.key === "locationStatus");
  const coordinates = position
    ? fields.filter((f) => ["longitude", "latitude"].includes(f.key))
    : [];
  const excluded = new Set(
    [primary, date, count, related, number, position, ...coordinates]
      .filter(Boolean)
      .map((f) => f!.key),
  );
  return {
    primary,
    date,
    count,
    related,
    number,
    position,
    coordinates,
    rest: fields.filter((f) => !excluded.has(f.key)),
    fields,
  };
}
export function displayed(row: DatasetRow, field: PluginDatasetField) {
  const value = cell(row, field.key);
  return field.type === "number" &&
    field.label.endsWith("人数") &&
    value !== "—"
    ? value + " 人"
    : value;
}
function values(fields: readonly PluginDatasetField[], row: DatasetRow) {
  const list = element("dl", undefined, "gp-values");
  for (const field of fields)
    list.append(
      element("dt", field.label),
      element("dd", displayed(row, field)),
    );
  return list;
}
export function recordDetails(
  schema: PluginDatasetSchema,
  row: DatasetRow,
  back: () => void,
) {
  const l = recordLayout(schema);
  const pane = element("section", undefined, "gp-detail");
  const heading = element("h3", "记录详情");
  heading.tabIndex = -1;
  const header = element("header", undefined, "gp-detail-bar");
  const close = button("关闭详情", back);
  close.classList.add("gp-close");
  close.title = "关闭详情";
  header.append(heading, close);
  const identity = element("section", undefined, "gp-detail-card");
  const title = element("h4", cell(row, l.primary.key), "gp-record-title");
  identity.append(title);
  const meta = [
    l.date && cell(row, l.date.key),
    l.count && displayed(row, l.count),
  ].filter(Boolean);
  if (meta.length) identity.append(element("p", meta.join("　·　"), "gp-meta"));
  const split = l.related
    ? schema.details.indexOf(l.related)
    : schema.details.length;
  const project = l.rest.filter((f) => schema.details.indexOf(f) < split);
  if (project.length) identity.append(values(project, row));
  pane.append(header, identity);
  if (l.related) {
    const related = element("section", undefined, "gp-detail-card");
    related.append(
      element("h5", l.related.label),
      element("strong", cell(row, l.related.key)),
    );
    if (l.number)
      related.append(
        element(
          "p",
          l.number.label + "　" + cell(row, l.number.key),
          "gp-meta",
        ),
      );
    const more = l.rest.filter((f) => !project.includes(f));
    if (more.length) related.append(values(more, row));
    pane.append(related);
  }
  if (l.position) {
    const position = element("section", undefined, "gp-detail-card");
    position.append(
      element("h5", l.position.label),
      element("p", cell(row, l.position.key), "gp-location"),
    );
    if (l.coordinates.some((f) => row.values[f.key] != null)) {
      const disclosure = element("details");
      disclosure.append(
        element("summary", "查看坐标"),
        values(l.coordinates, row),
      );
      position.append(disclosure);
    }
    pane.append(position);
  }
  return { pane, heading };
}
