import type { DiagramPresentation } from '../services/presentation/diagramPresentationPort.js';
let active: object | undefined;
export const diagramPresentation: DiagramPresentation = {
  async reveal(state, node, current) {
    const view = await import('./sldView.js');
    if (current()) view.revealTopologyNode(state, node);
  },
  async render(state, current) {
    const view = await import('./sldView.js');
    if (current()) view.renderSldView(state);
  },
  async onSelect(select, current) {
    const view = await import('./sldView.js');
    if (!current()) return () => {};
    const owned = {};
    active = owned;
    view.setSldGridIdClickHandler(select);
    return () => {
      if (active === owned) {
        active = undefined;
        view.setSldGridIdClickHandler(null);
      }
    };
  },
};
