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
  const scope = setting('交付范围', [
      ['substation-basic', '变电基础交付'],
      ['line-basic', '架空线路基础交付'],
    ]),
    stage = setting('设计阶段', [
      ['', '按工程声明'],
      ['preliminary', '初步设计'],
      ['construction', '施工图'],
      ['as-built', '竣工'],
    ]),
    model = setting('模型类型', [
      ['', '按工程声明'],
      ['generic', '通用模型'],
      ['product', '产品模型'],
      ['assembly', '装配模型'],
    ]);
  const options = (): ValidationOptions => ({
    scope: scope.value as ValidationOptions['scope'],
    stage: stage.value || undefined,
    model: model.value || undefined,
  });
  const run = button('运行校验', () => actions.run(options())),
    cancel = button('取消校验', actions.cancel);
  run.className = 'validation-primary';
  cancel.hidden = true;
  config.append(run, cancel);
  return { scope, stage, model, run, cancel, options };
}

/** The modal owns one focus lifetime and reflects the associated project and run state. */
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
  head.append(heading, badge, choose, close);
  const { scope, stage, model, run, cancel, options } = runControls(config, actions);
  notice.className = 'validation-notice';
  notice.setAttribute('role', 'status');
  metrics.className = 'validation-metrics';
  info.className = 'validation-info';
  filters.className = 'validation-filters';
  list.className = 'validation-results';
  tabs.setAttribute('aria-label', '报告内容');
  const empty = el('div');
  empty.className = 'validation-empty';
  empty.append(
    el('strong', '尚无校验报告'),
    el('p', '运行当前工程校验，或导入已有的本地 JSON 报告。'),
  );
  list.append(empty);
  panel.append(head, config, notice, metrics, info, tabs, filters, list, pager);
  document.body.append(panel);
  panel.addEventListener('keydown', (event) => event.stopPropagation());
  panel.addEventListener('cancel', (event) => {
    event.preventDefault();
    actions.close();
  });
  title.tabIndex = -1;
  if (typeof panel.showModal === 'function') panel.showModal();
  else panel.setAttribute('open', '');
  title.focus({ preventScroll: true });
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
        : '运行当前工程校验，或导入已有的本地 JSON 报告。';
    }
    run.disabled = !canRun || busy;
    run.textContent = busy ? '校验中…' : hasReport ? '重新校验' : '运行校验';
    cancel.hidden = !busy;
    choose.disabled = busy;
    for (const select of [scope, stage, model]) select.disabled = !canRun || busy;
  }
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
    options,
    loaded: () => {
      hasReport = true;
      updateRun();
    },
    project: (name: string, enabled: boolean, scopeId: ValidationOptions['scope']) => {
      canRun = enabled;
      scope.value = scopeId;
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
