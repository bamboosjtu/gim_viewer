import type { PluginDatasetSchema } from "@gim/plugin-api";
import type {
  PanelInstallation,
  PanelProject,
  PluginPanelAdapter,
} from "./contracts";
import { button, element, failureText, setContents, status } from "./controls";
import { configured } from "./settings";
import { resultsView } from "./results";

export function queryView(
  installation: PanelInstallation,
  project: PanelProject | null,
  adapter: PluginPanelAdapter,
  context: HTMLElement,
  detailHost: HTMLElement,
  detailChanged: (open: boolean) => void,
) {
  return new QueryPane(
    installation,
    project,
    adapter,
    context,
    detailHost,
    detailChanged,
  );
}

class QueryPane {
  readonly view = element("section", undefined, "gp-query");
  private readonly filter = element("div", undefined, "gp-filter");
  private readonly feedback = status();
  private readonly result = element("div", undefined, "gp-query-result");
  private readonly submit = element("button", "查询", "gp-primary");
  private readonly cancel = button("取消查询", () => {
    this.reset();
    this.feedback.textContent = "查询已取消";
  });
  private readonly unavailable: string;
  private sequence = 0;
  private results?: ReturnType<typeof resultsView>;

  constructor(
    private readonly installation: PanelInstallation,
    project: PanelProject | null,
    private readonly adapter: PluginPanelAdapter,
    context: HTMLElement,
    private readonly detailHost: HTMLElement,
    private readonly detailChanged: (open: boolean) => void,
  ) {
    this.unavailable =
      installation.runtimeUnavailableReason ??
      (!project
        ? "打开已登记的工程后可查询"
        : !configured(installation, "installation") ||
            !configured(installation, "project")
          ? "请先完成所需的插件设置"
          : "");
    const { datasets } = installation.manifest;
    if (!datasets.length) return;
    this.submit.type = "submit";
    this.view.append(
      this.datasetSelector(datasets),
      context,
      this.filter,
      this.feedback,
      this.result,
    );
    this.select(datasets[0]);
  }

  private datasetSelector(datasets: readonly PluginDatasetSchema[]) {
    if (datasets.length === 1)
      return element("h2", datasets[0].label, "gp-dataset-title");
    const label = element("label", "数据集 ", "gp-field");
    const chooser = element("select");
    for (const dataset of datasets) {
      const option = element("option", dataset.label);
      option.value = dataset.id;
      chooser.append(option);
    }
    chooser.addEventListener("change", () =>
      this.select(datasets[chooser.selectedIndex]),
    );
    label.append(chooser);
    return label;
  }

  reset(): void {
    ++this.sequence;
    this.adapter.datasets.cancel();
    this.feedback.textContent = this.unavailable;
    this.clearResult();
    this.cancel.hidden = true;
    this.submit.disabled = !!this.unavailable;
  }

  closeDetail(): boolean {
    return this.results?.close() ?? false;
  }

  private clearResult(): void {
    this.results?.close();
    this.results = undefined;
    setContents(this.result);
  }

  private select(schema: PluginDatasetSchema) {
    this.reset();
    const form = element("form", undefined, "gp-actions");
    const inputs = new Map<string, HTMLInputElement>();
    for (const field of schema.inputs) {
      const label = element("label", undefined, "gp-field");
      const input = element("input");
      input.type = "date";
      input.required = true;
      const now = new Date();
      input.value = [
        now.getFullYear(),
        String(now.getMonth() + 1).padStart(2, "0"),
        String(now.getDate()).padStart(2, "0"),
      ].join("-");
      input.disabled = !!this.unavailable;
      input.addEventListener("input", () => this.reset());
      label.append(element("span", field.label), input);
      form.append(label);
      inputs.set(field.key, input);
    }
    form.append(this.submit, this.cancel);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (this.unavailable || this.submit.disabled || !form.reportValidity())
        return;
      const payload: Record<string, string> = Object.create(null) as Record<
        string,
        string
      >;
      for (const [key, input] of inputs) payload[key] = input.value;
      this.fetch(schema, payload).catch(() => {
        this.feedback.textContent = "查询未完成，请重试";
      });
    });
    setContents(this.filter, form);
  }

  private async fetch(
    schema: PluginDatasetSchema,
    payload: Record<string, string>,
  ) {
    const request = ++this.sequence;
    this.clearResult();
    this.submit.disabled = true;
    this.cancel.hidden = false;
    this.feedback.textContent = "正在查询…";
    try {
      const data = await this.adapter.datasets.query(
        this.installation.manifest.id,
        schema.id,
        payload,
        (count) => {
          if (this.sequence === request)
            this.feedback.textContent = `已读取 ${count} 页`;
        },
      );
      if (this.sequence !== request) return;
      if (!data) {
        this.feedback.textContent = "查询已取消";
        return;
      }
      this.feedback.textContent = data.rows.length
        ? ""
        : "当前工程在所选日期暂无记录";
      if (data.rows.length) {
        this.results = resultsView(
          schema,
          data,
          this.detailHost,
          this.detailChanged,
        );
        this.result.append(this.results.view);
      }
    } catch (err) {
      if (this.sequence === request)
        this.feedback.textContent = failureText(err, "查询未完成，请重试");
    } finally {
      if (this.sequence === request) {
        this.submit.disabled = false;
        this.cancel.hidden = true;
      }
    }
  }
}
