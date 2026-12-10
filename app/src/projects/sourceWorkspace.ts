import type { ProjectMeta } from "@gim/contracts-native";
import {
  sourceBytes,
  sourceBatch,
  sourcePage,
  systemMemoryBytes,
  type MobileSourceSession,
  type SourceEntry,
} from "../native/projectSource";
import {
  classifyProject,
  type ProjectClassification,
  type ProjectKind,
} from "./projectClassification";
import "./sourceWorkspace.css";
import { heapHeadroom } from "./modelMemory";
import { SemanticSourceReader } from "./semantic/sourceReader";
import type { MobilePhysicalPlan } from "./semantic/scenePlan";

export interface SourceInspection extends ProjectClassification {
  entries: SourceEntry[];
  directoryOnly?: boolean;
  catalogUnavailable?: boolean;
  paged?: boolean;
  physical?: MobilePhysicalPlan;
  directoryBytes?: number;
}

const labels: Record<ProjectKind, string> = {
  substation: "变电工程",
  equipment: "独立设备",
  transmission_line: "线路工程",
  hybrid: "混合工程",
  unknown: "来源浏览",
};
const pageSize = 48;

function checkActive(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException("工程已关闭", "AbortError");
}

/** Key/value exports can be legacy GBK. A bounded preview may end within a multibyte character. */
export function decodeEntryText(data: ArrayBuffer, partial = false) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data, {
      stream: partial,
    });
  } catch {
    return new TextDecoder("gb18030", { fatal: true }).decode(data, {
      stream: partial,
    });
  }
}

export async function inspectSourceProject(
  meta: ProjectMeta,
  session: MobileSourceSession,
  signal: AbortSignal,
): Promise<SourceInspection> {
  let after = 0;
  let retained = 0;
  const headroom = Math.min(
    (await systemMemoryBytes()) ?? Infinity,
    heapHeadroom() ?? Infinity,
  );
  const entries: SourceEntry[] = [];
  for (;;) {
    checkActive(signal);
    const page = await sourcePage(session, after, 256);
    checkActive(signal);
    if (!page.length) break;
    const added = page.reduce((size, row) => size + row.path.length + 24, 0);
    retained += added;
    if (retained > headroom || added > (heapHeadroom() ?? Infinity))
      return {
        kind: "unknown",
        entries: [],
        directoryOnly: true,
        paged: true,
        diagnostic: "完整目录所需内存不足，当前可逐页查看来源。",
      };
    const next = page[page.length - 1].id;
    if (next <= after) throw Error("来源清单游标没有前进");
    entries.push(...page);
    after = next;
  }
  let unreadable = false;
  let large: SemanticSourceReader | undefined;
  const classification = await classifyProject(
    meta.sourceMagic,
    entries,
    async (entry) => {
      checkActive(signal);
      try {
        if (entry.bytes > 262144) {
          large ??= new SemanticSourceReader(
            entries,
            (ranges) => sourceBatch(session, ranges),
            signal,
            systemMemoryBytes,
          );
          return await large.read(entry.path);
        }
        const data = await sourceBytes(session, entry.id, 0, entry.bytes);
        checkActive(signal);
        return decodeEntryText(data);
      } catch {
        checkActive(signal);
        unreadable = true;
        return;
      }
    },
  );
  checkActive(signal);
  if (unreadable)
    classification.diagnostic = [
      classification.diagnostic,
      "部分入口文本读取失败",
    ]
      .filter(Boolean)
      .join("。");
  return { ...classification, entries, directoryBytes: retained * 2 };
}

function pagedDirectory(
  host: HTMLElement,
  session: MobileSourceSession,
  signal: AbortSignal,
  select: (entry: SourceEntry) => void,
) {
  const list = element("ul"),
    nav = element("div"),
    cursors = [0];
  let next = 0,
    revision = 0;
  const back = button("上一页", () => {
    cursors.pop();
    load();
  });
  const forward = button("下一页", () => {
    cursors.push(next);
    load();
  });
  function load() {
    const id = ++revision;
    back.disabled = forward.disabled = true;
    sourcePage(session, cursors[cursors.length - 1], pageSize + 1)
      .then((rows) => {
        if (signal.aborted || revision !== id || !host.isConnected) return;
        list.replaceChildren();
        for (const item of rows.slice(0, pageSize)) {
          const row = element("li");
          row.append(button(item.path, () => select(item)));
          list.append(row);
        }
        next = rows[Math.min(pageSize, rows.length) - 1]?.id ?? 0;
        back.disabled = cursors.length < 2;
        forward.disabled = rows.length <= pageSize;
      })
      .catch((error) => {
        if (!signal.aborted && revision === id)
          list.textContent = String(error);
      });
  }
  nav.className = "source-pager";
  nav.append(back, forward);
  host.append(list, nav);
  load();
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text: string, click: () => void) {
  const node = element("button", text);
  node.type = "button";
  node.onclick = click;
  return node;
}

function sourceDirectory(
  host: HTMLElement,
  entries: SourceEntry[],
  show: (entry: SourceEntry) => void,
) {
  const search = element("input");
  search.type = "search";
  search.placeholder = "搜索来源路径";
  search.setAttribute("aria-label", search.placeholder);
  const list = element("ul"),
    pager = element("div");
  let offset = 0,
    matches = entries,
    selected: number | undefined;
  function render() {
    list.textContent = "";
    for (const entry of matches.slice(offset, offset + pageSize)) {
      const row = element("li"),
        open = button(entry.path, () => {
          selected = entry.id;
          render();
          show(entry);
        });
      open.setAttribute("aria-pressed", String(selected === entry.id));
      row.append(open);
      list.append(row);
    }
    const prev = button("上一页", () => {
      offset -= pageSize;
      render();
    });
    const next = button("下一页", () => {
      offset += pageSize;
      render();
    });
    prev.disabled = offset === 0;
    next.disabled = offset + pageSize >= matches.length;
    const position = matches.length
      ? `${offset + 1}–${Math.min(offset + pageSize, matches.length)} / ${matches.length}`
      : "没有匹配的条目";
    pager.textContent = "";
    pager.append(prev, element("span", position), next);
    list.scrollTop = 0;
  }
  search.oninput = () => {
    const query = search.value.trim().toLowerCase();
    matches = query
      ? entries.filter((entry) => entry.path.toLowerCase().includes(query))
      : entries;
    offset = 0;
    render();
  };
  pager.className = "source-pager";
  host.append(search, list, pager);
  render();
}

export async function previewSourceEntry(
  entry: SourceEntry,
  session: MobileSourceSession,
) {
  const isText =
    /\.(cbm|dev|fam|phm|mod|ifc|sch|std|sld|xml|txt|json|gl)$/i.test(
      entry.path,
    );
  const length = Math.min(entry.bytes, isText ? 65536 : 32);
  if (!length) return "文件为空";
  const data = await sourceBytes(session, entry.id, 0, length);
  if (isText)
    return (
      decodeEntryText(data, length < entry.bytes) +
      (length < entry.bytes ? "\n…（仅显示前 64 KiB）" : "")
    );
  const prefix = Array.from(new Uint8Array(data), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join(" ");
  return `二进制来源 · ${entry.bytes.toLocaleString()} 字节\n前 ${length} 字节\n${prefix}`;
}

export async function mountSourceWorkspace(
  container: HTMLElement,
  meta: ProjectMeta,
  session: MobileSourceSession,
  signal: AbortSignal,
  onProjects: () => void,
  inspection?: SourceInspection,
): Promise<{
  kind: ProjectKind;
  rootEntry?: string;
  dispose: () => void | Promise<void>;
}> {
  checkActive(signal);
  const model =
    inspection ?? (await inspectSourceProject(meta, session, signal));
  checkActive(signal);
  if (model.kind === "substation" || model.kind === "equipment") {
    const { mountSemanticWorkspace } = await import("./semanticWorkspace");
    checkActive(signal);
    return mountSemanticWorkspace(
      container,
      meta,
      session,
      model,
      signal,
      onProjects,
    );
  }
  return mountSourceDirectory(
    container,
    meta,
    session,
    model,
    signal,
    onProjects,
  );
}

export function mountSourceDirectory(
  container: HTMLElement,
  meta: ProjectMeta,
  session: MobileSourceSession,
  model: SourceInspection,
  signal: AbortSignal,
  onExit: () => void,
  exitLabel = "我的工程",
) {
  checkActive(signal);
  const root = element("section");
  root.className = "mobile-source-workspace";
  const header = element("header"),
    name = element("h1", meta.name);
  name.title = meta.name;
  const title = element("div");
  title.append(name, element("small", labels[model.kind]));
  header.append(title);
  if (exitLabel !== "我的工程") header.append(button(exitLabel, onExit));
  const summary = element(
    "p",
    [
      model.catalogUnavailable
        ? `已保留原包 · ${meta.size.toLocaleString()} 字节 · SHA-256 ${meta.sha256}`
        : model.paged
          ? "来源目录"
          : `${model.entries.length.toLocaleString()} 个来源条目`,
      model.rootEntry && `入口 ${model.rootEntry}`,
      model.diagnostic,
    ]
      .filter(Boolean)
      .join(" · "),
  );
  const main = element("div"),
    sources = element("section"),
    detail = element("section");
  main.className = "source-columns";
  sources.className = "source-directory";
  detail.className = "source-detail";
  sources.setAttribute("aria-label", "来源目录");
  const caption = element("h2", "条目内容"),
    content = element("pre", "选择来源条目以查看内容");
  detail.append(caption, content);
  let sequence = 0,
    closed = false;
  const dispose = () => {
    closed = true;
    sequence++;
    signal.removeEventListener("abort", dispose);
    root.remove();
  };
  const preview = (entry: SourceEntry) => {
    const request = ++sequence;
    caption.textContent = entry.path;
    content.textContent = "正在读取…";
    void previewSourceEntry(entry, session).then(
      (value) => {
        if (!closed && request === sequence) content.textContent = value;
      },
      (error) => {
        if (!closed && request === sequence)
          content.textContent = `来源读取失败：${error instanceof Error ? error.message : String(error)}`;
      },
    );
  };
  if (model.paged) pagedDirectory(sources, session, signal, preview);
  else if (!model.catalogUnavailable)
    sourceDirectory(sources, model.entries, preview);
  if (!model.catalogUnavailable) main.append(sources, detail);
  root.append(header, summary, main);
  if (exitLabel === "我的工程") {
    root.classList.add("source-with-nav");
    root.append(
      directoryNav(model.catalogUnavailable === true, sources, detail, onExit),
    );
  }
  container.append(root);
  signal.addEventListener("abort", dispose, { once: true });
  return { kind: model.kind, rootEntry: model.rootEntry, dispose };
}

function directoryNav(
  unavailable: boolean,
  sources: HTMLElement,
  detail: HTMLElement,
  onExit: () => void,
) {
  const datasets = element("button", "数据");
  datasets.type = "button";
  datasets.setAttribute("data-source-project-data", "");

  const nav = element("nav");
  nav.className = "sem-nav source-nav";
  nav.setAttribute("aria-label", "主导航");
  if (!unavailable) {
    for (const [label, region] of [
      ["来源", sources],
      ["详情", detail],
    ] as const) {
      region.tabIndex = -1;
      nav.append(button(label, () => region.focus()));
    }
  }
  nav.append(datasets, button("我的工程", onExit));
  return nav;
}
