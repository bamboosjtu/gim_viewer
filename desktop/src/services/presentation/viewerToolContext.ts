import type { AppState } from '../../app/state.js';
type ViewerToolState = {
  readonly currentProjectType: AppState['currentProjectType'];
  readonly ifc: { readonly loadedModels: { readonly size: number } };
  readonly selection: Readonly<Pick<AppState['selection'], 'canIsolateSelection' | 'onlySelected'>>;
  readonly viewState: Readonly<Pick<AppState['viewState'], 'viewHistory'>>;
};
export function viewerToolContext(state: ViewerToolState) {
  return {
    hasModel:
      state.currentProjectType === 'substation' ||
      state.currentProjectType === 'equipment' ||
      state.ifc.loadedModels.size > 0,
    lineProject: state.currentProjectType === 'transmission_line',
    canIsolate: state.selection.canIsolateSelection,
    onlySelected: state.selection.onlySelected,
    canGoBack: !!state.viewState.viewHistory?.canGoBack,
  };
}
