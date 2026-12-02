import type { Detail, View } from "./semantic/modelTypes";

export type Tab = "概览" | "属性" | "关系" | "来源";
export const tabs: Tab[] = ["概览", "属性", "关系", "来源"];
export type ReadPath = (path: string) => Promise<string>;

function text(tag: string, value: string, css?: string) {
  const el = document.createElement(tag);
  el.textContent = value;
  if (css) el.className = css;
  return el;
}

function appendRows<T>(
  host: HTMLElement,
  rows: T[],
  make: (row: T) => HTMLElement,
) {
  let offset = 0;
  const more = document.createElement("button");
  more.className = "sem-more";
  const next = () => {
    more.remove();
    const batch = rows.slice(offset, offset + 48);
    for (const row of batch) host.append(make(row));
    offset += batch.length;
    if (offset < rows.length) {
      more.textContent = `继续显示（${offset} / ${rows.length}）`;
      host.append(more);
    }
  };
  more.onclick = next;
  next();
}

function fieldRow(field: Detail["fields"][number], showOrigin: boolean) {
  const row = document.createElement("div");
  row.className = "sem-field";
  row.append(text("span", field.label), text("strong", field.value));
  if (showOrigin && field.path)
    row.append(
      text(
        "small",
        field.path + (field.line ? " · 第 " + field.line + " 行" : ""),
      ),
    );
  return row;
}

function sourceItem(path: string, read: ReadPath, current: () => boolean) {
  const el = document.createElement("details"),
    summary = document.createElement("summary"),
    body = document.createElement("pre");
  summary.textContent = path;
  el.append(summary, body);
  let request = 0;
  el.ontoggle = () => {
    const id = ++request;
    if (!el.open) {
      body.textContent = "";
      return;
    }
    body.textContent = "正在读取…";
    void read(path).then(
      (value) => {
        if (current() && id === request && el.open) body.textContent = value;
      },
      (error) => {
        if (current() && id === request && el.open)
          body.textContent = "来源读取失败：" + String(error);
      },
    );
  };
  return el;
}

export function showInspector(
  host: HTMLElement,
  tab: Tab,
  view: View,
  detail: Detail,
  read: ReadPath,
  follow: (view: View, key: string, title: string) => void,
  current: () => boolean,
) {
  host.textContent = "";
  if (tab === "概览") {
    const fields = detail.fields.slice(0, 6);
    for (const field of fields) host.append(fieldRow(field, false));
    host.append(
      fieldRow(
        { label: "关联来源", value: `${detail.sources.length} 个条目` },
        false,
      ),
    );
  } else if (tab === "属性") {
    if (!detail.fields.length)
      host.append(text("p", "此对象没有已解析属性", "sem-empty"));
    appendRows(host, detail.fields, (field) => fieldRow(field, true));
  } else if (tab === "关系") {
    if (!detail.links.length)
      host.append(text("p", "此对象没有可导航的关联对象", "sem-empty"));
    appendRows(host, detail.links, (link) => {
      const button = document.createElement("button");
      button.className = "sem-relation";
      button.textContent = link.title;
      button.onclick = () => follow(link.view ?? view, link.key, link.title);
      return button;
    });
  } else {
    if (!detail.sources.length)
      host.append(text("p", "此对象没有可展开的来源条目", "sem-empty"));
    appendRows(host, detail.sources, (path) => sourceItem(path, read, current));
  }
}
