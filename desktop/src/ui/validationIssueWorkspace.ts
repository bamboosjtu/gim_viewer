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
  const fields = el('td');
  for (const issue of e.issues) {
    const ref = issue.sourceRef;
    fields.append(el('div', issue.item + '（' + ref.sheet + ' 第' + ref.row + '行）'));
  }
  if (e.relationships.parentName) name.append(el('div', '所属：' + e.relationships.parentName));
  name.scope = 'row';
  row.append(el('td', String(number)), el('td', displayTypeName), name, fields, target);
  return row;
}

function problemTable(
  rows: FailedEntity[],
  offset: number,
  locate: ReportPanelActions['locate'],
  enabled: boolean,
) {
  const table = el('table');
  table.className = 'validation-problems';
  const head = table.createTHead().insertRow();
  for (const label of ['序号', '类别', '违规构件', '缺失属性及依据', '定位']) {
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
    metric('通过构件', s.passedEntityCount, 'pass'),
    metric('违规构件', s.failedEntityCount, 'fail'),
    metric('违规项', s.issueCount, 'fail'),
  );
}

function matchesIssue(e: FailedEntity, query: string) {
  const hit = (text: string) => text.toLocaleLowerCase().includes(query);
  return (
    !query ||
    hit(e.identity.displayName) ||
    hit(e.identity.displayTypeName) ||
    hit(e.relationships.parentName ?? '') ||
    e.missingAttributes.some(hit)
  );
}

export function mountIssueWorkspace(
  d: Dialog,
  report: ValidationReport,
  current: ReportSource | null,
  actions: ReportPanelActions,
) {
  showCounts(d, report);
  const search = el('input');
  search.type = 'search';
  search.placeholder = '搜索类别、构件、所属设备或属性';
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
      d.list.append(
        el(
          'p',
          report.failedEntities.length ? '没有匹配的构件' : '通过，未发现违反已启用标准条目的构件',
        ),
      );
      return;
    }
    d.list.append(problemTable(rows, offset, actions.locate, canLocateReport(report, current)));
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
    rows = sorted.filter((e) => matchesIssue(e, query));
    render();
  };
  function source(next: ReportSource | null) {
    current = next;
    const stage = report.context.defaults?.stage;
    const label =
      stage === 'construction' ? '施工图设计' : stage === 'preliminary' ? '初步设计' : '';
    d.badge.textContent = [
      label,
      report.verdict === 'PASS' ? '通过' : '不通过',
      matchReport(report, next),
    ]
      .filter(Boolean)
      .join(' · ');
    d.badge.dataset.matched = String(canLocateReport(report, next));
    render();
  }
  source(current);
  return { source };
}
