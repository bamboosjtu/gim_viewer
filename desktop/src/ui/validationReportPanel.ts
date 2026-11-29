import {
  canLocateReport,
  matchReport,
  type LocalValidationReport,
  type ReportSource,
  type ValidationResult,
  type ReportLocation,
  type ReportDiagnostic,
} from '../shared/validationReport.js';
type Row = ValidationResult | ReportDiagnostic;
export interface ReportPanelActions {
  choose: () => void;
  close: () => void;
  locate: (target: ValidationResult['target'] | undefined, location?: ReportLocation) => void;
}
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(label: string, action: () => void) {
  const b = el('button', label);
  b.type = 'button';
  b.addEventListener('click', action);
  return b;
}
function selector(label: string, options: Map<string, string>, onChange: () => void) {
  const wrap = el('label', label),
    select = el('select');
  select.setAttribute('aria-label', label);
  select.add(new Option('全部', ''));
  for (const [value, text] of options) select.add(new Option(text, value));
  select.onchange = onChange;
  wrap.append(select);
  return { wrap, select };
}
const statusNames = {
  PASS: '通过',
  FAIL: '不满足',
  NEEDS_REVIEW: '待确认',
  NOT_APPLICABLE: '不适用',
};
const pretty = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
const pageSize = 50;

export function mountValidationPanel(actions: ReportPanelActions) {
  const panel = el('section'),
    head = el('header'),
    info = el('p'),
    notice = el('p'),
    filters = el('div'),
    tabs = el('nav'),
    list = el('div'),
    pager = el('footer');
  panel.id = 'validation-report-panel';
  panel.setAttribute('aria-label', '校验报警');
  panel.setAttribute('role', 'region');
  head.append(
    el('h2', '校验报警'),
    button('打开本地 JSON', actions.choose),
    button('关闭', actions.close),
  );
  info.textContent = '尚未导入校验报告';
  notice.setAttribute('role', 'status');
  filters.className = 'validation-filters';
  list.className = 'validation-results';
  panel.append(head, info, notice, filters, tabs, list, pager);
  document.body.append(panel);
  let report: LocalValidationReport | undefined,
    source: ReportSource | null = null,
    path = '',
    diagnostic = false,
    onlyRelated = false,
    start = 0;
  let locations = new Map<string, ReportLocation>(),
    refs = new Map<string, LocalValidationReport['references'][number]>(),
    diagnostics = new Map<string, ReportDiagnostic>();
  let controls: HTMLSelectElement[] = [],
    rows: Row[] = [],
    filtered: ValidationResult[] = [];
  const match = () => (report ? matchReport(report, source) : '');
  const allowed = () => !!report && canLocateReport(report, source);
  function showInfo() {
    if (!report) return;
    const counts = Object.entries(report.summary.byStatus)
      .map(([k, v]) => k + ' ' + v)
      .join(' · ');
    info.textContent = [
      path,
      match(),
      report.runStatus,
      report.summary.qualityStatus,
      counts,
      '未识别来源 ' +
        report.coverage.unidentifiedSourceIds.length +
        ' · 无规则类型/维度 ' +
        report.coverage.unsupportedTypeDimensions.length +
        ' · 未完成范围 ' +
        report.coverage.incompleteScopeIds.length,
      report.coverage.deferredAttributeRequirements?.length
        ? '待覆盖属性要求 ' +
          report.coverage.deferredAttributeRequirements.reduce((sum, row) => sum + row.count, 0)
        : '',
      '规则 ' + report.ruleSet.version,
      '交付 ' + (report.context.deliveryProfile?.id ?? '未知'),
      report.addressContract.version === 'gim-address-v1' ? '' : '地址版本不支持',
    ]
      .filter(Boolean)
      .join('  ·  ');
  }
  function setupFilters() {
    if (!report) return;
    const disciplines = new Map<string, string>(),
      devices = new Map<string, string>();
    for (const r of report.results) {
      const d = r.effectiveContext.discipline.value;
      disciplines.set(
        d,
        ({ substation: '变电', line: '架空线路' } as Record<string, string>)[d] ?? d,
      );
      for (const v of r.target.devices) {
        devices.set('type/' + v.entityTypeId, v.entityTypeId);
        devices.set('id/' + v.id, (v.name ?? v.id) + ' · ' + v.id);
      }
      if (!r.target.devices.length)
        devices.set('target/' + r.target.id, r.target.name ?? r.target.id);
    }
    const elements = [
      selector('专业', disciplines, filter),
      selector('设备', devices, filter),
      selector(
        '维度',
        new Map([
          ['attribute', '属性'],
          ['geometry', '几何'],
        ]),
        filter,
      ),
      selector('状态', new Map(Object.entries(statusNames)), filter),
    ];
    controls = elements.map((c) => c.select);
    filters.replaceChildren(...elements.map((c) => c.wrap));
  }
  function filter() {
    if (!report) return;
    const [discipline, device, dimension, status] = controls.map((s) => s.value);
    filtered = report.results.filter(
      (r) =>
        (!discipline || r.effectiveContext.discipline.value === discipline) &&
        (!device ||
          r.target.devices.some(
            (d) => device === 'id/' + d.id || device === 'type/' + d.entityTypeId,
          ) ||
          device === 'target/' + r.target.id) &&
        (!dimension || dimension === r.dimension) &&
        (!status || status === r.status),
    );
    const related = new Set(filtered.flatMap((r) => r.diagnosticIds));
    rows = diagnostic
      ? onlyRelated
        ? report.diagnostics.filter((d) => related.has(d.diagnosticId))
        : report.diagnostics
      : filtered;
    start = 0;
    render();
  }
  function position(id: string, target?: ValidationResult['target']) {
    const loc = locations.get(id);
    if (!loc) return el('span', '来源不可用');
    const a = report?.addressContract.version === 'gim-address-v1' ? loc.address : undefined;
    const b = button(
      [
        loc.path,
        a?.field,
        a?.line ? '行 ' + a?.line : '',
        a?.modelId,
        a?.expressId ? '#' + a?.expressId : '',
        a?.assemblyPath,
        typeof a?.sectionIndex === 'number' ? '段 ' + a.sectionIndex : '',
        typeof a?.entityId === 'number' ? '实体 ' + a.entityId : '',
        a?.recordOrdinal === undefined ? '' : '记录 ' + a?.recordOrdinal,
      ]
        .filter(Boolean)
        .join(' · '),
      () => actions.locate(target, loc),
    );
    b.disabled = !allowed();
    return b;
  }
  function references(ids: string[], target?: ValidationResult['target']) {
    const box = el('div');
    for (const id of ids) {
      const ref = refs.get(id);
      if (!ref) continue;
      box.append(
        el('p', ref.field + ' = ' + ref.rawValue + ' · ' + ref.status),
        position(ref.fromLocationId, target),
      );
      for (const candidate of ref.toLocationIds) box.append(position(candidate, target));
    }
    return box;
  }
  function detail(row: Row) {
    const box = el('details'),
      summary = el('summary');
    if ('resultId' in row) {
      const r = row;
      summary.textContent = [
        statusNames[r.status],
        r.target.name ?? r.target.id,
        r.dimension === 'attribute' ? '属性' : '几何',
        r.item,
      ].join(' · ');
      box.append(
        summary,
        el('p', r.reason),
        el(
          'p',
          [r.sourceRef.workbook, r.sourceRef.sheet + '!' + r.sourceRef.row, r.ruleId]
            .filter(Boolean)
            .join(' · '),
        ),
        el('p', '期望 ' + pretty(r.expected)),
        el('p', '原值 ' + pretty(r.actual)),
      );
      for (const e of r.evidence)
        box.append(
          position(e.locationId, r.target),
          el('span', [e.raw, e.unit].filter(Boolean).join(' ')),
        );
      if (r.target.level === 'template') {
        for (const device of r.target.devices) {
          if (!device.sourcePath) continue;
          const path = device.sourcePath;
          const select = button('定位实例 ' + (device.name ?? device.id), () =>
            actions.locate({
              id: device.id,
              name: device.name,
              level: 'instance',
              sourceIds: [path],
              devices: [device],
            }),
          );
          select.disabled = !allowed();
          box.append(select);
        }
      }
      box.append(references(r.referenceIds, r.target));
      for (const id of r.diagnosticIds) {
        const d = diagnostics.get(id);
        if (d) box.append(el('p', d.message));
      }
      summary.onclick = () => {
        if (!box.open && allowed()) actions.locate(r.target);
      };
    } else {
      summary.textContent = row.severity + ' · ' + row.message;
      box.append(summary, el('p', row.code));
      for (const id of row.locationIds) box.append(position(id));
      box.append(references(row.referenceIds));
    }
    return box;
  }
  function render() {
    if (!report) return;
    tabs.replaceChildren(
      button('检查结果 ' + report.results.length, () => {
        diagnostic = false;
        filter();
      }),
      button('诊断 ' + report.diagnostics.length, () => {
        diagnostic = true;
        onlyRelated = false;
        filter();
      }),
    );
    if (diagnostic)
      tabs.append(
        button(onlyRelated ? '显示全部诊断' : '仅看关联诊断', () => {
          onlyRelated = !onlyRelated;
          filter();
        }),
      );
    list.replaceChildren(...rows.slice(start, start + pageSize).map(detail));
    if (!rows.length)
      list.append(
        el('p', report.results.length || diagnostic ? '当前筛选无记录' : '本次范围无检查项'),
      );
    const previous = button('上一页', () => {
        start -= pageSize;
        render();
      }),
      next = button('下一页', () => {
        start += pageSize;
        render();
      });
    previous.disabled = start === 0;
    next.disabled = start + pageSize >= rows.length;
    pager.replaceChildren(
      previous,
      el(
        'span',
        rows.length
          ? start + 1 + '–' + Math.min(start + pageSize, rows.length) + ' / ' + rows.length
          : '0',
      ),
      next,
    );
  }
  return {
    show(value: LocalValidationReport, file: string, current: ReportSource | null) {
      report = value;
      path = file;
      source = current;
      locations = new Map(value.locations.map((l) => [l.locationId, l]));
      refs = new Map(value.references.map((r) => [r.referenceId, r]));
      diagnostics = new Map(value.diagnostics.map((d) => [d.diagnosticId, d]));
      notice.textContent = '';
      diagnostic = false;
      setupFilters();
      showInfo();
      filter();
    },
    source(current: ReportSource | null) {
      source = current;
      showInfo();
      render();
    },
    message(text: string) {
      notice.textContent = text;
    },
    dispose() {
      panel.remove();
    },
  };
}
