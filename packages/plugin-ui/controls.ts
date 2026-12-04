import { DatasetQueryError } from "@gim/plugin-api";

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function button(
  label: string,
  action: () => void,
  primary = false,
): HTMLButtonElement {
  const node = element("button", label, primary ? "gp-primary" : "gp-button");
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

export function status(): HTMLParagraphElement {
  const node = element("p", "", "gp-status");
  node.setAttribute("role", "status");
  node.setAttribute("aria-live", "polite");
  return node;
}

export function failureText(error: unknown, fallback: string): string {
  if (!(error instanceof DatasetQueryError)) return fallback;
  const labels = {
    authentication: "认证失败，请检查账号设置",
    busy: "已有操作正在使用连接，请稍后重试",
    permission: "当前账号无权访问所选数据",
    network: "网络连接中断，请重试",
    incomplete: "数据未完整返回，请重新查询",
    unsupported: "当前版本暂不支持此操作",
    failed: fallback,
  };
  return labels[error.code];
}

export type RunPanelAction = (
  control: HTMLButtonElement,
  action: () => Promise<void>,
  fallback: string,
  refresh?: boolean,
) => void;

/** Android's oldest supported WebView predates Element.replaceChildren. */
export function setContents(
  parent: HTMLElement,
  ...children: HTMLElement[]
): void {
  parent.textContent = "";
  parent.append(...children);
}
