import type { ValidationOptions } from '../shared/validationReport.js';
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}
export function button(label: string, action: () => void) {
  const b = el('button', label);
  b.type = 'button';
  b.addEventListener('click', action);
  return b;
}

interface DialogActions {
  choose: () => void;
  close: () => void;
  run: (options: ValidationOptions) => void;
  cancel: () => void;
}

function runControls(config: HTMLElement, actions: DialogActions) {
  config.className = 'validation-config';
  function setting(label: string, values: [string, string][]) {
    const wrap = el('label', label),
      select = el('select');
    select.setAttribute('aria-label', label);
    values.forEach(([value, text]) => select.add(new Option(text, value)));
    wrap.append(select);
    config.append(wrap);
    return select;
  }
  const stage = setting('设计阶段', [
    ['', '请选择设计阶段'],
    ['preliminary', '初步设计'],
    ['construction', '施工图设计'],
  ]);
  const run = button('开始校验', () => {
      if (stage.value === 'preliminary' || stage.value === 'construction')
        actions.run({ stage: stage.value });
    }),
    cancel = button('取消校验', actions.cancel);
  run.className = 'validation-primary';
  cancel.hidden = true;
  config.append(run, cancel);
  return { stage, run, cancel };
}

/** The report window owns one focus lifetime and reflects the associated project and run state. */
export function createValidationDialog(actions: DialogActions) {
  const panel = el('dialog'),
    head = el('header'),
    heading = el('div'),
    project = el('p'),
    badge = el('span'),
    info = el('details'),
    notice = el('p'),
    filters = el('div'),
    tabs = el('nav'),
    list = el('div'),
    pager = el('footer'),
    metrics = el('div'),
    config = el('div');
  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  panel.id = 'validation-report-panel';
  panel.setAttribute('aria-labelledby', 'validation-report-title');
  const title = el('h2', '校验报告');
  title.id = 'validation-report-title';
  project.className = 'validation-project';
  heading.append(title, project);
  const choose = button('导入 JSON', actions.choose),
    close = button('×', actions.close);
  close.className = 'validation-close';
  close.setAttribute('aria-label', '关闭校验报告');
  close.title = '关闭';
  badge.className = 'validation-match';
  const { toggleSize, dock } = createDockControl(panel);
  const { stage, run, cancel } = runControls(config, actions);
  head.append(heading, badge, config, choose, toggleSize, close);
  notice.className = 'validation-notice';
  notice.setAttribute('role', 'status');
  metrics.className = 'validation-metrics';
  info.className = 'validation-info';
  filters.className = 'validation-filters';
  list.className = 'validation-results';
  tabs.setAttribute('aria-label', '报告内容');
  const empty = emptyReport();
  list.append(empty);
  panel.append(head, notice, metrics, info, tabs, filters, list, pager);
  document.body.append(panel);
  openDialog(panel, title, actions.close);
  let canRun = false,
    busy = false,
    hasReport = false;
  function updateRun() {
    panel.dataset.running = String(busy);
    close.title = busy ? '关闭并取消当前校验' : '关闭';
    if (!hasReport) {
      empty.firstElementChild!.textContent = busy ? '正在生成校验报告' : '尚无校验报告';
      empty.lastElementChild!.textContent = busy
        ? '完成后将在这里展示检查结果。'
        : '选择设计阶段后，点击“开始校验”。';
    }
    run.disabled = !canRun || busy || !stage.value;
    run.textContent = busy ? '校验中…' : hasReport ? '重新校验' : '开始校验';
    cancel.hidden = !busy;
    choose.disabled = busy;
    stage.disabled = !canRun || busy;
  }
  stage.onchange = updateRun;
  updateRun();
  return {
    panel,
    badge,
    info,
    metrics,
    notice,
    filters,
    tabs,
    list,
    pager,
    focusStage: () => stage.focus(),
    dock: () => dock(true),
    expand: () => dock(false),
    loaded: () => {
      hasReport = true;
      updateRun();
    },
    project: (name: string, enabled: boolean) => {
      canRun = enabled;
      project.textContent = name || '未打开工程';
      updateRun();
    },
    busy: (value: boolean) => {
      busy = value;
      updateRun();
    },
    dispose: () => {
      if (panel.open && typeof panel.close === 'function') panel.close();
      panel.remove();
      if (previousFocus?.isConnected) previousFocus.focus();
    },
  };
}

function openDialog(panel: HTMLDialogElement, title: HTMLElement, close: () => void) {
  panel.addEventListener('keydown', (event) => event.stopPropagation());
  panel.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  title.tabIndex = -1;
  panel.setAttribute('open', '');
  panel.setAttribute('aria-modal', 'false');
  title.focus({ preventScroll: true });
}

function createDockControl(panel: HTMLElement) {
  const toggleSize = button('收起', () => dock(panel.dataset.docked !== 'true'));
  function dock(on: boolean) {
    panel.dataset.docked = String(on);
    toggleSize.textContent = on ? '展开工作台' : '收起';
    toggleSize.setAttribute('aria-expanded', String(!on));
  }
  return { toggleSize, dock };
}

function emptyReport() {
  const empty = el('div');
  empty.className = 'validation-empty';
  empty.append(el('strong', '尚无校验报告'), el('p', '选择设计阶段后，点击“开始校验”。'));
  return empty;
}
