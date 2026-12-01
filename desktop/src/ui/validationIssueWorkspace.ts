import { button, el, type createValidationDialog } from './validationReportDialog.js';
import {
  canLocateReport,
  matchReport,
  type FailedEntity,
  type IssueReport,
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

function exportReport(report: IssueReport) {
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
  name.scope = 'row';
  row.append(
    el('td', String(number)),
    el('td', displayTypeName),
    name,
    el('td', (e.missingAttributes ?? e.issues.map((i) => i.message)).join('、')),
    target,
  );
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

function showCounts(d: Dialog, report: IssueReport) {
  const previousCounts = report.summary.uncheckedEntityCount !== undefined;
  if (previousCounts) {
    d.notice.textContent = '历史报告包含单独计数的部件。请选择设计阶段，重新校验当前清册。';
  } else {
    d.metrics.replaceChildren(
      metric('通过实体', report.summary.passedEntityCount, 'pass'),
      metric('问题实体', report.summary.failedEntityCount, 'fail'),
    );
  }
}

export function mountIssueWorkspace(
  d: Dialog,
  report: IssueReport,
  current: ReportSource | null,
  actions: ReportPanelActions,
) {
  d.panel.dataset.version = '2';
  const presence = report.assessment === 'attribute-presence';
  showCounts(d, report);
  const search = el('input');
  search.type = 'search';
  search.placeholder = '搜索类别、实体或属性';
  search.setAttribute('aria-label', search.placeholder);
  if (report.failedEntities.length) d.filters.append(search);
  d.tabs.append(button('导出 JSON', () => exportReport(report)));
  const sorted = [...report.failedEntities].sort(
    (a, b) =>
      compareLabels(a.identity.displayTypeName, b.identity.displayTypeName) ||
      compareLabels(a.identity.displayName, b.identity.displayName),
  );
  let rows = sorted,
    offset = 0;
  function render() {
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
    rows = sorted.filter((e) =>
      [
        e.identity.displayTypeName,
        e.identity.displayName,
        ...(e.missingAttributes ?? e.issues.map((i) => i.message)),
      ].some((s) => s.toLocaleLowerCase().includes(query)),
    );
    offset = 0;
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
