import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppState } from '../../app/state.js';
import { extractEngineeringSourceGraph } from '@gim/gim-sdk/source';
import {buildTestEngineeringSources} from '@tests/sdk-source-fixtures';
import type { CbmNode } from '../../gim/types.js';
import { projectEngineeringNavigation } from '@gim/gim-sdk/projection';

const states: AppState[] = [];
function newState(): AppState {
  const state = new AppState();
  states.push(state);
  return state;
}
afterEach(async () => {
  for (const state of states.splice(0)) state.invalidatePendingLoads();
  await vi.dynamicImportSettled();
});

async function fixture() {
  const files: Record<string, string> = {
    'project.cbm': 'SUBSYSTEM0=unit.cbm',
    'unit.cbm': 'ENTITYNAME=F2System\nOBJECTMODELPOINTER=body.dev\nNAME=主变系统',
    'body.dev': 'TYPE=OilImmersedTransformer\nPURPOSE=主变\nSYMBOLNAME=1号主变压器\nSUBDEVICE0=box.dev\nSUBDEVICE1=radiator.dev',
    'box.dev': 'TYPE=MeasurementAndControlCabinet\nOBJECTROLE=independent\nSYMBOLNAME=1号主变测控柜', 'radiator.dev': 'TYPE=Radiator\nSYMBOLNAME=散热器',
  };
  const graph = await extractEngineeringSourceGraph({ paths: Object.keys(files), readText: async p => files[p] });
  const state = newState(); state.activateProject(1, 'package'); state.currentProjectType = 'substation';
  const built = buildTestEngineeringSources('package', graph, [], []);
  state.engineering.sources = built.sources; state.engineering.snapshot = built.snapshot; state.engineering.status = 'ready';
  state.engineering.navigation = projectEngineeringNavigation(built.sources, built.snapshot);
  state.projectName = '测试变电工程';
  const node = (path: string, children: CbmNode[] = []): CbmNode => ({ path, children, rawProperties: {}, name: path, entityName: 'F4System', famPath: '', devPath: '', ifcFile: '', ifcGuid: '', classifyName: '', transformMatrix: '', systemNames: [], devSymbolName: '', devType: '', devExpanded: false });
  state.currentCbmTree = node('project.cbm', [node('unit.cbm')]);
  return { state, graph, main: built.snapshot.entities.find(e => e.category === 'E01')!, box: built.snapshot.entities.find(e => e.category === 'E17')! };
}
beforeEach(() => {
  vi.resetModules(); HTMLElement.prototype.scrollIntoView = vi.fn();
  document.body.innerHTML = '<div id="cbm-tree-panel" class="tab-panel"></div><aside id="props-drawer"><div id="props-drawer-body"></div></aside><button id="btn-close-props"></button><button id="btn-export-props"></button>';
});
const search = (value: string) => { const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!; input.value = value; input.dispatchEvent(new Event('input')); };
describe('engineering composition and provenance navigation', () => {
  it.each(['inventory','composition'] as const)('shows members only in the selected entity inspector in %s, keeping whole ranges and provenance selectable',async mode=>{
    const f=await fixture(),data=f.state.engineering.navigation!,view=mode==='inventory'?data.inventory!:data.composition;
    f.state.viewState.mode=mode;
    for(const node of view.nodes.values())f.state.viewState.expanded[mode].add(node.key);
    const {renderEngineeringTree,syncEngineeringTreeSelection}=await import('../../app/composition/presentationBindings.js').then(({configurePresentation})=>{configurePresentation();return import('../engineeringTreeView.js');});
    renderEngineeringTree(f.state);
    const row=(id:string)=>[...document.querySelectorAll<HTMLElement>('.tree-row')].find(r=>r.dataset.nodePath===view.rowsByEntity.get(id)![0])!;
    const part=f.graph.records.find(r=>r.name==='散热器')!;
    expect([...view.nodes.values()].filter(n=>n.kind==='entity').every(n=>n.children.length===0)).toBe(true);
    expect([...document.querySelectorAll('.tree-label')].some(label=>label.textContent==='散热器')).toBe(false);
    row(f.main.id).click();await vi.dynamicImportSettled();
    await vi.waitFor(()=>expect(document.querySelector('.props-header')?.textContent).toBe(f.main.name));
    expect(document.getElementById('props-drawer-body')?.textContent).toContain('散热器');
    expect(f.state.selection.engineeringSelection?.sourceIds.has(part.id)).toBe(true);
    row(f.box.id).click();
    await vi.waitFor(()=>expect(document.querySelector('.props-header')?.textContent).toBe(f.box.name));
    expect(document.getElementById('props-drawer-body')?.textContent).not.toContain('散热器');
    const parent=view.nodes.get(view.nodes.get(view.rowsByEntity.get(f.box.id)![0])!.parent!)!;
    [...document.querySelectorAll<HTMLElement>('.tree-row')].find(r=>r.dataset.nodePath===parent.key)!.click();
    await vi.waitFor(()=>expect(document.querySelector('.props-header')?.textContent).toBe(parent.title));
    expect([...document.querySelectorAll('.props-section h3')].some(h=>h.textContent==='部件')).toBe(false);
    f.state.selection.beginSelection({kind:'engineering-source',key:part.id});syncEngineeringTreeSelection(f.state);
    expect(document.querySelector<HTMLElement>('.tree-row.selected')?.dataset.nodePath).toBe(view.rowsByEntity.get(f.main.id)![0]);
    document.querySelector<HTMLButtonElement>('[data-engineering-mode="source"]')!.click();
    expect(document.querySelector('.tree-row.selected')?.textContent).toContain('散热器');
  });
  it('shows only entities under four top-level inventory groups while preserving unresolved neutral diagnostics',async()=>{
    const raw:Record<string,string>={'project.cbm':'SUBSYSTEM0=body.cbm\nSUBSYSTEM1=neutral.cbm','body.cbm':'OBJECTMODELPOINTER=body.dev','body.dev':'TYPE=OilImmersedTransformer\nPURPOSE=主变\nSYMBOLNAME=主变压器',
      'neutral.cbm':'OBJECTMODELPOINTER=neutral.dev','neutral.dev':'TYPE=OpenGroundingEquipment/NeutralPointEquipment\nSYMBOLNAME=220kV中性点成套装置'};
    const graph=await extractEngineeringSourceGraph({paths:Object.keys(raw),readText:async p=>raw[p]}),built=buildTestEngineeringSources('p',graph,[],[]);
    const state=newState();state.activateProject(1,'p');state.currentProjectType='substation';state.engineering.sources=built.sources;state.engineering.snapshot=built.snapshot;
    state.engineering.navigation=projectEngineeringNavigation(built.sources,built.snapshot);state.viewState.mode='inventory';
    const inventory=state.engineering.navigation.inventory!;
    for(const node of inventory.nodes.values())if(node.kind==='group'||node.kind==='project')state.viewState.expanded.inventory.add(node.key);
    const {renderEngineeringTree}=await import('../../app/composition/presentationBindings.js').then(({configurePresentation}) => { configurePresentation(); return import('../engineeringTreeView.js'); });renderEngineeringTree(state);
    expect(inventory.nodes.get(inventory.rootKey)!.children.map(key=>inventory.nodes.get(key)!.title)).toEqual(['设备','材料','构件','其他']);
    expect([...inventory.nodes.values()].filter(n=>n.kind==='entity')).toHaveLength(1);
    expect(inventory.rowsByEntity.has(built.snapshot.pending[0].id)).toBe(false);
    expect(document.querySelector('.substation-nav-quality')?.textContent).toContain('待归集合 1');
    expect(state.engineering.navigation.metadata?.pendingWholes).toEqual(built.snapshot.pending);
  });
  it('renders inventory subtype groups with its own catalog search and selectable whole range',async()=>{
    const f=await fixture(),view=f.state.engineering.navigation!,inventory=view.inventory!,key=inventory.rowsByEntity.get(f.box.id)![0];
    let cursor:string|undefined=key;
    while(cursor){f.state.viewState.expanded.inventory.add(cursor);cursor=inventory.nodes.get(cursor)?.parent;}
    f.state.viewState.mode='inventory';const {renderEngineeringTree}=await import('../../app/composition/presentationBindings.js').then(({configurePresentation}) => { configurePresentation(); return import('../engineeringTreeView.js'); });renderEngineeringTree(f.state);
    const panel=document.getElementById('cbm-tree-panel')!;
    expect(panel.querySelector('.substation-nav-mode')?.nextElementSibling?.classList.contains('search-box-wrap')).toBe(true);
    const template=inventory.nodes.get(inventory.nodes.get(key)!.parent!)!;
    const group=inventory.nodes.get(template.parent!)!;
    expect(template.kind).toBe('template');expect(template.title).toBe('主变测控柜');
    expect(group.title).toBe('二次屏柜');
    expect(view.inventorySearch!.find(r=>r.key===f.box.id)?.subtitle).toBe('设备材料清册 / 设备 / 二次屏柜 / 主变测控柜');
    const item=[...document.querySelectorAll<HTMLElement>('.tree-row')].find(r=>r.dataset.nodePath===template.key)!;
    item.click();await vi.dynamicImportSettled();
    await vi.waitFor(()=>expect(f.state.selection.engineeringSelection?.ownerIds).toEqual(new Set([f.box.id])));
    expect(document.querySelector('.props-header')?.textContent).toBe('主变测控柜');
  });
  it('labels inferred composition rows without exposing projection basis',async()=>{
    const f=await fixture(),view=f.state.engineering.navigation!.composition,key=view.rowsByEntity.get(f.main.id)![0],node=view.nodes.get(key)!;
    f.state.viewState.mode='composition';
    node.inferred=true;
    let cursor:string|undefined=key;
    while(cursor){f.state.viewState.expanded.composition.add(cursor);cursor=view.nodes.get(cursor)?.parent;}
    const {renderEngineeringTree}=await import('../../app/composition/presentationBindings.js').then(({configurePresentation}) => { configurePresentation(); return import('../engineeringTreeView.js'); });renderEngineeringTree(f.state);
    const row=[...document.querySelectorAll<HTMLElement>('.tree-row')].find(r=>r.dataset.nodePath===key)!;
    expect(row.textContent).toContain('空间推断');row.click();
    await vi.dynamicImportSettled();
    await vi.waitFor(()=>expect(document.querySelector('.props-header')?.textContent).toBe(f.main.name));
    expect(f.state.selection.engineeringSelection?.ownerIds).toEqual(new Set([f.main.id]));
    expect(document.getElementById('props-drawer-body')?.textContent).not.toContain('投影依据');
  });
  it('keeps DEV F levels explicit and exposes the JSON export action', async () => {
    const f = await fixture(), { renderEngineeringTree } = await import('../../app/composition/presentationBindings.js').then(({configurePresentation}) => { configurePresentation(); return import('../engineeringTreeView.js'); });
    f.state.viewState.mode = 'source'; renderEngineeringTree(f.state);
    expect(document.body.textContent).toContain('DEV 轨道（F1 / F2 / F3 / F4）');
    expect([...f.state.engineering.navigation!.sourceNodes.values()].some(node => node.fLevel === 'F2' && node.documentPath === 'unit.cbm')).toBe(true);
    expect(document.querySelector('.substation-nav-export')?.textContent).toBe('导出 JSON');
  });
  it('distinguishes same-name cabinets by their engineering bay when searching an internal button', async () => {
    const raw: Record<string, string> = { 'project.cbm': 'SUBSYSTEM0=36.cbm\nSUBSYSTEM1=24.cbm',
      '36.cbm': 'SYSTEMNAME2=10kV系统\nSYSTEMNAME3=36S\nOBJECTMODELPOINTER=cabinet.dev',
      '24.cbm': 'SYSTEMNAME2=10kV系统\nSYSTEMNAME3=24S\nOBJECTMODELPOINTER=cabinet.dev',
      'cabinet.dev': 'TYPE=SwitchCabinet\nSYMBOLNAME=出线柜\nSUBDEVICE0=button.dev', 'button.dev': 'TYPE=Button\nSYMBOLNAME=按钮' };
    const graph = await extractEngineeringSourceGraph({ paths: Object.keys(raw), readText: async path => raw[path] });
    const built = buildTestEngineeringSources('package', graph, [], []), state = newState(); state.activateProject(1, 'package'); state.currentProjectType = 'substation';
    state.engineering.sources = built.sources; state.engineering.snapshot = built.snapshot; state.engineering.navigation = projectEngineeringNavigation(built.sources, built.snapshot);
    state.viewState.mode = 'composition';
    const { renderEngineeringTree } = await import('../../app/composition/presentationBindings.js').then(({configurePresentation}) => { configurePresentation(); return import('../engineeringTreeView.js'); }); renderEngineeringTree(state); search('按钮');
    const hits = [...document.querySelectorAll<HTMLElement>('[role="option"]')]; expect(hits).toHaveLength(2);
    expect(hits.map(hit => hit.textContent).join(' / ')).toContain('24S间隔');
    const target = hits.find(hit => hit.textContent?.includes('36S间隔'))!; expect(target.textContent).not.toContain('按钮'); target.click();
    await vi.dynamicImportSettled(); await vi.waitFor(() => expect(document.querySelector('.props-header')?.textContent).toBe('出线柜'));
    const occurrence = graph.cbmOccurrences.find(node => node.documentPath === '36.cbm')!.id;
    const selected = graph.records.filter(row => state.selection.engineeringSelection?.sourceIds.has(row.id));
    expect(selected).toHaveLength(2); expect(selected.every(row => row.devOccurrence?.cbmOccurrenceId === occurrence)).toBe(true);
    expect(state.engineering.snapshot?.entities).toHaveLength(2);
  });
  it('shows an unassigned declared building and opens its original statement without inventing a geometry range', async () => {
    const raw: Record<string,string> = { 'project.cbm': 'SUBSYSTEM0=building.cbm', 'building.cbm': 'SYSTEMNAME1=建筑物系统\nSYSTEMNAME2=生产建筑物\nSYSTEMNAME3=主控通信楼01' };
    const graph=await extractEngineeringSourceGraph({paths:Object.keys(raw),readText:async path=>raw[path]}), built=buildTestEngineeringSources('package',graph,[],[]);
    const state=newState();state.activateProject(1,'package');state.currentProjectType='substation';
    state.engineering.sources=built.sources;state.engineering.snapshot=built.snapshot;state.engineering.navigation=projectEngineeringNavigation(built.sources,built.snapshot);state.engineering.status='ready';
    state.viewState.mode='composition';
    const data=state.engineering.navigation.composition, building=[...data.nodes.values()].find(node=>node.title==='主控通信楼01')!;
    state.viewState.expanded.composition.add(data.rootKey);state.viewState.expanded.composition.add(building.parent!);
    const {renderEngineeringTree}=await import('../../app/composition/presentationBindings.js').then(({configurePresentation}) => { configurePresentation(); return import('../engineeringTreeView.js'); });renderEngineeringTree(state);
    const row=[...document.querySelectorAll<HTMLElement>('.tree-row')].find(row=>row.dataset.nodePath===building.key)!;
    expect(row.textContent).toContain('归属待确认');row.click();
    await vi.dynamicImportSettled();
    await vi.waitFor(()=>expect(document.querySelector('.props-header')?.textContent, state.selection.selectionMessage).toBe('主控通信楼01'));
    expect(document.body.textContent).toContain('当前分组暂无可用对象');
    expect((document.getElementById('engineering-fit') as HTMLButtonElement).disabled).toBe(true);
    expect((document.getElementById('engineering-isolate') as HTMLButtonElement).disabled).toBe(true);
    document.querySelector<HTMLElement>(`[data-node-path="${building.parent}"]`)!.click();
    await vi.waitFor(()=>expect(document.querySelector('.props-header')?.textContent).toBe('建筑工程'));
    expect((document.getElementById('engineering-fit') as HTMLButtonElement).disabled).toBe(true);
    expect((document.getElementById('engineering-isolate') as HTMLButtonElement).disabled).toBe(true);
    document.querySelector<HTMLElement>(`[data-node-path="${building.key}"]`)!.click();
    await vi.waitFor(()=>expect(document.querySelector('.props-header')?.textContent).toBe('主控通信楼01'));
    document.querySelector<HTMLButtonElement>('[data-itab="source"]')!.click();
    document.querySelector<HTMLButtonElement>('[data-engineering-declaration-index]')!.click();
    await vi.dynamicImportSettled();
    await vi.waitFor(()=>expect(state.viewState.mode).toBe('source'));
    expect(state.selection.selectionRequest?.target?.key).toBe('document:building.cbm');
  });
  it('reveals the last of 600 whole candidates through a bounded window and keeps keyboard focus on status-only updates', async () => {
    const raw: Record<string, string> = { 'project.cbm': Array.from({ length: 600 }, (_, i) => `SUBSYSTEM${i}=item${i}.cbm`).join('\n') };
    for (let i = 0; i < 600; i++) { raw[`item${i}.cbm`] = `OBJECTMODELPOINTER=item${i}.dev`; raw[`item${i}.dev`] = `SYMBOLNAME=钢梁${i}`; }
    const graph = await extractEngineeringSourceGraph({ paths: Object.keys(raw), readText: async path => raw[path] }), built = buildTestEngineeringSources('package', graph, [], []);
    const state = newState(); state.currentProjectType = 'substation'; state.engineering.snapshot = built.snapshot; state.engineering.sources = built.sources; state.engineering.navigation = projectEngineeringNavigation(built.sources, built.snapshot);
    state.viewState.mode = 'composition';
    const { renderEngineeringTree } = await import('../../app/composition/presentationBindings.js').then(({configurePresentation}) => { configurePresentation(); return import('../engineeringTreeView.js'); }); renderEngineeringTree(state);
    search('钢梁599'); document.querySelector<HTMLElement>('[role="option"]')!.click(); await vi.dynamicImportSettled();
    await vi.waitFor(() => expect(document.querySelector('.tree-row.selected')?.textContent).toContain('钢梁599'));
    const row = document.querySelector<HTMLElement>('.tree-row.selected')!;
    expect(document.querySelectorAll('.tree-row').length).toBeLessThanOrEqual(120);
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    const first = document.activeElement as HTMLElement; expect(first.dataset.nodePath).toBe(state.engineering.navigation.composition.rootKey);
    state.notifyEngineeringChanged(); expect(document.activeElement).toBe(first);
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(document.activeElement?.textContent).toContain('钢梁599');
  });
  it('offers three independent views while source facts are still preparing', async () => {
    const state = newState(); state.currentProjectType = 'substation';
    const { buildAndRenderCbmTree } = await import('../../app/composition/presentationBindings.js').then(({configurePresentation}) => { configurePresentation(); return import('../cbmTreeView.js'); }); buildAndRenderCbmTree(state, vi.fn());
    expect([...document.querySelectorAll('.substation-nav-mode-btn')].map(b => b.textContent)).toEqual(['清册', '工程', '来源']);
    expect(document.getElementById('cbm-tree-panel')?.firstElementChild?.classList.contains('substation-nav-mode')).toBe(true);
    expect(document.body.textContent).toContain('模型树加载中');
    document.querySelector<HTMLButtonElement>('[data-engineering-mode="source"]')!.click();
    expect(document.body.textContent).toContain('模型树加载中');
  });
  it('searches an internal source into its whole, then traces it to the actual assembly and back', async () => {
    const f = await fixture();
    const { buildAndRenderCbmTree } = await import('../../app/composition/presentationBindings.js').then(({configurePresentation}) => { configurePresentation(); return import('../cbmTreeView.js'); }); f.state.viewState.mode='composition'; buildAndRenderCbmTree(f.state, vi.fn());
    search('散热器'); const hits = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(hits).toHaveLength(1); expect(hits[0].textContent).toContain('主变压器'); hits[0].click();
    expect(f.state.selection.selectionRequest?.target).toEqual({ kind: 'engineering', key: f.main.id });
    await vi.dynamicImportSettled();
    await vi.waitFor(() => expect(document.querySelector('.props-header')?.textContent, f.state.selection.selectionMessage).toBe('1号主变压器'));
    expect([...document.querySelectorAll('.tree-row .tree-label')].some(row => row.textContent === '散热器')).toBe(false);
    const radiator = f.graph.records.find(r => r.name === '散热器')!;
    const source = [...document.querySelectorAll<HTMLButtonElement>('[data-engineering-source-index]')].find(b => b.textContent === '散热器')!; source.click();
    await vi.waitFor(() => expect(f.state.viewState.mode).toBe('source'));
    await vi.waitFor(() => expect(document.querySelector('.tree-row.selected')?.textContent).toContain('散热器'));
    await vi.waitFor(() => expect(document.querySelector('.props-header')?.textContent).toBe('散热器'));
    expect(f.state.selection.selectionRequest?.target).toEqual({ kind: 'engineering-source', key: radiator.id });
    document.getElementById('engineering-owner')!.click();
    await vi.waitFor(() => expect(document.querySelector('.props-header')?.textContent).toBe('1号主变压器'));
    expect(f.state.viewState.mode).toBe('composition');
    expect(f.state.engineering.snapshot?.entities).toHaveLength(2);
  });
  it('preserves an independent nested control cabinet and expanded rows when views refresh', async () => {
    const f = await fixture(), { renderEngineeringTree } = await import('../../app/composition/presentationBindings.js').then(({configurePresentation}) => { configurePresentation(); return import('../engineeringTreeView.js'); }); f.state.viewState.mode='composition'; renderEngineeringTree(f.state);
    search('测控柜'); document.querySelector<HTMLElement>('[role="option"]')!.click();
    await vi.waitFor(() => expect(document.querySelector('.props-header')?.textContent).toBe('1号主变测控柜'));
    expect(f.state.selection.engineeringSelection?.ownerIds).toEqual(new Set([f.box.id]));
    const expanded = [...f.state.viewState.expanded.composition];
    f.state.notifyEngineeringChanged();
    expect([...f.state.viewState.expanded.composition]).toEqual(expanded);
    expect(document.querySelector('.tree-row.selected')?.textContent).toContain('测控柜');
    const request = f.state.selection.selectionRequest!.id;
    document.querySelector<HTMLButtonElement>('[data-engineering-mode="source"]')!.click();
    document.querySelector<HTMLButtonElement>('[data-engineering-mode="composition"]')!.click();
    expect(f.state.selection.selectionRequest?.id).toBe(request);
    expect(document.querySelector<HTMLInputElement>('[role="combobox"]')?.value).toBe('测控柜');
  });
  it('reads all raw source lines by pages and rejects stale document page actions', async () => {
    const f = await fixture(), doc = f.graph.documents.find(d => d.path === 'unit.cbm')!;
    for (let i = 0; i < 450; i++) doc.rawLines.push(`原始字段${i}=值${i}`);
    const { inspectEngineeringDocument } = await import('../../app/composition/presentationBindings.js').then(({configurePresentation}) => { configurePresentation(); return import('../../services/engineering/engineeringSourceInspector.js'); });
    await inspectEngineeringDocument(f.state, doc.path);
    document.querySelector<HTMLButtonElement>('[data-itab="source"]')?.click();
    expect(document.querySelector('[data-itab-pane="source"]')?.textContent).toContain('原始字段0');
    const next = document.querySelector<HTMLButtonElement>('[data-itab-pane="source"] [data-source-page="1"]')!; next.click();
    expect(document.querySelector('[data-itab-pane="source"]')?.textContent).toContain('原始字段200');
    f.state.selection.beginSelection({ kind: 'engineering', key: f.main.id });
    const header = document.querySelector('.props-header')?.textContent; next.click();
    expect(document.querySelector('.props-header')?.textContent).toBe(header);
    expect(f.state.selection.selectionRequest?.target?.key).toBe(f.main.id);
  });
  it('inspects IFC space provenance without turning a building into an engineering entity', async () => {
    const f = await fixture(), { buildSubstationSpatialIndexFromTexts } = await import('../../app/composition/presentationBindings.js').then(({configurePresentation}) => { configurePresentation(); return import('../../gim/__tests__/ifcSpatialFixture.js'); });
    const spatial = buildSubstationSpatialIndexFromTexts([{ entry: { modelId: 'm', path: 'delivery.ifc', name: 'delivery' }, text: [
      "#1=IFCBUILDING('b',$,'主控楼',$,$,$,$,$,.ELEMENT.,$,$,$);", "#2=IFCWALL('w',$,'主控楼墙',$,$,$,$,$);", "#3=IFCRELCONTAINEDINSPATIALSTRUCTURE('r',$,$,$,(#2),#1);",
    ].join('\n') }], null);
    f.graph.ifcPaths.push('delivery.ifc');
    const built = buildTestEngineeringSources('package', f.graph, spatial.objects, spatial.models, spatial.nodes);
    f.state.engineering.sources = built.sources; f.state.engineering.snapshot = built.snapshot; f.state.engineering.navigation = projectEngineeringNavigation(built.sources, built.snapshot);
    const count = built.snapshot.entities.length, { renderEngineeringTree } = await import('../../app/composition/presentationBindings.js').then(({configurePresentation}) => { configurePresentation(); return import('../engineeringTreeView.js'); });
    f.state.viewState.mode = 'source'; renderEngineeringTree(f.state); search('主控楼');
    const hit = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(row => row.firstElementChild?.textContent === '主控楼')!; hit.click();
    expect(f.state.selection.selectionRequest?.target?.key).toBe(`context:${spatial.nodes[0].key}`);
    await vi.dynamicImportSettled();
    expect(document.querySelector('.props-header')?.textContent).toBe('主控楼');
    expect(document.body.textContent).toContain('IFC 交付空间容器'); expect(document.body.textContent).toContain('主控楼墙');
    expect([...f.state.engineering.navigation!.sourceNodes.values()].some(node => node.kind === 'ifc-file' && node.title === 'delivery' && node.documentPath === 'delivery.ifc')).toBe(true);
    expect(f.state.engineering.snapshot?.entities).toHaveLength(count);
  });
  it('loads detailed IFC source properties explicitly and refuses a late reply after another whole is selected', async () => {
    const f = await fixture(), { buildSubstationSpatialIndexFromTexts } = await import('../../app/composition/presentationBindings.js').then(({configurePresentation}) => { configurePresentation(); return import('../../gim/__tests__/ifcSpatialFixture.js'); });
    const spatial = buildSubstationSpatialIndexFromTexts([{ entry: { modelId: 'm', path: 'delivery.ifc', name: 'delivery' }, text: "#2=IFCWALL('w',$,'墙',$,$,$,$,$);" }], null);
    f.graph.ifcPaths.push('delivery.ifc'); const built = buildTestEngineeringSources('package', f.graph, spatial.objects, spatial.models, spatial.nodes);
    f.state.engineering.sources = built.sources; f.state.engineering.snapshot = built.snapshot; f.state.engineering.navigation = projectEngineeringNavigation(built.sources, built.snapshot);
    let resolve!: (value: unknown) => void;
    const properties = vi.fn(() => new Promise<any>(done => { resolve = done; }));
    f.state.ifc.regionalRuntimes.set('m', { properties } as any);
    const { selectEngineeringTarget } = await import('../../app/composition/presentationBindings.js').then(({configurePresentation}) => { configurePresentation(); return import('../../services/engineering/engineeringSelection.js'); });
    await selectEngineeringTarget(f.state, { kind: 'engineering-source', key: built.sources.ifcRecords[0].id });
    expect(properties).not.toHaveBeenCalled(); document.getElementById('engineering-details')!.click();
    expect(properties).toHaveBeenCalledWith(2);
    await selectEngineeringTarget(f.state, { kind: 'engineering', key: f.main.id });
    resolve({ attributes: { Name: 'Old IFC properties' }, propertySets: [] });
    await vi.waitFor(() => expect(document.querySelector('.props-header')?.textContent).toBe('1号主变压器'));
    expect(document.body.textContent).not.toContain('Old IFC properties');
  });
});
