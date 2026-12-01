import { mountIssueWorkspace } from './validationIssueWorkspace.js';
import { createValidationDialog, el, button } from './validationReportDialog.js';
import {
  canLocateReport,
  matchReport,
  type LocalValidationReport,
  type ReadableReport,
  type ReportSource,
  type ValidationResult,
  type ReportLocation,
  type ReportDiagnostic,
  type ValidationOptions,
} from '../shared/validationReport.js';
type Row = ValidationResult | ReportDiagnostic;
export interface ReportPanelActions {
  choose: () => void;
  close: () => void;
  run: (options: ValidationOptions) => void;
  cancel: () => void;
  locate: (target: ValidationResult['target'] | undefined, location?: ReportLocation) => void;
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
  NEEDS_REVIEW: '旧版未分类',
  NOT_APPLICABLE: '不适用',
};
const pretty = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
const pageSize = 50;
const entityLabel = (entity: { name?: string; id: string }) =>
  entity.name ? entity.name + ' · ' + entity.id : entity.id;

const entityKey = (r: ValidationResult) =>
  JSON.stringify([r.entityTypeId, r.target.level, r.target.id]);

function orderedEntityResults(results: ValidationResult[]) {
  const groups = new Map<string, ValidationResult[]>();
  for (const r of results) {
    const key = entityKey(r);
    const group = groups.get(key);
    if (group) group.push(r);
    else groups.set(key, [r]);
  }
  const priority = { FAIL: 0, NEEDS_REVIEW: 1, PASS: 2, NOT_APPLICABLE: 3 };
  const ranked = [...groups.values()].map((group) => ({
    group,
    rank: group.reduce((best, r) => Math.min(best, priority[r.status]), 3),
  }));
  ranked.sort((a, b) => a.rank - b.rank);
  return ranked.flatMap(({ group }) =>
    group.sort(
      (a, b) => a.dimension.localeCompare(b.dimension) || priority[a.status] - priority[b.status],
    ),
  );
}

function entitySections(page: ValidationResult[], detail: (r: ValidationResult) => HTMLElement) {
  const sections: HTMLElement[] = [];
  let previous = '',
    dimension = '',
    section: HTMLElement | undefined;
  for (const result of page) {
    const key = entityKey(result);
    if (!section || previous !== key) {
      section = el('section');
      section.className = 'validation-entity';
      section.append(
        el('h3', result.target.name || result.entityTypeId),
        el('p', result.entityTypeId + ' · ID ' + result.target.id),
      );
      sections.push(section);
      previous = key;
      dimension = '';
    }
    if (dimension !== result.dimension) {
      dimension = result.dimension;
      section.append(el('h4', dimension === 'attribute' ? '属性粒度' : '几何粒度'));
    }
    section.append(detail(result));
  }
  return sections;
}

export function mountValidationPanel(actions: ReportPanelActions) {
  const dialog = createValidationDialog(actions);
  const { badge, info, metrics, notice, filters, tabs, list, pager } = dialog;
  let report: LocalValidationReport | undefined,
    source: ReportSource | null = null,
    path = '',
    diagnostic = false,
    onlyRelated = false,
    issuesOnly = true,
    start = 0;
  let locations = new Map<string, ReportLocation>(),
    refs = new Map<string, LocalValidationReport['references'][number]>(),
    diagnostics = new Map<string, ReportDiagnostic>();
  let controls: HTMLSelectElement[] = [],
    rows: Row[] = [],
    filtered: ValidationResult[] = [];
  const match = () => (report ? matchReport(report, source) : '');
  const allowed = () => !!report && canLocateReport(report, source);
  let issueWorkspace: ReturnType<typeof mountIssueWorkspace> | undefined;
  function showInfo() {
    if (!report) return;
    const state = match();
    badge.textContent = '历史报告 · ' + state;
    badge.dataset.matched = String(state === '已匹配');
    const summary = report.summary;
    metrics.replaceChildren(
      ...(['FAIL', 'NEEDS_REVIEW', 'PASS', 'NOT_APPLICABLE'] as const).map((status) => {
        const card = button('', () => {
          diagnostic = false;
          issuesOnly = false;
          controls[3].value = controls[3].value === status ? '' : status;
          filter();
        });
        card.dataset.status = status;
        card.append(
          el('span', statusNames[status]),
          el('strong', String(summary.byStatus[status])),
        );
        card.title = '筛选' + statusNames[status] + '项';
        return card;
      }),
    );
    showHistoricalReportInfo(info, report, path);
  }
  function setupFilters() {
    if (!report) return;
    const { disciplines, devices } = historicalFilterOptions(report);
    const elements = [
      selector('专业', disciplines, filter),
      selector('实体', devices, filter),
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
          device === 'target/' + r.target.id ||
          device === 'type/' + r.entityTypeId) &&
        (!dimension || dimension === r.dimension) &&
        (!status || status === r.status),
    );
    for (const card of metrics.querySelectorAll<HTMLButtonElement>('button'))
      card.setAttribute('aria-pressed', String(card.dataset.status === status));
    const related =
      diagnostic && onlyRelated ? new Set(filtered.flatMap((r) => r.diagnosticIds)) : undefined;
    rows = diagnostic
      ? onlyRelated
        ? report.diagnostics.filter((d) => related?.has(d.diagnosticId))
        : report.diagnostics
      : orderedEntityResults(
          issuesOnly && !status ? filtered.filter((r) => r.status === 'FAIL') : filtered,
        );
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
      const status = el('span', statusNames[r.status]);
      status.className = 'validation-status';
      status.dataset.status = r.status;
      const subject = el('strong', r.item),
        target = el('span', r.target.name ?? r.target.id),
        dim = el('span', r.dimension === 'attribute' ? '属性' : '几何');
      target.className = 'validation-target';
      dim.className = 'validation-dimension';
      summary.append(status, subject, target, dim);
      const fields = el('dl');
      fields.className = 'validation-detail';
      const level =
        ({ template: '模板', instance: '实例', component: '部件' } as Record<string, string>)[
          r.target.level
        ] ?? r.target.level;
      for (const [label, value] of [
        ['判定依据', r.reason],
        ['期望', pretty(r.expected)],
        ['原值', r.actual === null ? '未提供（null）' : pretty(r.actual)],
        ['检查对象', `${level} · ${r.entityTypeId}`],
        ['实体 ID', r.target.id],
        ['规则出处', `${r.sourceRef.workbook} · ${r.sourceRef.sheet} · 第 ${r.sourceRef.row} 行`],
        ['规则编号', r.ruleId],
      ])
        fields.append(el('dt', label), el('dd', value));
      box.append(summary, fields);
      if (r.target.level !== 'template') {
        const locate = button('定位对象', () => actions.locate(r.target));
        locate.disabled = !allowed();
        box.append(locate);
      }
      for (const e of r.evidence)
        box.append(
          position(e.locationId, r.target),
          el('span', [e.raw, e.unit].filter(Boolean).join(' ')),
        );
      if (r.target.level === 'template') {
        for (const device of r.target.devices) {
          if (!device.sourcePath) continue;
          const path = device.sourcePath;
          const select = button('定位实例 ' + entityLabel(device), () =>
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
    } else {
      const level = el('span', row.severity);
      level.className = 'validation-status';
      summary.append(level, el('strong', row.message));
      box.append(summary, el('p', row.code));
      for (const id of row.locationIds) box.append(position(id));
      box.append(references(row.referenceIds));
    }
    return box;
  }
  function render() {
    if (!report) return;
    tabs.replaceChildren(
      button(
        '实体问题 ' + (report.summary.byStatus.FAIL + report.summary.byStatus.NEEDS_REVIEW),
        () => {
          diagnostic = false;
          issuesOnly = true;
          controls[3].value = '';
          filter();
        },
      ),
      button('全部检查 ' + report.results.length, () => {
        issuesOnly = false;
        diagnostic = false;
        filter();
      }),
      button('诊断 ' + report.diagnostics.length, () => {
        diagnostic = true;
        onlyRelated = false;
        filter();
      }),
    );
    [...tabs.querySelectorAll('button')].forEach((b, i) =>
      b.setAttribute('aria-pressed', String(i === (diagnostic ? 2 : issuesOnly ? 0 : 1))),
    );
    if (diagnostic)
      tabs.append(
        button(onlyRelated ? '显示全部诊断' : '仅看关联诊断', () => {
          onlyRelated = !onlyRelated;
          filter();
        }),
      );
    const page = rows.slice(start, start + pageSize);
    list.replaceChildren(
      ...(diagnostic ? page.map(detail) : entitySections(page as ValidationResult[], detail)),
    );
    if (!rows.length)
      list.append(
        el(
          'p',
          report.results.length && issuesOnly && !diagnostic
            ? '当前范围没有不满足项或待确认项'
            : report.results.length || diagnostic
              ? '当前筛选无记录'
              : '本次范围无检查项',
        ),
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
    focusStage: dialog.focusStage,
    project: dialog.project,
    busy: dialog.busy,
    dock: dialog.dock,
    expand: dialog.expand,
    show(value: ReadableReport, file: string, current: ReportSource | null) {
      dialog.expand();
      if (value.schemaVersion === 2) {
        report = undefined;
        source = current;
        for (const node of [info, metrics, notice, filters, tabs, list, pager])
          node.replaceChildren();
        dialog.loaded();
        issueWorkspace = mountIssueWorkspace(dialog, value, current, actions);
        return;
      }
      issueWorkspace = undefined;
      dialog.panel.dataset.version = '1';
      list.className = 'validation-results';
      report = value;
      path = file;
      source = current;
      locations = new Map(value.locations.map((l) => [l.locationId, l]));
      refs = new Map(value.references.map((r) => [r.referenceId, r]));
      diagnostics = new Map(value.diagnostics.map((d) => [d.diagnosticId, d]));
      notice.textContent = '';
      diagnostic = false;
      issuesOnly = true;
      dialog.loaded();
      setupFilters();
      showInfo();
      filter();
    },
    source(current: ReportSource | null) {
      source = current;
      if (issueWorkspace) {
        issueWorkspace.source(current);
        return;
      }
      showInfo();
      render();
    },
    message(text: string) {
      notice.textContent = text;
    },
    dispose: dialog.dispose,
  };
}

function reportMetadata(report: LocalValidationReport, path: string) {
  const meta = el('dl');
  const fields = [
    ['报告文件', path],
    ['规则版本', report.ruleSet.version],
    ['交付配置', report.context.deliveryProfile?.id ?? '未指定'],
    [
      '设计阶段',
      (
        { preliminary: '初步设计', construction: '施工图设计', 'as-built': '竣工' } as Record<
          string,
          string
        >
      )[report.context.defaults?.stage ?? ''] ?? '未指定',
    ],
    [
      '模型类型',
      (
        { generic: '通用模型', product: '产品模型', assembly: '装配模型' } as Record<string, string>
      )[report.context.defaults?.modelType ?? ''] ?? '未指定',
    ],
    ['来源 SHA-256', report.input.sha256],
    ['定位地址', report.addressContract.version],
    ['未识别来源', String(report.coverage.unidentifiedSourceIds.length)],
    ['无规则的类型 / 维度', String(report.coverage.unsupportedTypeDimensions.length)],
    ['未完成证据范围', String(report.coverage.incompleteScopeIds.length)],
    [
      '待覆盖属性要求',
      String(
        report.coverage.deferredAttributeRequirements?.reduce((sum, row) => sum + row.count, 0) ??
          0,
      ),
    ],
  ];
  for (const [label, value] of fields) meta.append(el('dt', label), el('dd', value));
  return meta;
}

function showHistoricalReportInfo(info: HTMLElement, report: LocalValidationReport, path: string) {
  const { summary } = report;
  const runLabel = report.runStatus === 'COMPLETE' ? '执行完整' : '部分完成';
  const quality =
    (
      {
        PASS: '通过',
        HAS_FAILURES: '存在不满足项',
        NEEDS_REVIEW: '旧版未分类',
        MIXED: '通过与待确认并存',
      } as Record<string, string>
    )[summary.qualityStatus] ?? summary.qualityStatus;
  const meta = reportMetadata(report, path);
  const versionHint =
    report.addressContract.version === 'gim-address-v1' ? '' : ' · 定位地址版本不支持';
  info.replaceChildren(
    el('summary', `历史报告 · 建议重新校验 · ${runLabel} · ${quality}　报告信息${versionHint}`),
    meta,
  );
}

function historicalFilterOptions(report: LocalValidationReport) {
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
      devices.set('id/' + v.id, entityLabel(v));
    }
    devices.set('target/' + r.target.id, (r.target.name ?? r.entityTypeId) + ' · ' + r.target.id);
    devices.set('type/' + r.entityTypeId, r.entityTypeId);
  }
  return { disciplines, devices };
}
