import type { LinePresentation } from '../features/powerline/presentation/linePresentationPort.js';
export const linePresentation: LinePresentation = {
  async present(state, prepare, message, options, current) {
    const view = await import('./lineProjectView.js');
    if (!current()) return;
    const projection = prepare();
    if (!current()) return;
    return view.renderLineProjectPanels(state, projection, message, options);
  },
};
