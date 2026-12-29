import { button, el, type createValidationDialog } from './validationReportDialog.js';
import {
  canLocateReport,
  matchReport,
  type FailedEntity,
  type ValidationReport,
  type ReportSource,
} from '../shared/validationReport.js';
import type { ReportPanelActions } from './validationReportPanel.js';

type Dialog = ReturnType<typeof createValidationDialog>;
const pageSize = 50;
const compareLabels = new Intl.Collator('zh-CN', { numeric: true }).compare;

function metric(label: string, count: number, accent: string) {
  const box = el('div');
  box.className = 'issue-metric ' + accent;
  box.append(el('span', label), el('strong', String(count)));
  return box;
}

function exportReport(report: ValidationReport) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(report)], { type: 'application/json' }));
  const a = el('a');
  a.href = url;
  a.download = '校验问题报告.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function problemRow(
  e: FailedEntity,
  number: number,
  locate: ReportPanelActions['locate'],
  enabled: boolean,
) {
  const row = el('tr');
  const { id, level, displayName, displayTypeName, sourceIds } = e.identity;
  const action = button('定位模型', () =>
    locate({ id, level, name: displayName, sourceIds, devices: e.relationships.relatedInstances }),
  );
  action.disabled = !enabled;
  const target = el('td');
  target.append(action);
  const name = el('th', displayName);
  const fields = el('td', (e.missingAttributes ?? e.issues.map((i) => i.message)).join('、'));
  name.scope = 'row';
  row.append(el('td', String(number)), el('td', displayTypeName), name, fields, target);
  return row;
}

function problemTable(
  rows: FailedEntity[],
  offset: number,
  presence: boolean,
  locate: ReportPanelActions['locate'],
  enabled: boolean,
) {
  const table = el('table');
  table.className = 'validation-problems';
  const head = table.createTHead().insertRow();
  for (const label of ['序号', '类别', '问题实体', presence ? '缺失属性' : '问题', '定位']) {
    const header = el('th', label);
    header.scope = 'col';
    head.append(header);
  }
  const body = table.createTBody();
  rows.slice(offset, offset + pageSize).forEach((entity, index) => {
    body.append(problemRow(entity, offset + index + 1, locate, enabled));
  });
  return table;
}

function showCounts(d: Dialog, report: ValidationReport) {
  const s = report.summary;
  d.metrics.replaceChildren(
    metric('未发现属性缺值', s.passedEntityCount, ''),
    metric('问题实体', s.failedEntityCount, 'fail'),
    metric('未识别实例', s.unidentifiedEntityCount, ''),
  );
  if (s.checkedEntityCount !== undefined) {
    d.metrics.append(
      metric('实检实例', s.checkedEntityCount, ''),
      metric('实检无缺值', s.checkedPassedEntityCount!, 'pass'),
      metric('未执行规则', s.uncheckedEntityCount!, ''),
    );
  }
}

function matchesIssue(e: FailedEntity, query: string) {
  const hit = (text: string) => text.toLocaleLowerCase().includes(query);
  return (
    !query ||
    hit(e.identity.displayName) ||
    hit(e.identity.displayTypeName) ||
    (e.missingAttributes ?? e.issues.map((i) => i.message)).some(hit)
  );
}

export function mountIssueWorkspace(
  d: Dialog,
  report: ValidationReport,
  current: ReportSource | null,
  actions: ReportPanelActions,
) {
  const presence = report.assessment === 'attribute-presence';
  showCounts(d, report);
  const search = el('input');
  search.type = 'search';
  search.placeholder = '搜索类别、实体名称或属性';
  search.setAttribute('aria-label', search.placeholder);
  if (report.failedEntities.length) d.filters.append(search);
  d.tabs.append(button('导出 JSON', () => exportReport(report)));
  const refresh = reviewTabs(d, report, search);
  const sorted = [...report.failedEntities].sort(
    (a, b) =>
      compareLabels(a.identity.displayTypeName, b.identity.displayTypeName) ||
      compareLabels(a.identity.displayName, b.identity.displayName),
  );
  let rows = sorted,
    offset = 0;
  function render() {
    if (refresh(render)) return;
    d.list.replaceChildren();
    d.pager.replaceChildren();
    if (!rows.length) {
      d.list.append(el('p', report.failedEntities.length ? '没有匹配的实体' : '没有问题实体'));
      return;
    }
    d.list.append(
      problemTable(rows, offset, presence, actions.locate, canLocateReport(report, current)),
    );
    if (rows.length <= pageSize) return;
    const previous = button('上一页', () => {
      offset -= pageSize;
      render();
    });
    const next = button('下一页', () => {
      offset += pageSize;
      render();
    });
    previous.disabled = offset === 0;
    next.disabled = offset + pageSize >= rows.length;
    d.pager.append(
      previous,
      el('span', 1 + Math.floor(offset / pageSize) + ' / ' + Math.ceil(rows.length / pageSize)),
      next,
    );
  }
  search.oninput = () => {
    const query = search.value.trim().toLocaleLowerCase();
    offset = 0;
    if (refresh(render)) return;
    rows = sorted.filter((e) => matchesIssue(e, query));
    render();
  };
  function source(next: ReportSource | null) {
    current = next;
    const stage = report.context.defaults?.stage;
    const label =
      stage === 'construction' ? '施工图设计' : stage === 'preliminary' ? '初步设计' : '';
    d.badge.textContent = [label, matchReport(report, next)].filter(Boolean).join(' · ');
    d.badge.dataset.matched = String(canLocateReport(report, next));
    render();
  }
  source(current);
  return { source };
}

type ReviewTab = 'issues' | 'conditions' | 'values';
function reviewTabs(d: Dialog, report: ValidationReport, search: HTMLInputElement) {
  const checks = report.applicability?.rows ?? [],
    values = report.valueReview?.rows ?? [];
  let active: ReviewTab = 'issues',
    offset = 0;
  const names = new Map(
    report.failedEntities.map(({ identity }) => [identity.id, identity.displayName]),
  );
  let draw: () => void;
  const choose = (key: typeof active) => {
    active = key;
    offset = 0;
    search.value = '';
    search.dispatchEvent(new Event('input'));
  };
  addReviewTabs(d, search, checks.length, values.length, choose);
  let lastQuery = '';
  return (render: () => void) => {
    draw = render;
    if (active === 'issues') return false;
    const query = search.value.trim().toLowerCase();
    if (lastQuery !== query) {
      lastQuery = query;
      offset = 0;
    }
    const source = active === 'values' ? values : checks;
    const rows = source.filter(
      (r) =>
        !query ||
        [r.field, r.reason, names.get(r.ownerId) ?? ''].some((v) =>
          v.toLowerCase().includes(query),
        ),
    );
    d.list.replaceChildren(
      el(
        'p',
        '独立复核建议，保留原属性存在性判定。' +
          (active === 'values' ? '已核值 ' + report.valueReview?.checked + ' 项。' : ''),
      ),
    );
    const list = el('ol');
    list.start = offset + 1;
    for (const r of rows.slice(offset, offset + pageSize)) {
      list.append(advisoryRow(r, names.get(r.ownerId)));
    }
    d.list.append(list);
    const back = button('上一页', () => {
        offset -= pageSize;
        draw();
      }),
      next = button('下一页', () => {
        offset += pageSize;
        draw();
      });
    back.disabled = !offset;
    next.disabled = offset + pageSize >= rows.length;
    d.pager.replaceChildren(back, el('span', '共 ' + rows.length + ' 项'), next);
    return true;
  };
}

function addReviewTabs(
  d: Dialog,
  search: HTMLInputElement,
  conditions: number,
  values: number,
  choose: (key: ReviewTab) => void,
) {
  if (conditions || values) {
    if (!search.isConnected) d.filters.append(search);
    d.tabs.append(button('属性缺值', () => choose('issues')));
    if (conditions) d.tabs.append(button('条件复核 ' + conditions, () => choose('conditions')));
    if (values) d.tabs.append(button('值型提示 ' + values, () => choose('values')));
  }
}

type AdvisoryRow =
  | NonNullable<ValidationReport['valueReview']>['rows'][number]
  | NonNullable<ValidationReport['applicability']>['rows'][number];
function advisoryRow(r: AdvisoryRow, name?: string) {
  const li = el('li');
  const state =
    'evidence' in r
      ? { applicable: '适用', pending: '待判', 'not-applicable': '建议不适用' }[r.state]
      : '值型待核';
  li.append(el('strong', [name, r.field, state].filter(Boolean).join(' · ')), el('div', r.reason));
  return li;
}
