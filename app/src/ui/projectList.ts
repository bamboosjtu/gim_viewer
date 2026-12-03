import type { ProjectMeta } from "@gim/contracts-native";
import { projectKinds } from "../projects/projectHost";
import { esc, icon } from "./icons";

function projectSummary(meta: ProjectMeta) {
  const kind =
    meta.projectType ??
    (meta.sourceMagic && meta.sourceMagic !== "GIMPKGT"
      ? "unknown"
      : "transmission_line");
  return kind === "transmission_line"
    ? `${meta.counts.tower ?? "—"} 基杆塔 · ${meta.counts.span ?? "—"} 档`
    : (projectKinds[kind] ?? "来源待识别");
}

function projectRow(meta: ProjectMeta, i: number) {
  const name = esc(meta.name);
  const imported = meta.importedAt
    ? `导入 ${new Date(meta.importedAt * 1000).toLocaleDateString("zh-CN")}`
    : "本地预览缓存";
  const rebuild =
    (meta.sourceMagic && meta.sourceMagic !== "GIMPKGT") ||
    meta.projectType === "source_only"
      ? `<button class="icon-button" data-open="${i}" data-rebuild aria-label="从原包重建 ${name} 的来源缓存" title="从原包重建来源缓存">重建</button>`
      : "";
  return `<div class="project-entry">
    <button data-open="${i}" class="project-open">
      <span class="project-symbol">${icon("tower", 24)}</span>
      <span><strong>${name}</strong><small>${esc(projectSummary(meta))} · ${(meta.size / 1048576).toFixed(1)} MiB</small><small>${imported}${meta.parserVersion ? "" : " · 待完成解析"}</small></span>
    </button>
    ${rebuild}
    <button class="icon-button" data-delete="${i}" aria-label="删除 ${name}">${icon("trash", 18)}</button>
  </div>`;
}

export function projectList(projects: readonly ProjectMeta[]) {
  const rows = projects.map(projectRow).join("");
  return `<div class="project-list">${rows || '<div class="empty-state">尚未导入工程。<br>使用系统文件选择器打开本地 .gim。</div>'}</div>`;
}
