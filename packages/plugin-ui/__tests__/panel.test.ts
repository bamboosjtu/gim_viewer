// @vitest-environment jsdom
import {
  DatasetHost,
  DatasetQueryError,
  parsePluginManifest,
  type PluginDatasetRuntime,
} from "@gim/plugin-api";
import { resultsView } from "../results";
import {
  mountPluginPanel,
  type PanelInstallation,
  type PluginPanelAdapter,
  type PluginPanelState,
} from "../index";

const manifest = parsePluginManifest({
  id: "demo",
  name: "本地示例",
  version: "1",
  hostApi: 1,
  publisher: "Local",
  entry: "main.js",
  assets: [],
  domains: [],
  capabilities: ["test-connection"],
  settings: [
    {
      key: "profile",
      label: "身份",
      scope: "installation",
      type: "text",
      required: true,
    },
    {
      key: "credential",
      label: "口令",
      scope: "installation",
      type: "secret",
      required: true,
    },
    {
      key: "scope",
      label: "区域标识",
      scope: "project",
      type: "text",
      required: true,
      constraints: { length: 4, asciiAlphanumeric: true },
    },
  ],
  datasets: [
    {
      id: "items",
      label: "项目记录",
      inputs: [{ key: "day", label: "日期", type: "date" }],
      columns: [{ key: "name", label: "地点", type: "text" }],
      details: [{ key: "number", label: "数量", type: "number" }],
    },
  ],
});
const ready: PanelInstallation = {
  installationId: "instance",
  manifest,
  enabled: true,
  configRevision: 1,
  values: { profile: "person", scope: "A012" },
  storedSecrets: ["credential"],
};
const project = {
  project: {
    projectId: "demo-project",
    name: "本地工程",
    sourceSha256: "a".repeat(64),
    projectType: "substation" as const,
    externalProperties: {},
  },
  sessionGeneration: 1,
};
const result = [{ key: "id", values: { name: "<em>地点</em>", number: 0 } }];
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  document.body.textContent = "";
});
function tick() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}
function setup(
  query: PluginDatasetRuntime["query"] = async () => result,
  state: PluginPanelState = { project, installations: [ready] },
  mode: "manage" | "data" = "manage",
) {
  const datasets = new DatasetHost();
  datasets.register(manifest, () => ({ query, dispose() {} }), "instance");
  datasets.enable(manifest.id);
  const adapter = {
    datasets,
    read: vi.fn(async () => state),
    install: vi.fn(async () => {}),
    setEnabled: vi.fn(async () => {}),
    uninstall: vi.fn(async () => {}),
    saveSettings: vi.fn(async () => {}),
    testConnection: vi.fn(async () => {}),
    dispose: vi.fn(),
  } satisfies PluginPanelAdapter;
  const root = document.createElement("div");
  document.body.append(root);
  const openSettings = vi.fn();
  const panel = mountPluginPanel(root, adapter, mode, { openSettings });
  cleanups.push(() => panel.dispose());
  const button = (label: string) => {
    const item = Array.from(root.querySelectorAll("button")).find(
      (b) => b.textContent === label,
    );
    if (!item) throw new Error("Missing button: " + label);
    return item;
  };
  return { adapter, root, panel, button, openSettings };
}
function day(root: HTMLElement, value = "2028-02-29") {
  const input = root.querySelector<HTMLInputElement>("input[type=date]")!;
  input.value = value;
  input.dispatchEvent(new Event("input"));
  return input;
}

describe("native plugin management surface", () => {
  it("offers only a local installer until a plugin is installed", async () => {
    const { root, button, adapter } = setup(undefined, {
      project: null,
      installations: [],
    });
    await tick();
    expect(root.querySelector("input")).toBeNull();
    expect(root.textContent).toContain("尚未安装插件");
    button("安装本地插件").click();
    await tick();
    expect(adapter.install).toHaveBeenCalledTimes(1);
  });
  it("validates modified groups and submits only edited values in the current scope", async () => {
    const { root, button, adapter } = setup();
    await tick();
    expect(root.querySelector(".gp-query")).toBeNull();
    const secret = root.querySelector<HTMLInputElement>(
      "input[type=password]",
    )!;
    expect(secret.value).toBe("");
    expect(secret.placeholder).toContain("已设置");
    const code = root.querySelector<HTMLInputElement>(
      "fieldset:nth-child(2) input",
    )!;
    code.value = "short";
    button("保存设置").click();
    expect(adapter.saveSettings).not.toHaveBeenCalled();
    code.value = "B003";
    code.dispatchEvent(new Event("input"));
    button("保存设置").click();
    await tick();
    expect(adapter.saveSettings).toHaveBeenCalledWith("instance", project, {
      scope: "B003",
    });
    expect(adapter.testConnection).not.toHaveBeenCalled();
  });
  it("saves installation credentials without an open project and erases the submitted input", async () => {
    const { root, adapter, button } = setup(undefined, {
      project: null,
      installations: [{ ...ready, values: {}, storedSecrets: [] }],
    });
    await tick();
    const account = root.querySelector<HTMLInputElement>("input[type=text]")!;
    const secret = root.querySelector<HTMLInputElement>(
      "input[type=password]",
    )!;
    account.value = "worker";
    secret.value = "test-secret";
    button("保存设置").click();
    expect(adapter.saveSettings).toHaveBeenCalledWith("instance", null, {
      profile: "worker",
      credential: "test-secret",
    });
    expect(secret.value).toBe("");
  });
  it("tests a saved connection only after the user requests it and asks before uninstall", async () => {
    const { root, adapter, button } = setup();
    await tick();
    button("测试连接").click();
    await tick();
    expect(adapter.testConnection).toHaveBeenCalledWith("instance");
    expect(root.textContent).toContain("连接已验证");
    button("卸载插件").click();
    expect(adapter.uninstall).not.toHaveBeenCalled();
    button("确认卸载").click();
    await tick();
    expect(adapter.uninstall).toHaveBeenCalledWith("instance");
  });
  it("replaces a prior connection success when verification fails", async () => {
    const { root, adapter, button } = setup();
    await tick();
    button("测试连接").click();
    await tick();
    expect(root.textContent).toContain("连接已验证");
    adapter.testConnection.mockRejectedValueOnce(
      new DatasetQueryError("authentication"),
    );
    button("测试连接").click();
    await tick();
    expect(root.textContent).toContain("认证失败，请检查账号设置");
    expect(root.textContent).not.toContain("连接已验证");
  });
  it("does not verify edited settings with the previous connection result", async () => {
    const { root, adapter, button } = setup();
    await tick();
    let finish!: () => void;
    adapter.testConnection.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    button("测试连接").click();
    expect(root.textContent).toContain("正在验证连接");
    const account = root.querySelector<HTMLInputElement>("input[type=text]")!;
    account.value = "edited";
    account.dispatchEvent(new Event("input"));
    finish();
    await tick();
    expect(root.textContent).not.toContain("连接已验证");
  });
});

describe("user-driven dataset panel", () => {
  it("opens project datasets directly and offers settings when the project binding is missing", async () => {
    const { root, button, panel, adapter, openSettings } = setup(
      undefined,
      {
        project,
        installations: [{ ...ready, values: { profile: "saved" } }],
      },
      "data",
    );
    await tick();
    expect(root.textContent).toContain("数据");
    expect(root.textContent).not.toContain("安装本地插件");
    expect(root.querySelector("input[type=password]")).toBeNull();
    expect(button("查询").disabled).toBe(true);
    button("插件设置").click();
    expect(openSettings).toHaveBeenCalledOnce();
    expect(root.querySelector("input[type=password]")).toBeNull();
    panel.dispose();
    panel.dispose();
    expect(adapter.dispose).toHaveBeenCalledTimes(1);
  });
  it("retains form nodes, selects exact records as text and renders zero in details", async () => {
    const query = vi.fn(async () => result);
    const { root, button, panel } = setup(query, undefined, "data");
    await tick();
    expect(query).not.toHaveBeenCalled();
    const input = day(root);
    button("查询").click();
    await tick();
    expect(root.querySelector("input[type=date]")).toBe(input);
    expect(root.querySelector("em")).toBeNull();
    button("<em>地点</em>").click();
    expect(root.querySelector("dd")?.textContent).toBe("0");
    expect(panel.closeDetail()).toBe(true);
    expect(root.querySelector("dd")).toBeNull();
    expect(input.value).toBe("2028-02-29");
    expect(query).toHaveBeenCalledTimes(1);
  });
  it("distinguishes an empty success, a network failure and cancellation", async () => {
    let attempt = 0;
    const query: PluginDatasetRuntime["query"] = async () => {
      attempt++;
      if (attempt === 1) return [];
      if (attempt === 2) throw new DatasetQueryError("network");
      return new Promise(() => {});
    };
    const { root, button } = setup(query, undefined, "data");
    await tick();
    day(root);
    button("查询").click();
    await tick();
    expect(root.textContent).toContain("暂无记录");
    button("查询").click();
    await tick();
    expect(root.textContent).toContain("网络连接中断");
    button("查询").click();
    button("取消查询").click();
    await tick();
    expect(root.textContent).toContain("已取消");
    expect(button("查询").disabled).toBe(false);
  });
  it("drops in-flight queries when the date or active project changes", async () => {
    let complete!: (value: typeof result) => void;
    const { root, button, panel, adapter } = setup(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
      undefined,
      "data",
    );
    await tick();
    day(root);
    button("查询").click();
    day(root, "2028-03-01");
    complete(result);
    await tick();
    expect(root.querySelector("tbody")).toBeNull();
    button("查询").click();
    adapter.read.mockResolvedValue({ project: null, installations: [ready] });
    await panel.refresh();
    complete(result);
    await tick();
    expect(root.querySelector("tbody")).toBeNull();
    expect(button("查询").disabled).toBe(true);
  });
});

it("keeps distinct ticket subtitles and section codes even when similar records have different counts", () => {
  const field = (
    key: string,
    label: string,
    type: "text" | "number" = "text",
  ) => ({ key, label, type });
  const schema = {
    id: "example",
    label: "示例",
    inputs: [],
    columns: [
      field("address", "集合点"),
      field("section", "标段"),
      field("headcount", "人数", "number"),
    ],
    details: [
      field("sectionCode", "编码"),
      field("ticketName", "关联作业票"),
      field("ticketNo", "票号"),
    ],
  };
  const rows = [0, 2].map((headcount, i) => ({
    key: String(i),
    values: {
      address: "示例地点",
      section: "一标",
      sectionCode: "DEMO",
      headcount,
      ticketName: "任务" + i,
      ticketNo: "T" + i,
    },
  }));
  const host = document.createElement("aside");
  const snapshot = {
    requestId: 1,
    installationId: "test",
    pluginId: "test",
    datasetId: schema.id,
    inputs: {},
    context: { ...project, configRevision: 1 },
    rows,
  };
  const list = resultsView(schema, snapshot, host, () => {});
  expect(
    [...list.view.querySelectorAll(".gp-record-context")].map(
      (e) => e.textContent,
    ),
  ).toEqual(["任务0", "DEMO", "任务1", "DEMO"]);
  expect(list.view.textContent).toContain("0 人");
  list.view.querySelectorAll("button")[1].click();
  expect(host.textContent).toContain("T1");
  expect(list.close()).toBe(true);
  expect(host.childElementCount).toBe(0);
});
