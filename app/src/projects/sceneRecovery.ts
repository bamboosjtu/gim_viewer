/** A dead render process cannot run cleanup. Only this project's unfinished 3D load
 * needs an explicit retry; its engineering data and other projects remain available. */
export class SceneRecovery {
  private readonly key: string;
  constructor(sha: string) {
    this.key = "gim-mobile-render-state:" + sha;
  }
  notice() {
    try {
      const state = localStorage.getItem(this.key);
      if (state === "lost")
        return "上次三维因图形上下文中断或系统内存不足而停止，当前可浏览工程资料。";
      if (state === "loading") return "上次三维加载中断，当前可浏览工程资料。";
    } catch {
      /* Rendering is still available without persistent preferences. */
    }
  }
  mark(state: "loading" | "lost") {
    try {
      localStorage.setItem(this.key, state);
    } catch {
      /* Storage may be unavailable. */
    }
  }
  finish() {
    try {
      if (localStorage.getItem(this.key) === "loading")
        localStorage.removeItem(this.key);
    } catch {
      /* No stored marker to clear. */
    }
  }
  reset() {
    try {
      localStorage.removeItem(this.key);
    } catch {
      /* Explicit rebuild can proceed without local preferences. */
    }
  }
}
