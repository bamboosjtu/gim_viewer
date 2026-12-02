import type { ProjectMeta } from "@gim/contracts-native";
import {
  beginSourceSession,
  closeSourceSession,
  prepareSourceCatalog,
  publishProjectRoute,
  type MobileSourceSession,
} from "../native/projectSource";

export const projectKinds: Record<string, string> = {
  transmission_line: "线路工程",
  substation: "变电工程",
  equipment: "独立设备",
  hybrid: "混合工程",
  unknown: "来源待识别",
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

/** Owns the source session and any non-line workspace mounted for it. */
export class ProjectHost {
  private controller?: AbortController;
  private lease?: MobileSourceSession;
  private container?: HTMLElement;
  private disposeView?: () => void | Promise<void>;
  private opening: Promise<unknown> = Promise.resolve();

  get session() {
    return this.lease;
  }
  get visible() {
    return !!this.container?.isConnected;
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
    if ((meta.sourceMagic ?? "GIMPKGT") === "GIMPKGT") return false;
    await prepareCatalog(session, current, rebuild);
    if (!current()) return true;
    const { inspectSourceProject, mountSourceWorkspace } =
      await import("./sourceWorkspace");
    const inspection = await inspectSourceProject(
      meta,
      session,
      control.signal,
    );
    if (!current()) return true;
    if (
      meta.projectType !== inspection.kind ||
      meta.rootEntry !== inspection.rootEntry
    ) {
      await publishProjectRoute(session, inspection.kind, inspection.rootEntry);
    }
    if (!current()) return true;
    if (inspection.kind === "transmission_line") return false;
    const parent = document.getElementById("app")!;
    const container = document.createElement("section");
    container.className = "mobile-source-view";
    parent.insertBefore(container, document.getElementById("modal-root"));
    this.container = container;
    parent.classList.add("source-open");
    try {
      const view = await mountSourceWorkspace(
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
