/*
 * WebGL2 Real-Time Renderer, Flat-Field Manager, and Multi-Frame Float Stack Exporter
 * Licensed under GNU GPL-3.0-or-later.
 */

import {
  commitParams,
  srgbToLinear,
  type NegadoctorParams,
  type NonStandardOptions,
} from '../core/negadoctor';
import { ACCUM_FRAG, FULLSCREEN_VERT, NEGADOCTOR_FRAG } from './shaders';

export type FrameSource = HTMLVideoElement | HTMLCanvasElement | HTMLImageElement | ImageBitmap;

export interface RenderOptions {
  params: NegadoctorParams;
  env: NonStandardOptions;
  mirror: boolean;
  rotation: 0 | 1 | 2 | 3; // 0, 90, 180, 270 deg CW
  bypass: boolean;
  showZebra: boolean;
  showPeaking: boolean;
  cropRect?: [number, number, number, number];
}

export interface RendererCapabilities {
  floatFbo: boolean;
  maxTextureSize: number;
  displayP3: boolean;
}

function getSourceDimensions(source: FrameSource): { width: number; height: number } {
  if (source instanceof HTMLVideoElement) {
    return { width: source.videoWidth, height: source.videoHeight };
  }
  if (source instanceof HTMLImageElement) {
    return { width: source.naturalWidth, height: source.naturalHeight };
  }
  return { width: source.width, height: source.height };
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Failed to create WebGL shader');
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) || 'Unknown shader compile error';
    gl.deleteShader(shader);
    throw new Error(info);
  }
  return shader;
}

function createProgram(gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error('Failed to create WebGL program');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog) || 'Unknown program link error';
    gl.deleteProgram(prog);
    throw new Error(info);
  }
  return prog;
}

export class WebGL2NegadoctorRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly gl: WebGL2RenderingContext;
  readonly capabilities: RendererCapabilities;

  private mainProg: WebGLProgram;
  private accumProg: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private sourceTex: WebGLTexture;
  private flatFieldTex: WebGLTexture;
  private hasFlatField = false;
  private flatFieldGrid: Float32Array | null = null;
  private flatFieldGridW = 64;
  private flatFieldGridH = 48;

  private srcWidth = 1;
  private srcHeight = 1;
  private startTime = performance.now();

  // Cached uniform locations for main program
  private u: Record<string, WebGLUniformLocation | null> = {};
  private uAccum: Record<string, WebGLUniformLocation | null> = {};

  // Small offscreen canvas strictly for 128x96 ROI auto-analysis & 64x48 flat-field sampling
  private roiCanvas: HTMLCanvasElement;
  private roiCtx: CanvasRenderingContext2D;
  private ffCanvas: HTMLCanvasElement;
  private ffCtx: CanvasRenderingContext2D;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      throw new Error('当前浏览器不支持 WebGL2，无法运行实时反相管线。');
    }
    this.gl = gl;

    // Enable Display-P3 wide gamut on supported Android/desktop OLED browsers
    let displayP3 = false;
    try {
      if ('drawingBufferColorSpace' in gl) {
        (gl as WebGL2RenderingContext & { drawingBufferColorSpace: string }).drawingBufferColorSpace =
          'display-p3';
        displayP3 =
          (gl as WebGL2RenderingContext & { drawingBufferColorSpace: string })
            .drawingBufferColorSpace === 'display-p3';
      }
    } catch {
      displayP3 = false;
    }

    const floatFbo = Boolean(gl.getExtension('EXT_color_buffer_float'));
    const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.capabilities = { floatFbo, maxTextureSize, displayP3 };

    this.mainProg = createProgram(gl, FULLSCREEN_VERT, NEGADOCTOR_FRAG);
    this.accumProg = createProgram(gl, FULLSCREEN_VERT, ACCUM_FRAG);

    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Failed to create VAO');
    this.vao = vao;

    this.sourceTex = this.createLinearTexture();
    this.flatFieldTex = this.createLinearTexture();
    // Initialize flat-field texture to neutral 1x1 white
    gl.bindTexture(gl.TEXTURE_2D, this.flatFieldTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([255, 255, 255, 255])
    );

    const mainUniformNames = [
      'u_flipY',
      'u_tex',
      'u_flatField',
      'u_inputIsLinear',
      'u_useFlatField',
      'u_mirror',
      'u_rotation',
      'u_cropRect',
      'u_texelSize',
      'u_bypass',
      'u_flare',
      'u_antiMoire',
      'u_Dmin',
      'u_wbHigh',
      'u_offset',
      'u_exposure',
      'u_black',
      'u_gamma',
      'u_softClip',
      'u_softClipComp',
      'u_showZebra',
      'u_showPeaking',
      'u_time',
    ];
    for (const name of mainUniformNames) {
      this.u[name] = gl.getUniformLocation(this.mainProg, name);
    }

    for (const name of ['u_flipY', 'u_prev', 'u_curr', 'u_alpha']) {
      this.uAccum[name] = gl.getUniformLocation(this.accumProg, name);
    }

    this.roiCanvas = document.createElement('canvas');
    this.roiCanvas.width = 128;
    this.roiCanvas.height = 96;
    this.roiCtx = this.roiCanvas.getContext('2d', { willReadFrequently: true })!;

    this.ffCanvas = document.createElement('canvas');
    this.ffCanvas.width = this.flatFieldGridW;
    this.ffCanvas.height = this.flatFieldGridH;
    this.ffCtx = this.ffCanvas.getContext('2d', { willReadFrequently: true })!;
  }

  private createLinearTexture(): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) throw new Error('Failed to create texture');
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return tex;
  }

  getSourceSize(): { width: number; height: number } {
    return { width: this.srcWidth, height: this.srcHeight };
  }

  hasFlatFieldMap(): boolean {
    return this.hasFlatField;
  }

  /** Upload latest video/image frame straight into GPU texture (zero CPU readback). */
  uploadSource(source: FrameSource): boolean {
    const { width, height } = getSourceDimensions(source);
    if (width <= 0 || height <= 0) return false;
    this.srcWidth = width;
    this.srcHeight = height;

    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sourceTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    return true;
  }

  /** Render currently uploaded source texture to the visible display canvas. */
  render(opts: RenderOptions): void {
    const gl = this.gl;
    const rotated = opts.rotation === 1 || opts.rotation === 3;
    const displayW = rotated ? this.srcHeight : this.srcWidth;
    const displayH = rotated ? this.srcWidth : this.srcHeight;

    // Fit internal backing store to display size while respecting devicePixelRatio cap
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const maxW = Math.max(2, Math.round(rect.width * dpr));
    const maxH = Math.max(2, Math.round(rect.height * dpr));

    // Preserve exact square-pixel aspect ratio of rotated source
    const srcAspect = displayW / Math.max(displayH, 1);
    const boxAspect = maxW / Math.max(maxH, 1);
    let targetW: number;
    let targetH: number;
    if (srcAspect > boxAspect) {
      targetW = Math.min(maxW, displayW);
      targetH = Math.max(2, Math.round(targetW / srcAspect));
    } else {
      targetH = Math.min(maxH, displayH);
      targetW = Math.max(2, Math.round(targetH * srcAspect));
    }

    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.drawNegadoctorPass(this.sourceTex, false, opts, 0);
  }

  private drawNegadoctorPass(
    inputTex: WebGLTexture,
    inputIsLinear: boolean,
    opts: RenderOptions,
    flipY: 0 | 1
  ): void {
    const gl = this.gl;
    const committed = commitParams(opts.params);
    const crop = opts.cropRect ?? [0, 0, 1, 1];

    gl.useProgram(this.mainProg);
    gl.bindVertexArray(this.vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, inputTex);
    gl.uniform1i(this.u.u_tex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.flatFieldTex);
    gl.uniform1i(this.u.u_flatField, 1);

    gl.uniform1i(this.u.u_flipY, flipY);
    gl.uniform1i(this.u.u_inputIsLinear, inputIsLinear ? 1 : 0);
    gl.uniform1i(this.u.u_useFlatField, opts.env.useFlatField && this.hasFlatField ? 1 : 0);
    gl.uniform1i(this.u.u_mirror, opts.mirror ? 1 : 0);
    gl.uniform1i(this.u.u_rotation, opts.rotation);
    gl.uniform4f(this.u.u_cropRect, crop[0], crop[1], crop[2], crop[3]);
    gl.uniform2f(this.u.u_texelSize, 1.0 / Math.max(this.srcWidth, 1), 1.0 / Math.max(this.srcHeight, 1));

    gl.uniform1i(this.u.u_bypass, opts.bypass ? 1 : 0);
    gl.uniform1f(this.u.u_flare, opts.env.flare);
    gl.uniform1i(this.u.u_antiMoire, opts.env.antiMoire ? 1 : 0);

    gl.uniform3f(this.u.u_Dmin, committed.Dmin[0], committed.Dmin[1], committed.Dmin[2]);
    gl.uniform3f(this.u.u_wbHigh, committed.wbHigh[0], committed.wbHigh[1], committed.wbHigh[2]);
    gl.uniform3f(this.u.u_offset, committed.offset[0], committed.offset[1], committed.offset[2]);
    gl.uniform1f(this.u.u_exposure, committed.exposure);
    gl.uniform1f(this.u.u_black, committed.black);
    gl.uniform1f(this.u.u_gamma, committed.gamma);
    gl.uniform1f(this.u.u_softClip, committed.softClip);
    gl.uniform1f(this.u.u_softClipComp, committed.softClipComp);

    gl.uniform1i(this.u.u_showZebra, opts.showZebra ? 1 : 0);
    gl.uniform1i(this.u.u_showPeaking, opts.showPeaking ? 1 : 0);
    gl.uniform1f(this.u.u_time, (performance.now() - this.startTime) * 0.001);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /**
   * Capture a low-resolution (64x48) normalized linear Flat-Field illumination map
   * from an empty backlight shot (no film present).
   */
  captureFlatField(source: FrameSource): boolean {
    const { width, height } = getSourceDimensions(source);
    if (width <= 0 || height <= 0) return false;

    const w = this.flatFieldGridW;
    const h = this.flatFieldGridH;
    this.ffCtx.clearRect(0, 0, w, h);
    this.ffCtx.drawImage(source, 0, 0, width, height, 0, 0, w, h);
    const img = this.ffCtx.getImageData(0, 0, w, h).data;

    // Convert to linear, apply 3x3 box blur for smooth shading, normalize around mean
    const rawLin = new Float32Array(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      rawLin[i * 3] = Math.max(srgbToLinear(img[i * 4] / 255), 0.02);
      rawLin[i * 3 + 1] = Math.max(srgbToLinear(img[i * 4 + 1] / 255), 0.02);
      rawLin[i * 3 + 2] = Math.max(srgbToLinear(img[i * 4 + 2] / 255), 0.02);
    }

    const smooth = new Float32Array(w * h * 3);
    let meanR = 0;
    let meanG = 0;
    let meanB = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let cnt = 0;
        for (let dy = -2; dy <= 2; dy++) {
          const ny = Math.min(h - 1, Math.max(0, y + dy));
          for (let dx = -2; dx <= 2; dx++) {
            const nx = Math.min(w - 1, Math.max(0, x + dx));
            const idx = (ny * w + nx) * 3;
            sr += rawLin[idx];
            sg += rawLin[idx + 1];
            sb += rawLin[idx + 2];
            cnt++;
          }
        }
        const outIdx = (y * w + x) * 3;
        smooth[outIdx] = sr / cnt;
        smooth[outIdx + 1] = sg / cnt;
        smooth[outIdx + 2] = sb / cnt;
        meanR += smooth[outIdx];
        meanG += smooth[outIdx + 1];
        meanB += smooth[outIdx + 2];
      }
    }

    meanR /= w * h;
    meanG /= w * h;
    meanB /= w * h;

    // Normalize relative to per-channel mean, scaled by 0.5 into RGBA8 or float texture
    const norm = new Float32Array(w * h * 3);
    const uploadBytes = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      // Keep relative spatial illumination ratio clamped to [0.15, 2.0]
      const nr = Math.min(2.0, Math.max(0.15, smooth[i * 3] / Math.max(meanR, 0.02)));
      const ng = Math.min(2.0, Math.max(0.15, smooth[i * 3 + 1] / Math.max(meanG, 0.02)));
      const nb = Math.min(2.0, Math.max(0.15, smooth[i * 3 + 2] / Math.max(meanB, 0.02)));
      norm[i * 3] = nr;
      norm[i * 3 + 1] = ng;
      norm[i * 3 + 2] = nb;
      // Store directly in float texture if supported, or clamped [0,1] normalized to max
      uploadBytes[i * 4] = Math.min(255, Math.round((nr / 2.0) * 255));
      uploadBytes[i * 4 + 1] = Math.min(255, Math.round((ng / 2.0) * 255));
      uploadBytes[i * 4 + 2] = Math.min(255, Math.round((nb / 2.0) * 255));
      uploadBytes[i * 4 + 3] = 255;
    }

    // Re-normalize to max=1.0 so RGBA8 texture represents exact relative brightness [0.1..1.0]
    let maxVal = 0.001;
    for (let i = 0; i < norm.length; i++) {
      if (norm[i] > maxVal) maxVal = norm[i];
    }
    for (let i = 0; i < w * h; i++) {
      const r = norm[i * 3] / maxVal;
      const g = norm[i * 3 + 1] / maxVal;
      const b = norm[i * 3 + 2] / maxVal;
      norm[i * 3] = r;
      norm[i * 3 + 1] = g;
      norm[i * 3 + 2] = b;
      uploadBytes[i * 4] = Math.min(255, Math.round(r * 255));
      uploadBytes[i * 4 + 1] = Math.min(255, Math.round(g * 255));
      uploadBytes[i * 4 + 2] = Math.min(255, Math.round(b * 255));
    }

    this.flatFieldGrid = norm;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.flatFieldTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, uploadBytes);
    this.hasFlatField = true;
    return true;
  }

  clearFlatField(): void {
    this.hasFlatField = false;
    this.flatFieldGrid = null;
  }

  /**
   * Sample a small 128x96 ROI crop in transformed display coordinates (e.g. centered aspect mask
   * or user tap/eyedropper patch) for fast CPU stats (<0.3ms).
   */
  sampleRoiRgba(
    source: FrameSource,
    mirror: boolean,
    rotation: 0 | 1 | 2 | 3,
    roiNorm: [number, number, number, number] // [x, y, w, h] in displayed frame [0..1]
  ): { rgba: Uint8ClampedArray; flatFieldSample: Float32Array | null } | null {
    const { width: sw, height: sh } = getSourceDimensions(source);
    if (sw <= 0 || sh <= 0) return null;

    const rw = this.roiCanvas.width;
    const rh = this.roiCanvas.height;
    const ctx = this.roiCtx;
    const [rx, ry, rW, rH] = roiNorm;

    // Draw transformed full source mapped so that roiNorm fills [0..rw, 0..rh]
    ctx.save();
    ctx.clearRect(0, 0, rw, rh);

    // Map display normalized [rx..rx+rW, ry..ry+rH] -> canvas [0..rw, 0..rh]
    ctx.scale(rw / Math.max(rW, 0.001), rh / Math.max(rH, 0.001));
    ctx.translate(-rx, -ry);

    // Now we are in display normalized coordinates [0..1, 0..1]
    if (mirror) {
      ctx.translate(1, 0);
      ctx.scale(-1, 1);
    }
    ctx.translate(0.5, 0.5);
    ctx.rotate((rotation * Math.PI) / 2);
    ctx.translate(-0.5, -0.5);
    ctx.drawImage(source, 0, 0, sw, sh, 0, 0, 1, 1);
    ctx.restore();

    const rgba = ctx.getImageData(0, 0, rw, rh).data;

    // Also sample aligned flat-field grid if active
    let flatFieldSample: Float32Array | null = null;
    if (this.hasFlatField && this.flatFieldGrid) {
      flatFieldSample = new Float32Array(rw * rh * 3);
      const fw = this.flatFieldGridW;
      const fh = this.flatFieldGridH;
      for (let y = 0; y < rh; y++) {
        const dv = ry + ((y + 0.5) / rh) * rH;
        for (let x = 0; x < rw; x++) {
          let du = rx + ((x + 0.5) / rw) * rW;
          if (mirror) du = 1 - du;
          let rawU = du;
          let rawV = dv;
          if (rotation === 1) {
            rawU = dv;
            rawV = 1 - du;
          } else if (rotation === 2) {
            rawU = 1 - du;
            rawV = 1 - dv;
          } else if (rotation === 3) {
            rawU = 1 - dv;
            rawV = du;
          }
          const fx = Math.min(fw - 1, Math.max(0, Math.floor(rawU * fw)));
          const fy = Math.min(fh - 1, Math.max(0, Math.floor(rawV * fh)));
          const fIdx = (fy * fw + fx) * 3;
          const oIdx = (y * rw + x) * 3;
          flatFieldSample[oIdx] = this.flatFieldGrid[fIdx];
          flatFieldSample[oIdx + 1] = this.flatFieldGrid[fIdx + 1];
          flatFieldSample[oIdx + 2] = this.flatFieldGrid[fIdx + 2];
        }
      }
    }

    return { rgba, flatFieldSample };
  }

  /**
   * High-quality export via multi-frame linear GPU stacking (RGBA16F preferred, RGBA8 fallback)
   * or single high-resolution still image (e.g. ImageCapture.takePhoto() decoded bitmap).
   * Always disables zebra/peaking overlays and respects cropRect.
   */
  async captureAndExport(
    getNextFrame: () => Promise<FrameSource | null>,
    frameCount: number,
    opts: RenderOptions,
    mimeType: 'image/jpeg' | 'image/png' = 'image/jpeg',
    quality = 0.94
  ): Promise<{ blob: Blob; width: number; height: number; usedFloatStack: boolean }> {
    const first = await getNextFrame();
    if (!first) throw new Error('没有可用的图像源进行导出');

    const gl = this.gl;
    const rawDim = getSourceDimensions(first);
    const maxTex = this.capabilities.maxTextureSize;

    // Clamp to GPU MAX_TEXTURE_SIZE preserving aspect ratio
    const scale = Math.min(1, maxTex / Math.max(rawDim.width, rawDim.height, 1));
    const texW = Math.max(2, Math.round(rawDim.width * scale));
    const texH = Math.max(2, Math.round(rawDim.height * scale));

    const prevSrcW = this.srcWidth;
    const prevSrcH = this.srcHeight;
    this.srcWidth = texW;
    this.srcHeight = texH;

    const useStack = frameCount > 1;
    let finalInputTex = this.sourceTex;
    let inputIsLinear = false;
    let usedFloatStack = false;

    const cleanupTextures: WebGLTexture[] = [];
    const cleanupFbos: WebGLFramebuffer[] = [];

    try {
      // Helper to upload FrameSource (scaling down via canvas if exceeding MAX_TEXTURE_SIZE)
      const uploadFrameToTex = (src: FrameSource, tex: WebGLTexture) => {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        if (scale < 1) {
          const tmp = document.createElement('canvas');
          tmp.width = texW;
          tmp.height = texH;
          tmp.getContext('2d')!.drawImage(src, 0, 0, texW, texH);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, tmp);
        } else {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
        }
      };

      const tempInputTex = this.createLinearTexture();
      cleanupTextures.push(tempInputTex);

      if (useStack) {
        usedFloatStack = this.capabilities.floatFbo;
        const internalFormat = usedFloatStack ? gl.RGBA16F : gl.RGBA8;
        const texType = usedFloatStack ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;

        const pingTex: WebGLTexture[] = [this.createLinearTexture(), this.createLinearTexture()];
        const pingFbo: WebGLFramebuffer[] = [];
        cleanupTextures.push(...pingTex);

        for (let i = 0; i < 2; i++) {
          gl.bindTexture(gl.TEXTURE_2D, pingTex[i]);
          gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, texW, texH, 0, gl.RGBA, texType, null);
          const fbo = gl.createFramebuffer();
          if (!fbo) throw new Error('Failed to create accumulation FBO');
          gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, pingTex[i], 0);
          if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
            throw new Error('Accumulation FBO incomplete');
          }
          pingFbo.push(fbo);
          cleanupFbos.push(fbo);
        }

        let readIdx = 0;
        let writeIdx = 1;
        for (let i = 0; i < frameCount; i++) {
          const frame = i === 0 ? first : await getNextFrame();
          if (!frame) break;
          uploadFrameToTex(frame, tempInputTex);

          gl.bindFramebuffer(gl.FRAMEBUFFER, pingFbo[writeIdx]);
          gl.viewport(0, 0, texW, texH);
          gl.useProgram(this.accumProg);
          gl.bindVertexArray(this.vao);

          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, pingTex[readIdx]);
          gl.uniform1i(this.uAccum.u_prev, 0);

          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, tempInputTex);
          gl.uniform1i(this.uAccum.u_curr, 1);

          gl.uniform1i(this.uAccum.u_flipY, 1);
          gl.uniform1f(this.uAccum.u_alpha, 1.0 / (i + 1));

          gl.drawArrays(gl.TRIANGLES, 0, 3);

          const tmp = readIdx;
          readIdx = writeIdx;
          writeIdx = tmp;
        }

        finalInputTex = pingTex[readIdx];
        inputIsLinear = true;
      } else {
        uploadFrameToTex(first, tempInputTex);
        finalInputTex = tempInputTex;
        inputIsLinear = false;
      }

      // Compute final rotated + cropped output dimensions
      const rotated = opts.rotation === 1 || opts.rotation === 3;
      const rotW = rotated ? texH : texW;
      const rotH = rotated ? texW : texH;
      const crop = opts.cropRect ?? [0, 0, 1, 1];
      const outW = Math.max(2, Math.round(rotW * crop[2]));
      const outH = Math.max(2, Math.round(rotH * crop[3]));

      // Render clean positive (overlays strictly OFF) into an RGBA8 offscreen FBO and readPixels once
      const outTex = this.createLinearTexture();
      cleanupTextures.push(outTex);
      gl.bindTexture(gl.TEXTURE_2D, outTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, outW, outH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

      const outFbo = gl.createFramebuffer();
      if (!outFbo) throw new Error('Failed to create export FBO');
      cleanupFbos.push(outFbo);
      gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outTex, 0);
      gl.viewport(0, 0, outW, outH);

      // u_flipY = 1 so row 0 of FBO (read first by readPixels) is the TOP of the image!
      this.drawNegadoctorPass(
        finalInputTex,
        inputIsLinear,
        {
          ...opts,
          showZebra: false,
          showPeaking: false,
          bypass: false,
          cropRect: crop,
        },
        1
      );

      const pixels = new Uint8Array(outW * outH * 4);
      gl.readPixels(0, 0, outW, outH, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      const exportCanvas = document.createElement('canvas');
      exportCanvas.width = outW;
      exportCanvas.height = outH;
      const ectx = exportCanvas.getContext('2d')!;
      const imgData = ectx.createImageData(outW, outH);
      imgData.data.set(pixels);
      ectx.putImageData(imgData, 0, 0);

      const blob = await new Promise<Blob>((resolve, reject) => {
        exportCanvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('图片编码失败'))),
          mimeType,
          quality
        );
      });

      return { blob, width: outW, height: outH, usedFloatStack };
    } finally {
      for (const fbo of cleanupFbos) gl.deleteFramebuffer(fbo);
      for (const tex of cleanupTextures) gl.deleteTexture(tex);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.srcWidth = prevSrcW;
      this.srcHeight = prevSrcH;
    }
  }
}
