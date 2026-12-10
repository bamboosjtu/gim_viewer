import {
  savedStationColorMode,
  saveStationColorMode,
} from "@gim/gim-primitives/geometry/stationPalette.js";
import type { PowerlineProject, BusinessObject } from "@gim/powerline-core";
import { horizontalDistance } from "@gim/powerline-core";
import type { MobileTiming } from "../projects/mobileImportController";
import * as bridge from "../native/bridge";
import type { MapWorkspace } from "../map/workspace";
import { esc } from "./icons";

/** Shell capabilities used by map settings, diagnostics and foreground location. */
export interface MobileMapToolsHost {
  getSettings(): bridge.Settings;
  setSettings(settings: bridge.Settings): void;
  map(): MapWorkspace;
  project(): PowerlineProject | undefined;
  timings(): readonly MobileTiming[];
  selectedObject(): BusinessObject | undefined;
  el(id: string): HTMLElement;
  modal(title: string, content: string, actions?: string): void;
  closeModal(): void;
  bind(id: string, action: () => void): void;
  notify(message: string): void;
  runUiTask(task: Promise<unknown>): void;
}

/**
 * Owns the map settings sheet, its runtime diagnostics, and the explicit
 * foreground-location flow (including tower distance readouts).
 */
export class MobileMapToolsController {
  private gpsBusy = false;
  private gpsPosition?: {
    lon: number;
    lat: number;
    accuracy: number;
    timestamp: number;
  };

  constructor(private readonly host: MobileMapToolsHost) {}

  showSettings(): void {
    this.host.modal(
      "地图与模型设置",
      `<label class="field">变电模型配色（重新打开工程生效）<select id="station-color-mode"><option value="standard">标准色</option><option value="original">原色</option></select></label><label class="field">底图<select id="base-layer">${[
        ["imagery", "天地图 · 影像"],
        ["vector", "天地图 · 矢量"],
        ["terrain", "天地图 · 地形"],
        ["osm", "OpenStreetMap"],
        ["canvas", "无底图工程图"],
      ]
        .map(
          ([v, n]) =>
            `<option value="${v}" ${v === this.host.getSettings().baseLayer ? "selected" : ""}>${n}</option>`,
        )
        .join(
          "",
        )}</select></label><label class="field">天地图密钥<input type="password" id="tdt-key" autocomplete="off" spellcheck="false" placeholder="输入天地图访问密钥" value="${esc(this.host.getSettings().tiandituKey)}"></label><p class="muted">密钥保存在本机。在线底图请求发送至相应地图服务，工程文件不上传。</p><button class="text-button" id="show-diagnostics">查看本机运行信息</button>`,
      '<button class="primary" id="settings-save">保存设置</button>',
    );
    const colors = this.host.el("station-color-mode") as HTMLSelectElement;
    colors.value = savedStationColorMode();
    this.host.bind("settings-save", () =>
      this.host.runUiTask(
        (async () => {
          const settings = {
            baseLayer: (this.host.el("base-layer") as HTMLSelectElement)
              .value as bridge.Settings["baseLayer"],
            tiandituKey: (
              this.host.el("tdt-key") as HTMLInputElement
            ).value.trim(),
          };
          try {
            const previous = this.host.getSettings();
            const mapChanged =
              previous.baseLayer !== settings.baseLayer ||
              previous.tiandituKey !== settings.tiandituKey;
            await bridge.saveSettings(settings);
            saveStationColorMode(
              colors.value === "original" ? "original" : "standard",
            );
            this.host.setSettings(settings);
            this.host.closeModal();
            if (mapChanged) await this.host.map().setBase(settings);
          } catch {
            this.host.notify("设置保存失败");
          }
        })(),
      ),
    );
    this.host.bind("show-diagnostics", () => this.showDiagnostics());
  }

  private showDiagnostics(): void {
    const project = this.host.project();
    const data = {
      parserVersion: project?.parserVersion,
      counts: project?.counts,
      findingCount: project?.findings.length ?? 0,
      timings: this.host.timings().map((t) => ({
        kind: t.kind,
        durationMs: Math.round(t.durationMs),
        phases: t.phases?.map((p) => ({
          stage: p.stage,
          durationMs: Math.round(p.durationMs),
        })),
      })),
    };
    this.host.modal(
      "本机运行信息",
      "<pre>" +
        esc(JSON.stringify(data, null, 2)) +
        '</pre><p class="muted">这些记录不包含地图密钥、当前位置或源文件正文，不会自动上传。</p>',
    );
  }

  async locate(center = true): Promise<void> {
    if (this.gpsBusy) return;
    if (localStorage.getItem("gim-mobile-location-consent") !== "yes") {
      this.host.modal(
        "使用当前位置",
        "<p>仅在你点击定位时读取一次当前位置，用于地图标记与到杆塔的水平直线距离。</p><p>不持续跟踪，不在后台定位，不上传或保存位置。距离仅用于现场查看。</p>",
        '<button class="secondary" id="location-cancel">暂不使用</button><button class="primary" id="location-confirm">继续定位</button>',
      );
      this.host.bind("location-cancel", () => this.host.closeModal());
      this.host.bind("location-confirm", () => {
        localStorage.setItem("gim-mobile-location-consent", "yes");
        this.host.closeModal();
        this.host.runUiTask(this.locate(center));
      });
      return;
    }
    this.gpsBusy = true;
    this.host.el("gps").classList.add("busy");
    try {
      if (!bridge.native) throw new Error("定位需在 Android 应用中使用");
      let permission = await bridge.checkLocationPermissions();
      if (
        permission.coarseLocation !== "granted" &&
        (permission.location === "prompt" ||
          permission.location === "prompt-with-rationale")
      )
        permission = await bridge.requestLocationPermissions();
      if (
        permission.location !== "granted" &&
        permission.coarseLocation !== "granted"
      )
        throw new Error("未授予前台定位权限，可在 Android 设置中开启");
      const position = await bridge.getPosition();
      const p = { coords: position, timestamp: position.timestamp };
      this.gpsPosition = {
        lon: p.coords.longitude,
        lat: p.coords.latitude,
        accuracy: p.coords.accuracy,
        timestamp: p.timestamp,
      };
      this.host
        .map()
        .setGps([p.coords.longitude, p.coords.latitude], p.coords.accuracy);
      if (center) this.host.map().locateGps();
      const tower = this.host.selectedObject();
      if (tower?.kind === "tower") this.updateDistance(tower);
      this.host.notify(`已定位 · 精度约 ${Math.round(p.coords.accuracy)} m`);
    } catch (error) {
      this.host.notify(String(error));
    } finally {
      this.gpsBusy = false;
      this.host.el("gps").classList.remove("busy");
    }
  }

  updateDistance(tower: BusinessObject): void {
    const el = document.getElementById("tower-distance");
    if (!el) return;
    if (!this.gpsPosition || !tower.coordinate) {
      el.textContent = tower.coordinate
        ? "尚未读取当前位置"
        : "杆塔缺少坐标，无法计算距离";
      return;
    }
    const p = this.gpsPosition,
      meters = horizontalDistance([p.lon, p.lat], tower.coordinate);
    el.innerHTML = `<strong>${meters >= 1000 ? (meters / 1000).toFixed(2) + " km" : meters.toFixed(0) + " m"}</strong><span>水平直线距离 · 精度约 ${Math.round(p.accuracy)} m<br>${new Date(p.timestamp).toLocaleTimeString("zh-CN")}</span>`;
  }
}
