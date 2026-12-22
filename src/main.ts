/*
 * negadoctor-web — Main application controller & darkroom UI
 * Licensed under GNU GPL-3.0-or-later.
 */

import './style.css';
import {
  applyAutoBlack,
  applyAutoDmax,
  applyAutoDmin,
  applyAutoExposure,
  applyAutoOffset,
  applyAutoWbHigh,
  applyAutoWbLow,
  clamp,
  cloneParams,
  computeRobustRoiStats,
  createBwFilmPreset,
  createColorFilmPreset,
  linearToSrgb,
  PARAM_BOUNDS,
  smoothParamsEMA,
  solveCasualAutoParams,
  type FilmStock,
  type NegadoctorParams,
  type NonStandardOptions,
} from './core/negadoctor';
import { generateSyntheticNegativeCanvas } from './core/syntheticNegative';
import {
  PARAM_HELP_LIST,
  PARAM_HELP_MAP,
  type ParamHelpId,
} from './core/paramHelp';
import { WebGL2NegadoctorRenderer, type FrameSource } from './gl/renderer';
import { CameraController, type CameraHardwareCaps } from './camera/cameraController';
import { SystemHelper } from './camera/systemHelpers';
import { attachTouchSliderGuard } from './ui/touchSlider';

type SourceKind = 'camera' | 'synthetic' | 'file';
type MaskMode = '3:2' | '6:6' | '4:3' | 'off';
type CaptureMode = 'stack8' | 'single' | 'takePhoto';
type PickerAction = 'dmin' | 'wb_low' | 'wb_high' | null;
type DrawerTab = 'film' | 'correct' | 'print' | 'camera';

const STORAGE_KEY = 'negadoctor-web-v1-preset';

interface AppState {
  sourceKind: SourceKind;
  syntheticStock: FilmStock;
  syntheticDegraded: boolean;
  params: NegadoctorParams;
  env: NonStandardOptions;
  autoTrack: boolean;
  frozen: boolean;
  mirror: boolean;
  rotation: 0 | 1 | 2 | 3;
  maskMode: MaskMode;
  cropOnExport: boolean;
  bypass: boolean;
  showZebra: boolean;
  showPeaking: boolean;
  captureMode: CaptureMode;
  prefer4k: boolean;
  activeTab: DrawerTab;
  drawerOpen: boolean;
  armedPicker: PickerAction;
  zoomScale: number;
  panX: number;
  panY: number;
}

function loadSavedParams(): NegadoctorParams {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createColorFilmPreset();
    const parsed = JSON.parse(raw) as Partial<NegadoctorParams>;
    const base = parsed.filmStock === 'bw' ? createBwFilmPreset() : createColorFilmPreset();
    return {
      ...base,
      ...parsed,
      Dmin: Array.isArray(parsed.Dmin) && parsed.Dmin.length === 3 ? (parsed.Dmin as [number, number, number]) : base.Dmin,
      wbHigh: Array.isArray(parsed.wbHigh) && parsed.wbHigh.length === 3 ? (parsed.wbHigh as [number, number, number]) : base.wbHigh,
      wbLow: Array.isArray(parsed.wbLow) && parsed.wbLow.length === 3 ? (parsed.wbLow as [number, number, number]) : base.wbLow,
    };
  } catch {
    return createColorFilmPreset();
  }
}

/** Computes centered aspect-ratio ROI in normalized displayed canvas coordinates [x, y, w, h] */
function computeMaskRect(displayW: number, displayH: number, mode: MaskMode): [number, number, number, number] {
  if (mode === 'off' || displayW <= 0 || displayH <= 0) return [0, 0, 1, 1];
  const targetRatio = mode === '3:2' ? 1.5 : mode === '6:6' ? 1.0 : 4 / 3;
  const imgRatio = displayW / displayH;
  const fill = 0.84;
  let wNorm: number;
  let hNorm: number;
  if (imgRatio > targetRatio) {
    hNorm = fill;
    wNorm = (hNorm * targetRatio) / imgRatio;
  } else {
    wNorm = fill;
    hNorm = (wNorm * imgRatio) / targetRatio;
  }
  wNorm = Math.min(wNorm, 0.96);
  hNorm = Math.min(hNorm, 0.96);
  return [(1 - wNorm) * 0.5, (1 - hNorm) * 0.5, wNorm, hNorm];
}

/**
 * Inner safe metering ROI inset from the mask edges to exclude 35mm sprocket holes,
 * frame borders, and bare backlight leaks during automatic tracking/calibration.
 */
function computeMeteringRoi(
  displayW: number,
  displayH: number,
  mode: MaskMode
): [number, number, number, number] {
  if (mode === 'off') {
    return [0.18, 0.18, 0.64, 0.64];
  }
  const [mx, my, mw, mh] = computeMaskRect(displayW, displayH, mode);
  const insetX = mw * 0.1;
  const insetY = mh * 0.16;
  return [mx + insetX, my + insetY, mw - insetX * 2, mh - insetY * 2];
}

function rgbLinearToCssHex(rgb: [number, number, number]): string {
  const toByte = (v: number) => Math.round(clamp(linearToSrgb(v), 0, 1) * 255);
  return `rgb(${toByte(rgb[0])}, ${toByte(rgb[1])}, ${toByte(rgb[2])})`;
}

class NegadoctorApp {
  private root: HTMLElement;
  private state: AppState;
  private renderer!: WebGL2NegadoctorRenderer;
  private camera = new CameraController();
  private sys = new SystemHelper();

  private staticSource: HTMLCanvasElement | ImageBitmap | null = null;
  private frozenSnapshot: HTMLCanvasElement | null = null;
  private fileInput!: HTMLInputElement;

  private canvas!: HTMLCanvasElement;
  private canvasWrap!: HTMLElement;
  private stageEl!: HTMLElement;
  private maskLayer!: HTMLElement;
  private maskWindow!: HTMLElement;
  private maskLabel!: HTMLElement;
  private hudBadges!: HTMLElement;
  private pickerBanner!: HTMLElement;
  private pickerReticle!: HTMLElement;
  private pickerLoupe!: HTMLElement;
  private pickerLoupeRing!: HTMLElement;
  private pickerLoupeCanvas!: HTMLCanvasElement;
  private pickerLoupeCtx!: CanvasRenderingContext2D;
  private pickerLoupeReadout!: HTMLElement;
  private shutterFlash!: HTMLElement;
  private toastEl!: HTMLElement;
  private drawerEl!: HTMLElement;
  private hardwareCapsEl!: HTMLElement;
  private deviceSelectEl!: HTMLSelectElement;
  private helpModalEl!: HTMLElement;
  private aboutModalEl!: HTMLElement;
  private activeHelpId: ParamHelpId | null = null;

  private lastAutoSampleTime = 0;
  private toastTimer = 0;
  private reticleHideTimer = 0;
  private capturing = false;
  private rafLoopId = 0;
  private vfcActive = false;
  private detachSliderGuard: (() => void) | null = null;

  // Release-to-commit eyedropper tracking state
  private pickerPointerId: number | null = null;
  private pickerHoverUv: { u: number; v: number; inside: boolean } | null = null;

  // Multi-touch pinch/pan tracking on frozen frame
  private activePointers = new Map<number, { x: number; y: number }>();
  private lastPinchDist = 0;
  private lastDragPos: { x: number; y: number } | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    this.state = {
      sourceKind: 'synthetic',
      syntheticStock: 'color',
      syntheticDegraded: false,
      params: loadSavedParams(),
      env: {
        flare: 0,
        antiMoire: false,
        useFlatField: false,
      },
      autoTrack: true,
      frozen: false,
      mirror: false,
      rotation: 0,
      maskMode: '3:2',
      cropOnExport: true,
      bypass: false,
      showZebra: false,
      showPeaking: false,
      captureMode: 'stack8',
      prefer4k: false,
      activeTab: 'film',
      drawerOpen: window.innerWidth >= 960,
      armedPicker: null,
      zoomScale: 1,
      panX: 0,
      panY: 0,
    };

    this.buildDom();
    this.initRenderer();
    this.loadSyntheticDemo(true);
    this.bindEvents();
    this.syncAllControls();
    this.startRenderLoop();
    this.registerServiceWorker();
  }

  private registerServiceWorker(): void {
    if ('serviceWorker' in navigator && window.isSecureContext) {
      navigator.serviceWorker.register('./sw.js').catch(() => {
        // Ignore SW errors in dev mode
      });
    }
  }

  private buildDom(): void {
    this.root.innerHTML = `
      <div class="top-bar">
        <button type="button" class="logo-btn" id="btn-about" title="关于 negadoctor-web、开源协议与致谢" aria-label="关于 negadoctor-web">
          <img class="logo-img" src="./logo.svg" alt="negadoctor-web" />
        </button>
        <button class="chip-btn primary" id="btn-camera">📷 开启相机</button>
        <button class="chip-btn" id="btn-mode">⚡ 随手自动</button>
        <button class="chip-btn" id="btn-mirror" title="水平镜像翻转（药膜/片基翻正）">⇄ 镜像</button>
        <button class="chip-btn" id="btn-rotate" title="旋转 90°">↻ 0°</button>
        <button class="chip-btn" id="btn-mask" title="画幅遮罩与ROI范围">▭ 3:2</button>
        <button class="chip-btn" id="btn-bypass" title="原片/正片对比">对比</button>
        <button class="chip-btn" id="btn-zebra" title="原始信号过曝斑马纹">斑马</button>
        <button class="chip-btn" id="btn-peaking" title="颗粒峰值对焦">峰值</button>
        <button class="chip-btn" id="btn-orient" title="俯拍灯箱锁定横竖屏">锁向</button>
        <span class="spacer"></span>
        <button class="chip-btn" id="btn-upload" title="导入本地底片图像">📂 导入</button>
      </div>

      <div class="workspace">
        <div class="viewport-col">
          <div class="stage" id="stage">
            <div class="hud-badges" id="hud-badges"></div>
            <div class="canvas-wrap" id="canvas-wrap">
              <canvas id="gl-canvas"></canvas>
            </div>
            <div class="mask-layer" id="mask-layer">
              <div class="mask-window" id="mask-window">
                <span class="mask-label" id="mask-label">3:2</span>
              </div>
            </div>
            <div class="picker-reticle" id="picker-reticle"></div>
            <div class="picker-loupe" id="picker-loupe">
              <div class="picker-loupe-ring" id="picker-loupe-ring">
                <canvas id="picker-loupe-canvas" width="184" height="184"></canvas>
                <div class="picker-loupe-cross">
                  <div class="picker-loupe-box"></div>
                </div>
              </div>
              <div class="picker-loupe-readout" id="picker-loupe-readout">松手确认采样</div>
            </div>
            <div class="picker-banner" id="picker-banner">
              <span id="picker-banner-text">点击画面采样</span>
              <button class="chip-btn" id="btn-cancel-picker" style="height:24px;padding:0 8px;">取消</button>
            </div>
            <div class="shutter-flash" id="shutter-flash"></div>
          </div>

          <div class="bottom-bar">
            <div class="bottom-group">
              <button class="chip-btn" id="btn-lock-quick">🔒 锁定校准</button>
              <button class="chip-btn" id="btn-freeze">❄ 定格</button>
            </div>
            <button class="shutter-btn" id="btn-shutter" title="拍照 / 多帧堆栈导出">
              <span class="shutter-inner"></span>
            </button>
            <div class="bottom-group right">
              <button class="chip-btn" id="btn-stock-quick">彩色</button>
              <button class="chip-btn" id="btn-drawer">⚙ 调色</button>
            </div>
          </div>
        </div>

        <aside class="drawer ${this.state.drawerOpen ? '' : 'collapsed'}" id="drawer">
          <div class="drawer-tabs">
            <button class="drawer-tab active" data-tab="film">胶片</button>
            <button class="drawer-tab" data-tab="correct">校正</button>
            <button class="drawer-tab" data-tab="print">印相</button>
            <button class="drawer-tab" data-tab="camera">相机</button>
          </div>

          <div class="drawer-body">
            <!-- TAB 1: FILM PROPERTIES -->
            <div class="tab-pane active" data-pane="film">
              <div class="section-card">
                <div class="section-header">
                  <span class="section-title">
                    胶片类型与预设
                    <button type="button" class="help-trigger" data-help="filmStock" title="查看详解" aria-label="查看胶片类型与预设详解">?</button>
                  </span>
                  <button class="action-btn" id="btn-reset-params">↺ 重置</button>
                </div>
                <div class="btn-row">
                  <button class="action-btn" id="btn-preset-color">彩色负片 (C-41)</button>
                  <button class="action-btn" id="btn-preset-bw">黑白负片 (B&amp;W)</button>
                </div>
                <div class="btn-row">
                  <button class="action-btn accent" id="btn-auto-all">✨ 框内一键全自动校准</button>
                </div>
              </div>

              <div class="section-card">
                <div class="section-header">
                  <span class="section-title">
                    片基色 D min
                    <button type="button" class="help-trigger" data-help="Dmin" title="查看详解" aria-label="查看片基色 D min 详解">?</button>
                  </span>
                  <div class="swatch-bar">
                    <span class="color-swatch" id="swatch-dmin"></span>
                    <button class="action-btn" id="btn-pick-dmin">💧 吸取片基</button>
                  </div>
                </div>
                <div class="slider-row">
                  <div class="slider-meta">
                    <span class="slider-label"><i class="channel-dot r" id="dot-dmin-r"></i><span id="lbl-dmin-r">D min 红</span></span>
                    <span class="slider-val" id="val-dmin-r"></span>
                  </div>
                  <input type="range" id="sl-dmin-r" min="0.01" max="1.5" step="0.005" />
                </div>
                <div class="slider-row" id="row-dmin-g">
                  <div class="slider-meta">
                    <span class="slider-label"><i class="channel-dot g"></i>D min 绿</span>
                    <span class="slider-val" id="val-dmin-g"></span>
                  </div>
                  <input type="range" id="sl-dmin-g" min="0.01" max="1.5" step="0.005" />
                </div>
                <div class="slider-row" id="row-dmin-b">
                  <div class="slider-meta">
                    <span class="slider-label"><i class="channel-dot b"></i>D min 蓝</span>
                    <span class="slider-val" id="val-dmin-b"></span>
                  </div>
                  <input type="range" id="sl-dmin-b" min="0.01" max="1.5" step="0.005" />
                </div>
              </div>

              <div class="section-card">
                <div class="section-header">
                  <span class="section-title">动态范围与扫描偏置</span>
                </div>
                <div class="slider-row">
                  <div class="slider-meta">
                    <span class="slider-label">
                      最大密度 D max
                      <button type="button" class="help-trigger" data-help="Dmax" title="查看详解" aria-label="查看最大密度 D max 详解">?</button>
                    </span>
                    <span class="slider-val" id="val-dmax"></span>
                  </div>
                  <input type="range" id="sl-dmax" min="0.1" max="6.0" step="0.01" />
                </div>
                <div class="slider-row">
                  <div class="slider-meta">
                    <span class="slider-label">
                      扫描曝光偏移 Offset
                      <button type="button" class="help-trigger" data-help="offset" title="查看详解" aria-label="查看扫描曝光偏移 Offset 详解">?</button>
                    </span>
                    <span class="slider-val" id="val-offset"></span>
                  </div>
                  <input type="range" id="sl-offset" min="-1.0" max="1.0" step="0.005" />
                </div>
                <div class="btn-row">
                  <button class="action-btn" id="btn-auto-dmax">自动 D max</button>
                  <button class="action-btn" id="btn-auto-offset">自动 Offset</button>
                </div>
              </div>
            </div>

            <!-- TAB 2: CORRECTIONS & NON-STANDARD ENV -->
            <div class="tab-pane" data-pane="correct">
              <div class="section-card">
                <div class="section-header">
                  <span class="section-title">非标光源环境补偿</span>
                </div>
                <div class="btn-row">
                  <span class="inline-control-pair">
                    <button class="action-btn" id="btn-capture-ff">☀ 空拍背光匀光</button>
                    <button type="button" class="help-trigger" data-help="flatField" title="查看详解" aria-label="查看空拍背光平场匀光详解">?</button>
                  </span>
                  <button class="action-btn" id="btn-toggle-ff" style="display:none;">平场：关</button>
                  <span class="inline-control-pair">
                    <button class="action-btn" id="btn-anti-moire">屏幕去摩尔纹</button>
                    <button type="button" class="help-trigger" data-help="antiMoire" title="查看详解" aria-label="查看屏幕背光去摩尔纹详解">?</button>
                  </span>
                </div>
                <div class="slider-row">
                  <div class="slider-meta">
                    <span class="slider-label">
                      去表面环境反光 (Flare)
                      <button type="button" class="help-trigger" data-help="flare" title="查看详解" aria-label="查看去表面环境反光 Flare 详解">?</button>
                    </span>
                    <span class="slider-val" id="val-flare"></span>
                  </div>
                  <input type="range" id="sl-flare" min="0" max="0.25" step="0.002" />
                </div>
                <p class="hint-text">对着电脑/平板白屏或台灯隔纸看片时，可先移开底片点“空拍背光匀光”，开灯反光发灰时微调 Flare。</p>
              </div>

              <div class="section-card">
                <div class="section-header">
                  <span class="section-title">
                    阴影偏色校正 (WB Low)
                    <button type="button" class="help-trigger" data-help="wbLow" title="查看详解" aria-label="查看阴影偏色校正 WB Low 详解">?</button>
                  </span>
                  <button class="action-btn" id="btn-pick-wb-low">💧 吸取阴影</button>
                </div>
                <div class="slider-row">
                  <div class="slider-meta"><span class="slider-label"><i class="channel-dot r"></i>阴影红偏移</span><span class="slider-val" id="val-wbl-r"></span></div>
                  <input type="range" id="sl-wbl-r" min="0.1" max="4.0" step="0.01" />
                </div>
                <div class="slider-row">
                  <div class="slider-meta"><span class="slider-label"><i class="channel-dot g"></i>阴影绿偏移</span><span class="slider-val" id="val-wbl-g"></span></div>
                  <input type="range" id="sl-wbl-g" min="0.1" max="4.0" step="0.01" />
                </div>
                <div class="slider-row">
                  <div class="slider-meta"><span class="slider-label"><i class="channel-dot b"></i>阴影蓝偏移</span><span class="slider-val" id="val-wbl-b"></span></div>
                  <input type="range" id="sl-wbl-b" min="0.1" max="4.0" step="0.01" />
                </div>
              </div>

              <div class="section-card">
                <div class="section-header">
                  <span class="section-title">
                    高光白平衡 (WB High)
                    <button type="button" class="help-trigger" data-help="wbHigh" title="查看详解" aria-label="查看高光白平衡 WB High 详解">?</button>
                  </span>
                  <button class="action-btn" id="btn-pick-wb-high">💧 吸取高光</button>
                </div>
                <div class="slider-row">
                  <div class="slider-meta"><span class="slider-label"><i class="channel-dot r"></i>高光红增益</span><span class="slider-val" id="val-wbh-r"></span></div>
                  <input type="range" id="sl-wbh-r" min="0.1" max="4.0" step="0.01" />
                </div>
                <div class="slider-row">
                  <div class="slider-meta"><span class="slider-label"><i class="channel-dot g"></i>高光绿增益</span><span class="slider-val" id="val-wbh-g"></span></div>
                  <input type="range" id="sl-wbh-g" min="0.1" max="4.0" step="0.01" />
                </div>
                <div class="slider-row">
                  <div class="slider-meta"><span class="slider-label"><i class="channel-dot b"></i>高光蓝增益</span><span class="slider-val" id="val-wbh-b"></span></div>
                  <input type="range" id="sl-wbh-b" min="0.1" max="4.0" step="0.01" />
                </div>
              </div>
            </div>

            <!-- TAB 3: PRINT PROPERTIES & EXPORT -->
            <div class="tab-pane" data-pane="print">
              <div class="section-card">
                <div class="section-header">
                  <span class="section-title">虚拟相纸与印相曝光</span>
                </div>
                <div class="slider-row">
                  <div class="slider-meta">
                    <span class="slider-label">
                      相纸黑位密度 Black
                      <button type="button" class="help-trigger" data-help="black" title="查看详解" aria-label="查看相纸黑位密度 Black 详解">?</button>
                    </span>
                    <span class="slider-val" id="val-black"></span>
                  </div>
                  <input type="range" id="sl-black" min="-0.5" max="0.5" step="0.002" />
                </div>
                <div class="slider-row">
                  <div class="slider-meta">
                    <span class="slider-label">
                      相纸号数反差 Gamma
                      <button type="button" class="help-trigger" data-help="gamma" title="查看详解" aria-label="查看相纸号数反差 Gamma 详解">?</button>
                    </span>
                    <span class="slider-val" id="val-gamma"></span>
                  </div>
                  <input type="range" id="sl-gamma" min="1.0" max="8.0" step="0.05" />
                </div>
                <div class="slider-row">
                  <div class="slider-meta">
                    <span class="slider-label">
                      高光柔焦压缩 Soft Clip
                      <button type="button" class="help-trigger" data-help="softClip" title="查看详解" aria-label="查看高光柔焦压缩 Soft Clip 详解">?</button>
                    </span>
                    <span class="slider-val" id="val-softclip"></span>
                  </div>
                  <input type="range" id="sl-softclip" min="0.05" max="1.0" step="0.005" />
                </div>
                <div class="slider-row">
                  <div class="slider-meta">
                    <span class="slider-label">
                      印相曝光 Exposure (EV)
                      <button type="button" class="help-trigger" data-help="exposure" title="查看详解" aria-label="查看印相曝光 Exposure 详解">?</button>
                    </span>
                    <span class="slider-val" id="val-exposure"></span>
                  </div>
                  <input type="range" id="sl-exposure" min="-1.0" max="1.0" step="0.01" />
                </div>
                <div class="btn-row">
                  <button class="action-btn" id="btn-auto-black">自动黑位</button>
                  <button class="action-btn" id="btn-auto-exposure">自动曝光</button>
                  <button class="action-btn" id="btn-save-preset">💾 存为默认预设</button>
                </div>
              </div>

              <div class="section-card">
                <div class="section-header">
                  <span class="section-title">
                    快门抓拍与导出设置
                    <button type="button" class="help-trigger" data-help="captureMode" title="查看详解" aria-label="查看快门抓拍与导出设置详解">?</button>
                  </span>
                </div>
                <div class="btn-row">
                  <button class="action-btn" id="btn-cap-stack">8帧浮点堆栈降噪</button>
                  <button class="action-btn" id="btn-cap-single">单帧快拍</button>
                  <button class="action-btn" id="btn-cap-photo" style="display:none;">全像素拍照</button>
                </div>
                <div class="btn-row">
                  <button class="action-btn" id="btn-crop-export">按画幅框裁剪导出：开</button>
                </div>
              </div>
            </div>

            <!-- TAB 4: CAMERA & TEST SOURCES -->
            <div class="tab-pane" data-pane="camera">
              <div class="section-card">
                <div class="section-header">
                  <span class="section-title">摄像头设备与分辨率</span>
                </div>
                <select class="dark-select" id="select-camera">
                  <option value="">点击“开启相机”后列出可用镜头...</option>
                </select>
                <div class="btn-row">
                  <button class="action-btn accent" id="btn-camera-panel">📷 开启 / 重连相机</button>
                  <button class="action-btn" id="btn-res-toggle">分辨率：1080p</button>
                </div>
              </div>

              <div class="section-card">
                <div class="section-header">
                  <span class="section-title">
                    硬件参数锁定 (Android Chrome / UVC)
                    <button type="button" class="help-trigger" data-help="hwWhiteBalance" title="查看详解" aria-label="查看硬件参数锁定详解">?</button>
                  </span>
                </div>
                <div id="hardware-caps">
                  <p class="hint-text">开启相机后将自动探测当前镜头支持的硬件锁白平衡、色温、曝光补偿、手动对焦与变焦能力。</p>
                </div>
              </div>

              <div class="section-card">
                <div class="section-header">
                  <span class="section-title">无摄像头测试负片与本地导入</span>
                </div>
                <div class="btn-row">
                  <button class="action-btn" id="btn-demo-color">C-41 标准负片</button>
                  <button class="action-btn" id="btn-demo-degraded">恶劣非标光源模拟</button>
                  <button class="action-btn" id="btn-demo-bw">黑白测试负片</button>
                  <button class="action-btn" id="btn-upload-panel">📂 导入本地图片</button>
                </div>
                <p class="hint-text" id="gpu-caps-hint"></p>
              </div>
            </div>
          </div>
        </aside>
      </div>

      <div class="help-modal" id="help-modal" role="dialog" aria-modal="true" aria-labelledby="help-modal-title">
        <div class="help-modal-shell">
          <header class="help-modal-header">
            <div class="help-modal-heading">
              <span class="help-category-pill" id="help-category"></span>
              <h2 class="help-title" id="help-modal-title"></h2>
              <div class="help-tech-row">
                <span class="help-tech-name" id="help-tech-name"></span>
                <span class="help-live-val" id="help-live-val"></span>
              </div>
            </div>
            <button type="button" class="help-close-btn" id="btn-help-close" aria-label="关闭参数详解">✕</button>
          </header>

          <div class="help-modal-body" id="help-modal-body">
            <div class="help-summary-box" id="help-summary"></div>
            <div class="help-stage-tag" id="help-stage"></div>

            <section class="help-block">
              <h3 class="help-block-title">物理与算法原理</h3>
              <p id="help-physics"></p>
            </section>

            <section class="help-block help-darkroom-block" id="help-darkroom-section">
              <h3 class="help-block-title">🎞 传统暗房放大对应与操作</h3>
              <div class="help-darkroom-eq" id="help-darkroom-eq"></div>
              <span class="help-darkroom-op-label">传统暗房对应操作：</span>
              <p id="help-darkroom-op"></p>
            </section>

            <section class="help-block">
              <h3 class="help-block-title">调节方向与画面变化</h3>
              <div class="help-direction-grid">
                <div class="help-dir-card">
                  <span class="help-dir-label dec">← 调小 / 偏低 / 关闭</span>
                  <p id="help-dec"></p>
                </div>
                <div class="help-dir-card">
                  <span class="help-dir-label inc">调大 / 偏高 / 开启 →</span>
                  <p id="help-inc"></p>
                </div>
              </div>
            </section>

            <section class="help-block">
              <h3 class="help-block-title">实操建议与避坑指南</h3>
              <ul class="help-tips-list" id="help-tips"></ul>
            </section>

            <section class="help-block" id="help-related-section">
              <h3 class="help-block-title">相关联动参数（点击直达）</h3>
              <div class="help-related-row" id="help-related"></div>
            </section>
          </div>

          <footer class="help-modal-footer">
            <button type="button" class="action-btn" id="btn-help-prev">← 上一项</button>
            <span class="help-nav-counter" id="help-counter"></span>
            <div class="btn-row">
              <button type="button" class="action-btn" id="btn-help-next">下一项 →</button>
              <button type="button" class="action-btn accent" id="btn-help-done">返回调色</button>
            </div>
          </footer>
        </div>
      </div>

      <div class="about-modal" id="about-modal" role="dialog" aria-modal="true" aria-labelledby="about-modal-title">
        <div class="about-card">
          <header class="about-header">
            <div class="about-brand-wrap">
              <img class="about-logo-img" src="./logo.svg" alt="negadoctor-web" id="about-modal-title" />
              <span class="about-version">v0.1.0</span>
            </div>
            <button type="button" class="help-close-btn" id="btn-about-close" aria-label="关闭关于弹窗">✕</button>
          </header>

          <div class="about-body">
            <p class="about-lead">
              基于 Kodak Cineon 胶片密度学与虚拟相纸印相模型的纯前端实时负片反相取景与快扫工具，所有图像处理均在本地浏览器 WebGL2 GPU 完成，零图片上传。
            </p>

            <section class="about-section credits">
              <h3 class="about-section-title">Credits · 致谢 darktable</h3>
              <p>
                本项目核心胶片反相算法、参数体系与自动解算公式移植自开源暗房软件
                <strong>darktable</strong> 的 <code>negadoctor</code> 模块（<code>negadoctor.c</code> / <code>negadoctor.cl</code>，Copyright © 2020–2026 darktable developers），基于 Kodak Cineon 密度学模型与 OpenEXR 高光压缩算法。上游参考源码完整保留于本仓库根目录作为数学真值基准。
              </p>
              <div class="about-links">
                <a class="about-link-btn" href="https://www.darktable.org/" target="_blank" rel="noopener noreferrer">↗ darktable 官网</a>
                <a class="about-link-btn" href="https://github.com/darktable-org/darktable" target="_blank" rel="noopener noreferrer">↗ darktable GitHub</a>
              </div>
            </section>

            <section class="about-section">
              <h3 class="about-section-title">开源协议与版权声明 (License &amp; Copyright)</h3>
              <p>
                <strong>Copyright © 2026 ForgottenSword07 &amp; contributors</strong><br />
                本项目遵循 <strong>GNU General Public License v3.0 or later (GPL-3.0-or-later)</strong> 协议开源。你可以自由使用、修改与再分发本软件，但衍生与再分发作品须以相同 GPLv3+ 协议公开源码；本软件按“现状”提供，不附带任何明示或暗示担保（WITHOUT ANY WARRANTY）。
              </p>
              <div class="about-links">
                <a class="about-link-btn" href="https://github.com/ForgottenSword07/negadoctor-web/blob/main/LICENSE" target="_blank" rel="noopener noreferrer">↗ 查看 GPL-3.0 协议文本</a>
              </div>
            </section>

            <section class="about-section">
              <h3 class="about-section-title">项目源码仓库 (Repository)</h3>
              <p>欢迎查阅源码、反馈实机兼容性问题或贡献改进建议。</p>
              <div class="about-links">
                <a class="about-link-btn primary" href="https://github.com/ForgottenSword07/negadoctor-web" target="_blank" rel="noopener noreferrer">↗ 访问 GitHub 仓库</a>
                <a class="about-link-btn" href="https://github.com/ForgottenSword07/negadoctor-web/issues" target="_blank" rel="noopener noreferrer">↗ 提交 Issue 反馈</a>
              </div>
            </section>
          </div>

          <footer class="about-footer">
            <button type="button" class="action-btn accent" id="btn-about-done">关闭</button>
          </footer>
        </div>
      </div>

      <div class="toast" id="toast"></div>
      <input type="file" id="file-input" accept="image/*" style="display:none" />
    `;

    this.canvas = this.q('#gl-canvas') as HTMLCanvasElement;
    this.canvasWrap = this.q('#canvas-wrap');
    this.stageEl = this.q('#stage');
    this.maskLayer = this.q('#mask-layer');
    this.maskWindow = this.q('#mask-window');
    this.maskLabel = this.q('#mask-label');
    this.hudBadges = this.q('#hud-badges');
    this.pickerBanner = this.q('#picker-banner');
    this.pickerReticle = this.q('#picker-reticle');
    this.pickerLoupe = this.q('#picker-loupe');
    this.pickerLoupeRing = this.q('#picker-loupe-ring');
    this.pickerLoupeCanvas = this.q('#picker-loupe-canvas') as HTMLCanvasElement;
    this.pickerLoupeCtx = this.pickerLoupeCanvas.getContext('2d')!;
    this.pickerLoupeReadout = this.q('#picker-loupe-readout');
    this.shutterFlash = this.q('#shutter-flash');
    this.toastEl = this.q('#toast');
    this.drawerEl = this.q('#drawer');
    this.hardwareCapsEl = this.q('#hardware-caps');
    this.deviceSelectEl = this.q('#select-camera') as HTMLSelectElement;
    this.helpModalEl = this.q('#help-modal');
    this.aboutModalEl = this.q('#about-modal');
    this.fileInput = this.q('#file-input') as HTMLInputElement;
  }

  private q(sel: string): HTMLElement {
    const el = this.root.querySelector(sel);
    if (!el) throw new Error(`Missing element ${sel}`);
    return el as HTMLElement;
  }

  private initRenderer(): void {
    this.renderer = new WebGL2NegadoctorRenderer(this.canvas);
    const c = this.renderer.capabilities;
    this.q('#gpu-caps-hint').textContent = `GPU: WebGL2 · 浮点堆栈 ${
      c.floatFbo ? 'RGBA16F 就绪' : 'RGBA8 回退'
    } · 最大纹理 ${c.maxTextureSize}px${c.displayP3 ? ' · Display-P3' : ''}`;
  }

  private showToast(msg: string, duration = 2200): void {
    this.toastEl.textContent = msg;
    this.toastEl.classList.add('visible');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove('visible');
    }, duration);
  }

  private loadSyntheticDemo(resetParams = false): void {
    this.camera.stop();
    this.sys.releaseWakeLock();
    this.state.sourceKind = 'synthetic';
    this.state.frozen = false;
    this.resetZoomPan();
    this.staticSource = generateSyntheticNegativeCanvas({
      stock: this.state.syntheticStock,
      degradedEnv: this.state.syntheticDegraded,
    });
    if (resetParams) {
      this.state.params =
        this.state.syntheticStock === 'bw' ? createBwFilmPreset() : createColorFilmPreset();
    }
    this.renderer.uploadSource(this.staticSource);
    this.renderCurrentFrame(true);
    this.syncAllControls();
  }

  private async startCamera(deviceId?: string): Promise<void> {
    try {
      this.showToast('正在申请摄像头权限...', 1500);
      const caps = await this.camera.start({
        deviceId: deviceId || undefined,
        prefer4k: this.state.prefer4k,
      });
      this.state.sourceKind = 'camera';
      this.state.frozen = false;
      this.resetZoomPan();
      await this.sys.acquireWakeLock();

      const devices = await this.camera.listDevices();
      this.populateDeviceSelect(devices);
      this.renderHardwareCapabilities(caps);
      this.syncAllControls();
      this.showToast(
        `相机已就绪 (${this.camera.video.videoWidth}×${this.camera.video.videoHeight})`
      );
      this.pumpVideoFrameCallback();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '无法打开摄像头';
      this.showToast(msg, 3500);
    }
  }

  private populateDeviceSelect(devices: { deviceId: string; label: string }[]): void {
    const activeId = this.camera.getActiveDeviceId();
    this.deviceSelectEl.innerHTML = devices.length
      ? devices
          .map(
            (d) =>
              `<option value="${d.deviceId}" ${d.deviceId === activeId ? 'selected' : ''}>${
                d.label
              }</option>`
          )
          .join('')
      : '<option value="">未发现可用视频设备</option>';
  }

  /** Dynamically render ONLY hardware camera controls exposed by track.getCapabilities() */
  private renderHardwareCapabilities(caps: CameraHardwareCaps): void {
    const btnPhoto = this.q('#btn-cap-photo');
    btnPhoto.style.display = caps.canTakePhoto ? 'inline-flex' : 'none';
    if (!caps.canTakePhoto && this.state.captureMode === 'takePhoto') {
      this.state.captureMode = 'stack8';
    }

    const settings = this.camera.getSettings();
    const rows: string[] = [];

    // White Balance lock & manual color temperature
    if (caps.whiteBalanceModes?.includes('manual')) {
      const isManual = settings.whiteBalanceMode === 'manual';
      rows.push(`
        <div class="btn-row">
          <span class="inline-control-pair">
            <button class="action-btn ${isManual ? 'active' : ''}" id="hw-wb-lock">
              ${isManual ? '🔒 已锁定硬件白平衡' : '🔓 锁定硬件白平衡 (防橙罩漂移)'}
            </button>
            <button type="button" class="help-trigger" data-help="hwWhiteBalance" title="查看详解" aria-label="查看硬件白平衡锁定详解">?</button>
          </span>
        </div>
      `);
    }
    if (caps.colorTemperature) {
      const r = caps.colorTemperature;
      const cur = settings.colorTemperature ?? Math.round((r.min + r.max) * 0.5);
      rows.push(`
        <div class="slider-row">
          <div class="slider-meta">
            <span class="slider-label">
              硬件色温 (K)
              <button type="button" class="help-trigger" data-help="hwWhiteBalance" title="查看详解" aria-label="查看硬件色温详解">?</button>
            </span>
            <span class="slider-val" id="hw-val-ct">${Math.round(cur)} K</span>
          </div>
          <input type="range" id="hw-ct" min="${r.min}" max="${r.max}" step="${r.step || 50}" value="${cur}" />
        </div>
      `);
    }

    // Exposure mode / compensation / shutter / ISO
    if (caps.exposureModes?.includes('manual')) {
      const isManual = settings.exposureMode === 'manual';
      rows.push(`
        <div class="btn-row">
          <span class="inline-control-pair">
            <button class="action-btn ${isManual ? 'active' : ''}" id="hw-ae-lock">
              ${isManual ? '🔒 已锁定硬件曝光' : '🔓 锁定硬件曝光'}
            </button>
            <button type="button" class="help-trigger" data-help="hwExposure" title="查看详解" aria-label="查看硬件曝光锁定详解">?</button>
          </span>
        </div>
      `);
    }
    if (caps.exposureCompensation) {
      const r = caps.exposureCompensation;
      const cur = settings.exposureCompensation ?? 0;
      rows.push(`
        <div class="slider-row">
          <div class="slider-meta">
            <span class="slider-label">
              硬件曝光补偿 (向右曝光 ETTR)
              <button type="button" class="help-trigger" data-help="hwExposure" title="查看详解" aria-label="查看硬件曝光补偿详解">?</button>
            </span>
            <span class="slider-val" id="hw-val-ev">${cur.toFixed(1)} EV</span>
          </div>
          <input type="range" id="hw-ev" min="${r.min}" max="${r.max}" step="${r.step || 0.1}" value="${cur}" />
        </div>
      `);
    }
    if (caps.iso) {
      const r = caps.iso;
      const cur = settings.iso ?? r.min;
      rows.push(`
        <div class="slider-row">
          <div class="slider-meta">
            <span class="slider-label">
              硬件感光度 ISO
              <button type="button" class="help-trigger" data-help="hwExposure" title="查看详解" aria-label="查看硬件感光度 ISO 详解">?</button>
            </span>
            <span class="slider-val" id="hw-val-iso">${Math.round(cur)}</span>
          </div>
          <input type="range" id="hw-iso" min="${r.min}" max="${r.max}" step="${r.step || 10}" value="${cur}" />
        </div>
      `);
    }

    // Focus mode & manual focus distance
    if (caps.focusModes?.includes('manual') && caps.focusDistance) {
      const r = caps.focusDistance;
      const cur = settings.focusDistance ?? r.min;
      rows.push(`
        <div class="slider-row">
          <div class="slider-meta">
            <span class="slider-label">
              手动对焦距离 (配合峰值对焦)
              <button type="button" class="help-trigger" data-help="hwFocus" title="查看详解" aria-label="查看手动对焦距离详解">?</button>
            </span>
            <span class="slider-val" id="hw-val-focus">${cur.toFixed(2)}</span>
          </div>
          <input type="range" id="hw-focus" min="${r.min}" max="${r.max}" step="${r.step || 0.01}" value="${cur}" />
        </div>
      `);
    }

    // Optical / digital zoom
    if (caps.zoom && caps.zoom.max > caps.zoom.min) {
      const r = caps.zoom;
      const cur = settings.zoom ?? r.min;
      rows.push(`
        <div class="slider-row">
          <div class="slider-meta">
            <span class="slider-label">
              镜头变焦 Zoom
              <button type="button" class="help-trigger" data-help="hwZoom" title="查看详解" aria-label="查看镜头变焦 Zoom 详解">?</button>
            </span>
            <span class="slider-val" id="hw-val-zoom">${cur.toFixed(1)}×</span>
          </div>
          <input type="range" id="hw-zoom" min="${r.min}" max="${r.max}" step="${r.step || 0.1}" value="${cur}" />
        </div>
      `);
    }

    if (rows.length === 0) {
      this.hardwareCapsEl.innerHTML =
        '<p class="hint-text">当前浏览器/镜头未暴露手动硬件约束（如 iOS Safari 或基础摄像头），已自动切换为软件实时追踪与触控吸管校准模式。</p>';
      return;
    }

    this.hardwareCapsEl.innerHTML = rows.join('');

    this.hardwareCapsEl.querySelector('#hw-wb-lock')?.addEventListener('click', async () => {
      const cur = this.camera.getSettings().whiteBalanceMode;
      const next = cur === 'manual' ? 'continuous' : 'manual';
      const ok = await this.camera.applyConstraint({ whiteBalanceMode: next });
      this.showToast(ok ? (next === 'manual' ? '已锁定硬件白平衡' : '已恢复自动白平衡') : '该镜头不支持白平衡切换');
      this.renderHardwareCapabilities(this.camera.getCapabilities());
    });

    this.hardwareCapsEl.querySelector('#hw-ct')?.addEventListener('input', async (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      const lbl = this.hardwareCapsEl.querySelector('#hw-val-ct');
      if (lbl) lbl.textContent = `${Math.round(val)} K`;
      await this.camera.applyConstraint({ whiteBalanceMode: 'manual', colorTemperature: val });
    });

    this.hardwareCapsEl.querySelector('#hw-ae-lock')?.addEventListener('click', async () => {
      const cur = this.camera.getSettings().exposureMode;
      const next = cur === 'manual' ? 'continuous' : 'manual';
      const ok = await this.camera.applyConstraint({ exposureMode: next });
      this.showToast(ok ? (next === 'manual' ? '已锁定硬件曝光' : '已恢复自动曝光') : '该镜头不支持曝光模式切换');
      this.renderHardwareCapabilities(this.camera.getCapabilities());
    });

    this.hardwareCapsEl.querySelector('#hw-ev')?.addEventListener('input', async (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      const lbl = this.hardwareCapsEl.querySelector('#hw-val-ev');
      if (lbl) lbl.textContent = `${val.toFixed(1)} EV`;
      await this.camera.applyConstraint({ exposureCompensation: val });
    });

    this.hardwareCapsEl.querySelector('#hw-iso')?.addEventListener('input', async (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      const lbl = this.hardwareCapsEl.querySelector('#hw-val-iso');
      if (lbl) lbl.textContent = `${Math.round(val)}`;
      await this.camera.applyConstraint({ exposureMode: 'manual', iso: val });
    });

    this.hardwareCapsEl.querySelector('#hw-focus')?.addEventListener('input', async (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      const lbl = this.hardwareCapsEl.querySelector('#hw-val-focus');
      if (lbl) lbl.textContent = val.toFixed(2);
      await this.camera.applyConstraint({ focusMode: 'manual', focusDistance: val });
    });

    this.hardwareCapsEl.querySelector('#hw-zoom')?.addEventListener('input', async (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      const lbl = this.hardwareCapsEl.querySelector('#hw-val-zoom');
      if (lbl) lbl.textContent = `${val.toFixed(1)}×`;
      await this.camera.applyConstraint({ zoom: val });
    });
  }

  private getActiveFrameSource(): FrameSource | null {
    if (this.state.frozen && this.frozenSnapshot) return this.frozenSnapshot;
    if (this.state.sourceKind === 'camera' && this.camera.isActive()) {
      return this.camera.video;
    }
    return this.staticSource;
  }

  private getDisplayDimensions(): { width: number; height: number } {
    const src = this.renderer.getSourceSize();
    const rotated = this.state.rotation === 1 || this.state.rotation === 3;
    return rotated
      ? { width: src.height, height: src.width }
      : { width: src.width, height: src.height };
  }

  /** Main rendering loop — aligns with requestVideoFrameCallback for live camera power efficiency */
  private startRenderLoop(): void {
    const tick = () => {
      if (this.state.sourceKind === 'camera' && this.camera.isActive() && !this.state.frozen) {
        if (!this.vfcActive) {
          this.renderer.uploadSource(this.camera.video);
          this.maybeRunAutoTracker();
          this.renderCurrentFrame(false);
        }
      } else {
        // Static or frozen source: only redraw continuously if animated zebra is on
        if (this.state.showZebra) {
          this.renderCurrentFrame(false);
        } else if (this.state.autoTrack && !this.state.frozen) {
          const ran = this.maybeRunAutoTracker();
          if (ran) this.renderCurrentFrame(false);
        }
      }
      this.rafLoopId = requestAnimationFrame(tick);
    };
    this.rafLoopId = requestAnimationFrame(tick);
  }

  private pumpVideoFrameCallback(): void {
    const video = this.camera.video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
    };
    if (typeof video.requestVideoFrameCallback !== 'function') {
      this.vfcActive = false;
      return;
    }
    this.vfcActive = true;
    const onFrame = () => {
      if (!this.camera.isActive() || this.state.sourceKind !== 'camera') {
        this.vfcActive = false;
        return;
      }
      if (!this.state.frozen) {
        this.renderer.uploadSource(this.camera.video);
        this.maybeRunAutoTracker();
        this.renderCurrentFrame(false);
      }
      video.requestVideoFrameCallback!(onFrame);
    };
    video.requestVideoFrameCallback(onFrame);
  }

  /** Throttled 10Hz casual auto-tracker operating strictly on 128x96 ROI crop (<0.5ms) */
  private maybeRunAutoTracker(force = false): boolean {
    if (!this.state.autoTrack && !force) return false;
    const now = performance.now();
    if (!force && now - this.lastAutoSampleTime < 110) return false;
    this.lastAutoSampleTime = now;

    const src = this.getActiveFrameSource();
    if (!src) return false;

    const dim = this.getDisplayDimensions();
    const roi = computeMeteringRoi(dim.width, dim.height, this.state.maskMode);
    const sampled = this.renderer.sampleRoiRgba(src, this.state.mirror, this.state.rotation, roi);
    if (!sampled) return false;

    const stats = computeRobustRoiStats(sampled.rgba, {
      flare: this.state.env.flare,
      flatFieldLinear: this.state.env.useFlatField ? sampled.flatFieldSample : null,
      filmStock: this.state.params.filmStock,
      rejectBareBacklight: true,
    });
    const target = solveCasualAutoParams(this.state.params, stats);
    this.state.params = force ? target : smoothParamsEMA(this.state.params, target, 0.24);
    this.syncParamSliders();
    return true;
  }

  private renderCurrentFrame(updateLayout = true): void {
    this.renderer.render({
      params: this.state.params,
      env: this.state.env,
      mirror: this.state.mirror,
      rotation: this.state.rotation,
      bypass: this.state.bypass,
      showZebra: this.state.showZebra,
      showPeaking: this.state.showPeaking,
    });
    if (updateLayout) {
      this.updateMaskOverlayGeometry();
    }
  }

  private updateMaskOverlayGeometry(): void {
    const stageRect = this.stageEl.getBoundingClientRect();
    const canvasRect = this.canvas.getBoundingClientRect();
    if (canvasRect.width <= 0 || canvasRect.height <= 0) return;

    if (this.state.maskMode === 'off') {
      this.maskLayer.style.display = 'none';
      return;
    }

    this.maskLayer.style.display = 'block';
    this.maskLayer.style.left = `${canvasRect.left - stageRect.left}px`;
    this.maskLayer.style.top = `${canvasRect.top - stageRect.top}px`;
    this.maskLayer.style.width = `${canvasRect.width}px`;
    this.maskLayer.style.height = `${canvasRect.height}px`;

    const [rx, ry, rw, rh] = computeMaskRect(canvasRect.width, canvasRect.height, this.state.maskMode);
    this.maskWindow.style.left = `${rx * 100}%`;
    this.maskWindow.style.top = `${ry * 100}%`;
    this.maskWindow.style.width = `${rw * 100}%`;
    this.maskWindow.style.height = `${rh * 100}%`;
    this.maskLabel.textContent = this.state.maskMode;
  }

  private resetZoomPan(): void {
    this.state.zoomScale = 1;
    this.state.panX = 0;
    this.state.panY = 0;
    this.applyZoomPanCss();
  }

  private applyZoomPanCss(): void {
    const { zoomScale, panX, panY } = this.state;
    this.canvasWrap.style.transform =
      zoomScale === 1 && panX === 0 && panY === 0
        ? ''
        : `translate(${panX}px, ${panY}px) scale(${zoomScale})`;
    this.updateMaskOverlayGeometry();
  }

  private toggleFreeze(): void {
    if (this.state.frozen) {
      this.state.frozen = false;
      this.frozenSnapshot = null;
      this.resetZoomPan();
      const src = this.getActiveFrameSource();
      if (src) this.renderer.uploadSource(src);
      this.renderCurrentFrame(true);
      this.syncAllControls();
      this.showToast('已恢复实时取景');
      return;
    }

    const src = this.getActiveFrameSource();
    if (!src) return;
    const { width, height } = this.renderer.getSourceSize();
    const snap = document.createElement('canvas');
    snap.width = width;
    snap.height = height;
    snap.getContext('2d')!.drawImage(src, 0, 0, width, height);
    this.frozenSnapshot = snap;
    this.state.frozen = true;
    this.renderer.uploadSource(snap);
    this.renderCurrentFrame(true);
    this.syncAllControls();
    this.showToast('画面已定格（支持双指/滚轮缩放细看）');
  }

  private runAutoCalibrator(kind: 'all' | 'dmax' | 'offset' | 'black' | 'exposure'): void {
    const src = this.getActiveFrameSource();
    if (!src) return;
    const dim = this.getDisplayDimensions();
    const roi = computeMeteringRoi(dim.width, dim.height, this.state.maskMode);
    const sampled = this.renderer.sampleRoiRgba(src, this.state.mirror, this.state.rotation, roi);
    if (!sampled) return;

    const stats = computeRobustRoiStats(sampled.rgba, {
      flare: this.state.env.flare,
      flatFieldLinear: this.state.env.useFlatField ? sampled.flatFieldSample : null,
      filmStock: this.state.params.filmStock,
      rejectBareBacklight: true,
    });

    // Lock autoTrack so manual/auto-tuner calibration stays fixed
    this.state.autoTrack = false;
    if (kind === 'all') {
      this.state.params = solveCasualAutoParams(this.state.params, stats);
      this.showToast('已完成框内一键全自动校准并锁定');
    } else if (kind === 'dmax') {
      this.state.params = applyAutoDmax(this.state.params, stats.p02);
      this.showToast(`D max 已校准为 ${this.state.params.Dmax.toFixed(2)}`);
    } else if (kind === 'offset') {
      this.state.params = applyAutoOffset(this.state.params, stats.p97);
      this.showToast(`Offset 已校准为 ${this.state.params.offset.toFixed(3)}`);
    } else if (kind === 'black') {
      this.state.params = applyAutoBlack(this.state.params, stats.p97);
      this.showToast(`相纸黑位已校准为 ${(this.state.params.black * 100).toFixed(1)}%`);
    } else if (kind === 'exposure') {
      this.state.params = applyAutoExposure(this.state.params, stats.p02);
      this.showToast(`印相曝光已校准为 ${Math.log2(this.state.params.exposure).toFixed(2)} EV`);
    }

    this.renderCurrentFrame(false);
    this.syncAllControls();
  }

  private armPicker(action: PickerAction): void {
    this.state.armedPicker = action;
    this.pickerPointerId = null;
    this.pickerHoverUv = null;
    this.pickerLoupe.classList.remove('visible', 'out-of-bounds');
    this.pickerReticle.classList.remove('out-of-bounds');
    window.clearTimeout(this.reticleHideTimer);

    const labels: Record<Exclude<PickerAction, null>, string> = {
      dmin: '按住拖动瞄准“片基边缘”，松手确认 D min',
      wb_low: '按住拖动瞄准“中性暗部”，松手校正阴影',
      wb_high: '按住拖动瞄准“中性高光”，松手校正白平衡',
    };
    if (action) {
      this.q('#picker-banner-text').textContent = labels[action];
      this.pickerBanner.classList.add('visible');
    } else {
      this.pickerBanner.classList.remove('visible');
      this.pickerReticle.style.display = 'none';
    }
    this.syncAllControls();
  }

  private samplePatchAtUv(u: number, v: number) {
    const src = this.getActiveFrameSource();
    if (!src) return null;
    const patchSize = 0.05;
    const roi: [number, number, number, number] = [
      clamp(u - patchSize * 0.5, 0, 1 - patchSize),
      clamp(v - patchSize * 0.5, 0, 1 - patchSize),
      patchSize,
      patchSize,
    ];
    const sampled = this.renderer.sampleRoiRgba(src, this.state.mirror, this.state.rotation, roi);
    if (!sampled) return null;
    return computeRobustRoiStats(sampled.rgba, {
      flare: this.state.env.flare,
      flatFieldLinear: this.state.env.useFlatField ? sampled.flatFieldSample : null,
      filmStock: this.state.params.filmStock,
      rejectBareBacklight: false, // Manual spot pick should trust user's chosen patch
    });
  }

  /** Update floating magnifier loupe, target reticle, and live sampled RGB readout during drag */
  private updatePickerPreview(clientX: number, clientY: number): void {
    const stageRect = this.stageEl.getBoundingClientRect();
    const canvasRect = this.canvas.getBoundingClientRect();
    const u = (clientX - canvasRect.left) / Math.max(canvasRect.width, 1);
    const v = (clientY - canvasRect.top) / Math.max(canvasRect.height, 1);
    const inside = u >= 0 && u <= 1 && v >= 0 && v <= 1;
    this.pickerHoverUv = { u, v, inside };

    const relX = clientX - stageRect.left;
    const relY = clientY - stageRect.top;

    // Position on-point crosshair reticle
    this.pickerReticle.style.left = `${relX}px`;
    this.pickerReticle.style.top = `${relY}px`;
    this.pickerReticle.style.display = 'block';
    this.pickerReticle.style.opacity = '1';
    this.pickerReticle.classList.toggle('out-of-bounds', !inside);

    // Position floating magnifier loupe offset ABOVE finger (auto-flips below near top edge)
    const loupeX = clamp(relX, 56, Math.max(56, stageRect.width - 56));
    const showBelow = relY < 138;
    const loupeY = showBelow
      ? Math.min(stageRect.height - 122, relY + 34)
      : Math.max(10, relY - 132);
    this.pickerLoupe.style.left = `${loupeX}px`;
    this.pickerLoupe.style.top = `${loupeY}px`;
    this.pickerLoupe.classList.add('visible');
    this.pickerLoupe.classList.toggle('out-of-bounds', !inside);

    if (!inside) {
      this.pickerLoupeCtx.fillStyle = '#09090b';
      this.pickerLoupeCtx.fillRect(0, 0, this.pickerLoupeCanvas.width, this.pickerLoupeCanvas.height);
      this.pickerLoupeReadout.textContent = '松手取消采样';
      return;
    }

    // Re-render current WebGL frame synchronously before copying so drawing buffer is fresh
    this.renderCurrentFrame(false);
    const lw = this.pickerLoupeCanvas.width;
    const lh = this.pickerLoupeCanvas.height;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const cropSize = Math.max(18, Math.round(Math.min(cw, ch) * 0.14));
    const sx = u * cw - cropSize * 0.5;
    const sy = v * ch - cropSize * 0.5;

    const ctx = this.pickerLoupeCtx;
    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, lw, lh);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.canvas, sx, sy, cropSize, cropSize, 0, 0, lw, lh);

    // Live linear RGB readout + ring swatch color
    const stats = this.samplePatchAtUv(u, v);
    if (stats) {
      const m = stats.mean;
      this.pickerLoupeRing.style.borderColor = rgbLinearToCssHex(m);
      this.pickerLoupeReadout.textContent = `松手确认 · R${Math.round(m[0] * 100)} G${Math.round(
        m[1] * 100
      )} B${Math.round(m[2] * 100)}`;
    } else {
      this.pickerLoupeRing.style.borderColor = '';
      this.pickerLoupeReadout.textContent = '松手确认采样';
    }
  }

  /** Commit armed eyedropper strictly on pointer release (pointerup) */
  private commitPickerRelease(clientX: number, clientY: number): void {
    const action = this.state.armedPicker;
    if (!action) return;

    this.updatePickerPreview(clientX, clientY);
    const target = this.pickerHoverUv;
    this.pickerPointerId = null;
    this.pickerLoupe.classList.remove('visible', 'out-of-bounds');

    if (!target || !target.inside) {
      this.pickerReticle.style.display = 'none';
      this.showToast('移出画面未采样，可重新按住选点');
      return;
    }

    const stats = this.samplePatchAtUv(target.u, target.v);
    if (!stats) {
      this.pickerReticle.style.display = 'none';
      return;
    }

    this.state.autoTrack = false;
    if (action === 'dmin') {
      this.state.params = applyAutoDmin(this.state.params, stats.mean);
      this.showToast('已采样片基色 D min 并锁定参数');
    } else if (action === 'wb_low') {
      this.state.params = applyAutoWbLow(this.state.params, stats.mean);
      this.showToast('已校正阴影偏色 (WB Low)');
    } else if (action === 'wb_high') {
      this.state.params = applyAutoWbHigh(this.state.params, stats.mean);
      this.showToast('已校正高光白平衡 (WB High)');
    }

    this.state.armedPicker = null;
    this.pickerBanner.classList.remove('visible');
    this.renderCurrentFrame(false);
    this.syncAllControls();

    // Keep confirmed target reticle briefly visible for visual confirmation
    window.clearTimeout(this.reticleHideTimer);
    this.reticleHideTimer = window.setTimeout(() => {
      this.pickerReticle.style.opacity = '0';
      window.setTimeout(() => {
        if (!this.pickerPointerId) this.pickerReticle.style.display = 'none';
      }, 240);
    }, 360);
  }

  private async handleShutter(): Promise<void> {
    if (this.capturing) return;
    const src = this.getActiveFrameSource();
    if (!src) return;

    const shutterBtn = this.q('#btn-shutter') as HTMLButtonElement;
    this.capturing = true;
    shutterBtn.disabled = true;
    shutterBtn.classList.add('busy');

    try {
      const dim = this.getDisplayDimensions();
      const cropRect = this.state.cropOnExport
        ? computeMaskRect(dim.width, dim.height, this.state.maskMode)
        : ([0, 0, 1, 1] as [number, number, number, number]);

      let bitmapToClose: ImageBitmap | null = null;
      let frameCount = 1;
      let getNextFrame: () => Promise<FrameSource | null>;

      if (
        this.state.sourceKind === 'camera' &&
        !this.state.frozen &&
        this.state.captureMode === 'takePhoto' &&
        this.camera.getCapabilities().canTakePhoto
      ) {
        this.showToast('正在执行全像素静态拍照...', 2500);
        bitmapToClose = await this.camera.takeFullResPhoto();
        frameCount = 1;
        getNextFrame = async () => bitmapToClose;
      } else if (
        this.state.sourceKind === 'camera' &&
        !this.state.frozen &&
        this.state.captureMode === 'stack8'
      ) {
        frameCount = 8;
        this.showToast('正在采集 8 帧浮点堆栈降噪...', 2000);
        getNextFrame = () => this.camera.waitForNextFrame();
      } else {
        frameCount = 1;
        getNextFrame = async () => src;
      }

      const result = await this.renderer.captureAndExport(getNextFrame, frameCount, {
        params: this.state.params,
        env: this.state.env,
        mirror: this.state.mirror,
        rotation: this.state.rotation,
        bypass: false,
        showZebra: false,
        showPeaking: false,
        cropRect,
      });

      bitmapToClose?.close();

      // Flash animation
      this.shutterFlash.classList.add('flash');
      requestAnimationFrame(() => this.shutterFlash.classList.remove('flash'));

      // Trigger download
      const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const url = URL.createObjectURL(result.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `negadoctor-${ts}.jpg`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);

      const modeTag =
        frameCount > 1
          ? result.usedFloatStack
            ? '8帧 RGBA16F 堆栈'
            : '8帧堆栈'
          : this.state.captureMode === 'takePhoto' && this.state.sourceKind === 'camera'
            ? '全像素拍照'
            : '单帧导出';
      this.showToast(`已导出 ${result.width}×${result.height} (${modeTag})`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '拍照导出失败';
      this.showToast(msg, 3000);
    } finally {
      this.capturing = false;
      shutterBtn.disabled = false;
      shutterBtn.classList.remove('busy');
      // Restore display canvas immediately after offscreen FBO work
      const latest = this.getActiveFrameSource();
      if (latest) {
        this.renderer.uploadSource(latest);
        this.renderCurrentFrame(false);
      }
    }
  }

  private openParamHelp(id: ParamHelpId): void {
    const entry = PARAM_HELP_MAP[id];
    if (!entry) return;
    this.activeHelpId = id;
    const idx = PARAM_HELP_LIST.findIndex((item) => item.id === id);

    const hwSettings = this.camera.isActive() ? this.camera.getSettings() : {};
    const hwSummary = this.camera.isActive()
      ? {
          hwWhiteBalance: hwSettings.colorTemperature
            ? `${hwSettings.whiteBalanceMode === 'manual' ? '已锁定' : '自动'} · ${Math.round(hwSettings.colorTemperature)} K`
            : hwSettings.whiteBalanceMode || '硬件默认',
          hwExposure:
            hwSettings.exposureCompensation !== undefined
              ? `${hwSettings.exposureMode === 'manual' ? '已锁定' : '自动'} · ${hwSettings.exposureCompensation.toFixed(1)} EV`
              : hwSettings.exposureMode || '硬件默认',
          hwFocus:
            hwSettings.focusDistance !== undefined
              ? `${hwSettings.focusMode || 'manual'} · ${hwSettings.focusDistance.toFixed(2)}`
              : hwSettings.focusMode || '自动对焦',
          hwZoom: hwSettings.zoom !== undefined ? `${hwSettings.zoom.toFixed(1)}×` : '1.0×',
        }
      : undefined;

    const liveVal = entry.formatCurrentValue
      ? entry.formatCurrentValue({
          params: this.state.params,
          env: this.state.env,
          hasFlatField: this.renderer.hasFlatFieldMap(),
          captureMode: this.state.captureMode,
          hwSummary,
        })
      : '';

    this.q('#help-category').textContent = entry.category;
    this.q('#help-modal-title').textContent = entry.title;
    this.q('#help-tech-name').textContent = entry.techName;
    const liveValEl = this.q('#help-live-val');
    liveValEl.textContent = liveVal ? `当前：${liveVal}` : '';
    liveValEl.style.display = liveVal ? 'inline-block' : 'none';

    this.q('#help-summary').textContent = entry.summary;
    this.q('#help-stage').textContent = `渲染管线位置：${entry.pipelineStage}`;
    this.q('#help-physics').textContent = entry.physics;

    const darkroomSec = this.q('#help-darkroom-section');
    if (entry.darkroom) {
      darkroomSec.style.display = 'flex';
      this.q('#help-darkroom-eq').textContent = `对应概念 / 器材：${entry.darkroom.equivalent}`;
      this.q('#help-darkroom-op').textContent = entry.darkroom.operation;
    } else {
      darkroomSec.style.display = 'none';
    }
    this.q('#help-dec').textContent = entry.decreaseEffect;
    this.q('#help-inc').textContent = entry.increaseEffect;

    const tipsEl = this.q('#help-tips');
    tipsEl.innerHTML = entry.tips.map((tip) => `<li>${tip}</li>`).join('');

    const relatedEl = this.q('#help-related');
    const relatedSection = this.q('#help-related-section');
    if (entry.related.length > 0) {
      relatedSection.style.display = 'flex';
      relatedEl.innerHTML = entry.related
        .map((relId) => {
          const rel = PARAM_HELP_MAP[relId];
          return rel
            ? `<button type="button" class="action-btn" data-help="${rel.id}">→ ${rel.title}</button>`
            : '';
        })
        .join('');
    } else {
      relatedSection.style.display = 'none';
    }

    this.q('#help-counter').textContent = `${idx + 1} / ${PARAM_HELP_LIST.length}`;
    this.q('#help-modal-body').scrollTop = 0;
    this.helpModalEl.classList.add('open');
  }

  private closeParamHelp(): void {
    this.activeHelpId = null;
    this.helpModalEl.classList.remove('open');
  }

  private stepParamHelp(delta: -1 | 1): void {
    if (!this.activeHelpId) return;
    const curIdx = PARAM_HELP_LIST.findIndex((item) => item.id === this.activeHelpId);
    if (curIdx < 0) return;
    const nextIdx = (curIdx + delta + PARAM_HELP_LIST.length) % PARAM_HELP_LIST.length;
    this.openParamHelp(PARAM_HELP_LIST[nextIdx].id);
  }

  private bindEvents(): void {
    // Protect all static & dynamic sliders in the drawer against vertical-scroll mis-touches on touchscreens
    this.detachSliderGuard = attachTouchSliderGuard(this.drawerEl);

    // Delegated handler for all parameter '?' help buttons & related jump chips (including dynamic camera controls)
    this.root.addEventListener('click', (e) => {
      const trigger = (e.target as HTMLElement).closest<HTMLElement>('[data-help]');
      if (!trigger) return;
      const helpId = trigger.dataset.help as ParamHelpId | undefined;
      if (helpId && helpId in PARAM_HELP_MAP) {
        e.stopPropagation();
        this.openParamHelp(helpId);
      }
    });

    this.q('#btn-help-close').addEventListener('click', () => this.closeParamHelp());
    this.q('#btn-help-done').addEventListener('click', () => this.closeParamHelp());
    this.q('#btn-help-prev').addEventListener('click', () => this.stepParamHelp(-1));
    this.q('#btn-help-next').addEventListener('click', () => this.stepParamHelp(1));

    // Logo click -> About / Copyright / Repository / darktable Credits modal
    const openAbout = () => this.aboutModalEl.classList.add('open');
    const closeAbout = () => this.aboutModalEl.classList.remove('open');
    this.q('#btn-about').addEventListener('click', openAbout);
    this.q('#btn-about-close').addEventListener('click', closeAbout);
    this.q('#btn-about-done').addEventListener('click', closeAbout);
    this.aboutModalEl.addEventListener('click', (e) => {
      if (e.target === this.aboutModalEl) closeAbout();
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.aboutModalEl.classList.contains('open')) {
        closeAbout();
        return;
      }
      if (!this.activeHelpId) return;
      if (e.key === 'Escape') {
        this.closeParamHelp();
      } else if (e.key === 'ArrowLeft') {
        this.stepParamHelp(-1);
      } else if (e.key === 'ArrowRight') {
        this.stepParamHelp(1);
      }
    });

    window.addEventListener('resize', () => this.renderCurrentFrame(true));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.camera.isActive()) {
        this.sys.acquireWakeLock();
      }
    });

    // Top bar actions
    this.q('#btn-camera').addEventListener('click', () => this.startCamera());
    this.q('#btn-camera-panel').addEventListener('click', () =>
      this.startCamera(this.deviceSelectEl.value || undefined)
    );

    this.q('#btn-mode').addEventListener('click', () => {
      this.state.autoTrack = !this.state.autoTrack;
      if (this.state.autoTrack) {
        this.maybeRunAutoTracker(true);
        this.showToast('已切换至：随手自动追踪模式');
      } else {
        this.showToast('已锁定当前参数，可手动精调');
      }
      this.renderCurrentFrame(false);
      this.syncAllControls();
    });

    this.q('#btn-lock-quick').addEventListener('click', () => {
      this.state.autoTrack = !this.state.autoTrack;
      if (this.state.autoTrack) {
        this.maybeRunAutoTracker(true);
        this.showToast('已开启实时自动追踪');
      } else {
        this.showToast('校准已锁定（整条底片色调保持一致）');
      }
      this.renderCurrentFrame(false);
      this.syncAllControls();
    });

    this.q('#btn-mirror').addEventListener('click', () => {
      this.state.mirror = !this.state.mirror;
      this.renderCurrentFrame(false);
      this.syncAllControls();
    });

    this.q('#btn-rotate').addEventListener('click', () => {
      this.state.rotation = ((this.state.rotation + 1) % 4) as 0 | 1 | 2 | 3;
      this.renderCurrentFrame(true);
      this.syncAllControls();
    });

    this.q('#btn-mask').addEventListener('click', () => {
      const order: MaskMode[] = ['3:2', '6:6', '4:3', 'off'];
      this.state.maskMode = order[(order.indexOf(this.state.maskMode) + 1) % order.length];
      this.updateMaskOverlayGeometry();
      this.syncAllControls();
    });

    this.q('#btn-bypass').addEventListener('click', () => {
      this.state.bypass = !this.state.bypass;
      this.renderCurrentFrame(false);
      this.syncAllControls();
    });

    this.q('#btn-zebra').addEventListener('click', () => {
      this.state.showZebra = !this.state.showZebra;
      this.renderCurrentFrame(false);
      this.syncAllControls();
    });

    this.q('#btn-peaking').addEventListener('click', () => {
      this.state.showPeaking = !this.state.showPeaking;
      this.renderCurrentFrame(false);
      this.syncAllControls();
    });

    this.q('#btn-orient').addEventListener('click', async () => {
      const locked = await this.sys.toggleOrientationLock();
      this.showToast(locked ? '已锁定当前屏幕方向（俯拍防乱转）' : '已解除屏幕方向锁定');
      this.syncAllControls();
    });

    // File import
    const triggerFile = () => this.fileInput.click();
    this.q('#btn-upload').addEventListener('click', triggerFile);
    this.q('#btn-upload-panel').addEventListener('click', triggerFile);
    this.fileInput.addEventListener('change', async () => {
      const file = this.fileInput.files?.[0];
      if (!file) return;
      try {
        const bitmap = await createImageBitmap(file);
        this.camera.stop();
        this.sys.releaseWakeLock();
        if (this.staticSource instanceof ImageBitmap) this.staticSource.close();
        this.staticSource = bitmap;
        this.state.sourceKind = 'file';
        this.state.frozen = false;
        this.resetZoomPan();
        this.renderer.uploadSource(bitmap);
        if (this.state.autoTrack) {
          this.maybeRunAutoTracker(true);
        }
        this.renderCurrentFrame(true);
        this.syncAllControls();
        this.showToast(`已导入：${file.name} (${bitmap.width}×${bitmap.height})`);
      } catch {
        this.showToast('图片解码失败，请尝试 JPEG / PNG / WebP 格式');
      } finally {
        this.fileInput.value = '';
      }
    });

    // Bottom bar
    this.q('#btn-freeze').addEventListener('click', () => this.toggleFreeze());
    this.q('#btn-shutter').addEventListener('click', () => this.handleShutter());
    this.q('#btn-drawer').addEventListener('click', () => {
      this.state.drawerOpen = !this.state.drawerOpen;
      this.drawerEl.classList.toggle('collapsed', !this.state.drawerOpen);
      requestAnimationFrame(() => this.renderCurrentFrame(true));
      this.syncAllControls();
    });

    this.q('#btn-stock-quick').addEventListener('click', () => {
      const nextStock: FilmStock = this.state.params.filmStock === 'color' ? 'bw' : 'color';
      this.applyStockPreset(nextStock);
    });

    // Drawer tabs
    this.root.querySelectorAll('.drawer-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = (btn as HTMLElement).dataset.tab as DrawerTab;
        this.state.activeTab = tab;
        this.syncAllControls();
      });
    });

    // Presets & auto-tuners
    this.q('#btn-preset-color').addEventListener('click', () => this.applyStockPreset('color'));
    this.q('#btn-preset-bw').addEventListener('click', () => this.applyStockPreset('bw'));
    this.q('#btn-reset-params').addEventListener('click', () => {
      this.state.params =
        this.state.params.filmStock === 'bw' ? createBwFilmPreset() : createColorFilmPreset();
      this.state.env.flare = 0;
      this.state.autoTrack = false;
      this.renderCurrentFrame(false);
      this.syncAllControls();
      this.showToast('已重置为 darktable 默认预设');
    });
    this.q('#btn-auto-all').addEventListener('click', () => this.runAutoCalibrator('all'));
    this.q('#btn-auto-dmax').addEventListener('click', () => this.runAutoCalibrator('dmax'));
    this.q('#btn-auto-offset').addEventListener('click', () => this.runAutoCalibrator('offset'));
    this.q('#btn-auto-black').addEventListener('click', () => this.runAutoCalibrator('black'));
    this.q('#btn-auto-exposure').addEventListener('click', () => this.runAutoCalibrator('exposure'));

    // Eyedropper pickers
    this.q('#btn-pick-dmin').addEventListener('click', () =>
      this.armPicker(this.state.armedPicker === 'dmin' ? null : 'dmin')
    );
    this.q('#btn-pick-wb-low').addEventListener('click', () =>
      this.armPicker(this.state.armedPicker === 'wb_low' ? null : 'wb_low')
    );
    this.q('#btn-pick-wb-high').addEventListener('click', () =>
      this.armPicker(this.state.armedPicker === 'wb_high' ? null : 'wb_high')
    );
    this.q('#btn-cancel-picker').addEventListener('click', () => this.armPicker(null));

    // Non-standard environment controls
    this.q('#btn-capture-ff').addEventListener('click', () => {
      const src = this.getActiveFrameSource();
      if (!src) return;
      if (this.renderer.captureFlatField(src)) {
        this.state.env.useFlatField = true;
        this.renderCurrentFrame(false);
        this.syncAllControls();
        this.showToast('已记录背光平场分布并启用匀光校正');
      }
    });

    this.q('#btn-toggle-ff').addEventListener('click', () => {
      this.state.env.useFlatField = !this.state.env.useFlatField;
      this.renderCurrentFrame(false);
      this.syncAllControls();
    });

    this.q('#btn-anti-moire').addEventListener('click', () => {
      this.state.env.antiMoire = !this.state.env.antiMoire;
      this.renderCurrentFrame(false);
      this.syncAllControls();
    });

    // Export settings
    this.q('#btn-cap-stack').addEventListener('click', () => {
      this.state.captureMode = 'stack8';
      this.syncAllControls();
    });
    this.q('#btn-cap-single').addEventListener('click', () => {
      this.state.captureMode = 'single';
      this.syncAllControls();
    });
    this.q('#btn-cap-photo').addEventListener('click', () => {
      this.state.captureMode = 'takePhoto';
      this.syncAllControls();
    });
    this.q('#btn-crop-export').addEventListener('click', () => {
      this.state.cropOnExport = !this.state.cropOnExport;
      this.syncAllControls();
    });

    this.q('#btn-save-preset').addEventListener('click', () => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state.params));
        this.showToast('当前调色参数已保存为本地默认预设');
      } catch {
        this.showToast('浏览器本地存储不可用');
      }
    });

    // Camera device & resolution switching
    this.deviceSelectEl.addEventListener('change', () => {
      if (this.deviceSelectEl.value) {
        this.startCamera(this.deviceSelectEl.value);
      }
    });
    this.q('#btn-res-toggle').addEventListener('click', () => {
      this.state.prefer4k = !this.state.prefer4k;
      this.syncAllControls();
      if (this.camera.isActive()) {
        this.startCamera(this.camera.getActiveDeviceId() || undefined);
      }
    });

    // Synthetic negative demo modes
    this.q('#btn-demo-color').addEventListener('click', () => {
      this.state.syntheticStock = 'color';
      this.state.syntheticDegraded = false;
      this.loadSyntheticDemo(true);
      this.showToast('已切换：C-41 彩色标准测试负片');
    });
    this.q('#btn-demo-degraded').addEventListener('click', () => {
      this.state.syntheticStock = 'color';
      this.state.syntheticDegraded = true;
      this.loadSyntheticDemo(true);
      this.showToast('已模拟：暖黄不均台灯 + 环境反光测试负片');
    });
    this.q('#btn-demo-bw').addEventListener('click', () => {
      this.state.syntheticStock = 'bw';
      this.state.syntheticDegraded = false;
      this.loadSyntheticDemo(true);
      this.showToast('已切换：黑白胶片测试负片');
    });

    // Manual parameter sliders (touching any negadoctor slider smoothly locks autoTrack)
    const bindSlider = (id: string, onChange: (val: number) => void, lockAuto = true) => {
      const el = this.q(id) as HTMLInputElement;
      el.addEventListener('input', () => {
        if (lockAuto && this.state.autoTrack) {
          this.state.autoTrack = false;
        }
        onChange(Number(el.value));
        this.renderCurrentFrame(false);
        this.syncAllControls();
      });
    };

    bindSlider('#sl-dmin-r', (v) => {
      this.state.params.Dmin[0] = v;
      if (this.state.params.filmStock === 'bw') {
        this.state.params.Dmin[1] = v;
        this.state.params.Dmin[2] = v;
      }
    });
    bindSlider('#sl-dmin-g', (v) => (this.state.params.Dmin[1] = v));
    bindSlider('#sl-dmin-b', (v) => (this.state.params.Dmin[2] = v));
    bindSlider('#sl-dmax', (v) => (this.state.params.Dmax = v));
    bindSlider('#sl-offset', (v) => (this.state.params.offset = v));
    bindSlider('#sl-wbl-r', (v) => (this.state.params.wbLow[0] = v));
    bindSlider('#sl-wbl-g', (v) => (this.state.params.wbLow[1] = v));
    bindSlider('#sl-wbl-b', (v) => (this.state.params.wbLow[2] = v));
    bindSlider('#sl-wbh-r', (v) => (this.state.params.wbHigh[0] = v));
    bindSlider('#sl-wbh-g', (v) => (this.state.params.wbHigh[1] = v));
    bindSlider('#sl-wbh-b', (v) => (this.state.params.wbHigh[2] = v));
    bindSlider('#sl-black', (v) => (this.state.params.black = v));
    bindSlider('#sl-gamma', (v) => (this.state.params.gamma = v), false);
    bindSlider('#sl-softclip', (v) => (this.state.params.softClip = v), false);
    bindSlider('#sl-exposure', (ev) => {
      this.state.params.exposure = clamp(
        Math.pow(2, ev),
        PARAM_BOUNDS.exposure[0],
        PARAM_BOUNDS.exposure[1]
      );
    });
    bindSlider('#sl-flare', (v) => (this.state.env.flare = v), false);

    // Stage pointer gestures: release-to-commit precision picker, plus pinch-to-zoom & pan on frozen frame
    this.stageEl.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      if (this.state.armedPicker) {
        e.preventDefault();
        this.pickerPointerId = e.pointerId;
        this.stageEl.setPointerCapture(e.pointerId);
        this.updatePickerPreview(e.clientX, e.clientY);
        return;
      }
      if (!this.state.frozen) return;
      this.stageEl.setPointerCapture(e.pointerId);
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.activePointers.size === 1) {
        this.lastDragPos = { x: e.clientX, y: e.clientY };
      } else if (this.activePointers.size === 2) {
        const pts = [...this.activePointers.values()];
        this.lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      }
    });

    this.stageEl.addEventListener('pointermove', (e) => {
      if (this.state.armedPicker && this.pickerPointerId === e.pointerId) {
        e.preventDefault();
        this.updatePickerPreview(e.clientX, e.clientY);
        return;
      }
      if (!this.activePointers.has(e.pointerId) || !this.state.frozen) return;
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.activePointers.size === 2) {
        const pts = [...this.activePointers.values()];
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (this.lastPinchDist > 0) {
          this.state.zoomScale = clamp(this.state.zoomScale * (dist / this.lastPinchDist), 1, 5);
          this.applyZoomPanCss();
        }
        this.lastPinchDist = dist;
      } else if (this.activePointers.size === 1 && this.lastDragPos && this.state.zoomScale > 1.02) {
        this.state.panX += e.clientX - this.lastDragPos.x;
        this.state.panY += e.clientY - this.lastDragPos.y;
        this.lastDragPos = { x: e.clientX, y: e.clientY };
        this.applyZoomPanCss();
      }
    });

    this.stageEl.addEventListener('pointerup', (e) => {
      if (this.state.armedPicker && this.pickerPointerId === e.pointerId) {
        e.preventDefault();
        if (this.stageEl.hasPointerCapture(e.pointerId)) {
          this.stageEl.releasePointerCapture(e.pointerId);
        }
        this.commitPickerRelease(e.clientX, e.clientY);
        return;
      }
      this.activePointers.delete(e.pointerId);
      if (this.activePointers.size < 2) this.lastPinchDist = 0;
      if (this.activePointers.size === 0) this.lastDragPos = null;
    });

    this.stageEl.addEventListener('pointercancel', (e) => {
      if (this.pickerPointerId === e.pointerId) {
        this.pickerPointerId = null;
        this.pickerHoverUv = null;
        this.pickerLoupe.classList.remove('visible', 'out-of-bounds');
        this.pickerReticle.style.display = 'none';
      }
      this.activePointers.delete(e.pointerId);
      if (this.activePointers.size < 2) this.lastPinchDist = 0;
      if (this.activePointers.size === 0) this.lastDragPos = null;
    });

    // Desktop mouse-wheel zoom when frozen
    this.stageEl.addEventListener(
      'wheel',
      (e) => {
        if (!this.state.frozen) return;
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 0.89;
        this.state.zoomScale = clamp(this.state.zoomScale * factor, 1, 5);
        if (this.state.zoomScale <= 1.01) {
          this.state.panX = 0;
          this.state.panY = 0;
        }
        this.applyZoomPanCss();
      },
      { passive: false }
    );
  }

  private applyStockPreset(stock: FilmStock): void {
    this.state.params = stock === 'bw' ? createBwFilmPreset() : createColorFilmPreset();
    if (this.state.autoTrack) {
      this.maybeRunAutoTracker(true);
    }
    this.renderCurrentFrame(false);
    this.syncAllControls();
  }

  private syncParamSliders(): void {
    const p = this.state.params;
    const setSl = (id: string, valId: string, num: number, fmt: string) => {
      (this.q(id) as HTMLInputElement).value = String(num);
      this.q(valId).textContent = fmt;
    };

    const isBw = p.filmStock === 'bw';
    this.q('#row-dmin-g').style.display = isBw ? 'none' : 'flex';
    this.q('#row-dmin-b').style.display = isBw ? 'none' : 'flex';
    this.q('#dot-dmin-r').style.display = isBw ? 'none' : 'inline-block';
    this.q('#lbl-dmin-r').textContent = isBw ? '片基密度 D min' : 'D min 红';

    setSl('#sl-dmin-r', '#val-dmin-r', p.Dmin[0], `${(p.Dmin[0] * 100).toFixed(1)}%`);
    setSl('#sl-dmin-g', '#val-dmin-g', p.Dmin[1], `${(p.Dmin[1] * 100).toFixed(1)}%`);
    setSl('#sl-dmin-b', '#val-dmin-b', p.Dmin[2], `${(p.Dmin[2] * 100).toFixed(1)}%`);
    this.q('#swatch-dmin').style.background = isBw
      ? rgbLinearToCssHex([p.Dmin[0], p.Dmin[0], p.Dmin[0]])
      : rgbLinearToCssHex(p.Dmin);

    setSl('#sl-dmax', '#val-dmax', p.Dmax, `${p.Dmax.toFixed(2)} dB`);
    setSl('#sl-offset', '#val-offset', p.offset, `${p.offset.toFixed(3)} dB`);

    setSl('#sl-wbl-r', '#val-wbl-r', p.wbLow[0], p.wbLow[0].toFixed(2));
    setSl('#sl-wbl-g', '#val-wbl-g', p.wbLow[1], p.wbLow[1].toFixed(2));
    setSl('#sl-wbl-b', '#val-wbl-b', p.wbLow[2], p.wbLow[2].toFixed(2));

    setSl('#sl-wbh-r', '#val-wbh-r', p.wbHigh[0], p.wbHigh[0].toFixed(2));
    setSl('#sl-wbh-g', '#val-wbh-g', p.wbHigh[1], p.wbHigh[1].toFixed(2));
    setSl('#sl-wbh-b', '#val-wbh-b', p.wbHigh[2], p.wbHigh[2].toFixed(2));

    setSl('#sl-black', '#val-black', p.black, `${(p.black * 100).toFixed(1)}%`);
    setSl('#sl-gamma', '#val-gamma', p.gamma, p.gamma.toFixed(2));
    setSl('#sl-softclip', '#val-softclip', p.softClip, `${(p.softClip * 100).toFixed(1)}%`);
    const ev = Math.log2(Math.max(p.exposure, 0.01));
    setSl('#sl-exposure', '#val-exposure', ev, `${ev >= 0 ? '+' : ''}${ev.toFixed(2)} EV`);
    setSl('#sl-flare', '#val-flare', this.state.env.flare, `${(this.state.env.flare * 100).toFixed(1)}%`);
  }

  private syncAllControls(): void {
    this.syncParamSliders();

    const s = this.state;
    const isCam = s.sourceKind === 'camera' && this.camera.isActive();

    const camBtn = this.q('#btn-camera');
    camBtn.textContent = isCam ? '📷 相机运行中' : '📷 开启相机';
    camBtn.classList.toggle('primary', !isCam);
    camBtn.classList.toggle('active-cyan', isCam);

    const modeBtn = this.q('#btn-mode');
    modeBtn.textContent = s.autoTrack ? '⚡ 随手自动' : '🔒 标准锁定';
    modeBtn.classList.toggle('active-cyan', s.autoTrack);
    modeBtn.classList.toggle('active', !s.autoTrack);

    const lockQuick = this.q('#btn-lock-quick');
    lockQuick.textContent = s.autoTrack ? '🔒 锁定校准' : '⚡ 自动追踪';
    lockQuick.classList.toggle('active', !s.autoTrack);

    const freezeBtn = this.q('#btn-freeze');
    freezeBtn.textContent = s.frozen ? '▶ 解除定格' : '❄ 定格';
    freezeBtn.classList.toggle('active-cyan', s.frozen);

    this.q('#btn-mirror').classList.toggle('active', s.mirror);
    this.q('#btn-rotate').textContent = `↻ ${s.rotation * 90}°`;
    this.q('#btn-mask').textContent = s.maskMode === 'off' ? '▭ 全幅' : `▭ ${s.maskMode}`;
    this.q('#btn-bypass').classList.toggle('active', s.bypass);
    this.q('#btn-zebra').classList.toggle('active', s.showZebra);
    this.q('#btn-peaking').classList.toggle('active-cyan', s.showPeaking);
    this.q('#btn-orient').classList.toggle('active', this.sys.isOrientationLocked());
    this.q('#btn-drawer').classList.toggle('active', s.drawerOpen);

    this.q('#btn-stock-quick').textContent = s.params.filmStock === 'color' ? '彩色' : '黑白';
    this.q('#btn-preset-color').classList.toggle('active', s.params.filmStock === 'color');
    this.q('#btn-preset-bw').classList.toggle('active', s.params.filmStock === 'bw');

    this.q('#btn-pick-dmin').classList.toggle('active', s.armedPicker === 'dmin');
    this.q('#btn-pick-wb-low').classList.toggle('active', s.armedPicker === 'wb_low');
    this.q('#btn-pick-wb-high').classList.toggle('active', s.armedPicker === 'wb_high');

    const ffToggle = this.q('#btn-toggle-ff');
    ffToggle.style.display = this.renderer.hasFlatFieldMap() ? 'inline-flex' : 'none';
    ffToggle.textContent = s.env.useFlatField ? '平场：开' : '平场：关';
    ffToggle.classList.toggle('active', s.env.useFlatField);
    this.q('#btn-anti-moire').classList.toggle('active', s.env.antiMoire);

    this.q('#btn-cap-stack').classList.toggle('active', s.captureMode === 'stack8');
    this.q('#btn-cap-single').classList.toggle('active', s.captureMode === 'single');
    this.q('#btn-cap-photo').classList.toggle('active', s.captureMode === 'takePhoto');
    this.q('#btn-crop-export').textContent = s.cropOnExport
      ? '按画幅框裁剪导出：开'
      : '按画幅框裁剪导出：关';
    this.q('#btn-crop-export').classList.toggle('active', s.cropOnExport);

    this.q('#btn-res-toggle').textContent = s.prefer4k ? '分辨率：4K (优先)' : '分辨率：1080p';
    this.q('#btn-demo-color').classList.toggle(
      'active',
      s.sourceKind === 'synthetic' && s.syntheticStock === 'color' && !s.syntheticDegraded
    );
    this.q('#btn-demo-degraded').classList.toggle(
      'active',
      s.sourceKind === 'synthetic' && s.syntheticStock === 'color' && s.syntheticDegraded
    );
    this.q('#btn-demo-bw').classList.toggle(
      'active',
      s.sourceKind === 'synthetic' && s.syntheticStock === 'bw'
    );

    // Drawer tabs
    this.root.querySelectorAll('.drawer-tab').forEach((t) => {
      t.classList.toggle('active', (t as HTMLElement).dataset.tab === s.activeTab);
    });
    this.root.querySelectorAll('.tab-pane').forEach((p) => {
      p.classList.toggle('active', (p as HTMLElement).dataset.pane === s.activeTab);
    });

    // HUD status pills
    const pills: string[] = [];
    if (s.sourceKind === 'synthetic') {
      pills.push(
        `<span class="hud-pill amber">测试底片 · ${
          s.syntheticStock === 'bw' ? '黑白' : s.syntheticDegraded ? '恶劣光源模拟' : 'C-41 彩色'
        }</span>`
      );
    } else if (s.sourceKind === 'file') {
      pills.push('<span class="hud-pill">本地图像</span>');
    } else {
      pills.push('<span class="hud-pill cyan">实时相机</span>');
    }

    pills.push(
      s.autoTrack
        ? '<span class="hud-pill cyan">随手追踪</span>'
        : '<span class="hud-pill">参数已锁定</span>'
    );
    if (s.frozen) pills.push(`<span class="hud-pill amber">定格 ${s.zoomScale.toFixed(1)}×</span>`);
    if (s.bypass) pills.push('<span class="hud-pill amber">原片直出</span>');
    if (s.env.useFlatField && this.renderer.hasFlatFieldMap()) {
      pills.push('<span class="hud-pill cyan">平场匀光</span>');
    }
    if (s.env.antiMoire) pills.push('<span class="hud-pill">去摩尔纹</span>');
    this.hudBadges.innerHTML = pills.join('');
  }

  destroy(): void {
    cancelAnimationFrame(this.rafLoopId);
    this.detachSliderGuard?.();
    this.camera.stop();
    this.sys.releaseWakeLock();
  }
}

// Unused helper guard: keep cloneParams imported for future preset history extensions
void cloneParams;

const appRoot = document.getElementById('app');
if (appRoot) {
  new NegadoctorApp(appRoot);
}
