import type {
  EngineeringInspectorInput,
  InspectorPart,
} from '../services/engineering/engineeringInspectorModel.js';

function itemsButton(part: InspectorPart, open: (part: InspectorPart) => void) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'engineering-part';
  button.textContent = part.label;
  const detail = [
    part.role && !part.label.includes(part.role) && part.role,
    part.discipline,
    part.code,
    part.note,
  ]
    .filter(Boolean)
    .join(' · ');
  if (detail) {
    const small = document.createElement('small');
    small.textContent = detail;
    button.append(small);
  }
  button.addEventListener('click', () => open(part));
  return button;
}

function phaseSelector(rows: readonly InspectorPart[]) {
  const select = document.createElement('select');
  select.setAttribute('aria-label', '筛选相别');
  select.add(new Option('全部相别', ''));
  for (const phase of ['A', 'B', 'C', 'ABC']) {
    const count = rows.filter((r) => r.phase === phase).length;
    if (count)
      select.add(new Option((phase === 'ABC' ? '三相' : phase + '相') + ' · ' + count, phase));
  }
  return select;
}

function match(part: InspectorPart, phase: string, term: string) {
  if (phase && part.phase !== phase) return false;
  return (
    !term ||
    [part.label, part.code, part.parent, part.role, part.discipline].some((s) =>
      s?.toLowerCase().includes(term),
    )
  );
}

function section(
  title: string,
  rows: readonly InspectorPart[],
  open: (part: InspectorPart) => void,
) {
  const box = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = title + ' · ' + rows.length;
  box.append(summary);
  box.addEventListener('toggle', () => {
    if (!box.open || box.childElementCount > 1) return;
    const search = document.createElement('input');
    search.type = 'search';
    search.placeholder = '查找名称、专业、相别或编码';
    search.setAttribute('aria-label', '查找' + title);
    search.className = 'props-search';
    const phases = phaseSelector(rows);
    const list = document.createElement('div');
    const more = document.createElement('button');
    more.type = 'button';
    more.textContent = '显示更多';
    more.className = 'prop-ref-link';
    let limit = 60;
    const render = () => {
      const filter = search.value.trim().toLowerCase();
      list.replaceChildren();
      const groups = new Map<string, HTMLElement>();
      let count = 0;
      for (const part of rows) {
        if (!match(part, phases.value, filter)) continue;
        if (++count > limit) break;
        const key = part.parentPartId ?? '';
        let group = groups.get(key);
        if (!group) {
          group = document.createElement('div');
          if (part.parent) {
            const heading = document.createElement('strong');
            heading.textContent = part.parent;
            group.append(heading);
          }
          list.append(group);
          groups.set(key, group);
        }
        group.append(itemsButton(part, open));
      }
      if (!count) list.textContent = '无匹配部件';
      more.hidden = count <= limit;
    };
    const reset = () => {
      limit = 60;
      render();
    };
    search.addEventListener('input', reset);
    phases.addEventListener('change', reset);
    more.addEventListener('click', () => {
      limit += 60;
      render();
    });
    if (rows.length > 6) box.append(search);
    if (phases.length > 1) box.append(phases);
    box.append(list, more);
    render();
  });
  return box;
}

function mountLinks(host: HTMLElement, input: EngineeringInspectorInput) {
  const external = input.assemblyParent;
  if (external) {
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'prop-ref-link';
    link.textContent = '上级装配 · ' + external.label;
    link.addEventListener('click', () => input.onSource(external.sourceId));
    host.append(link);
  }
  const parent = input.memberInfo;
  if (parent?.parentId) {
    const up = document.createElement('button');
    up.type = 'button';
    up.className = 'prop-ref-link';
    up.textContent = '上级 · ' + parent.parent;
    up.addEventListener('click', () => input.onSource(parent.parentId!));
    host.append(up);
  }
  if (!input.logical?.length) return;
  const box = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = '接线与间隔 · ' + input.logical.length;
  box.append(summary);
  box.open = input.logical.length === 1;
  for (const link of input.logical) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'engineering-part';
    button.textContent = link.label;
    button.addEventListener('click', link.open);
    box.append(button);
  }
  host.append(box);
}

export function mountParts(input: EngineeringInspectorInput) {
  const host = document.getElementById('engineering-parts');
  if (!host) return;
  mountLinks(host, input);
  if (!input.parts) return;
  const groups = new Map<string, InspectorPart[]>([
    ['功能装置', []],
    ['部件', []],
    ['关联装配', []],
  ]);
  for (const part of input.parts)
    groups.get(part.linked ? '关联装配' : part.functional ? '功能装置' : '部件')!.push(part);
  const open = (part: InspectorPart) => {
    if (part.linked && part.ownerId && input.onRelatedOwner) input.onRelatedOwner(part.ownerId);
    else input.onSource(part.sourceId);
  };
  for (const [title, parts] of groups) if (parts.length) host.append(section(title, parts, open));
}
