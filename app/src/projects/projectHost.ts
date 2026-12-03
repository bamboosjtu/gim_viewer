import type { ProjectMeta } from "@gim/contracts-native";
import { hasErrorCode } from "@gim/contracts-native/errors.js";
import {
  beginSourceSession,
  closeSourceSession,
  prepareSourceCatalog,
  publishProjectRoute,
  type MobileSourceSession,
} from "../native/projectSource";
import { SceneRecovery } from "./sceneRecovery";

export const projectKinds: Record<string, string> = {
  transmission_line: "线路工程",
  substation: "变电工程",
  equipment: "独立设备",
  hybrid: "混合工程",
  unknown: "来源待识别",
  source_only: "原始来源",
};

async function prepareCatalog(
  session: MobileSourceSession,
  current: () => boolean,
  rebuild: boolean,
) {
  if (rebuild) {
    // Explicit repair also invalidates derivatives of silently damaged bytes.
    const { clearSemanticCache } = await import("./semantic/cache");
    if (!current()) return;
    await clearSemanticCache(session.sourceSha256);
    if (!current()) return;
  }
  await prepareSourceCatalog(session, rebuild);
}

async function inspectRoute(
  meta: ProjectMeta,
  session: MobileSourceSession,
  signal: AbortSignal,
  current: () => boolean,
  directoryReason?: string,
) {
  const { inspectSourceProject } = await import("./sourceWorkspace");
  const inspection = await inspectSourceProject(meta, session, signal);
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
  rebuild: boolean,
  reason?: string,
): Promise<import("./sourceWorkspace").SourceInspection | undefined> {
  try {
    await prepareCatalog(session, current, rebuild);
    if (!current()) return;
    return await inspectRoute(meta, session, signal, current, reason);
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

/** Owns the source session and any non-line workspace mounted for it. */
export class ProjectHost {
  private controller?: AbortController;
  private lease?: MobileSourceSession;
  private container?: HTMLElement;
  private disposeView?: () => void | Promise<void>;
  private opening: Promise<unknown> = Promise.resolve();
  private obscured = false;

  get session() {
    return this.lease;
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
    this.controller?.abort();
    this.controller = undefined;
    const release = this.disposeView?.();
    this.disposeView = undefined;
    this.container?.remove();
    this.container = undefined;
    document.getElementById("app")?.classList.remove("source-open");
    await Promise.all([
      release,
      previous ? closeSourceSession(previous) : undefined,
    ]);
  }

  async open(
    meta: ProjectMeta,
    isCurrent: () => boolean,
    projects: () => void,
    rebuild = false,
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
    const directoryReason =
      fallback ??
      (meta.projectType === "source_only" && !rebuild
        ? "上次未能展开完整模型，可先查看来源，或在我的工程中重建。"
        : undefined);
    if (!directoryReason && (meta.sourceMagic ?? "GIMPKGT") === "GIMPKGT")
      return false;
    const { mountSourceWorkspace, mountSourceDirectory } =
      await import("./sourceWorkspace");
    const inspection = await prepareInspection(
      meta,
      session,
      control.signal,
      current,
      rebuild,
      directoryReason,
    );
    if (!inspection || !current()) return true;
    if (!inspection.directoryOnly && inspection.kind === "transmission_line")
      return false;
    if (rebuild && !inspection.directoryOnly)
      new SceneRecovery(session.sourceSha256).reset();
    const container = this.mountContainer();
    try {
      const view = inspection.directoryOnly
        ? mountSourceDirectory(
            container,
            meta,
            session,
            inspection,
            control.signal,
            projects,
          )
        : await mountSourceWorkspace(
            container,
            meta,
            session,
            control.signal,
            projects,
            inspection,
          );
      if (!current()) {
        view.dispose();
        return true;
      }
      this.disposeView = view.dispose;
      localStorage.setItem("gim-mobile-last-project", meta.id);
      return true;
    } catch (error) {
      if (current()) await this.close();
      throw error;
    }
  }
}
