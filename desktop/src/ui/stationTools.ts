import type {
  StationMode,
  StationRequest,
  StationResponse,
  StationTool,
} from '../shared/stationScene.js';
const labels = {
  orbit: '浏览',
  distance: '测距',
  section: '剖切',
  walk: '自由巡视',
  patrol: '贴地行走',
};
const tips = {
  orbit: '',
  distance: '单击表面选择两点 · 按当前模型量测',
  section: '移动滑块剖切模型',
  patrol: '点击地面 · 按当前网格判断通行 · E 开关门',
  walk: '点击地面进入自由巡视 · 无碰撞检测',
};
const steps = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ShiftLeft', 'ShiftRight']);
export class StationToolbar {
  readonly el = document.createElement('div');
  private panel = document.createElement('div');
  private output = document.createElement('output');
  private slider = document.createElement('input');
  private axis = document.createElement('select');
  private reverse = false;
  private flip = document.createElement('button');
  private reset = document.createElement('button');
  private revision = 0;
  private keys = new Set<string>();
  private frame = 0;
  private last = 0;
  private walking = false;
  private pending = false;
  mode: StationMode = 'orbit';
  constructor(
    private send: (m: StationRequest) => void,
    private home: () => void,
    private canvas: HTMLCanvasElement,
    private readonly roles?: () => Map<string, Map<number, string>>,
  ) {
    this.el.className = 'station-tools';
    this.el.setAttribute('aria-label', '全站工具');
    for (const mode of Object.keys(labels) as StationMode[]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.mode = mode;
      b.textContent = labels[mode];
      b.setAttribute('aria-pressed', String(mode === this.mode));
      b.onclick = () => this.change(mode);
      this.el.append(b);
    }
    this.reset.type = 'button';
    this.reset.textContent = '复位';
    this.reset.onclick = () => {
      this.change('orbit');
      this.home();
    };
    this.el.append(this.reset);
    this.axis.setAttribute('aria-label', '剖切方向');
    for (const [i, label] of ['X 竖切', 'Y 水平', 'Z 竖切'].entries())
      this.axis.add(new Option(label, String(i)));
    this.axis.value = '1';
    this.axis.onchange = () => this.slice();
    this.slider.type = 'range';
    this.slider.min = '0';
    this.slider.max = '1000';
    this.slider.value = '500';
    this.slider.setAttribute('aria-label', '剖切位置');
    this.slider.oninput = () => this.queueSlice();
    this.flip.type = 'button';
    this.flip.textContent = '反向';
    this.flip.onclick = () => {
      this.reverse = !this.reverse;
      this.slice();
    };
    this.panel.append(this.axis, this.slider, this.flip);
    this.panel.hidden = this.output.hidden = true;
    this.el.append(this.panel, this.output);
    this.canvas.tabIndex = 0;
    this.canvas.onkeydown = this.key;
    this.canvas.onkeyup = this.key;
    this.canvas.onblur = () => this.stop();
  }
  private post(command: StationTool) {
    this.send({ type: 'tool', command, revision: this.revision });
  }
  change(mode: StationMode) {
    this.stop();
    this.revision++;
    this.mode = mode;
    this.pending = this.walking = false;
    this.el.dataset.active = mode;
    for (const btn of this.el.querySelectorAll<HTMLButtonElement>('button[data-mode]'))
      btn.setAttribute('aria-pressed', String(btn.dataset.mode === mode));
    this.panel.hidden = mode !== 'section';
    this.output.hidden = mode === 'orbit';
    this.output.value = tips[mode];
    this.output.dataset.points = '[]';
    this.post({ action: 'mode', mode });
    if (mode === 'section') this.slice();
    if (mode === 'patrol' && this.roles) this.post({ action: 'roles', rows: this.roles() });
    if (mode === 'walk' || mode === 'patrol') this.canvas.focus({ preventScroll: true });
  }
  private sliceFrame = 0;
  private queueSlice() {
    if (!this.sliceFrame)
      this.sliceFrame = requestAnimationFrame(() => {
        this.sliceFrame = 0;
        if (this.mode === 'section') this.slice();
      });
  }
  private slice() {
    this.post({
      action: 'slice',
      ratio: Number(this.slider.value) / 1000,
      axis: Number(this.axis.value) as 0 | 1 | 2,
      reverse: this.reverse,
    });
  }
  point(x: number, y: number) {
    if (this.mode !== 'distance' && this.mode !== 'walk' && this.mode !== 'patrol') return false;
    this.canvas.focus({ preventScroll: true });
    this.post({ action: 'point', x, y });
    return true;
  }
  receive(m: Extract<StationResponse, { type: 'tool' }>) {
    if (this.revision !== m.revision) return;
    this.walking = m.walking;
    this.pending = false;
    this.el.dataset.walking = String(m.walking);
    if (m.message && this.output.value !== m.message) this.output.value = m.message;
    this.output.dataset.points = JSON.stringify(m.points);
  }
  private key = (e: KeyboardEvent) => {
    if (!this.walking || !steps.has(e.code)) return;
    e.preventDefault();
    e.stopPropagation();
    if (this.mode === 'patrol' && e.code === 'KeyE') {
      if (e.type === 'keydown' && !e.repeat) this.post({ action: 'door' });
      return;
    }
    if (e.type === 'keydown') this.keys.add(e.code);
    else this.keys.delete(e.code);
    if (!this.frame) {
      this.last = performance.now();
      this.frame = requestAnimationFrame(this.tick);
    }
  };
  private tick = (at: number) => {
    this.frame = 0;
    if (!this.walking || !this.keys.size) return;
    const held = (k: string) => Number(this.keys.has(k));
    if (!this.pending) {
      const speed =
        (this.mode === 'patrol'
          ? held('ShiftLeft') || held('ShiftRight')
            ? 2.8
            : 1.45
          : held('ShiftLeft') || held('ShiftRight')
            ? 10
            : 3) * Math.min(0.08, Math.max(0, at - this.last) / 1000);
      this.last = at;
      const f = held('KeyW') - held('KeyS'),
        s = held('KeyD') - held('KeyA'),
        h = held('KeyE') - held('KeyQ');
      const v = speed / Math.max(1, Math.hypot(f, s, h));
      if (f || s || h) {
        this.pending = true;
        this.post({ action: 'step', forward: f * v, side: s * v, rise: h * v });
      }
    }
    this.frame = requestAnimationFrame(this.tick);
  };
  private stop() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.keys.clear();
  }
  close() {
    this.stop();
    cancelAnimationFrame(this.sliceFrame);
    this.el.remove();
  }
}
