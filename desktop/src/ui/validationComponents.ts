import { button, el, type createValidationDialog } from './validationReportDialog.js';
import type {
  ComponentReview,
  ComponentReviewRow as Row,
  ValidationReport,
} from '../shared/validationReport.js';
import type { ReportPanelActions } from './validationReportPanel.js';

const status = {
  checked: '已实检',
  hostMismatch: '宿主未命中',
  untyped: '校核类型未定',
  noRule: '无适用规则',
  blocked: '来源受阻',
  excluded: '范围排除',
  unowned: '无所属整体',
};
const roles = {
  mainBlade: '主刀',
  earthBlade: '地刀',
  breaker: '断路器',
  unknown: '未区分机构',
  conflict: '角色冲突',
};
const why: Record<string, string> = {
  owner: '整件类型不适用',
  parent: '直接父件不符',
  ancestor: '祖先不符',
  role: '功能角色不明确或不符',
  path: '装配链不完整',
  phase: '相别冲突',
  source: '来源不完整',
  stage: '阶段不适用',
  noComponentRule: '未配置组件规则',
  scope: '专业范围排除',
  filter: '类型筛选排除',
  ownerMissing: '所属整体缺失',
  typeMissing: '无确认的校核类型',
};
const states = { present: '有值', missing: '未取到值', incomplete: '证据不完整' };
type Dialog = ReturnType<typeof createValidationDialog>;
type Rule = ComponentReview['rules'][number];

function description(r: Row, parents: Map<string, Row>) {
  const parent = r.parentId && parents.get(r.parentId);
  const host = (parent && parent.name) || r.ownerName;
  const prefix = host && host + ' · ';
  const local = prefix && r.name.startsWith(prefix) ? r.name.slice(prefix.length) : r.name;
  const role = r.role && roles[r.role];
  const phase = r.phase === 'conflict' ? '相别冲突' : r.phase && r.phase + '相';
  return [
    r.ownerName,
    parent && parent.name !== r.ownerName && parent.name,
    local,
    role && !local.includes(role) && role,
    phase && !local.includes(phase) && phase,
  ]
    .filter(Boolean)
    .join(' › ');
}

function evidence(
  r: Row,
  rules: Map<string, Rule>,
  locations: Map<string, ValidationReport['locations'][number]>,
) {
  const info = el('details'),
    heading = el('summary', '查看依据');
  info.append(heading);
  info.ontoggle = () => {
    if (!info.open || info.childElementCount > 1) return;
    info.append(el('div', '本件 ' + r.id));
    for (const path of r.paths) info.append(el('div', path));
    const show = (id: string, verdict: string) => {
      const rule = rules.get(id);
      if (rule)
        info.append(
          el(
            'div',
            [rule.sheet + ' 第 ' + rule.row + ' 行', verdict, rule.parentTypeId, id]
              .filter(Boolean)
              .join(' · '),
          ),
        );
    };
    for (const id of r.matched) show(id, '已执行');
    for (const x of r.skipped) show(x.ruleId, why[x.reason] ?? x.reason);
    if (r.preview && 'reason' in r.preview)
      info.append(el('div', '未试算 · ' + why[r.preview.reason]));
    const ids = [...(r.roleLocationIds ?? [])];
    if (r.preview && 'fields' in r.preview) {
      for (const f of r.preview.fields) {
        info.append(
          el(
            'div',
            [r.preview.sheet + ' 第 ' + f.row + ' 行', f.key, states[f.state], f.values?.join('、')]
              .filter(Boolean)
              .join(' · '),
          ),
        );
        ids.push(...f.locationIds);
      }
    }
    for (const id of new Set(ids)) {
      const loc = locations.get(id);
      if (loc)
        info.append(
          el(
            'div',
            [
              loc.path,
              loc.address.section,
              loc.address.field,
              loc.address.line && '第 ' + loc.address.line + ' 行',
            ]
              .filter(Boolean)
              .join(' · '),
          ),
        );
    }
  };
  return info;
}

function summary(r: Row, preview: boolean) {
  if (preview && r.preview && 'fields' in r.preview)
    return r.preview.fields.map((f) => f.key + ' ' + states[f.state]).join(' · ');
  if (r.matched.length) return '已执行 ' + r.matched.length + ' 项';
  return r.reason ? (why[r.reason] ?? status[r.status]) : status[r.status];
}

export function componentView(
  d: Dialog,
  report: ValidationReport,
  locate: ReportPanelActions['locate'],
  enabled: () => boolean,
) {
  const review = report.componentReview!;
  const names = new Map(review.rows.map((r) => [r.id, r]));
  const rules = new Map(review.rules.map((r) => [r.id, r]));
  const locations = new Map(report.locations.map((l) => [l.locationId, l]));
  const filter = coverageFilter(report);
  const trial = review.trial;
  const size = 50;
  return (preview: boolean, query: string, offset: number, move: (n: number) => void) => {
    const rows = review.rows.filter((r) => {
      if (
        preview ? !r.preview || !('fields' in r.preview) : filter.value && filter.value !== r.status
      )
        return false;
      if (!query) return true;
      return [
        description(r, names),
        r.id,
        r.ownerId,
        r.parentId,
        r.entityTypeId,
        status[r.status],
        ...r.matched,
        ...r.skipped.map((s) => s.ruleId),
        ...r.paths,
      ].some((x) => x?.toLowerCase().includes(query));
    });
    const intro = preview
      ? '仅供复核 · ' +
        trial.checked +
        ' 项中有值 ' +
        trial.present +
        '，未取到值 ' +
        trial.missing +
        '，证据不完整 ' +
        trial.incomplete
      : '按实际装配查看，未执行不等于缺值。';
    d.list.replaceChildren(el('p', intro));
    if (!preview) d.list.append(filter);
    filter.onchange = () => move(0);
    const list = el('ol');
    list.className = 'validation-component-results';
    list.start = offset + 1;
    for (const r of rows.slice(offset, offset + size)) {
      const li = el('li'),
        open = button('定位部件', () => {
          if (enabled())
            locate({
              id: r.id,
              level: 'component',
              name: r.name,
              sourceIds: r.sourceIds ?? [r.id],
              devices: [],
            });
        });
      open.disabled = !enabled();
      li.append(
        el('strong', description(r, names)),
        open,
        el('div', summary(r, preview)),
        evidence(r, rules, locations),
      );
      list.append(li);
    }
    d.list.append(list);
    const prev = button('上一页', () => move(offset - size)),
      next = button('下一页', () => move(offset + size));
    prev.disabled = !offset;
    next.disabled = offset + size >= rows.length;
    d.pager.replaceChildren(prev, el('span', '共 ' + rows.length + ' 项'), next);
  };
}

function coverageFilter(report: ValidationReport) {
  const filter = el('select');
  filter.setAttribute('aria-label', '筛选部件覆盖状态');
  filter.add(new Option('全部部件', ''));
  for (const [key, label] of Object.entries(status))
    filter.add(
      new Option(label + ' · ' + report.summary.componentCoverage?.[key as Row['status']], key),
    );
  return filter;
}
