import type {
  PanelInstallation,
  PluginPanel,
  PluginPanelAdapter,
  PluginPanelState,
} from "./contracts";
import {
  button,
  element,
  failureText,
  setContents,
  status,
  type RunPanelAction,
} from "./controls";
import { settingsView } from "./settings";
import { queryView } from "./query";
import "./style.css";

export type * from "./contracts";

/** Mount into an empty host-owned region. Refresh immediately on project/account changes. */
export function mountPluginPanel(
  container: HTMLElement,
  adapter: PluginPanelAdapter,
  mode: "manage" | "data" = "manage",
): PluginPanel {
  const panel = new Panel(container, adapter, mode);
  panel.requestRefresh();
  return panel;
}

class Panel implements PluginPanel {
  private readonly root = element("section", undefined, "gp-panel");
  private readonly content = element("div");
  private readonly feedback = status();
  private readonly install: HTMLButtonElement;
  private selected?: string;
  private version = 0;
  private disposed = false;
  private busy = false;
  private dataset?: ReturnType<typeof queryView>;

  requestRefresh(): void {
    this.refresh().catch(() => {
      this.feedback.textContent = "无法读取已安装的插件";
    });
  }

  constructor(
    container: HTMLElement,
    private readonly adapter: PluginPanelAdapter,
    private readonly mode: "manage" | "data",
  ) {
    const header = element("header", undefined, "gp-header");
    header.append(element("h2", mode === "manage" ? "插件管理" : "工程数据"));
    this.install = button(
      "安装本地插件",
      () => this.run(this.install, () => adapter.install(), "未能安装插件"),
      true,
    );
    if (mode === "manage") header.append(this.install);
    this.root.append(header, this.feedback, this.content);
    container.append(this.root);
  }

  private readonly run: RunPanelAction = async (
    control,
    action,
    fallback,
    reRead = true,
  ) => {
    if (this.busy || this.disposed) return;
    const version = this.version;
    this.busy = true;
    control.disabled = true;
    this.feedback.textContent = "";
    this.dataset?.reset();
    try {
      await action();
      if (reRead && !this.disposed) await this.refresh();
    } catch (err) {
      if (version === this.version)
        this.feedback.textContent = failureText(err, fallback);
    } finally {
      if (version === this.version) control.disabled = false;
      this.busy = false;
    }
  };

  async refresh(): Promise<void> {
    if (this.disposed) return;
    const version = ++this.version;
    this.dataset?.reset();
    this.dataset = undefined;
    this.adapter.datasets.setContext(null);
    setContents(this.content);
    this.install.disabled = true;
    this.feedback.textContent = "正在读取插件…";
    try {
      const state = await this.adapter.read();
      if (version !== this.version) return;
      this.feedback.textContent = "";
      this.display(state);
    } catch {
      if (version === this.version)
        this.feedback.textContent = "无法读取已安装的插件";
    } finally {
      if (version === this.version) this.install.disabled = false;
    }
  }

  private display(state: PluginPanelState): void {
    const installations =
      this.mode === "manage"
        ? state.installations
        : state.installations.filter(
            (item) => item.enabled && item.manifest.datasets.length > 0,
          );
    if (!installations.length) {
      this.selected = undefined;
      this.content.append(
        element(
          "p",
          this.mode === "manage"
            ? "尚未安装插件，请选择本地插件包。"
            : "当前工程暂无可用的插件数据集",
        ),
      );
      return;
    }
    const selected =
      installations.find((item) => item.installationId === this.selected) ??
      installations[0];
    if (installations.length > 1) {
      const label = element("label", "已安装插件 ", "gp-field");
      const chooser = element("select");
      for (const item of installations) {
        const option = element("option", item.manifest.name);
        option.value = item.installationId;
        chooser.append(option);
      }
      chooser.value = selected.installationId;
      chooser.addEventListener("change", () => {
        this.selected = chooser.value;
        this.requestRefresh();
      });
      label.append(chooser);
      this.content.append(label);
    }
    this.selected = selected.installationId;
    this.showInstallation(state, selected);
  }

  private showInstallation(
    state: PluginPanelState,
    item: PanelInstallation,
  ): void {
    const { project } = state;
    const id = item.installationId;
    const header = element("div", undefined, "gp-header");
    header.append(
      element("h3", item.manifest.name),
      element(
        "span",
        `${item.manifest.version} · ${item.enabled ? "已启用" : "已停用"}`,
      ),
    );
    const actions = element("div", undefined, "gp-actions");
    const toggle = button(item.enabled ? "停用插件" : "启用插件", () =>
      this.run(
        toggle,
        () => this.adapter.setEnabled(id, !item.enabled),
        "无法更改插件状态",
      ),
    );
    const uninstall = button("卸载插件", () => {
      const confirm = button("确认卸载", () =>
        this.run(confirm, () => this.adapter.uninstall(id), "无法卸载插件"),
      );
      const keep = button("取消", () => {
        setContents(actions, toggle, uninstall);
        uninstall.focus();
      });
      setContents(
        actions,
        element("span", "卸载后将清除该插件的设置和工程关联。"),
        confirm,
        keep,
      );
      keep.focus();
    });
    actions.append(toggle, uninstall);
    const rollback = this.adapter.rollback?.bind(this.adapter);
    if (rollback && item.canRollback) {
      const revert = button("恢复上一版本", () =>
        this.run(revert, () => rollback(id), "无法恢复上一版本"),
      );
      actions.append(revert);
    }
    this.content.append(header);
    if (this.mode === "manage") this.content.append(actions);
    if (!item.enabled) return;
    this.adapter.datasets.setContext(
      project?.sourceSha256
        ? {
            sourceSha256: project.sourceSha256,
            sessionGeneration: project.sessionGeneration,
            configRevision: item.configRevision,
          }
        : null,
    );
    if (this.mode === "manage")
      this.content.append(settingsView(item, project, this.adapter, this.run));
    else {
      const edit = button("插件设置", () => {
        edit.hidden = true;
        edit.after(settingsView(item, project, this.adapter, this.run));
      });
      this.content.append(edit);
    }
    this.dataset = queryView(item, project, this.adapter);
    this.content.append(this.dataset.view);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.version++;
    this.dataset?.reset();
    this.adapter.datasets.setContext(null);
    this.adapter.dispose?.();
    this.root.remove();
  }
}
