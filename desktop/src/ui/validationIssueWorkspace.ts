import { button, el, type createValidationDialog } from './validationReportDialog.js';
import {
  canLocateReport,
  matchReport,
  type FailedEntity,
  type EntityIssue,
  type ValidationReport,
  type ReportSource,
} from '../shared/validationReport.js';
import type { ReportPanelActions } from './validationReportPanel.js';
import { componentView } from './validationComponents.js';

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

function evidenceValue(value: unknown) {
  return typeof value === 'string' ? value : JSON.stringify(value ?? '');
}
function evidenceLookup(report: ValidationReport) {
  const reviews = new Map(
    report.applicability?.rows.filter((x) => x.issueId).map((x) => [x.issueId, x]),
  );
  const locations = new Map(report.locations.map((x) => [x.locationId, x]));
  const scopes = new Map(report.scopeCoverage.map((x) => [x.scopeId, x]));
  return (issue: EntityIssue) => {
    const rows = new Set<string>();
    const review = reviews.get(issue.issueId);
    if (review) {
      const label = { pending: '待判', 'not-applicable': '建议不适用', applicable: '适用' }[
        review.state
      ];
      rows.add('条件复核（不改变原判） · ' + label + ' · ' + review.reason);
      for (const x of review.evidence) {
        const loc = locations.get(x.locationId);
        rows.add(
          [loc?.path, loc?.address.section, x.key, evidenceValue(x.raw)]
            .filter(Boolean)
            .join(' · '),
        );
      }
    }
    for (const id of issue.scopeIds) {
      const row = scopes.get(id);
      if (row)
        rows.add(
          [row.sourcePath, row.selector.section, row.readStatus, row.parseStatus]
            .filter(Boolean)
            .join(' · '),
        );
    }
    for (const item of issue.evidence) {
      const row = locations.get(item.locationId);
      if (row)
        rows.add(
          [
            row.path,
            row.address.section,
            row.address.line === undefined ? '' : '第 ' + row.address.line + ' 行',
            item.key,
          ]
            .filter(Boolean)
            .join(' · '),
        );
    }
    return [...rows];
  };
}
type EvidenceLookup = ReturnType<typeof evidenceLookup>;
function issueDetails(
  e: FailedEntity,
  lookup: EvidenceLookup,
  locate: ReportPanelActions['locate'],
  enabled: boolean,
) {
  const details = el('details'),
    summary = el('summary', '逐项查看（' + e.issues.length + '）');
  details.append(summary);
  details.addEventListener('toggle', () => {
    if (!details.open || details.childElementCount > 1) return;
    const list = el('ol');
    for (const issue of e.issues) {
      const target = issue.subject ?? e.identity,
        ref = issue.sourceRef;
      const li = el('li');
      li.append(
        el('strong', issue.item),
        el('div', '问题 ID ' + issue.issueId),
        el(
          'div',
          [issue.ruleId, ref && ref.sheet + ' · 第 ' + ref.row + ' 行'].filter(Boolean).join(' · '),
        ),
        el('div', '直接对象 ' + target.id + ' · ' + target.sourceIds.join('、')),
        el('div', '所属实例 ' + e.identity.id + ' · ' + e.identity.sourceIds.join('、')),
      );
      for (const path of lookup(issue)) li.append(el('div', path));
      if (issue.subject) {
        const direct = button('定位部件', () =>
          locate({
            id: target.id,
            level: target.level,
            name: issue.subject?.name ?? undefined,
            sourceIds: target.sourceIds,
            devices: [],
          }),
        );
        direct.disabled = !enabled || !target.sourceIds.length;
        li.append(direct);
      }
      list.append(li);
    }
    details.append(list);
  });
  return details;
}

function problemRow(
  e: FailedEntity,
  number: number,
  locate: ReportPanelActions['locate'],
  enabled: boolean,
  lookup: EvidenceLookup,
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
  fields.append(issueDetails(e, lookup, locate, enabled));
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
  lookup: EvidenceLookup,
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
    body.append(problemRow(entity, offset + index + 1, locate, enabled, lookup));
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
    const rate =
      s.ruleCoverageRate == null ? '不适用' : (100 * s.ruleCoverageRate).toFixed(2) + '%';
    d.metrics.append(
      el(
        'small',
        '覆盖率 ' +
          rate +
          ' · 候选 ' +
          s.candidateEntityCount +
          ' · 缺值 ' +
          s.issueCount +
          ' · 范围排除 ' +
          s.scopeExcludedCount +
          ' · 无启用项 ' +
          s.uncheckedNoRuleCount +
          ' · 零规则未识别 ' +
          s.uncheckedUnidentifiedCount +
          ' · 通用实例 ' +
          (s.genericEntityCount ?? 0) +
          ' · 未确认模板 ' +
          (s.unidentifiedTemplateCount ?? 0),
      ),
    );
  }
}

function matchesIssue(e: FailedEntity, query: string, lookup: EvidenceLookup) {
  const hit = (text?: string | null) => text?.toLocaleLowerCase().includes(query);
  return (
    !query ||
    hit(e.identity.displayName) ||
    hit(e.identity.displayTypeName) ||
    hit(e.identity.id) ||
    e.issues.some(
      (i) =>
        hit(i.item) ||
        hit(i.issueId) ||
        hit(i.ruleId) ||
        hit(i.subject?.id) ||
        hit(i.subject?.name) ||
        i.subject?.sourceIds.some(hit) ||
        lookup(i).some(hit),
    )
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
  recognitionEvidence(d, report);
  const lookup = evidenceLookup(report);
  const search = el('input');
  search.type = 'search';
  search.placeholder = '搜索实体、部件、属性、规则或来源';
  search.setAttribute('aria-label', search.placeholder);
  if (report.failedEntities.length) d.filters.append(search);
  d.tabs.append(button('导出 JSON', () => exportReport(report)));
  const refresh = reviewTabs(d, report, search, () =>
    componentView(d, report, actions.locate, () => canLocateReport(report, current)),
  );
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
      problemTable(
        rows,
        offset,
        presence,
        actions.locate,
        canLocateReport(report, current),
        lookup,
      ),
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
    rows = sorted.filter((e) => matchesIssue(e, query, lookup));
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

function recognitionEvidence(d: Dialog, report: ValidationReport) {
  const records = report.lineRecognition;
  if (!records?.length) return;
  const groups = recognitionGroups(records);
  const details = el('details'),
    search = el('input'),
    list = el('div');
  const summary = el('summary', '线路识别依据 · ' + records.length + ' 项');
  details.append(
    summary,
    el('p', [...groups].map(([k, v]) => k + ' ' + v).join(' · ')),
    search,
    list,
  );
  search.placeholder = '搜索标识、槽位、物理来源或代码';
  let offset = 0;
  function draw() {
    if (!details.open) return;
    const q = search.value.trim().toLowerCase();
    const rows = q ? records!.filter((r) => JSON.stringify(r).toLowerCase().includes(q)) : records!;
    list.replaceChildren();
    for (const r of rows.slice(offset, offset + pageSize)) {
      const f = r.feature;
      const placement =
        r.installation === 'underground' ? '地下' : r.installation ? '敷设方式未定' : '';
      list.append(
        el(
          'p',
          [
            r.id,
            r.status,
            r.source,
            r.slot,
            r.expected,
            ...(r.types ?? []),
            ...(r.models ?? []),
            r.family,
            ...(r.familySources ?? []),
            placement,
            f?.source,
            f?.code,
            f?.label,
            f?.conflict ? '证据冲突' : '',
          ]
            .filter(Boolean)
            .join(' · '),
        ),
      );
    }
    const prev = button('上一页', () => {
        offset -= pageSize;
        draw();
      }),
      next = button('下一页', () => {
        offset += pageSize;
        draw();
      });
    prev.disabled = offset === 0;
    next.disabled = offset + pageSize >= rows.length;
    list.append(prev, el('span', '共 ' + rows.length + ' 项'), next);
  }
  search.oninput = () => {
    offset = 0;
    draw();
  };
  details.ontoggle = draw;
  d.filters.append(details);
}

type ReviewTab = 'issues' | 'conditions' | 'values' | 'components' | 'preview';
function reviewTabs(
  d: Dialog,
  report: ValidationReport,
  search: HTMLInputElement,
  createComponents: () => ReturnType<typeof componentView>,
) {
  const checks = report.applicability?.rows ?? [],
    values = report.valueReview?.rows ?? [];
  let active: ReviewTab = 'issues',
    offset = 0;
  let showComponents: ReturnType<typeof componentView> | undefined;
  const locations = new Map(report.locations.map((v) => [v.locationId, v]));
  let draw: () => void;
  const choose = (key: typeof active) => {
    active = key;
    offset = 0;
    search.value = '';
    search.dispatchEvent(new Event('input'));
  };
  addReviewTabs(d, search, checks.length, values.length, choose, report.componentReview);
  let lastQuery = '';
  return (render: () => void) => {
    draw = render;
    if (active === 'issues') return false;
    const query = search.value.trim().toLowerCase();
    if (lastQuery !== query) {
      lastQuery = query;
      offset = 0;
    }
    if (active === 'components' || active === 'preview') {
      showComponents ??= createComponents();
      showComponents(active === 'preview', query, offset, (n) => {
        offset = n;
        draw();
      });
      return true;
    }
    const source = active === 'values' ? values : checks;
    const rows = source.filter(
      (r) =>
        !query ||
        [r.field, r.reason, r.ownerId, r.entityId, r.ruleId].some((v) =>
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
      list.append(advisoryRow(r, locations));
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

function recognitionGroups(records: NonNullable<ValidationReport['lineRecognition']>) {
  const groups = new Map<string, number>();
  for (const r of records) {
    const key = r.feature
      ? '代码 ' +
        r.feature.code +
        ' ' +
        (r.feature.label ?? '扩展或未收录') +
        (r.feature.conflict ? '（冲突）' : '')
      : r.status === 'generic'
        ? r.level === 'instance'
          ? '通用实例'
          : '通用模板'
        : r.status;
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  return groups;
}

function addReviewTabs(
  d: Dialog,
  search: HTMLInputElement,
  conditions: number,
  values: number,
  choose: (key: ReviewTab) => void,
  review: ValidationReport['componentReview'],
) {
  if (conditions || values || review) {
    if (!search.isConnected) d.filters.append(search);
    d.tabs.append(button('属性缺值', () => choose('issues')));
    if (review) d.tabs.append(button('部件覆盖 ' + review.rows.length, () => choose('components')));
    if (review?.trial.components)
      d.tabs.append(button('机构箱试算 ' + review.trial.components, () => choose('preview')));
    if (conditions) d.tabs.append(button('条件复核 ' + conditions, () => choose('conditions')));
    if (values) d.tabs.append(button('值型提示 ' + values, () => choose('values')));
  }
}

type AdvisoryRow =
  | NonNullable<ValidationReport['valueReview']>['rows'][number]
  | NonNullable<ValidationReport['applicability']>['rows'][number];
function advisoryRow(
  r: AdvisoryRow,
  locations: Map<string, ValidationReport['locations'][number]>,
) {
  const li = el('li');
  const state =
    'evidence' in r
      ? { applicable: '适用', pending: '待判', 'not-applicable': '建议不适用' }[r.state]
      : '值型待核';
  li.append(
    el('strong', r.field + ' · ' + state),
    el(
      'div',
      r.reason + ' · ' + r.ruleId + ('expected' in r && r.expected ? ' · 约定 ' + r.expected : ''),
    ),
    el('div', '直接对象 ' + r.entityId + ' · 所属实例 ' + r.ownerId),
  );
  for (const a of 'evidence' in r ? r.evidence : [r]) {
    const loc = locations.get(a.locationId);
    li.append(
      el(
        'div',
        [loc?.path, loc?.address.section, loc?.address.line, evidenceValue(a.raw)]
          .filter(Boolean)
          .join(' · '),
      ),
    );
  }
  return li;
}
