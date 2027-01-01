import type { ProjectOpenPresentation } from '../services/presentation/projectOpenPresentationPort.js';
import { container, btnLoadGim, btnLoadLocal, gimFileInput, fileInput } from './dom.js';
import { chooseBrowserGimFile, chooseBrowserFiles } from './browserGimChooser.js';
export const projectOpenPresentation: ProjectOpenPresentation = {
  async startStationScene(state, scope) {
    const { startStationScene } = await import('./stationScene.js');
    if (container && scope.isCurrent()) await startStationScene(state, scope, container);
  },
  chooseGim: () => chooseBrowserGimFile(gimFileInput),
  chooseIfc: () => chooseBrowserFiles(fileInput),
  setBusy(kind, busy) {
    const button = kind === 'gim' ? btnLoadGim : btnLoadLocal;
    if (button) button.disabled = busy;
  },
  resetInput(kind) {
    const input = kind === 'gim' ? gimFileInput : fileInput;
    if (input) input.value = '';
  },
};
