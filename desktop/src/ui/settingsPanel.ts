import { savedMatrixMode, saveMatrixMode } from '../shared/matrixPolicy.js';
import type { SourceGeometryOccurrenceCatalog } from '@gim/gim-sdk/geometry';
import { reportBackgroundError } from '../utils/backgroundErrors.js';
import { LARGE_IFC_BYTES } from '../config/features.js';
import {
  savedStationColorMode,
  saveStationColorMode,
} from '@gim/gim-primitives/geometry/stationPalette.js';
/**
 * 应用设置面板。
 *
 * 目前包含天地图 API Key（本地数据库保存，不再从 .env 读取）与 IFC 大文件
 * 跳过开关。密钥不写入构建产物，也不随工程缓存分发。
 */
import {
  SETTING_SKIP_LARGE_IFC,
  SETTING_TIANDITU_KEY,
  getSetting,
  isSettingEnabled,
  updateSetting,
} from '../services/project/appSettings.js';

let modal: HTMLElement | null = null;

function close(): void {
  modal?.remove();
  modal = null;
}

function settingsMarkup(skipLarge: boolean, largeMb: number) {
  return `
    <div class="cache-dialog" role="dialog" aria-modal="true" aria-label="设置">
      <div class="cache-head">
        <div>
          <h2>设置</h2>
          <div class="cache-sub">设置保存在本机</div>
        </div>
        <button id="settings-close" class="cache-close" aria-label="关闭">×</button>
      </div>
      <div class="cache-body">
        <section class="settings-section">
          <div class="settings-title">天地图 API Key</div>
          <div class="settings-desc">用于线路工程的卫星影像 / 地形图 / 矢量图底图；留空表示未配置，自动回退 OSM。<a href="https://console.tianditu.gov.cn/" target="_blank" rel="noreferrer">申请 Key</a></div>
          <input id="settings-tianditu-key" class="settings-input" type="password" autocomplete="off"
            placeholder="粘贴天地图 API Key" />
          <label class="settings-check">
            <input id="settings-skip-large" type="checkbox" ${skipLarge ? 'checked' : ''} />
            跳过超过 ${largeMb} MB 的非关键 IFC（默认关闭：后台继续转换）
          </label>
          <div class="settings-note">修改天地图 Key 后，重新打开线路工程生效；跳过开关在下一次打开工程时生效。</div>
        </section>
        <label class="settings-section">变电模型配色
          <select class="settings-input" id="settings-station-colors">
            <option value="standard">标准色（表 A.1）</option><option value="original">模型原色</option>
          </select><span class="settings-note">重新打开工程后生效。</span>
        </label>
        <label class="settings-section">变电与设备矩阵排列
          <select class="settings-input" id="settings-matrix-mode">
            <option value="auto">自动识别（原生样本优先）</option>
            <option value="project-column-major">工程排列（平移在第 13、14、15 项）</option>
            <option value="a3-21-example">附录 A 排列（平移在第 4、8、12 项）</option>
          </select><span class="settings-note" id="settings-matrix-note"></span>
        </label>
        <div id="settings-status" class="settings-status" role="status"></div>
      </div>
      <div class="cache-foot">
        <button id="settings-clear" class="cache-btn danger">清除 Key</button>
        <button id="settings-cancel" class="cache-btn">取消</button>
        <button id="settings-save" class="cache-btn primary">保存</button>
      </div>
    </div>
  `;
}
function matrixNote(sha: string | null, catalog?: SourceGeometryOccurrenceCatalog | null) {
  const scope = sha ? '仅对此文件生效' : '设置默认值';
  const evidence = catalog?.matrixEvidence;
  const layout = catalog?.matrixLayout === 'a3-21-example' ? '附录 A' : '工程';
  const conflict =
    evidence?.project && evidence.appendix ? '检测到两种排列，待判项优先按工程排列读取。' : '';
  const details = evidence
    ? `本次 CBM 无位移项采用${layout}排列。工程证据 ${evidence.project}，附录 A 证据 ${evidence.appendix}，待判 ${evidence.ambiguous}，无效 ${evidence.invalid}。`
    : '';
  return details + conflict + scope + '，重新打开后生效。';
}
export function openSettingsPanel(
  sha: string | null = null,
  catalog?: SourceGeometryOccurrenceCatalog | null,
): void {
  if (modal) return;
  const key = getSetting(SETTING_TIANDITU_KEY);
  const skipLarge = isSettingEnabled(SETTING_SKIP_LARGE_IFC);
  const largeMb = Math.round(LARGE_IFC_BYTES / (1024 * 1024));

  modal = document.createElement('div');
  modal.id = 'settings-modal';
  modal.className = 'cache-modal';
  modal.innerHTML = settingsMarkup(skipLarge, largeMb);
  document.body.appendChild(modal);

  const keyInput = modal.querySelector<HTMLInputElement>('#settings-tianditu-key')!;
  const colors = modal.querySelector<HTMLSelectElement>('#settings-station-colors')!;
  colors.value = savedStationColorMode();
  const matrices = modal.querySelector<HTMLSelectElement>('#settings-matrix-mode')!;
  matrices.value = savedMatrixMode(sha);
  modal.querySelector<HTMLElement>('#settings-matrix-note')!.textContent = matrixNote(sha, catalog);
  keyInput.value = key;
  const skipInput = modal.querySelector<HTMLInputElement>('#settings-skip-large')!;
  const status = modal.querySelector<HTMLElement>('#settings-status')!;
  const setStatus = (text: string, error = false): void => {
    status.textContent = text;
    status.classList.toggle('error', error);
  };

  modal.querySelector('#settings-close')?.addEventListener('click', close);
  modal.querySelector('#settings-cancel')?.addEventListener('click', close);
  modal.addEventListener('click', (event) => {
    if (event.target === modal) close();
  });

  const save = async (): Promise<void> => {
    const saveButton = modal?.querySelector<HTMLButtonElement>('#settings-save');
    if (saveButton) saveButton.disabled = true;
    setStatus('保存中…');
    try {
      await updateSetting(SETTING_TIANDITU_KEY, keyInput.value.trim());
      await updateSetting(SETTING_SKIP_LARGE_IFC, skipInput.checked ? '1' : '0');
      saveStationColorMode(colors.value === 'original' ? 'original' : 'standard');
      saveMatrixMode(sha, matrices.value);
      setStatus('已保存');
      setTimeout(() => {
        if (modal) close();
      }, 400);
    } catch (error) {
      setStatus(`保存失败: ${error instanceof Error ? error.message : String(error)}`, true);
    } finally {
      if (saveButton) saveButton.disabled = false;
    }
  };

  modal.querySelector('#settings-save')?.addEventListener('click', () => {
    void Promise.resolve(save()).catch(reportBackgroundError);
  });
  modal.querySelector('#settings-clear')?.addEventListener('click', () => {
    keyInput.value = '';
    setStatus('Key 已清空，点击“保存”生效');
  });
  keyInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') void Promise.resolve(save()).catch(reportBackgroundError);
  });
}
