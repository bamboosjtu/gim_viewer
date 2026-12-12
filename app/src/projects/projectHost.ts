import type { ProjectMeta } from "@gim/contracts-native";
import { hasErrorCode } from "@gim/contracts-native/errors.js";
import type { PluginProjectSession, PluginProjectType } from "@gim/plugin-api";
import {
  beginSourceSession,
  closeSourceSession,
  prepareSourceCatalog,
  publishProjectRoute,
  type MobileSourceSession,
} from "../native/projectSource";
import type { SourceInspection } from "./sourceWorkspace";

export const projectKinds: Record<string, string> = {
  transmission_line: "线路工程",
  substation: "变电工程",
  equipment: "独立设备",
  hybrid: "混合工程",
  unknown: "来源待识别",
  source_only: "原始来源",
};

async function inspectRoute(
  meta: ProjectMeta,
  session: MobileSourceSession,
  signal: AbortSignal,
  current: () => boolean,
  recent: Map<string, SourceInspection>,
  directoryReason?: string,
) {
  const sha = session.sourceSha256;
  const { inspectSourceProject } = await import("./sourceWorkspace");
  const inspection =
    recent.get(sha) ?? (await inspectSourceProject(meta, session, signal));
  if (!current()) return inspection;
  if (
    inspection.kind === "substation" &&
    !inspection.diagnostic &&
    !inspection.directoryOnly &&
    (inspection.directoryBytes ?? Infinity) <= 8 * 1024 * 1024
  ) {
    recent.delete(sha);
    recent.set(sha, inspection);
    if (recent.size > 2) recent.delete(recent.keys().next().value!);
  }
  if (inspection.directoryOnly) return inspection;
  if (directoryReason)
    return { ...inspection, diagnostic: directoryReason, directoryOnly: true };
  if (
    current() &&
    (meta.projectType !== inspection.kind ||
      meta.rootEntry !== inspection.rootEntry)
  ) {
    await publishProjectRoute(session, inspection.kind, inspection.rootEntry);
  }
  return inspection;
}

async function prepareInspection(
  meta: ProjectMeta,
  session: MobileSourceSession,
  signal: AbortSignal,
  current: () => boolean,
  recent: Map<string, SourceInspection>,
  reason?: string,
): Promise<SourceInspection | undefined> {
  try {
    await prepareSourceCatalog(session);
    if (!current()) return;
    return await inspectRoute(meta, session, signal, current, recent, reason);
  } catch (error) {
    if (
      !hasErrorCode(error, "RESOURCE_LIMIT") &&
      (error as { context?: { operation?: string } })?.context?.operation !==
        "source-cache-space"
    )
      throw error;
    return {
      kind: "unknown",
      entries: [],
      directoryOnly: true,
      catalogUnavailable: true,
      diagnostic: "原始文件已登记，当前无法展开来源目录。" + String(error),
    };
  }
}

export interface HostedPluginProject extends PluginProjectSession {
  readonly signal: AbortSignal;
}

function storedProjectType(meta: ProjectMeta): PluginProjectType {
  if (meta.sourceMagic === "GIMPKGT") return "transmission_line";
  switch (meta.projectType) {
    case "transmission_line":
    case "substation":
    case "equipment":
    case "hybrid":
      return meta.projectType;
    default:
      return "unknown";
  }
}

/** Owns the source lease, its plugin context, and any non-line workspace. */
export class ProjectHost {
  private readonly recent = new Map<string, SourceInspection>();
  clearRecent() {
    this.recent.clear();
  }
  forget(id: string) {
    this.recent.delete(id);
  }
  private controller?: AbortController;
  private lease?: MobileSourceSession;
  private pluginScope: HostedPluginProject | null = null;
  private container?: HTMLElement;
  private disposeView?: () => void | Promise<void>;
  private opening: Promise<unknown> = Promise.resolve();
  private closing?: Promise<void>;
  private obscured = false;

  get session() {
    return this.lease;
  }
  get pluginProject(): HostedPluginProject | null {
    return this.pluginScope;
  }
  activateLine(meta: ProjectMeta, id: string, sha: string) {
    const signal = this.controller?.signal;
    const session = this.lease;
    if (
      !signal ||
      signal.aborted ||
      !session ||
      session.id !== id ||
      session.sourceSha256 !== sha ||
      meta.id !== id ||
      meta.sha256 !== sha
    )
      throw Error("线路工程与当前来源不匹配");
    this.publishPluginProject(meta, session, "transmission_line", signal);
  }
  private publishPluginProject(
    meta: ProjectMeta,
    session: MobileSourceSession,
    type: PluginProjectType,
    signal: AbortSignal,
  ) {
    this.pluginScope = Object.freeze({
      project: Object.freeze({
        projectId: session.id,
        sourceSha256: session.sourceSha256,
        projectType: type,
        name: meta.name,
        externalProperties: Object.freeze({}),
      }),
      sessionGeneration: session.generation,
      signal,
    });
  }
  get visible() {
    return !!this.container?.isConnected;
  }
  setObscured(obscured: boolean) {
    this.obscured = obscured;
    if (!this.container) return;
    this.container.toggleAttribute("data-obscured", obscured);
    this.container.dispatchEvent(new Event("gim-workspace-visibility"));
  }
  private mountContainer() {
    const parent = document.getElementById("app")!;
    const container = document.createElement("section");
    container.className = "mobile-source-view";
    container.toggleAttribute("data-obscured", this.obscured);
    parent.insertBefore(container, document.getElementById("modal-root"));
    this.container = container;
    parent.classList.add("source-open");
    return container;
  }
  handleBack() {
    return (
      this.container
        ?.querySelector(".semantic-workspace")
        ?.dispatchEvent(
          new Event("gim-workspace-back", { cancelable: true }),
        ) === false
    );
  }

  async close() {
    const previous = this.lease;
    this.lease = undefined;
    this.pluginScope = null;
    this.controller?.abort();
    this.controller = undefined;
    const release = this.disposeView?.();
    this.disposeView = undefined;
    this.container?.remove();
    this.container = undefined;
    document.getElementById("app")?.classList.remove("source-open");
    if (!release && !previous) return this.closing;
    const closing = Promise.all([
      this.closing,
      release,
      previous ? closeSourceSession(previous) : undefined,
    ]).then(() => {});
    this.closing = closing;
    try {
      await closing;
    } finally {
      if (this.closing === closing) this.closing = undefined;
    }
  }

  async open(
    meta: ProjectMeta,
    isCurrent: () => boolean,
    projects: () => void,
    fallback?: string,
  ) {
    await this.close();
    if (!isCurrent()) return true;
    const control = new AbortController();
    this.controller = control;
    const current = () => !control.signal.aborted && isCurrent();
    // Native opens are ordered even if the preceding IPC is still returning.
    const open = this.opening.then(async () =>
      current() ? beginSourceSession(meta.id) : undefined,
    );
    this.opening = open.catch(() => {});
    const session = await open;
    if (!session) return true;
    if (!current()) {
      await closeSourceSession(session);
      return true;
    }
    this.lease = session;
    // A line that exceeded the text budget already has a directory-only route.
    // Other sources retry materialization and classification on every open.
    const line = (meta.sourceMagic ?? "GIMPKGT") === "GIMPKGT";
    const directoryReason =
      fallback ??
      (line && meta.projectType === "source_only"
        ? "线路模型超过资源上限，可先查看原始来源。"
        : undefined);
    if (line && !directoryReason) return false;
    const inspection = await prepareInspection(
      meta,
      session,
      control.signal,
      current,
      this.recent,
      directoryReason,
    );
    if (!inspection || !current()) return true;
    if (!inspection.directoryOnly && inspection.kind === "transmission_line")
      return false;
    await this.mountInspection(
      meta,
      session,
      inspection,
      control.signal,
      current,
      projects,
    );
    return true;
  }

  private async mountInspection(
    meta: ProjectMeta,
    session: MobileSourceSession,
    inspection: SourceInspection,
    signal: AbortSignal,
    current: () => boolean,
    projects: () => void,
  ) {
    try {
      const { mountSourceWorkspace, mountSourceDirectory } =
        await import("./sourceWorkspace");
      if (!current()) return;
      const container = this.mountContainer();
      const view = inspection.directoryOnly
        ? mountSourceDirectory(
            container,
            meta,
            session,
            inspection,
            signal,
            projects,
          )
        : await mountSourceWorkspace(
            container,
            meta,
            session,
            signal,
            projects,
            inspection,
          );
      if (!current()) {
        await view.dispose();
        return;
      }
      this.disposeView = view.dispose;
      this.publishPluginProject(
        meta,
        session,
        inspection.directoryOnly ? storedProjectType(meta) : inspection.kind,
        signal,
      );
      localStorage.setItem("gim-mobile-last-project", meta.id);
    } catch (error) {
      if (current()) await this.close();
      throw error;
    }
  }
}
