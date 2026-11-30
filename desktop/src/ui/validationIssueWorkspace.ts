import { ValidationModelTree } from './validationModelTree.js';
import { button, el, type createValidationDialog } from './validationReportDialog.js';
import {
  canLocateReport,
  matchReport,
  type EntityIssue,
  type FailedEntity,
  type FailureKind,
  type IssueReport,
  type ReportSource,
} from '../shared/validationReport.js';
import type { ReportPanelActions } from './validationReportPanel.js';
type Dialog = ReturnType<typeof createValidationDialog>;
const kinds: Record<FailureKind, string> = {
  RULE_VIOLATION: '工程不符合',
  IDENTITY_UNRESOLVED: '实体未识别',
  SOURCE_AMBIGUOUS: '来源歧义',
  EVIDENCE_UNAVAILABLE: '证据不足',
  APPLICABILITY_UNRESOLVED: '条件未确定',
  RULE_COVERAGE_GAP: '规则覆盖缺口',
};
const dimensions: Record<string, string> = {
  attribute: '属性粒度',
  geometry: '几何粒度',
  identity: '实体识别',
};
const levels: Record<string, string> = { instance: '实例', template: '模板', component: '部件' };
const value = (v: unknown) =>
  v == null ? '未提供' : typeof v === 'string' ? v : JSON.stringify(v);
const priority: FailureKind[] = [
  'RULE_VIOLATION',
  'SOURCE_AMBIGUOUS',
  'EVIDENCE_UNAVAILABLE',
  'IDENTITY_UNRESOLVED',
  'APPLICABILITY_UNRESOLVED',
  'RULE_COVERAGE_GAP',
];
function orderEntities(entities: FailedEntity[], tree: ValidationModelTree) {
  const byName = new Intl.Collator('zh-CN', { numeric: true });
  return entities
    .map((entity) => ({
      entity,
      path: tree.order(entity),
      rank: Math.min(...entity.failureKinds.map((k) => priority.indexOf(k))),
    }))
    .sort(
      (a, b) =>
        a.path.localeCompare(b.path) ||
        a.rank - b.rank ||
        byName.compare(a.entity.identity.displayName, b.entity.identity.displayName),
    )
    .map(({ entity }) => entity);
}
function select(label: string, choices: Record<string, string>, change: () => void) {
  const control = el('select');
  control.setAttribute('aria-label', label);
  control.add(new Option(label, ''));
  for (const [key, text] of Object.entries(choices)) control.add(new Option(text, key));
  control.onchange = change;
  return control;
}
function metric(label: string, count: number, accent: string) {
  const box = el('div');
  box.className = 'issue-metric ' + accent;
  box.append(el('span', label), el('strong', String(count)));
  return box;
}
function fold(label: string, ...children: HTMLElement[]) {
  const d = el('details');
  d.append(el('summary', label), ...children);
  return d;
}
function pageBar(start: number, total: number, size: number, move: (n: number) => void) {
  const box = el('div');
  box.className = 'issue-pages';
  const back = button('上一页', () => move(start - size)),
    next = button('下一页', () => move(start + size));
  back.disabled = !start;
  next.disabled = start + size >= total;
  box.append(
    back,
    el(
      'span',
      total ? String(Math.floor(start / size) + 1) + ' / ' + Math.ceil(total / size) : '0 / 0',
    ),
    next,
  );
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

export function mountIssueWorkspace(
  dialog: Dialog,
  report: IssueReport,
  source: ReportSource | null,
  actions: ReportPanelActions,
) {
  return new IssueWorkspace(dialog, report, source, actions);
}

class IssueWorkspace {
  private readonly locations;
  private readonly references;
  private readonly entities;
  private readonly modelTree: ValidationModelTree;
  private selected: FailedEntity | undefined;
  private filtered: FailedEntity[];
  private readonly ordered: FailedEntity[];
  private tab = '问题清单';
  private offset = 0;
  private issueOffset = 0;
  private diagnosticOffset = 0;
  private readonly search = el('input');
  private readonly kind = select('全部问题类型', kinds, () => this.refilter());
  private readonly dimension = select('全部维度', dimensions, () => this.refilter());
  private readonly nav = el('aside');
  private readonly detail = el('article');
  constructor(
    private readonly d: Dialog,
    private readonly report: IssueReport,
    private current: ReportSource | null,
    private readonly actions: ReportPanelActions,
  ) {
    d.panel.dataset.version = '2';
    d.list.className = 'validation-results issue-workspace';
    this.locations = new Map(report.locations.map((l) => [l.locationId, l]));
    this.references = new Map(report.references.map((r) => [r.referenceId, r]));
    this.entities = new Map(report.failedEntities.map((e) => [e.entityKey, e]));
    this.modelTree = new ValidationModelTree(report.modelHierarchy ?? []);
    this.ordered = orderEntities(report.failedEntities, this.modelTree);
    this.selected = this.ordered[0];
    this.filtered = this.ordered;
    this.search.type = 'search';
    this.search.placeholder = '搜索实体名称、类型或工程编码';
    this.search.setAttribute('aria-label', '搜索问题实体');
    this.search.oninput = () => this.refilter();
    const s = report.summary;
    d.metrics.replaceChildren(
      metric('通过实体', s.passedEntityCount, 'pass'),
      metric('不通过实体', s.failedEntityCount, 'fail'),
      metric(report.assessment ? '缺失属性项' : '问题总数', s.issueCount, 'issue'),
      ...(report.assessment
        ? [
            metric('来源不足', s.incompleteEntityCount ?? 0, 'identity'),
            metric('无适用检查', s.uncheckedEntityCount ?? 0, 'identity'),
          ]
        : []),
      metric('未识别实体', s.unidentifiedEntityCount, 'identity'),
    );
    d.info.replaceChildren(
      el(
        'summary',
        (report.runStatus === 'COMPLETE'
          ? '执行完成'
          : report.runStatus === 'PARTIAL'
            ? '部分执行'
            : '执行失败') + ' · 报告信息',
      ),
      el('p', report.input.path),
      el('p', '规则版本　' + report.ruleSet.version),
    );
    this.source(current);
  }
  source(next: ReportSource | null) {
    this.current = next;
    this.d.badge.textContent = matchReport(this.report, next);
    this.d.badge.dataset.matched = String(canLocateReport(this.report, next));
    this.render();
  }
  private matches = (i: EntityIssue) =>
    (!this.kind.value || this.kind.value === i.failureKind) &&
    (!this.dimension.value || this.dimension.value === i.dimension);
  private refilter() {
    const text = this.search.value.trim().toLocaleLowerCase();
    this.filtered = this.ordered.filter(
      (e) =>
        e.issues.some(this.matches) &&
        [e.identity.displayName, e.identity.displayTypeName, e.identity.id].some((v) =>
          v.toLocaleLowerCase().includes(text),
        ),
    );
    if (!this.selected || !this.filtered.includes(this.selected)) this.selected = this.filtered[0];
    this.offset = this.issueOffset = 0;
    this.render();
  }
  private choose(e: FailedEntity) {
    this.selected = e;
    this.issueOffset = 0;
    this.render();
  }
  private position(e: FailedEntity, id?: string) {
    const l = id ? this.locations.get(id) : undefined;
    const primary =
      !id && e.identity.locationIds.length === 1
        ? this.locations.get(e.identity.locationIds[0])
        : l;
    const b = button(l ? '定位 ' + l.path.split(/[\\/]/).pop() : '定位模型', () =>
      this.actions.locate(
        {
          id: e.identity.id,
          level: e.identity.level,
          name: e.identity.displayName,
          sourceIds: e.identity.sourceIds,
          devices: e.relationships.relatedInstances,
        },
        primary,
      ),
    );
    b.disabled = !canLocateReport(this.report, this.current);
    return b;
  }
  private issueRow(e: FailedEntity, i: EntityIssue) {
    const card = el('section');
    card.className = 'issue-row';
    card.dataset.kind = i.failureKind;
    const heading = el('div');
    heading.append(
      el('span', kinds[i.failureKind]),
      el('strong', i.item),
      el('small', dimensions[i.dimension] ?? i.dimension),
    );
    card.append(heading, el('p', i.message));
    if (i.subject)
      card.append(
        el(
          'p',
          (levels[i.subject.level] ?? i.subject.level) + ' · ' + (i.subject.name ?? '未命名'),
        ),
      );

    const more: HTMLElement[] = [
      el('p', '期望　' + value(i.expected)),
      el('p', '实际　' + value(i.actual)),
    ];
    if (i.subject)
      more.push(
        el('p', '检查目标 ID　' + i.subject.id),
        ...i.subject.sourceIds.map((source) => el('p', source)),
      );
    if (i.sourceRef)
      more.push(
        el(
          'p',
          i.sourceRef.workbook + ' · ' + i.sourceRef.sheet + ' · 第 ' + i.sourceRef.row + ' 行',
        ),
      );
    for (const x of i.requirements ?? []) more.push(el('p', x.item + ' · 第 ' + x.row + ' 行'));
    for (const x of i.evidence)
      more.push(
        el('p', [x.key, x.raw, x.unit].filter(Boolean).join(' ')),
        this.position(e, x.locationId),
      );
    for (const id of i.referenceIds) {
      const ref = this.references.get(id);
      if (ref) for (const candidate of ref.toLocationIds) more.push(this.position(e, candidate));
    }
    for (const instance of i.relatedInstances ?? [])
      more.push(el('p', '关联塔位／实例　' + (instance.name ?? instance.id)));
    if (i.ruleId) more.push(el('code', i.ruleId));
    card.append(fold('依据与证据', ...more));
    return card;
  }
  private displayEntity(e: FailedEntity) {
    const h = el('header'),
      titles = el('div');
    titles.append(
      el('h3', e.identity.displayName),
      el('p', [e.identity.displayTypeName, levels[e.identity.level]].join('　·　')),
    );
    if (e.missingAttributes?.length)
      titles.append(el('p', '缺失属性：' + e.missingAttributes.join('、')));
    h.append(titles, this.position(e));
    this.detail.append(h);
    for (const path of this.modelTree.labels(e)) {
      const label = el('p', path);
      label.className = 'issue-model-location';
      this.detail.append(label);
    }
    if (e.relationships.parentName) {
      const parent = this.entities.get(e.relationships.parentEntityKey ?? '');
      this.detail.append(
        parent
          ? button('所属设备　' + e.relationships.parentName, () => this.choose(parent))
          : el('p', '所属设备　' + e.relationships.parentName),
      );
    }
    const tech: HTMLElement[] = [
      el('p', '实体 ID　' + e.identity.id),
      el('p', '标准类型　' + (e.identity.entityTypeId ?? '未识别')),
      ...e.identity.sourceIds.map((s) => el('p', s)),
      ...e.identity.locationIds.map((l) => this.position(e, l)),
    ];
    for (const i of e.relationships.relatedInstances) {
      const b = button('关联实例　' + (i.name ?? i.id), () =>
        this.actions.locate({
          id: i.id,
          name: i.name,
          level: 'instance',
          devices: [i],
          sourceIds: i.sourcePath ? [i.sourcePath] : [],
        }),
      );
      b.disabled = !canLocateReport(this.report, this.current);
      tech.push(b);
    }
    this.detail.append(fold('技术来源与关联实例', ...tech));
    const issues = e.issues.filter(this.matches);
    this.detail.append(el('h4', '发现的问题（' + issues.length + '）'));
    this.detail.append(
      ...issues.slice(this.issueOffset, this.issueOffset + 20).map((i) => this.issueRow(e, i)),
    );
    if (issues.length > 20)
      this.detail.append(
        pageBar(this.issueOffset, issues.length, 20, (n) => {
          this.issueOffset = n;
          this.render();
        }),
      );
  }
  private listView() {
    if (this.search.parentNode !== this.d.filters)
      this.d.filters.replaceChildren(this.search, this.kind, this.dimension);
    this.nav.replaceChildren(el('h3', '不通过实体（' + this.filtered.length + '）'));
    this.detail.replaceChildren();
    this.nav.append(
      this.modelTree.render(this.filtered.slice(this.offset, this.offset + 40), (e) => {
        const b = button('', () => this.choose(e));
        b.className = 'issue-entity-choice';
        b.setAttribute('aria-pressed', String(this.selected === e));
        b.append(
          el('strong', e.identity.displayName),
          el(
            'span',
            e.missingAttributes?.join('、') ??
              e.identity.displayTypeName + ' · ' + e.issues.length + ' 项问题',
          ),
        );
        return b;
      }),
    );
    if (this.filtered.length > 40)
      this.nav.append(
        pageBar(this.offset, this.filtered.length, 40, (n) => {
          this.offset = n;
          this.choose(this.filtered[n]);
        }),
      );
    if (this.selected) this.displayEntity(this.selected);
    else
      this.detail.append(
        el('h3', this.report.failedEntities.length ? '没有匹配的实体' : '本次范围没有不通过实体'),
      );
    this.d.list.replaceChildren(this.nav, this.detail);
  }
  private render() {
    this.d.list.replaceChildren();
    this.d.list.dataset.tab = this.tab;
    this.d.tabs.replaceChildren(
      ...['问题概览', '问题清单', '技术诊断'].map((t) => {
        const b = button(t, () => {
          this.tab = t;
          this.render();
        });
        b.setAttribute('aria-pressed', String(this.tab === t));
        return b;
      }),
      button('导出 JSON', () => exportReport(this.report)),
    );
    if (this.tab === '问题清单') return this.listView();
    this.d.filters.replaceChildren();
    if (this.tab === '技术诊断') {
      const section = el('section');
      section.append(el('h3', '读取与执行诊断（' + this.report.diagnostics.length + '）'));
      for (const row of this.report.diagnostics.slice(
        this.diagnosticOffset,
        this.diagnosticOffset + 40,
      ))
        section.append(
          fold(
            row.message,
            el('code', row.code),
            ...row.locationIds.map((id) => el('p', this.locations.get(id)?.path ?? id)),
          ),
        );
      if (this.report.diagnostics.length > 40)
        section.append(
          pageBar(this.diagnosticOffset, this.report.diagnostics.length, 40, (n) => {
            this.diagnosticOffset = n;
            this.render();
          }),
        );
      this.d.list.append(section);
      return;
    }
    const s = this.report.summary,
      box = el('section');
    box.append(el('h3', '问题分布'));
    for (const [k, label] of Object.entries(kinds)) {
      const n = this.report.failedEntities.reduce(
        (sum, e) => sum + e.issues.filter((i) => i.failureKind === k).length,
        0,
      );
      if (n)
        box.append(
          button(label + '　' + n, () => {
            this.tab = '问题清单';
            this.kind.value = k;
            this.refilter();
          }),
        );
    }
    box.append(
      el(
        'p',
        this.report.assessment
          ? '本次按当前设计阶段检查属性是否已填写。'
          : '本次检查 ' +
              s.candidateEntityCount +
              ' 个候选实体，执行 ' +
              s.checkedRuleCount +
              ' 次规则检查。',
      ),
    );
    this.d.list.append(box);
  }
}
