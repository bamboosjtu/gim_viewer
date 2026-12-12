import { icon } from "../ui/icons";
import type { Row, View } from "./semantic/modelTypes";
import type { openSemanticModel } from "./semantic/client";

type Client = Awaited<ReturnType<typeof openSemanticModel>["ready"]>;
export type Expansion = Partial<Record<View, string[]>>;
export interface TreeRow {
  row: Row;
  depth: number;
}

/** Expand visible branches iteratively; source nesting may exceed the JS call stack. */
export function visibleRows(
  roots: Row[],
  expanded: ReadonlySet<string>,
  children: ReadonlyMap<string, Row[]>,
) {
  const result: TreeRow[] = [];
  const stack = roots.map((row) => ({ row, depth: 0 })).reverse();
  while (stack.length) {
    const next = stack.pop()!;
    result.push(next);
    if (!expanded.has(next.row.key)) continue;
    const rows = children.get(next.row.key) ?? [];
    for (let i = rows.length - 1; i >= 0; i--)
      stack.push({ row: rows[i], depth: next.depth + 1 });
  }
  return result;
}

export class SemanticTree {
  private model?: Client;
  private view: View;
  private query = "";
  private selection = "";
  private revision = 0;
  private revealRequest = 0;
  private closed = false;
  private branches = new Map<string, Row[]>();
  private opened: Set<string>;
  private rows: TreeRow[] = [];
  private content = document.createElement("div");
  private resize: ResizeObserver;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(
    private list: HTMLElement,
    view: View,
    private expansions: Expansion,
    private onPick: (view: View, row: Row) => void,
    private onChange: () => void,
    private onError: (error: unknown) => void,
  ) {
    this.view = view;
    this.opened = new Set(expansions[view] ?? []);
    this.content.className = "sem-tree-content";
    list.append(this.content);
    list.onscroll = () => this.paint();
    this.resize = new ResizeObserver(() => this.paint());
    this.resize.observe(list);
  }
  connect(model: Client) {
    this.model = model;
    this.reload().catch(this.onError);
  }
  show(view: View) {
    this.expansions[this.view] = [...this.opened].slice(0, 200);
    this.view = view;
    this.query = "";
    this.selection = "";
    this.opened = new Set(this.expansions[view] ?? []);
    this.branches.clear();
    this.rows = [];
    this.list.scrollTop = 0;
    this.message("正在读取导航…");
    this.reload().catch(this.onError);
  }
  search(value: string) {
    this.query = value.trim();
    this.revision++;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.list.scrollTop = 0;
      this.reload().catch(this.onError);
    }, 120);
  }
  private current(id: number) {
    return !this.closed && this.revision === id;
  }
  private message(text: string) {
    this.rows = [];
    this.content.style.height = "";
    this.content.textContent = text;
  }
  private async reload(reveal?: number) {
    const id = ++this.revision,
      model = this.model;
    if (!model || this.closed) return;
    const current = () =>
      this.current(id) &&
      (reveal === undefined || reveal === this.revealRequest);
    try {
      if (this.query) {
        const rows = await model.search(this.view, this.query, 200);
        if (!current()) return;
        this.rows = rows.map((row) => ({ row, depth: 0 }));
      } else {
        const roots = await model.roots(this.view);
        if (!current()) return;
        for (const key of this.opened) {
          if (this.branches.has(key)) continue;
          const children = await model.children(this.view, key);
          if (!current()) return;
          this.branches.set(key, children);
        }
        this.rows = visibleRows(roots, this.opened, this.branches);
      }
      if (!this.rows.length) {
        this.message(this.query ? "没有匹配对象" : "当前视图为空");
        return;
      }
      this.paint();
    } catch (error) {
      if (current()) this.message("导航读取失败：" + String(error));
    }
  }
  async reveal(view: View, key: string) {
    if (!this.model || this.closed) return;
    if (this.view !== view) this.show(view);
    const request = ++this.revealRequest;
    this.selection = key;
    if (this.rows.some((r) => r.row.key === key)) {
      this.scrollTo(key);
      return;
    }
    const id = this.revision;
    const current = () => this.current(id) && request === this.revealRequest;
    try {
      const path = await this.model.ancestors(view, key);
      if (!current()) return;
      this.query = "";
      for (const parent of path) this.opened.add(parent);
      const loading = this.reload(request);
      const revision = this.revision;
      await loading;
      if (this.current(revision) && request === this.revealRequest)
        this.scrollTo(key);
    } catch (error) {
      if (current()) this.message("定位树行失败：" + String(error));
    }
  }
  private scrollTo(key: string) {
    const y = this.rows.findIndex((r) => r.row.key === key) * 48;
    if (
      y >= 0 &&
      (y < this.list.scrollTop ||
        y + 48 > this.list.scrollTop + this.list.clientHeight)
    )
      this.list.scrollTop = y;
    this.paint();
  }
  private toggle(key: string) {
    if (this.opened.has(key)) this.opened.delete(key);
    else this.opened.add(key);
    this.expansions[this.view] = [...this.opened].slice(0, 200);
    this.onChange();
    this.reload().catch(this.onError);
  }
  private paint() {
    if (this.closed || !this.rows.length) return;
    const start = Math.max(0, Math.floor(this.list.scrollTop / 48) - 2);
    const end = Math.min(
      this.rows.length,
      start + Math.ceil(this.list.clientHeight / 48) + 5,
    );
    this.content.style.height = this.rows.length * 48 + "px";
    this.content.textContent = "";
    for (let index = start; index < end; index++) {
      const { row, depth } = this.rows[index],
        line = document.createElement("div");
      line.className = "sem-tree-row";
      line.style.top = index * 48 + "px";
      line.style.paddingLeft = Math.min(depth * 12 + 4, 52) + "px";
      line.setAttribute("role", "treeitem");
      line.setAttribute("aria-selected", String(row.key === this.selection));
      line.setAttribute("aria-level", String(depth + 1));
      const expand = document.createElement("button"),
        select = document.createElement("button");
      expand.className = "sem-expand";
      expand.type = select.type = "button";
      if (row.hasChildren && !this.query) {
        line.setAttribute("aria-expanded", String(this.opened.has(row.key)));
        expand.innerHTML = icon("chevron", 13);
        expand.setAttribute(
          "aria-label",
          (this.opened.has(row.key) ? "收起 " : "展开 ") + row.title,
        );
        expand.onclick = () => this.toggle(row.key);
      } else {
        expand.hidden = true;
      }
      select.textContent = row.title;
      select.title = row.title;
      select.dataset.rowKey = row.key;
      select.onclick = () => {
        this.selection = row.key;
        this.paint();
        this.onPick(this.view, row);
      };
      line.append(expand, select);
      this.content.append(line);
    }
  }
  dispose() {
    this.closed = true;
    this.revision++;
    clearTimeout(this.timer);
    this.list.onscroll = null;
    this.resize.disconnect();
    this.branches.clear();
  }
}
