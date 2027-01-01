import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StationToolbar } from '../stationTools.js';

const roles = new Map([['model', new Map([[7, 'IfcDoor']])]]);
const send = vi.fn();
const home = vi.fn();
let canvas: HTMLCanvasElement;
let toolbar: StationToolbar;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  canvas = document.createElement('canvas');
  toolbar = new StationToolbar(send, home, canvas, () => roles);
  document.body.append(canvas, toolbar.el);
});

afterEach(() => {
  toolbar.close();
  canvas.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function click(label: string) {
  const button = [...toolbar.el.querySelectorAll('button')].find((b) => b.textContent === label);
  if (!button) throw Error('Missing toolbar button ' + label);
  button.click();
}

function reply(revision: number, walking: boolean) {
  toolbar.receive({
    type: 'tool',
    revision,
    walking,
    message: walking ? '行走中' : '距离 3 m',
    points: walking ? [] : [[1, 2, 3]],
    frame: 1,
    pose: { eye: [0, 0, 1], target: [0, 0, 0] },
  });
}

it('routes measurement points to the active tool and ignores late results after reset', () => {
  const output = toolbar.el.querySelector('output')!;
  expect(toolbar.point(0, 0)).toBe(false);
  click('测距');
  expect(toolbar.point(0.5, -0.25)).toBe(true);
  expect(send).toHaveBeenLastCalledWith({
    type: 'tool',
    revision: 1,
    command: { action: 'point', x: 0.5, y: -0.25 },
  });
  reply(1, false);
  expect(output.value).toBe('距离 3 m');
  expect(output.dataset.points).toBe('[[1,2,3]]');

  click('复位');
  expect(home).toHaveBeenCalledOnce();
  expect(toolbar.mode).toBe('orbit');
  reply(1, false);
  expect(output.hidden).toBe(true);
  expect(output.value).toBe('');
  expect(output.dataset.points).toBe('[]');
});

it('coalesces section slider updates per frame and drops queued cuts after leaving section mode', () => {
  click('剖切');
  const axis = toolbar.el.querySelector('select')!;
  const slider = toolbar.el.querySelector('input')!;
  axis.value = '2';
  axis.dispatchEvent(new Event('change'));
  click('反向');
  send.mockClear();
  for (const value of ['300', '750']) {
    slider.value = value;
    slider.dispatchEvent(new Event('input'));
  }
  expect(send).not.toHaveBeenCalled();
  vi.advanceTimersByTime(16);
  expect(send).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith({
    type: 'tool',
    revision: 1,
    command: { action: 'slice', axis: 2, ratio: 0.75, reverse: true },
  });

  slider.dispatchEvent(new Event('input'));
  click('浏览');
  send.mockClear();
  vi.advanceTimersByTime(16);
  expect(send).not.toHaveBeenCalled();
});

it('sends patrol roles, opens a door once per press and waits for step acknowledgements', () => {
  click('贴地行走');
  expect(document.activeElement).toBe(canvas);
  expect(send).toHaveBeenLastCalledWith({
    type: 'tool',
    revision: 1,
    command: { action: 'roles', rows: roles },
  });
  reply(1, true);
  send.mockClear();
  canvas.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE' }));
  canvas.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', repeat: true }));
  canvas.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyE' }));
  expect(send).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith({ type: 'tool', revision: 1, command: { action: 'door' } });

  send.mockClear();
  canvas.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
  vi.advanceTimersByTime(48);
  expect(send).toHaveBeenCalledOnce();
  reply(1, true);
  vi.advanceTimersByTime(16);
  expect(send).toHaveBeenCalledTimes(2);
  // The two acknowledged steps are three animation frames apart.
  expect(send).toHaveBeenLastCalledWith({
    type: 'tool',
    revision: 1,
    command: { action: 'step', forward: 1.45 * 0.048, side: 0, rise: 0 },
  });
  canvas.blur();
  reply(1, true);
  vi.advanceTimersByTime(16);
  expect(send).toHaveBeenCalledTimes(2);
});
