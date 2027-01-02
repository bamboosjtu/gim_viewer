/** Drag the title within the viewport. A layout change keeps the panel reachable. */
export function floatingProfile(
  panel: HTMLElement,
  handle: HTMLElement,
  parent: HTMLElement,
  redraw: () => void,
) {
  let position: { left: number; top: number } | undefined;
  const menu = parent.querySelector<HTMLElement>("[data-line-menu]");
  const layout = () => {
    const margin = 8;
    const bottom = (menu?.offsetHeight ?? 0) + 18;
    const room = Math.max(0, parent.clientHeight - bottom - margin);
    panel.style.maxHeight = Math.min(parent.clientHeight * 0.5, room) + "px";
    const x = Math.max(margin, parent.clientWidth - panel.offsetWidth - margin);
    const y = Math.max(margin, room - panel.offsetHeight + margin);
    panel.style.left =
      (position
        ? Math.max(margin, Math.min(x, position.left))
        : (parent.clientWidth - panel.offsetWidth) / 2) + "px";
    panel.style.top =
      (position ? Math.max(margin, Math.min(y, position.top)) : y) + "px";
  };
  handle.title = "拖动面板，双击恢复位置";
  handle.style.cssText =
    "cursor:move;touch-action:none;user-select:none;white-space:nowrap;font-size:13px;color:#234b79;padding:6px 2px";
  handle.onpointerdown = (e) => {
    if (e.button !== 0) return;
    const x = e.clientX - panel.offsetLeft,
      y = e.clientY - panel.offsetTop;
    handle.setPointerCapture(e.pointerId);
    handle.onpointermove = (event) => {
      if (event.pointerId !== e.pointerId) return;
      position = { left: event.clientX - x, top: event.clientY - y };
      layout();
    };
  };
  handle.onlostpointercapture = () => {
    handle.onpointermove = null;
  };
  handle.ondblclick = () => {
    position = undefined;
    layout();
  };
  const observer = new ResizeObserver(() => {
    if (panel.hidden) return;
    layout();
    redraw();
  });
  observer.observe(panel);
  observer.observe(parent);
  if (menu) observer.observe(menu);
  layout();
  return observer;
}
