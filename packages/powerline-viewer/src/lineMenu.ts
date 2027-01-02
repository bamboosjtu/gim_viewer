let nextId = 0;

export function lineAction(
  parent: HTMLElement,
  text: string,
  click: () => void,
) {
  const el = document.createElement("button");
  el.type = "button";
  el.textContent = text;
  el.onclick = click;
  parent.append(el);
  return el;
}

function popup(header: HTMLElement, label: string) {
  const panel = document.createElement("div");
  panel.id = "line-actions-" + ++nextId;
  panel.setAttribute("role", "group");
  panel.ariaLabel = label;
  panel.className = "line-popup";
  function show(open: boolean) {
    panel.hidden = !open;
    trigger.setAttribute("aria-expanded", String(open));
  }
  const trigger = lineAction(header, label, () => {
    const open = panel.hidden;
    header.dispatchEvent(new Event("closegroups"));
    show(open);
  });
  trigger.className = "line-dropdown";
  trigger.setAttribute("aria-controls", panel.id);
  header.append(panel);
  header.addEventListener("closegroups", () => show(false));
  panel.onclick = () => show(false);
  trigger.onkeydown = (e) => {
    if (e.key !== "ArrowDown") return;
    e.preventDefault();
    header.dispatchEvent(new Event("closegroups"));
    show(true);
    panel
      .querySelector<HTMLButtonElement>("button:not([disabled]):not([hidden])")
      ?.focus();
  };
  panel.onkeydown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      show(false);
      trigger.focus();
    }
  };
  show(false);
  return panel;
}

/** Actions open above the strip so neither the viewport nor the chart moves. */
export function lineMenu(parent: HTMLElement) {
  const menu = document.createElement("div");
  menu.dataset.lineMenu = "";
  parent.append(menu);
  const style = document.createElement("style");
  style.textContent = menuStyle;
  const header = document.createElement("div");
  header.className = "line-menu-header";
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  const feedback = document.createElement("span");
  feedback.className = "line-feedback";
  feedback.hidden = true;
  menu.append(style, header, status, feedback);
  const locate = popup(header, "定位");
  const display = popup(header, "显示");
  const close = () => header.dispatchEvent(new Event("closegroups"));
  const outside = (event: Event) => {
    if (event.target instanceof Node && !header.contains(event.target)) close();
  };
  header.addEventListener("click", (event) => {
    if (
      event.target instanceof HTMLButtonElement &&
      !event.target.classList.contains("line-dropdown")
    )
      close();
  });
  header.onkeydown = (e) => {
    if (e.key === "Escape") close();
  };
  const doc = parent.ownerDocument;
  doc.addEventListener("pointerdown", outside, true);
  doc.addEventListener("focusin", outside, true);
  function dispose() {
    doc.removeEventListener("pointerdown", outside, true);
    doc.removeEventListener("focusin", outside, true);
    menu.remove();
  }
  return { menu, header, status, feedback, locate, display, dispose };
}

const menuStyle = `
[data-line-menu] {
  position:absolute;bottom:8px;left:50%;transform:translateX(-50%);z-index:4;
  max-width:calc(100% - 16px);width:max-content;box-sizing:border-box;
  display:flex;align-items:center;gap:8px;padding:4px 6px;
  border:1px solid #ccd8e6;border-radius:12px;box-shadow:0 3px 15px #10284a21;
  background:#fffffff5;color:#28405c;pointer-events:auto;font:13px system-ui;
}
[data-line-menu] .line-menu-header {display:flex;align-items:center;gap:3px;flex-shrink:0}
[data-line-menu] button {
  background:transparent;color:#27405a;cursor:pointer;white-space:nowrap;
  font:inherit;line-height:1.2;border:0;border-radius:7px;padding:6px 10px;min-height:34px;
}
[data-line-menu] button:disabled{opacity:.48;cursor:default}
[data-line-menu] button:hover:not(:disabled){background:#e6f0fc}
[data-line-menu] button[aria-expanded=true]{background:#1965c6;color:white;font-weight:600}
[data-line-menu] button[aria-expanded=true]:hover:not(:disabled){background:#1459ae}
[data-line-menu] .line-dropdown{background:#eff4fa}
[data-line-menu] .line-dropdown::after{content:"";border:solid currentColor;border-width:0 1.5px 1.5px 0;display:inline-block;width:5px;height:5px;margin:0 1px 3px 8px;transform:rotate(45deg)}
[data-line-menu] .line-dropdown[aria-expanded=true]::after{transform:rotate(225deg);margin-bottom:0}
[data-line-menu] .line-popup:not([hidden]){display:grid;position:absolute;bottom:calc(100% + 6px);left:0;padding:5px;background:white;box-shadow:0 3px 16px #10284a29;border:1px solid #ccd8e6;border-radius:10px;max-height:42vh;overflow:auto;min-width:118px}
[data-line-menu] .line-popup:nth-of-type(2){left:66px}
[data-line-menu] .line-popup button{text-align:left;min-height:36px}
[data-line-menu] [role=status]{color:#536d87;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:320px;border-left:1px solid #dce4ee;padding-left:8px}
[data-line-menu] .line-feedback:not([hidden]) {position:absolute;bottom:calc(100% + 6px);right:0;background:white;border-radius:6px;padding:5px;z-index:-1}
.line-profile button,.line-profile select {min-height:28px;font:12px system-ui}
@media(max-width:640px){
  [data-line-menu]{width:calc(100% - 16px)}
  [data-line-menu] button{padding:6px 9px}
}
`;
