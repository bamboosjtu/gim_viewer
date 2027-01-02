import { towerCamera } from "./towerCamera.js";
import { segmentOwner } from "./lod.js";
import { ProfilePanel } from "./profile.js";
import { Relief } from "./terrain.js";
import { surroundings } from "./context.js";
import * as T from "three";
import type { Display, Sources, LineInput } from "./switch.js";
import { AssemblyReader } from "./assembly.js";
import {
  contactGuide,
  disposeGroup,
  makeTower,
  makeGround,
} from "./geometry.js";
import { overview } from "./route.js";

export interface Host {
  observeDistance(listener: (distance: number) => void): () => void;
  remember(): () => void;
  scene: T.Object3D;
  camera: () => T.Camera;
  canvas: HTMLCanvasElement;
  look(eye: T.Vector3, target: T.Vector3, distance: number): void;
  invalidate(): void;
}
const V = T.Vector3;
function button(parent: HTMLElement, text: string, click: () => void) {
  const el = document.createElement("button");
  el.type = "button";
  el.textContent = text;
  el.style.cssText =
    "color:#19344b;background:white;border:1px solid #bacbdb;padding:6px 9px;min-height:35px;border-radius:6px;cursor:pointer;font-size:13px";
  el.onclick = click;
  parent.append(el);
  return el;
}
function picking(host: Host, root: T.Group, select: (s: string) => void) {
  let down: T.Vector2 | undefined;
  const start = (e: PointerEvent) => {
    down = new T.Vector2(e.clientX, e.clientY);
  };
  function click(e: MouseEvent) {
    if (!down || down.distanceTo(new T.Vector2(e.clientX, e.clientY)) > 4)
      return;
    const rect = host.canvas.getBoundingClientRect(),
      ray = new T.Raycaster();
    ray.setFromCamera(
      new T.Vector2(
        ((e.clientX - rect.left) * 2) / rect.width - 1,
        1 - ((e.clientY - rect.top) * 2) / rect.height,
      ),
      host.camera(),
    );
    ray.params.Line.threshold = 0.6;
    ray.params.Points.threshold = 2;
    const hits = ray.intersectObject(root, true);
    for (const h of hits) {
      let obj: T.Object3D | null = h.object,
        visible = true,
        id: string | undefined = (obj.userData.ids as string[] | undefined)?.[
          obj instanceof T.LineSegments
            ? segmentOwner(
                obj.userData.ends as Uint32Array | undefined,
                (h.index ?? 0) / 2,
              )
            : (h.index ?? 0)
        ];
      while (obj) {
        visible = visible && obj.visible;
        if (typeof obj.userData.id === "string") id ??= obj.userData.id;
        obj = obj.parent;
      }
      if (visible && id) {
        select(id);
        return;
      }
    }
  }
  host.canvas.addEventListener("pointerdown", start);
  host.canvas.addEventListener("click", click);
  return () => {
    host.canvas.removeEventListener("pointerdown", start);
    host.canvas.removeEventListener("click", click);
  };
}
export function mountScene(
  host: Host,
  panel: HTMLElement,
  input: LineInput,
  sources: Sources,
  signal: AbortSignal,
): Display {
  return new LineView(host, panel, input, sources, signal);
}

class LineView implements Display {
  private readonly root = new T.Group();
  private readonly reader: AssemblyReader;
  private readonly route: ReturnType<typeof overview>;
  private readonly neighbors: ReturnType<typeof surroundings>;
  private readonly remove: () => void;
  private readonly sites: Map<string, number>;
  private readonly menu: HTMLElement;
  private readonly tower: HTMLButtonElement;
  private readonly base: HTMLButtonElement;
  private readonly connection: HTMLButtonElement;
  private readonly ground: HTMLButtonElement;
  private readonly scope: HTMLButtonElement;
  private readonly status: HTMLElement;
  private restore?: () => void;
  private active = -1;
  private generation = 0;
  private overviewMode = true;
  private solo = false;
  private detail?: T.Group;
  private inspectFoundation?: (below: boolean) => void;
  private land: ReturnType<typeof makeGround>;
  private groundMode = 0;
  private close = false;
  private contacts: ReturnType<typeof makeTower>["contacts"] = [];
  private cursor = 0;
  private readonly span: HTMLButtonElement;
  private readonly previousFog;
  private readonly haze;
  private guide?: T.Group;
  private readonly stopDistance: () => void;
  private readonly legend: HTMLElement;
  private profile?: ProfilePanel;
  private relief: Relief;
  private readonly terrainButton: HTMLButtonElement;
  private readonly feedback: HTMLElement;
  private online = false;
  private requestId = 0;

  constructor(
    private host: Host,
    panel: HTMLElement,
    input: LineInput,
    sources: Sources,
    private signal: AbortSignal,
  ) {
    this.route = overview(input);
    this.relief = new Relief(this.route.origin, input);
    const scene = host.scene;
    if (scene instanceof T.Scene && scene.background instanceof T.Color) {
      this.previousFog = scene.fog;
      this.haze = new T.Fog(scene.background, 180, 1450);
    }

    this.reader = new AssemblyReader(sources);
    this.neighbors = surroundings(this.reader, this.route, signal, () =>
      host.invalidate(),
    );
    this.stopDistance = host.observeDistance((d) => {
      this.fade(d);
      this.updateFoundation();
      this.schedule();
    });
    this.root.rotation.x = -Math.PI / 2;
    this.root.add(this.route.root);
    host.scene.add(this.root);
    this.remove = picking(host, this.root, (id) => input.select(id));
    this.sites = new Map(this.route.sites.map((s, i) => [s.id, i]));
    const menu = (this.menu = document.createElement("div"));
    menu.style.cssText =
      "position:absolute;bottom:10px;left:8px;right:8px;display:flex;flex-wrap:wrap;gap:4px;pointer-events:auto;align-items:center";
    menu.dataset.lineMenu = "";
    panel.append(menu);
    const status = (this.status = document.createElement("span"));
    status.style.cssText =
      "background:#20384ee6;color:white;padding:5px 9px;border-radius:6px;font-size:12px;max-width:100%";
    status.setAttribute("role", "status");
    button(menu, "全段", () => this.full());
    this.tower = button(menu, "整塔", () => this.locate(false));
    this.base = button(menu, "塔基", () => this.locate(true));
    this.connection = button(menu, "挂点", () => this.nextContact());
    this.connection.title = "依次查看各串挂点和线端";
    this.connection.disabled = true;
    this.scope = button(menu, "只看本塔", () => this.toggleSolo());
    this.ground = button(menu, "地面 · 实体", () => {
      this.groundMode = (this.groundMode + 1) % 3;
      this.updateGround();
    });
    this.span = button(menu, "邻档", () => this.spanView());
    this.legend = button(menu, "虚线 · 挂点关系 ×", () => this.hideGuide());
    this.legend.style.color = "#a43504";
    this.legend.hidden = true;
    button(menu, "纵断面", () => {
      if (this.profile) this.profile.toggle(this.active);
      else {
        this.profile = new ProfilePanel(panel, this.route, (id) =>
          input.select(id),
        );
        this.profile.focus(this.active);
      }
    });
    this.terrainButton = button(menu, "天地图地形", () => this.toggleTerrain());
    this.terrainButton.title = "只请求选塔及邻档的高程瓦片，不上传工程文件";
    this.feedback = document.createElement("span");
    this.feedback.style.cssText =
      "font:12px system-ui;color:#1a4864;padding:5px 8px;background:#f4f9fc;border-radius:5px";
    this.feedback.hidden = true;
    menu.append(this.status, this.feedback);

    this.enabled(false);
    this.full();
    this.status.textContent =
      "选塔查看装配 · 地形与导线示意" +
      (this.route.gaps ? " · 缺口 " + this.route.gaps : "");
  }
  private full() {
    this.hideGuide();
    this.restore = undefined;
    this.close = true;
    this.solo = false;
    this.route.root.visible = true;
    this.scope.textContent = "只看本塔";
    this.overviewMode = true;
    this.updateGround();
    this.fit(this.route.bounds);
  }
  private toggleSolo() {
    this.solo = !this.solo;
    this.scope.textContent = this.solo ? "恢复线路" : "只看本塔";
    this.route.root.visible = !this.solo;
    if (this.solo) {
      const pose = this.host.remember(),
        previous = this.overviewMode;
      this.restore = () => {
        this.overviewMode = previous;
        this.updateGround();
        pose();
      };
      this.locate(false);
    } else {
      this.restore?.();
      this.restore = undefined;
    }
    this.host.invalidate();
  }
  private toggleTerrain() {
    if (
      !this.online &&
      !confirm(
        "仅向天地图请求当前塔位及邻档的地形瓦片，服务商可获知该区域。地形用于相对起伏参考，不更改工程高程。继续？",
      )
    )
      return;
    this.online = !this.online;
    this.syncTerrain();
  }
  private syncTerrain() {
    const token = ++this.requestId;
    this.relief.stop();
    const site = this.route.sites[this.active];
    this.feedback.hidden = !this.online;
    this.terrainButton.textContent = this.online
      ? "关闭在线地形"
      : "天地图地形";
    this.terrainButton.setAttribute("aria-pressed", String(this.online));
    this.route.corridor.relief();
    this.host.invalidate();
    this.profile?.draw();
    if (!this.online) return;
    if (!site) {
      this.feedback.textContent = "选塔加载邻档地形";
      return;
    }
    const points = [this.active, ...this.adjacent()].map(
      (i) => this.route.locations[i],
    );
    if (points.length === 1) {
      this.feedback.textContent = "缺少已关联邻档";
      return;
    }
    this.feedback.textContent = "天地图 · 正在取样…";
    void this.relief
      .load(points)
      .then((message) => {
        if (token !== this.requestId || this.signal.aborted || !message) return;
        this.feedback.textContent = message;
        if (message.startsWith("©")) {
          this.route.corridor.relief(site.id, this.relief.sample);
          if (this.route.corridor.height(site.id) == null)
            this.feedback.textContent += " · 待工程地面高程";
        }
        this.host.invalidate();
        this.profile?.draw();
      })
      .catch(() => {
        if (token === this.requestId && !this.signal.aborted)
          this.feedback.textContent = "地形不可用 · 保留工程高程";
      });
  }
  private adjacent() {
    const site = this.route.sites[this.active];
    return site
      ? Array.from(this.route.corridor.adjacent(site.id)).flatMap((id) => {
          const i = this.sites.get(id);
          return i === undefined ? [] : [i];
        })
      : [];
  }
  private hideGuide() {
    if (this.guide) disposeGroup(this.guide);
    this.guide = undefined;
    this.legend.hidden = true;
    this.connection.textContent = "挂点";
    this.host.invalidate();
  }
  private nextContact() {
    if (!this.contacts.length || !this.detail) return;
    const i = this.cursor++ % this.contacts.length;
    this.hideGuide();
    const { center, direction, size, ports } = this.contacts[i];
    this.guide = contactGuide(ports);
    this.detail.add(this.guide);
    this.legend.hidden = false;
    this.connection.textContent =
      "挂点 " + (i + 1) + "/" + this.contacts.length;
    this.overviewMode = false;
    this.close = true;
    this.updateGround();
    const target = center.clone().applyMatrix4(this.detail.matrixWorld);
    const eye = direction.clone().transformDirection(this.detail.matrixWorld);
    const distance = Math.max(1.75, (size * 1.52) / Math.min(1, this.aspect()));
    this.host.look(eye.multiplyScalar(distance).add(target), target, distance);
    this.host.invalidate();
  }
  private spanView() {
    const site = this.route.sites[this.active];
    if (!site) return;
    const origin = this.route.locations[this.active];
    const box = new T.Box3(origin.clone(), origin.clone());
    let longest = 0;
    const direction = new V();
    this.hideGuide();
    for (const index of this.adjacent()) {
      const p = this.route.locations[index];
      box.expandByPoint(p);
      const delta = p.clone().sub(origin).setZ(0);
      if (delta.lengthSq() > longest) {
        longest = delta.lengthSq();
        direction.set(delta.y, -delta.x, 0).normalize().setZ(0.32);
      }
    }
    if (!longest) return;
    this.restore = undefined;
    this.close = true;
    this.solo = false;
    this.scope.textContent = "只看本塔";
    this.route.root.visible = true;
    this.overviewMode = false;
    box.max.z += 90;
    this.updateGround();
    this.fit(box, direction.applyQuaternion(this.root.quaternion));
  }
  private updateFoundation() {
    const site = this.route.sites[this.active];
    if (!site || !this.inspectFoundation) return;
    const level =
      this.route.corridor.height(site.id) ??
      this.route.locations[this.active].z;
    this.inspectFoundation(this.host.camera().position.y < level);
  }
  private updateGround() {
    this.updateFoundation();
    this.route.pins.visible = this.overviewMode;
    if (this.haze && this.host.scene instanceof T.Scene)
      this.host.scene.fog = this.overviewMode
        ? (this.previousFog ?? null)
        : this.haze;
    this.route.corridor.mode(this.groundMode);
    const site = this.route.sites[this.active];
    this.route.corridor.inspect(
      this.land && !this.overviewMode && site
        ? {
            id: site.id,
            angle: this.land.rotation.z,
            radius: this.land.geometry.userData.radius as number,
          }
        : undefined,
    );
    this.ground.textContent = ["地面 · 实体", "地面 · 半透明", "地面 · 隐藏"][
      this.groundMode
    ];
    if (this.land) {
      this.land.visible = !this.overviewMode && this.groundMode !== 2;
      this.land.material.transparent = this.groundMode === 1;
      this.land.material.opacity = this.groundMode === 1 ? 0.32 : 1;
      this.land.material.depthWrite = this.groundMode !== 1;
      this.land.material.needsUpdate = true;
    }
    this.host.invalidate();
  }
  private frame = 0;
  private schedule() {
    if (!this.route.blocks || this.frame || this.signal.aborted) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (this.signal.aborted) return;
      const v = this.route.blocks!.update(this.host.camera());
      this.neighbors.update(v.indices);
      this.host.invalidate();
      if (v.more) this.schedule();
    });
  }
  private fade(distance: number) {
    if (this.haze) {
      this.haze.near = Math.max(150, distance * 1.5);
      this.haze.far = Math.max(1300, distance * 3.5);
    }
  }
  private aspect() {
    return Math.max(
      0.25,
      this.host.canvas.clientWidth / Math.max(1, this.host.canvas.clientHeight),
    );
  }
  private fit(box: T.Box3, direction?: T.Vector3) {
    if (box.isEmpty()) return;
    const size = box.getSize(new V());
    const target = box.getCenter(new V()).applyQuaternion(this.root.quaternion);
    const camera = this.host.camera();
    const tangent =
      camera instanceof T.PerspectiveCamera
        ? Math.tan((camera.getEffectiveFOV() * Math.PI) / 360)
        : 0.5;
    const aspect = this.aspect();
    const view = (
      direction ??
      (this.overviewMode ? new V(0, 1, 0.55) : new V(0.42, 0.48, 1))
    ).normalize();
    const right = new V().crossVectors(new V(0, 1, 0), view).normalize();
    const up = new V().crossVectors(view, right);
    let distance = 20;
    for (const x of [-0.5, 0.5])
      for (const y of [-0.5, 0.5])
        for (const z of [-0.5, 0.5]) {
          const offset = new V(x, y, z)
            .multiply(size)
            .applyQuaternion(this.root.quaternion);
          const span = Math.max(
            Math.abs(offset.dot(right)) / aspect,
            Math.abs(offset.dot(up)),
          );
          distance = Math.max(
            distance,
            (span * 1.23) / tangent + offset.dot(view),
          );
        }
    this.fade(distance);
    this.schedule();
    this.host.look(
      target.clone().addScaledVector(view, distance),
      target,
      distance,
    );
    this.host.invalidate();
  }
  private locate(foot: boolean) {
    if (this.active < 0) return;
    this.hideGuide();
    this.overviewMode = false;
    this.updateGround();
    this.close = foot;
    const p = this.route.locations[this.active];
    const site = this.route.sites[this.active];
    const box = this.towerBounds(foot, p);
    const camera = this.host.camera();
    const tangent =
      camera instanceof T.PerspectiveCamera
        ? Math.tan((camera.getEffectiveFOV() * Math.PI) / 360)
        : 0.5;
    const { eye, target, distance } = towerCamera(
      box,
      this.route.corridor.height(site.id) ?? p.z,
      ((site.angle ?? 0) * Math.PI) / 180,
      this.root.quaternion,
      this.aspect(),
      tangent,
      foot,
    );
    this.fade(distance);
    this.schedule();
    this.host.look(eye, target, distance);
    this.host.invalidate();
  }
  private towerBounds(foot: boolean, p: T.Vector3) {
    const bounds = new T.Box3();
    if (this.detail) {
      if (!foot) bounds.setFromObject(this.detail);
      else
        for (const child of this.detail.children) {
          if (
            child instanceof T.InstancedMesh &&
            /^BASE/i.test(
              (child.userData.paths as string[] | undefined)?.[0] ?? "",
            )
          )
            bounds.expandByObject(child);
        }
    }
    if (!bounds.isEmpty()) {
      bounds.applyMatrix4(this.root.matrixWorld.clone().invert());
      if (foot) bounds.max.z += 5;
      return bounds;
    }
    return foot
      ? new T.Box3(p.clone(), p.clone()).expandByScalar(12)
      : new T.Box3(
          p.clone().add(new V(-13, -13, -4)),
          p.clone().add(new V(13, 13, 75)),
        );
  }
  private clear() {
    this.hideGuide();
    this.contacts = [];
    this.cursor = 0;
    this.connection.textContent = "挂点";
    this.connection.disabled = true;
    this.neighbors.replace(-1);
    if (this.detail) disposeGroup(this.detail);
    if (this.land) disposeGroup(this.land);
    this.detail = this.land = undefined;
    this.inspectFoundation = undefined;
    this.updateGround();
  }
  private enabled(on: boolean) {
    const adjacent = this.adjacent();
    this.span.disabled = !on || !adjacent.length;
    this.neighbors.prioritize(on ? [this.active, ...adjacent] : []);
    this.tower.disabled = this.scope.disabled = this.base.disabled = !on;
  }
  private async load(i: number, token: number, precise: boolean) {
    const valid = () => !this.signal.aborted && token === this.generation;
    const site = this.route.sites[i];
    const result = await this.reader.collect(site, precise, valid);
    if (!valid()) return;
    const { group, controls, skipped, contacts, inspect } = makeTower(
      site.id,
      result.items,
    );
    if (group.children.length) {
      this.clear();
      group.position.copy(this.route.locations[i]);
      group.rotation.z = ((site.angle ?? 0) * Math.PI) / 180;
      group.userData.id = site.id;
      this.root.add(group);
      this.detail = group;
      this.inspectFoundation = inspect;
      this.neighbors.replace(i);
      group.updateWorldMatrix(true, true);
      this.contacts = contacts;
      this.connection.disabled = !contacts.length;
      const center = result.items.find((item) =>
        item.slot.startsWith("TOWER0/"),
      )?.ground;
      if (site.coord[2] != null && center != null) {
        this.route.corridor.add(
          site.id,
          this.route.locations[i],
          center - site.coord[2],
        );
        controls.push({ x: 0, y: 0, z: center - site.coord[2], radius: 0 });
      }
      if (
        precise &&
        (controls.filter((p) => p.radius > 0).length === 4 ||
          (controls.length === 1 && controls[0].radius === 0))
      ) {
        this.land = makeGround(controls);
        if (this.land) {
          this.land.position.copy(group.position);
          this.land.rotation.copy(group.rotation);
          this.root.add(this.land);
        }
      }
      this.updateGround();
      if (!precise && !this.close) this.locate(false);
    }
    this.profile?.draw();
    this.status.textContent =
      site.name +
      (precise ? " · 导线示意" : " · 正在装配…") +
      (this.land
        ? controls.length === 1
          ? " · 中心参考面"
          : " · 地面拟合"
        : "") +
      (!this.detail ? " · 仅塔位" : "") +
      (result.errors + skipped
        ? " · 部分缺失 " + (result.errors + skipped)
        : "");
    this.host.invalidate();
  }
  focus = (id: string) => {
    if (this.signal.aborted) return;
    const i = this.sites.get(id);
    if (i === this.active && i !== undefined) {
      this.locate(false);
      return;
    }
    this.restore = undefined;
    this.generation++;
    this.active = i ?? -1;
    this.profile?.focus(this.active);
    this.syncTerrain();
    this.clear();
    this.enabled(this.active >= 0);
    this.solo = false;
    this.scope.textContent = "只看本塔";
    this.route.root.visible = true;
    if (this.active < 0) {
      this.overviewMode = true;
      this.updateGround();
      this.fit(this.route.byId.get(id) ?? this.route.bounds);
      this.status.textContent = "塔位与导线示意 · 选塔加载装配";
      return;
    }
    const n = this.generation;
    this.locate(false);
    this.status.textContent = "读取塔型…";
    void this.load(this.active, n, false)
      .then(() => {
        if (n === this.generation && !this.signal.aborted)
          return this.load(this.active, n, true);
      })
      .catch(() => {
        if (n === this.generation && !this.signal.aborted)
          this.status.textContent = "塔型未完整加载，保留可用部分";
      });
  };

  dispose() {
    this.generation++;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.stopDistance();
    this.requestId++;
    this.relief.dispose();
    this.profile?.dispose();
    this.neighbors.dispose();
    this.reader.dispose();
    this.remove();
    this.menu.remove();
    if (this.haze && this.host.scene instanceof T.Scene)
      this.host.scene.fog = this.previousFog ?? null;
    disposeGroup(this.root);
    this.host.invalidate();
  }
}
