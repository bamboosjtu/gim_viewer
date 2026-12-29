import { expect, it, vi } from 'vitest';
import { AppState } from '../../../app/state.js';
import { extractEngineeringSourceGraph } from '@gim/gim-sdk/source';
import { buildTestEngineeringSources } from '@tests/sdk-source-fixtures';
import { projectEngineeringNavigation } from '@gim/gim-sdk/projection';
import { parseStd } from '../../../gim/stdParser.js';
import { setupSldGridIdInteraction } from '../../../features/substation/presentation/substationPresentation.js';
import { assemblyIndex } from '../assemblyNavigation.js';
import { selectEngineeringTarget } from '../engineeringSelection.js';
import { assemblyScope, inspectorParts } from '../engineeringParts.js';
import { engineeringQuery } from '@gim/gim-sdk/projection';

vi.mock('../../../ui/dom.js', async () => {
  const original = await vi.importActual<typeof import('../../../ui/dom.js')>('../../../ui/dom.js');
  const propsDrawer = document.createElement('div'),
    propsDrawerBody = document.createElement('div'),
    cbmTreePanel = document.createElement('div'),
    sldPanel = document.createElement('div');
  propsDrawer.id = 'props-drawer';
  propsDrawerBody.id = 'props-drawer-body';
  sldPanel.id = 'sld-panel';
  propsDrawer.append(propsDrawerBody);
  document.body.append(propsDrawer, sldPanel, cbmTreePanel);
  document.body.insertAdjacentHTML(
    'beforeend',
    '<nav id="workspace-rail"><button class="rail-item active" data-tab="tab-tree"></button><button class="rail-item" data-tab="tab-sld"></button></nav>',
  );
  return {
    ...original,
    propsDrawer,
    propsDrawerBody,
    cbmTreePanel,
    sldPanel,
    btnCloseProps: document.createElement('button'),
    btnExportProps: document.createElement('button'),
  };
});

const topology =
  '<STD><Substation><VoltageLevel><Group gridId="SET"><SubEquipment gridId="T"/></Group><Bay gridId="B2" desc="联络间隔"><ConductingEquipment gridId="CB" desc="联络断路器"><Parameter name="实物ID" value="x"/></ConductingEquipment><SubEquipment gridId="M"/></Bay></VoltageLevel></Substation></STD>';

it('opens repeated cabinet placements independently and returns to the real upper installation', async () => {
  const raw: Record<string, string> = {
    'project.cbm': 'ENTITYNAME=F4SYSTEM\nOBJECTMODELPOINTER=cabin.dev',
    'cabin.dev':
      'TYPE=PrefabricatedCabin\nSYMBOLNAME=预制舱\nSUBDEVICE0=panel.dev\nSUBDEVICE3=panel.dev',
    'panel.dev':
      'TYPE=SecondaryCabinet\nSYMBOLNAME=通信柜\nSUBDEVICE0=sw.dev\nSUBDEVICE1=sw.dev\nSUBDEVICE2=body.dev',
    'sw.dev': 'TYPE=Devices\nSYMBOLNAME=交换机',
    'body.dev': 'TYPE=Cabinet\nSYMBOLNAME=柜体',
  };
  const graph = await extractEngineeringSourceGraph({
    paths: Object.keys(raw),
    readText: async (p) => raw[p],
  });
  const { sources, snapshot } = buildTestEngineeringSources('assembly', graph, [], []);
  const state = new AppState();
  state.activateProject(1, 'assembly');
  state.currentProjectType = 'substation';
  state.engineering.sources = sources;
  state.engineering.snapshot = snapshot;
  state.engineering.navigation = projectEngineeringNavigation(sources, snapshot);
  const query = engineeringQuery(snapshot),
    records = new Map(graph.records.map((r) => [r.id, r]));
  const cabin = snapshot.entities.find((e) => e.category === 'E20')!;
  const panels = inspectorParts(query, cabin.id, (id) => records.get(id));
  expect(panels).toHaveLength(2);
  expect(new Set(panels.map((p) => p.code)).size).toBe(2);
  expect(assemblyScope(query, cabin.sourceIds[0]).size).toBe(1);
  await selectEngineeringTarget(state, { kind: 'engineering', key: cabin.id });
  const find = (text: string) =>
    [...document.querySelectorAll<HTMLDetailsElement>('#engineering-parts details')].find((e) =>
      e.querySelector('summary')?.textContent?.startsWith(text),
    );
  const linked = find('关联装配')!;
  linked.open = true;
  await vi.waitFor(() => expect(linked.querySelectorAll('.engineering-part')).toHaveLength(2));
  linked.querySelectorAll<HTMLButtonElement>('.engineering-part')[1].click();
  await vi.waitFor(() => expect(find('功能装置')).toBeDefined());
  const devices = find('功能装置')!;
  devices.open = true;
  await vi.waitFor(() => expect(devices.querySelectorAll('.engineering-part')).toHaveLength(2));
  const target = panels[1].ownerId!;
  expect(state.selection.engineeringSelection?.ownerIds).toEqual(new Set([target]));
  expect(state.selection.engineeringSelection?.sourceIds.size).toBe(4);
  const buttons = devices.querySelectorAll<HTMLButtonElement>('.engineering-part');
  expect(buttons[0].textContent).not.toBe(buttons[1].textContent);
  buttons[1].click();
  await vi.waitFor(() => expect(state.selection.engineeringSelection?.sourceIds.size).toBe(1));
  const selected = [...state.selection.engineeringSelection!.sourceIds][0];
  expect(query.memberships.get(selected)?.ownerId).toBe(target);
  await vi.waitFor(() =>
    expect(document.querySelector('.props-header')?.textContent).toBe('交换机'),
  );
  document.getElementById('engineering-owner')!.click();
  await vi.waitFor(() => expect(find('功能装置')).toBeDefined());
  const up = document.querySelector<HTMLButtonElement>('#engineering-parts .prop-ref-link')!;
  expect(up.textContent).toContain('上级装配');
  up.click();
  await vi.waitFor(() =>
    expect(state.selection.engineeringSelection?.sourceIds).toEqual(new Set(cabin.sourceIds)),
  );
});
it('shows a local accessory name but keeps the raw title, and navigates a separately listed bus back to its parent', async () => {
  const raw: Record<string, string> = {
    'project.cbm': 'SUBSYSTEM0=box.cbm\nSUBSYSTEM1=bus.cbm',
    'box.cbm': 'ENTITYNAME=F4SYSTEM\nOBJECTMODELPOINTER=box.dev\nSUBDEVICE0=rail.cbm',
    'rail.cbm': 'ENTITYNAME=PARTINDEX\nOBJECTMODELPOINTER=rail.dev',
    'box.dev': 'TYPE=TerminalBox\nSYMBOLNAME=5号主变压器 B相 监测箱\nSUBDEVICE0=rail.dev',
    'rail.dev':
      'TYPE=OTHERS\nSYMBOLNAME=5号主变压器 B相 监测箱 · 安装导轨\n工程中名称=5号主变压器 B相 监测箱 · 安装导轨',
    'bus.cbm': 'ENTITYNAME=F4SYSTEM\nOBJECTMODELPOINTER=bus.dev\nSUBDEVICE0=branch.cbm',
    'branch.cbm': 'ENTITYNAME=PARTINDEX\nOBJECTMODELPOINTER=branch.dev',
    'bus.dev': 'TYPE=EnclosedBus\nSYMBOLNAME=母线桥\nSUBDEVICE1=branch.dev',
    'branch.dev': 'TYPE=EnclosedBus\n设备类别=封闭母线\nSYMBOLNAME=母排箱',
  };
  const graph = await extractEngineeringSourceGraph({
    paths: Object.keys(raw),
    readText: async (p) => raw[p],
  });
  const { sources, snapshot } = buildTestEngineeringSources('material', graph, [], []);
  const state = new AppState();
  state.activateProject(1, 'material');
  state.currentProjectType = 'substation';
  state.engineering.sources = sources;
  state.engineering.snapshot = snapshot;
  state.engineering.navigation = projectEngineeringNavigation(sources, snapshot);
  const query = engineeringQuery(snapshot);
  const id = (file: string) => graph.records.find((r) => r.source === file)!.id;
  const owner = (file: string) => query.memberships.get(id(file))!.ownerId!;
  const open = async (file: string) =>
    selectEngineeringTarget(state, { kind: 'engineering', key: owner(file) });
  await open('box.dev');
  const choose = async () => {
    const sections = document.querySelectorAll<HTMLDetailsElement>('#engineering-parts details');
    expect(sections).toHaveLength(1);
    sections[0].open = true;
    await vi.waitFor(() => expect(sections[0].querySelector('.engineering-part')).toBeTruthy());
    return sections[0].querySelector<HTMLButtonElement>('.engineering-part')!;
  };
  const rail = await choose();
  expect(rail.firstChild?.textContent).toBe('安装导轨');
  rail.click();
  await vi.waitFor(() =>
    expect(document.querySelector('.props-header')?.textContent).toBe('安装导轨'),
  );
  expect(state.selection.engineeringSelection?.sourceIds).toEqual(new Set([id('rail.dev')]));
  expect(graph.records.find((r) => r.id === id('rail.dev'))?.name).toContain('主变压器');
  await open('bus.dev');
  const branch = await choose();
  expect(branch.textContent).toContain('同类单列');
  expect(state.selection.engineeringSelection?.sourceIds.has(id('branch.dev'))).toBe(false);
  branch.click();
  await vi.waitFor(() =>
    expect(document.querySelector('.props-header')?.textContent).toBe('母排箱'),
  );
  expect(document.body.textContent).toContain('未声明独立计量');
  expect(document.body.textContent).toContain('本件与上级均声明为封闭母线');
  const up = document.querySelector<HTMLButtonElement>('#engineering-parts .prop-ref-link')!;
  expect(up.textContent).toContain('母线桥');
  up.click();
  await vi.waitFor(() =>
    expect(state.selection.engineeringSelection?.sourceIds).toEqual(new Set([id('bus.dev')])),
  );
});

async function setup() {
  const files: Record<string, string> = {
    'project.cbm': 'OBJECTMODELPOINTER=gis.dev',
    'gis.dev':
      'TYPE=HGIS\nSYMBOLNAME=第一串\n三维设计模型编码=SET\nSUBDEVICE0=cb.dev\nSUBDEVICE1=t.dev',
    'cb.dev':
      'TYPE=ACTankBreaker\nSYMBOLNAME=联络断路器\n实物ID=x\nSUBDEVICE0=a.dev\nSUBDEVICE1=b.dev',
    'a.dev': 'TYPE=DensityRelay\nSYMBOLNAME=A相密度继电器',
    'b.dev': 'TYPE=DensityRelay\nSYMBOLNAME=B相密度继电器',
    't.dev': 'TYPE=OTHERS\nSYMBOLNAME=套管\n三维设计模型编码=T',
  };
  const graph = await extractEngineeringSourceGraph({
    paths: Object.keys(files),
    readText: async (p) => files[p],
  });
  const { sources, snapshot } = buildTestEngineeringSources('test', graph, [], []);
  const state = new AppState();
  state.activateProject(1, 'test');
  state.currentProjectType = 'substation';
  state.currentStdDoc = parseStd(topology);
  state.engineering.sources = sources;
  state.engineering.snapshot = snapshot;
  state.engineering.navigation = projectEngineeringNavigation(sources, snapshot);
  const id = (name: string) => graph.records.find((x) => x.source === name)!.id;
  return { state, id };
}

it('retains the three topology placements and replaces cached links on document change', async () => {
  const { state, id } = await setup();
  const index = assemblyIndex(state)!;
  expect(assemblyIndex(state)).toBe(index);
  expect(state.currentStdDoc!.gridIdIndex.has('M')).toBe(true);
  expect(index.targets('T')[0].sourceId).toBe(id('t.dev'));
  expect(index.targets('B2')[0].sourceId).toBe(id('cb.dev'));
  expect(index.forSource(id('a.dev'))[0]).toMatchObject({ via: 'parent', bay: { gridId: 'B2' } });
  state.currentStdDoc = parseStd(topology.replace('value="x"', 'value="other"'));
  expect(assemblyIndex(state)).not.toBe(index);
  expect(assemblyIndex(state)?.targets('CB')).toHaveLength(0);
  state.currentStdDoc = null;
  expect(assemblyIndex(state)).toBeUndefined();
});

it('navigates a physical assembly to a logical breaker and back, filters B and isolates its own occurrence', async () => {
  const { state, id } = await setup();
  await setupSldGridIdInteraction(state, () => {});
  const owner = state.engineering.snapshot!.entities[0].id;
  await selectEngineeringTarget(state, { kind: 'engineering', key: owner });
  const button = [
    ...document.querySelectorAll<HTMLButtonElement>('#engineering-parts button'),
  ].find((b) => b.textContent?.includes('联络间隔'))!;
  button.closest('details')!.open = true;
  button.click();
  const current = () => document.querySelector<HTMLElement>('.sld-topo-item.selected');
  await vi.waitFor(() => expect(current()?.textContent).toContain('联络断路器'));
  current()!.click();
  await vi.waitFor(() =>
    expect(document.querySelector('.props-header')?.textContent).toBe('联络断路器'),
  );
  expect(document.querySelector('.rail-item.active')?.getAttribute('data-tab')).toBe('tab-tree');
  expect(state.selection.engineeringSelection?.sourceIds).toEqual(
    new Set([id('cb.dev'), id('a.dev'), id('b.dev')]),
  );
  const parts = [
    ...document.querySelectorAll<HTMLDetailsElement>('#engineering-parts details'),
  ].find((n) => n.textContent?.startsWith('部件'))!;
  parts.open = true;
  await vi.waitFor(() => expect(parts.querySelectorAll('button.engineering-part')).toHaveLength(2));
  const phase = parts.querySelector('select')!;
  phase.value = 'B';
  phase.dispatchEvent(new Event('change'));
  expect(parts.querySelectorAll('button.engineering-part')).toHaveLength(1);
  parts.querySelector<HTMLButtonElement>('button.engineering-part')!.click();
  await vi.waitFor(() =>
    expect(document.querySelector('.props-header')?.textContent).toBe('B相密度继电器'),
  );
  expect(state.selection.engineeringSelection?.sourceIds).toEqual(new Set([id('b.dev')]));
  expect(document.getElementById('engineering-parts')?.textContent).toContain('随上级');
  const request = state.selection.selectionRequest;
  button.click();
  expect(state.selection.selectionRequest).toBe(request);
  document.getElementById('engineering-owner')!.click();
  await vi.waitFor(() =>
    expect(state.selection.engineeringSelection?.ownerIds.has(owner)).toBe(true),
  );
});
