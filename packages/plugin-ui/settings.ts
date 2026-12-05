import {
  isPluginSettingValueValid,
  type PluginSettingField,
} from "@gim/plugin-api";
import type {
  PanelInstallation,
  PanelProject,
  PluginPanelAdapter,
} from "./contracts";
import { button, element, status } from "./controls";
import type { RunPanelAction } from "./controls";

interface SettingControl {
  field: PluginSettingField;
  input: HTMLInputElement;
  saved: string;
  hasSecret: boolean;
}

export function configured(
  installation: PanelInstallation,
  scope: PluginSettingField["scope"],
): boolean {
  return installation.manifest.settings
    .filter((field) => field.scope === scope)
    .every((field) => {
      if (field.type === "secret")
        return (
          !field.required || installation.storedSecrets.includes(field.key)
        );
      return isPluginSettingValueValid(
        field,
        installation.values[field.key] ?? "",
      );
    });
}

function setting(control: PluginSettingField, installation: PanelInstallation) {
  const secret = control.type === "secret";
  const input = element("input");
  input.type = secret ? "password" : "text";
  input.autocomplete = secret ? "new-password" : "off";
  input.spellcheck = false;
  const saved = secret ? "" : (installation.values[control.key] ?? "");
  const hasSecret = secret && installation.storedSecrets.includes(control.key);
  input.value = saved;
  if (hasSecret) input.placeholder = "已设置，留空保留";
  const label = element("label", undefined, "gp-field");
  label.append(element("span", control.label), input);
  if (control.constraints?.length) {
    const symbol = control.constraints.asciiAlphanumeric
      ? "位字母或数字"
      : "个字符";
    label.append(
      element("small", `填写 ${control.constraints.length} ${symbol}`),
    );
  }
  return { label, item: { input, saved, hasSecret, field: control } };
}

function collectChanges(
  fields: readonly SettingControl[],
): Record<string, string> | undefined {
  const changes: Record<string, string> = Object.create(null) as Record<
    string,
    string
  >;
  const edited = fields.filter(
    (item) => !item.input.disabled && item.input.value !== item.saved,
  );
  const groups = new Set(edited.map((item) => item.field.scope));
  const changedIdentity = edited.some(
    (item) =>
      item.field.scope === "installation" &&
      item.field.type === "text" &&
      item.saved !== "",
  );
  for (const item of fields) {
    const { input, field } = item;
    if (!groups.has(field.scope) || input.disabled) continue;
    if (item.hasSecret && !input.value) {
      if (field.required && field.scope === "installation" && changedIdentity) {
        input.setCustomValidity(`连接设置已更改，请重新填写“${field.label}”`);
        input.reportValidity();
        input.focus();
        return;
      }
      continue;
    }
    if (!isPluginSettingValueValid(field, input.value)) {
      input.setCustomValidity(`请检查“${field.label}”`);
      input.reportValidity();
      input.focus();
      return;
    }
  }
  for (const item of edited) changes[item.field.key] = item.input.value;
  return changes;
}

function appendSettingGroups(
  form: HTMLFormElement,
  installation: PanelInstallation,
  project: PanelProject | null,
  feedback: HTMLElement,
): SettingControl[] {
  const fields: SettingControl[] = [];
  for (const scope of ["installation", "project"] as const) {
    const declared = installation.manifest.settings.filter(
      (field) => field.scope === scope,
    );
    if (!declared.length) continue;
    const group = element("fieldset");
    group.append(
      element(
        "legend",
        scope === "installation"
          ? "账号设置 · 本机共用"
          : "工程关联 · 仅当前工程",
      ),
    );
    const projectDisabled = scope === "project" && !project;
    if (scope === "project")
      group.append(
        element(
          "p",
          projectDisabled
            ? "打开已登记的工程后可保存关联。"
            : project?.project.name,
        ),
      );
    for (const field of declared) {
      const { label, item } = setting(field, installation);
      item.input.disabled = projectDisabled;
      item.input.addEventListener("input", () => {
        item.input.setCustomValidity("");
        feedback.textContent = "";
      });
      group.append(label);
      fields.push(item);
    }
    form.append(group);
  }
  return fields;
}

function connectionButton(
  installation: PanelInstallation,
  fields: SettingControl[],
  adapter: PluginPanelAdapter,
  feedback: HTMLElement,
  run: RunPanelAction,
): HTMLButtonElement {
  const test = button("测试连接", () => {
    if (
      fields.some(
        (item) =>
          item.field.scope === "installation" &&
          item.saved !== item.input.value,
      )
    ) {
      feedback.textContent = "请先保存连接设置";
      return;
    }
    run(
      test,
      async () => {
        const pending = "正在验证连接…";
        feedback.textContent = pending;
        let verified = false;
        try {
          await adapter.testConnection(installation.installationId);
          verified = true;
        } finally {
          if (feedback.textContent === pending) {
            feedback.textContent = verified
              ? `连接已验证 · ${new Date().toLocaleTimeString()}`
              : "";
          }
        }
      },
      "无法验证连接",
      false,
    );
  });
  test.disabled =
    !!installation.runtimeUnavailableReason ||
    !configured(installation, "installation");
  return test;
}

export function settingsView(
  installation: PanelInstallation,
  project: PanelProject | null,
  adapter: PluginPanelAdapter,
  run: RunPanelAction,
): HTMLElement {
  const form = element("form", undefined, "gp-settings");
  form.noValidate = true;
  const feedback = status();
  const fields = appendSettingGroups(form, installation, project, feedback);
  const actions = element("div", undefined, "gp-actions");
  const save = element("button", "保存设置", "gp-primary");
  save.type = "submit";
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const changes = collectChanges(fields);
    if (!changes) return;
    if (!Object.keys(changes).length) {
      feedback.textContent = "设置已保存，无待保存更改";
      return;
    }
    run(
      save,
      () => adapter.saveSettings(installation.installationId, project, changes),
      "无法保存设置",
    );
    for (const { field, input } of fields)
      if (field.type === "secret") input.value = "";
  });
  if (fields.length) actions.append(save);
  if (installation.manifest.capabilities.includes("test-connection")) {
    actions.append(
      connectionButton(installation, fields, adapter, feedback, run),
    );
  }
  const clear = adapter.clearBinding?.bind(adapter);
  if (
    project &&
    clear &&
    fields.some(
      (item) =>
        item.field.scope === "project" && (item.saved || item.hasSecret),
    )
  ) {
    const unlink = button("解除工程关联", () =>
      run(
        unlink,
        () => clear(installation.installationId, project),
        "无法解除关联",
      ),
    );
    actions.append(unlink);
  }
  form.append(actions, feedback);
  return form;
}
