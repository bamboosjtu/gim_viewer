import type { ViewerCommand, ViewerCommands } from '../shared/viewerCommands.js';
import type { StationToolPanel } from './stationTools.js';

type Move = (mode: 'zoom' | 'home', delta: number) => void;

function camera(
  command: Extract<ViewerCommand, { kind: 'camera' }>,
  port: ViewerCommands,
  tools: StationToolPanel,
  move: Move,
) {
  const { action } = command;
  if (action === 'pan' || action === 'orbit') {
    port.snapshot.cameraMode = action;
    port.notify();
  } else if (action === 'home') {
    tools.change('orbit');
    move('home', 0);
  } else if (action === 'zoomIn' || action === 'zoomOut') {
    move('zoom', Math.log(1.3) * (action === 'zoomIn' ? -1 : 1));
  } else return false;
  return true;
}

function dispatchLocal(
  command: ViewerCommand,
  port: ViewerCommands,
  tools: StationToolPanel,
  move: Move,
) {
  switch (command.kind) {
    case 'camera':
      return camera(command, port, tools, move);
    case 'tool':
      if (command.tool === 'display') return false;
      if (command.tool === 'view') {
        tools.change('orbit');
        port.snapshot.tool = 'view';
        port.notify();
      } else tools.change(command.tool === 'select' ? 'orbit' : command.tool);
      break;
    case 'startSection':
      if (command.shape === 'box') return false;
      tools.cut(command.shape);
      break;
    case 'cancelPoint':
    case 'clearSection':
      tools.change('orbit');
      break;
    case 'refreshOptions':
      break;
    default:
      return false;
  }
  return true;
}

/** The main ribbon owns the DOM for both renderers. Only the active panel
 * needs extra controls for fast-scene quality and local operations. */
export function bindStationRibbon(
  viewport: HTMLElement,
  port: ViewerCommands,
  tools: StationToolPanel,
  move: Move,
  full: (command: ViewerCommand) => void,
  options: HTMLElement[],
) {
  const previous = port.execute;
  const execute = (command: ViewerCommand) => {
    if (!dispatchLocal(command, port, tools, move)) full(command);
    return Promise.resolve();
  };
  const render = () => {
    const panel = viewport.querySelector<HTMLElement>('#selection-toolbar .viewer-tool-panel');
    if (!panel) return;
    if (port.snapshot.tool === 'view') {
      for (const [mode, label] of [
        ['walk', '自由巡视'],
        ['patrol', '贴地行走'],
      ] as const) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.onclick = () => tools.change(mode);
        panel.append(b);
      }
      panel.append(...options);
    } else if (tools.mode !== 'orbit') panel.replaceChildren(tools.el);
  };
  tools.onMode = (mode) => {
    port.snapshot.tool = mode === 'section' || mode === 'distance' ? mode : 'select';
    port.notify();
  };
  port.execute = execute;
  port.addEventListener('change', render);
  port.notify();
  return () => {
    port.removeEventListener('change', render);
    tools.onMode = undefined;
    if (port.execute !== execute) return;
    port.execute = previous;
    port.snapshot.tool = 'select';
    port.snapshot.cameraMode = 'orbit';
    port.notify();
  };
}
