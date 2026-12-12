import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppState } from '../../app/state.js';
import { setupSelectionToolbar } from '../selectionToolbar.js';
let dispose: (()=>void) | undefined;
beforeEach(async ()=>{vi.resetModules();localStorage.clear();document.body.innerHTML='<div id="viewport"></div><div id="cbm-tree-panel"></div><div id="sld-panel"></div><div id="props-drawer-body">selected</div><span id="status-selection"></span>';(await import('../../app/composition/presentationBindings.js')).configurePresentation();});
afterEach(()=>{dispose?.();dispose=undefined;document.body.replaceChildren();});

it('controls only tree auto-location and remembers the preference',()=>{
  const state=new AppState();dispose=setupSelectionToolbar(state);
  const button=document.getElementById('btn-auto-locate')!;expect(button.getAttribute('aria-pressed')).toBe('true');button.click();expect(state.selection.autoLocate).toBe(false);expect(localStorage.getItem('gim-auto-locate')).toBe('0');
  const request=state.selection.beginSelection({kind:'engineering',key:'device'});expect(state.selection.canAutoLocate(request)).toBe(false);button.click();expect(state.selection.canAutoLocate(request)).toBe(true);
  state.viewState.cameraNavigationVersion++;expect(state.selection.canAutoLocate(request)).toBe(false);
});

it.each(['button','escape'])('explicit %s clearing exits isolation instead of hiding an empty selected range',async mode=>{
  const state=new AppState();state.selection.beginSelection({kind:'cbm',key:'device'});state.selection.onlySelected=true;dispose=setupSelectionToolbar(state);
  if(mode==='button') document.getElementById('btn-clear-selection')!.click();else document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  await vi.dynamicImportSettled();
  await vi.waitFor(()=>expect(state.selection.selectionRequest?.target).toBeNull());expect(state.selection.onlySelected).toBe(false);expect(state.selection.canIsolateSelection).toBe(false);
  await vi.waitFor(()=>expect(document.getElementById('props-drawer-body')?.textContent).toBe('尚未选择对象'));
});

it('enables visible ribbon actions as soon as selection changes in the default tool',()=>{
 const state=new AppState();state.currentProjectType='equipment';state.viewerCommands.execute=vi.fn(async()=>{});
 dispose=setupSelectionToolbar(state);const hide=document.querySelector<HTMLButtonElement>('[aria-label="隐藏对象"]')!;
 expect(hide.disabled).toBe(true);state.selection.beginSelection({kind:'cbm',key:'part'});expect(hide.disabled).toBe(false);
 state.selection.invalidateSelection();expect(hide.disabled).toBe(true);
});

it('updates a dragged section field in place and disposes the controls', () => {
  const state = new AppState();
  state.currentProjectType = 'equipment';
  state.viewerCommands.execute = vi.fn(async () => {});
  dispose = setupSelectionToolbar(state);
  const snapshot = state.viewerCommands.snapshot;
  snapshot.tool = 'section';
  snapshot.section = {
    kind: 'horizontal', enabled: true, flipped: false, offset: 2, azimuth: 0,
    min: [0, 0, 0], max: [1, 1, 3],
  };
  state.viewerCommands.notify();
  const selector = '.viewer-tool-panel input[type=number]';
  const field = document.querySelector<HTMLInputElement>(selector)!;
  snapshot.section = { ...snapshot.section, offset: 2.5 };
  state.viewerCommands.notify();
  expect(document.querySelector(selector)).toBe(field);
  expect(field.value).toBe('2.5');
  dispose();
  expect(field.isConnected).toBe(false);
});

it('updates tool and patrol visibility when the project changes without a DOM mutation',()=>{
  const state=new AppState();dispose=setupSelectionToolbar(state);
  const viewport=document.getElementById('viewport')!;
  state.currentProjectType='substation'; expect(viewport.classList.contains('has-3d-tools')).toBe(true);
  state.currentProjectType='transmission_line';expect(viewport.classList.contains('has-3d-tools')).toBe(false);
  state.currentProjectType=null;
  state.ifc.loadedModels.set('only',{modelId:'only',runtimeModelId:'only',visible:true});
  expect(viewport.classList.contains('has-3d-tools')).toBe(true);
  state.ifc.loadedModels.clear();expect(viewport.classList.contains('has-3d-tools')).toBe(false);
});
