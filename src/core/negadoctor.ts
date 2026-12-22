/*
 * negadoctor-web — Core Cineon film densitometry math & auto-solvers
 * Ported from darktable negadoctor (Copyright (C) 2020-2026 darktable developers)
 * Licensed under GNU GPL-3.0-or-later.
 */

export const THRESHOLD = 2.3283064365386963e-10; // -32 EV
export const SOFT_CLIP_COMP_MIN = 1e-5; // Mobile GPU division-by-zero / NaN protection

export type FilmStock = 'color' | 'bw';
export type Vec3 = [number, number, number];

export interface NegadoctorParams {
  filmStock: FilmStock;
  /** Film substrate transmission color (linear RGB). [0.00001, 1.5] */
  Dmin: Vec3;
  /** Highlights white balance / illuminant gain. Widened to [0.1, 4.0] for non-standard lights */
  wbHigh: Vec3;
  /** Shadows color cast offset multiplier. Widened to [0.1, 4.0] for non-standard lights */
  wbLow: Vec3;
  /** Maximum density of film (dynamic range). [0.1, 6.0] */
  Dmax: number;
  /** Scan exposure bias (inversion offset). [-1.0, 1.0] */
  offset: number;
  /** Paper black density correction. [-0.5, 0.5] */
  black: number;
  /** Virtual paper grade (gamma). [1.0, 8.0] */
  gamma: number;
  /** Paper gloss (specular highlights roll-off). [0.0001, 1.0] */
  softClip: number;
  /** Print exposure adjustment (linear multiplier). [0.5, 2.0] (UI displays EV in [-1, 1]) */
  exposure: number;
}

export interface CommittedNegadoctorData {
  Dmin: Vec3;
  wbHigh: Vec3;
  offset: Vec3;
  black: number;
  gamma: number;
  softClip: number;
  softClipComp: number;
  exposure: number;
}

export interface NonStandardOptions {
  /** Additive surface glare / ambient room reflection subtraction in linear light. [0, 0.25] */
  flare: number;
  /** Chroma low-pass filter to suppress LCD/OLED backlight pixel moiré while keeping luma grain */
  antiMoire: boolean;
  /** Apply captured low-res Flat-Field illumination map */
  useFlatField: boolean;
}

export interface RoiColorStats {
  mean: Vec3;
  p01: Vec3;
  p02: Vec3;
  p05: Vec3;
  p50: Vec3;
  p97: Vec3;
  p99: Vec3;
  min: Vec3;
  max: Vec3;
  validRatio: number;
}

export interface RoiStatsOptions {
  flare?: number;
  flatFieldLinear?: Float32Array | null;
  filmStock?: FilmStock;
  /** Enable bimodal bare-backlight / sprocket-hole rejection (true for ROI auto-tracking, false for tiny manual spot picks) */
  rejectBareBacklight?: boolean;
}

export const PARAM_BOUNDS = {
  Dmin: [0.00001, 1.5] as const,
  wbHigh: [0.1, 4.0] as const,
  wbLow: [0.1, 4.0] as const,
  Dmax: [0.1, 6.0] as const,
  offset: [-1.0, 1.0] as const,
  black: [-0.5, 0.5] as const,
  gamma: [1.0, 8.0] as const,
  softClip: [0.0001, 1.0] as const,
  exposure: [0.5, 2.0] as const,
  flare: [0.0, 0.25] as const,
};

export function createColorFilmPreset(): NegadoctorParams {
  return {
    filmStock: 'color',
    Dmin: [1.13, 0.49, 0.27],
    wbHigh: [1.0, 1.0, 1.0],
    wbLow: [1.0, 1.0, 1.0],
    Dmax: 1.6,
    offset: -0.05,
    black: 0.0755,
    gamma: 4.0,
    softClip: 0.75,
    exposure: 0.9245,
  };
}

export function createBwFilmPreset(): NegadoctorParams {
  return {
    filmStock: 'bw',
    Dmin: [1.0, 1.0, 1.0],
    wbHigh: [1.0, 1.0, 1.0],
    wbLow: [1.0, 1.0, 1.0],
    Dmax: 2.2,
    offset: -0.05,
    black: 0.0755,
    gamma: 5.0,
    softClip: 0.75,
    exposure: 1.0,
  };
}

export function cloneParams(p: NegadoctorParams): NegadoctorParams {
  return {
    ...p,
    Dmin: [p.Dmin[0], p.Dmin[1], p.Dmin[2]],
    wbHigh: [p.wbHigh[0], p.wbHigh[1], p.wbHigh[2]],
    wbLow: [p.wbLow[0], p.wbLow[1], p.wbLow[2]],
  };
}

export function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return val < min ? min : val > max ? max : val;
}

/** Exact IEC 61966-2-1 sRGB EOTF (sRGB -> Linear) */
export function srgbToLinear(c: number): number {
  const x = clamp(c, 0, 1);
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

/** Exact IEC 61966-2-1 sRGB OETF (Linear -> sRGB) */
export function linearToSrgb(c: number): number {
  const x = clamp(c, 0, 1);
  return x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1.0 / 2.4) - 0.055;
}

/**
 * Port of darktable commit_params() (negadoctor.c L238-L266)
 * with mobile GPU NaN protection on softClipComp.
 */
export function commitParams(p: NegadoctorParams): CommittedNegadoctorData {
  const safeDmax = Math.max(p.Dmax, 1e-4);
  const wbHigh: Vec3 = [
    p.wbHigh[0] / safeDmax,
    p.wbHigh[1] / safeDmax,
    p.wbHigh[2] / safeDmax,
  ];
  const offset: Vec3 = [
    p.wbHigh[0] * p.offset * p.wbLow[0],
    p.wbHigh[1] * p.offset * p.wbLow[1],
    p.wbHigh[2] * p.offset * p.wbLow[2],
  ];
  const Dmin: Vec3 =
    p.filmStock === 'color'
      ? [
          Math.max(p.Dmin[0], THRESHOLD),
          Math.max(p.Dmin[1], THRESHOLD),
          Math.max(p.Dmin[2], THRESHOLD),
        ]
      : [
          Math.max(p.Dmin[0], THRESHOLD),
          Math.max(p.Dmin[0], THRESHOLD),
          Math.max(p.Dmin[0], THRESHOLD),
        ];

  const black = -p.exposure * (1.0 + p.black);
  const softClip = clamp(p.softClip, PARAM_BOUNDS.softClip[0], PARAM_BOUNDS.softClip[1]);
  const softClipComp = Math.max(1.0 - softClip, SOFT_CLIP_COMP_MIN);

  return {
    Dmin,
    wbHigh,
    offset,
    black,
    gamma: p.gamma,
    softClip,
    softClipComp,
    exposure: p.exposure,
  };
}

/**
 * CPU reference implementation of negadoctor.cl / _process_pixel() (L268-L324).
 * Input and output are linear RGB.
 */
export function processPixelCPU(linearIn: Vec3, d: CommittedNegadoctorData): Vec3 {
  const out: Vec3 = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const clamped = Math.max(linearIn[c], THRESHOLD);
    const density = -Math.log10(d.Dmin[c] / clamped);
    const correctedDe = d.wbHigh[c] * density + d.offset[c];
    const tenToX = Math.pow(10, clamp(correctedDe, -18, 9));
    const printLinear = Math.max(-(d.exposure * tenToX + d.black), 0.0);
    const printGamma = Math.pow(printLinear, d.gamma);
    if (printGamma > d.softClip) {
      out[c] =
        d.softClip +
        (1.0 - Math.exp(-(printGamma - d.softClip) / d.softClipComp)) * d.softClipComp;
    } else {
      out[c] = printGamma;
    }
  }
  return out;
}

/* ============================================================================
 * Darktable Auto-Tuners (negadoctor.c L636-L806)
 * ========================================================================== */

/** Sample film substrate / unexposed edge -> sets Dmin */
export function applyAutoDmin(p: NegadoctorParams, pickedMean: Vec3): NegadoctorParams {
  const next = cloneParams(p);
  if (next.filmStock === 'bw') {
    const lum = 0.2126 * pickedMean[0] + 0.7152 * pickedMean[1] + 0.0722 * pickedMean[2];
    const v = clamp(lum, PARAM_BOUNDS.Dmin[0], PARAM_BOUNDS.Dmin[1]);
    next.Dmin = [v, v, v];
  } else {
    next.Dmin = [
      clamp(pickedMean[0], PARAM_BOUNDS.Dmin[0], PARAM_BOUNDS.Dmin[1]),
      clamp(pickedMean[1], PARAM_BOUNDS.Dmin[0], PARAM_BOUNDS.Dmin[1]),
      clamp(pickedMean[2], PARAM_BOUNDS.Dmin[0], PARAM_BOUNDS.Dmin[1]),
    ];
  }
  return next;
}

/** From Dmin & darkest negative pixels (highlights) -> sets Dmax */
export function applyAutoDmax(p: NegadoctorParams, pickedMin: Vec3): NegadoctorParams {
  const next = cloneParams(p);
  const dmin = next.filmStock === 'bw' ? [next.Dmin[0], next.Dmin[0], next.Dmin[0]] : next.Dmin;
  const rgb: Vec3 = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    rgb[c] = Math.log10(dmin[c] / Math.max(pickedMin[c], THRESHOLD));
  }
  next.Dmax = clamp(Math.max(rgb[0], rgb[1], rgb[2]), PARAM_BOUNDS.Dmax[0], PARAM_BOUNDS.Dmax[1]);
  return next;
}

/** From Dmin, Dmax & brightest negative pixels (shadows) -> sets offset */
export function applyAutoOffset(p: NegadoctorParams, pickedMax: Vec3): NegadoctorParams {
  const next = cloneParams(p);
  const dmin = next.filmStock === 'bw' ? [next.Dmin[0], next.Dmin[0], next.Dmin[0]] : next.Dmin;
  const rgb: Vec3 = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    rgb[c] = Math.log10(dmin[c] / Math.max(pickedMax[c], THRESHOLD)) / Math.max(next.Dmax, 1e-4);
  }
  next.offset = clamp(Math.min(rgb[0], rgb[1], rgb[2]), PARAM_BOUNDS.offset[0], PARAM_BOUNDS.offset[1]);
  return next;
}

/** From neutral shadow patch -> sets wbLow */
export function applyAutoWbLow(p: NegadoctorParams, pickedMean: Vec3): NegadoctorParams {
  const next = cloneParams(p);
  const dmin = next.filmStock === 'bw' ? [next.Dmin[0], next.Dmin[0], next.Dmin[0]] : next.Dmin;
  const rgbMin: Vec3 = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const val = Math.log10(dmin[c] / Math.max(pickedMean[c], THRESHOLD)) / Math.max(next.Dmax, 1e-4);
    rgbMin[c] = Math.abs(val) < 1e-5 ? (val >= 0 ? 1e-5 : -1e-5) : val;
  }
  const vMin = Math.min(rgbMin[0], rgbMin[1], rgbMin[2]);
  for (let c = 0; c < 3; c++) {
    next.wbLow[c] = clamp(vMin / rgbMin[c], PARAM_BOUNDS.wbLow[0], PARAM_BOUNDS.wbLow[1]);
  }
  return next;
}

/** From neutral highlight patch -> sets wbHigh */
export function applyAutoWbHigh(p: NegadoctorParams, pickedMean: Vec3): NegadoctorParams {
  const next = cloneParams(p);
  const dmin = next.filmStock === 'bw' ? [next.Dmin[0], next.Dmin[0], next.Dmin[0]] : next.Dmin;
  const rgbMin: Vec3 = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const denom =
      next.offset * next.wbLow[c] -
      Math.log10(dmin[c] / Math.max(pickedMean[c], THRESHOLD)) / Math.max(next.Dmax, 1e-4);
    rgbMin[c] = Math.abs(-1.0 / (Math.abs(denom) < 1e-5 ? -1e-5 : denom));
  }
  const vMin = Math.max(Math.min(rgbMin[0], rgbMin[1], rgbMin[2]), 1e-5);
  for (let c = 0; c < 3; c++) {
    next.wbHigh[c] = clamp(rgbMin[c] / vMin, PARAM_BOUNDS.wbHigh[0], PARAM_BOUNDS.wbHigh[1]);
  }
  return next;
}

/** From brightest negative pixels (shadows) -> sets paper black */
export function applyAutoBlack(p: NegadoctorParams, pickedMax: Vec3): NegadoctorParams {
  const next = cloneParams(p);
  const dmin = next.filmStock === 'bw' ? [next.Dmin[0], next.Dmin[0], next.Dmin[0]] : next.Dmin;
  const rgb: Vec3 = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    let v = -Math.log10(dmin[c] / Math.max(pickedMax[c], THRESHOLD));
    v *= next.wbHigh[c] / Math.max(next.Dmax, 1e-4);
    v += next.wbLow[c] * next.offset * next.wbHigh[c];
    rgb[c] = 0.1 - (1.0 - Math.pow(10, clamp(v, -18, 9)));
  }
  next.black = clamp(Math.max(rgb[0], rgb[1], rgb[2]), PARAM_BOUNDS.black[0], PARAM_BOUNDS.black[1]);
  return next;
}

/**
 * From darkest negative pixels (highlights) -> sets print exposure.
 * FIX vs upstream negadoctor.c L795: includes `* next.wbHigh[c]` on offset term
 * to match commit_params() (L248) and apply_auto_black() (L769).
 */
export function applyAutoExposure(p: NegadoctorParams, pickedMin: Vec3): NegadoctorParams {
  const next = cloneParams(p);
  const dmin = next.filmStock === 'bw' ? [next.Dmin[0], next.Dmin[0], next.Dmin[0]] : next.Dmin;
  const rgb: Vec3 = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    let v = -Math.log10(dmin[c] / Math.max(pickedMin[c], THRESHOLD));
    v *= next.wbHigh[c] / Math.max(next.Dmax, 1e-4);
    v += next.wbLow[c] * next.offset * next.wbHigh[c];
    const denom = Math.max(1.0 - Math.pow(10, clamp(v, -18, 9)) + next.black, 1e-4);
    rgb[c] = 0.96 / denom;
  }
  next.exposure = clamp(
    Math.min(rgb[0], rgb[1], rgb[2]),
    PARAM_BOUNDS.exposure[0],
    PARAM_BOUNDS.exposure[1]
  );
  return next;
}

/* ============================================================================
 * Non-Standard / Casual Environment Robust ROI Statistics & Auto-Tracker
 * ========================================================================== */

const HIST_BINS = 512;
const SRGB_LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  SRGB_LUT[i] = srgbToLinear(i / 255);
}

/**
 * Computes outlier-rejected linear RGB statistics from an sRGB RGBA8 buffer (e.g. 128x96 ROI).
 * Uses a two-pass AWB-invariant bare-backlight detector so unobstructed monitor/lightbox pixels
 * shining through 35mm sprocket holes (even when below 0.98 clipping!) never pollute Dmin.
 */
export function computeRobustRoiStats(
  rgba: Uint8ClampedArray,
  flareOrOptions: number | RoiStatsOptions = 0,
  flatFieldLinearArg?: Float32Array | null
): RoiColorStats {
  const opts: RoiStatsOptions =
    typeof flareOrOptions === 'number'
      ? {
          flare: flareOrOptions,
          flatFieldLinear: flatFieldLinearArg,
          filmStock: 'color',
          rejectBareBacklight: true,
        }
      : flareOrOptions;

  const flare = opts.flare ?? 0;
  const flatFieldLinear = opts.flatFieldLinear ?? null;
  const filmStock: FilmStock = opts.filmStock ?? 'color';
  const rejectBareBacklight = opts.rejectBareBacklight ?? true;

  const pixelCount = rgba.length >>> 2;
  const linR = new Float32Array(pixelCount);
  const linG = new Float32Array(pixelCount);
  const linB = new Float32Array(pixelCount);
  const linL = new Float32Array(pixelCount);

  const histR = new Uint32Array(HIST_BINS);
  const histG = new Uint32Array(HIST_BINS);
  const histB = new Uint32Array(HIST_BINS);
  const histL = new Uint32Array(HIST_BINS);

  const binOf = (v: number) =>
    Math.min(HIST_BINS - 1, Math.max(0, Math.floor((v / 1.5) * (HIST_BINS - 1))));

  const quantile = (hist: Uint32Array, total: number, q: number): number => {
    const target = q * Math.max(total, 1);
    let acc = 0;
    for (let i = 0; i < HIST_BINS; i++) {
      acc += hist[i];
      if (acc >= target) {
        return Math.max(((i + 0.5) / HIST_BINS) * 1.5, THRESHOLD);
      }
    }
    return 1.5;
  };

  // Pass 1: linearize all pixels and estimate rough medians (excluding hard clipping & black shadows)
  let probeCount = 0;
  for (let i = 0; i < pixelCount; i++) {
    const idx = i << 2;
    let r = SRGB_LUT[rgba[idx]];
    let g = SRGB_LUT[rgba[idx + 1]];
    let b = SRGB_LUT[rgba[idx + 2]];

    if (flare > 0) {
      r = Math.max(r - flare, THRESHOLD);
      g = Math.max(g - flare, THRESHOLD);
      b = Math.max(b - flare, THRESHOLD);
    }

    if (flatFieldLinear && flatFieldLinear.length >= (i + 1) * 3) {
      const fIdx = i * 3;
      r = Math.min(r / Math.max(flatFieldLinear[fIdx], 0.05), 1.5);
      g = Math.min(g / Math.max(flatFieldLinear[fIdx + 1], 0.05), 1.5);
      b = Math.min(b / Math.max(flatFieldLinear[fIdx + 2], 0.05), 1.5);
    }

    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    linR[i] = r;
    linG[i] = g;
    linB[i] = b;
    linL[i] = luma;

    if (luma >= 0.008 && luma <= 0.92 && r <= 0.95 && g <= 0.95 && b <= 0.95) {
      probeCount++;
      histR[binOf(r)]++;
      histG[binOf(g)]++;
      histB[binOf(b)]++;
      histL[binOf(luma)]++;
    }
  }

  const medR = probeCount > 0 ? quantile(histR, probeCount, 0.5) : 0.2;
  const medG = probeCount > 0 ? quantile(histG, probeCount, 0.5) : 0.1;
  const medB = probeCount > 0 ? quantile(histB, probeCount, 0.5) : 0.06;
  const medL = probeCount > 0 ? quantile(histL, probeCount, 0.5) : 0.12;
  const medRB = medR / Math.max(medB, 1e-4);

  const accumulate = (strictFilter: boolean, filterBacklight: boolean) => {
    histR.fill(0);
    histG.fill(0);
    histB.fill(0);
    let count = 0;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let minR = 1.5;
    let minG = 1.5;
    let minB = 1.5;
    let maxR = 0;
    let maxG = 0;
    let maxB = 0;

    for (let i = 0; i < pixelCount; i++) {
      const r = linR[i];
      const g = linG[i];
      const b = linB[i];
      const luma = linL[i];

      if (strictFilter) {
        if (luma > 0.92 || r > 0.95 || g > 0.95 || b > 0.95 || luma < 0.008) {
          continue;
        }
      }

      if (filterBacklight && probeCount >= 16) {
        if (filmStock === 'color') {
          // AWB-invariant C-41 bare-backlight detector:
          // Unobstructed backlight transmits much more Blue relative to Red than the orange mask,
          // and is simultaneously brighter across all 3 channels than film midtones.
          const rb = r / Math.max(b, 1e-4);
          const isChromaticSprocket =
            b > medB * 2.2 && g > medG * 1.45 && r > medR * 1.05 && rb < medRB * 0.65;
          const isExtremeBrightSpike = luma > medL * 5.0 && luma > 0.45;
          if (isChromaticSprocket || isExtremeBrightSpike) {
            continue;
          }
        } else {
          if (luma > medL * 4.5 && luma > 0.45) {
            continue;
          }
        }
      }

      count++;
      sumR += r;
      sumG += g;
      sumB += b;
      if (r < minR) minR = r;
      if (g < minG) minG = g;
      if (b < minB) minB = b;
      if (r > maxR) maxR = r;
      if (g > maxG) maxG = g;
      if (b > maxB) maxB = b;

      histR[binOf(r)]++;
      histG[binOf(g)]++;
      histB[binOf(b)]++;
    }
    return { count, sumR, sumG, sumB, minR, minG, minB, maxR, maxG, maxB };
  };

  let res = accumulate(true, rejectBareBacklight);
  if (res.count < Math.max(16, pixelCount * 0.05) && rejectBareBacklight) {
    res = accumulate(true, false);
  }
  if (res.count < Math.max(12, pixelCount * 0.03)) {
    res = accumulate(false, false);
  }

  const safeCount = Math.max(res.count, 1);

  return {
    mean: [res.sumR / safeCount, res.sumG / safeCount, res.sumB / safeCount],
    p01: [quantile(histR, safeCount, 0.01), quantile(histG, safeCount, 0.01), quantile(histB, safeCount, 0.01)],
    p02: [quantile(histR, safeCount, 0.02), quantile(histG, safeCount, 0.02), quantile(histB, safeCount, 0.02)],
    p05: [quantile(histR, safeCount, 0.05), quantile(histG, safeCount, 0.05), quantile(histB, safeCount, 0.05)],
    p50: [quantile(histR, safeCount, 0.5), quantile(histG, safeCount, 0.5), quantile(histB, safeCount, 0.5)],
    p97: [quantile(histR, safeCount, 0.97), quantile(histG, safeCount, 0.97), quantile(histB, safeCount, 0.97)],
    p99: [quantile(histR, safeCount, 0.99), quantile(histG, safeCount, 0.99), quantile(histB, safeCount, 0.99)],
    min: [Math.max(res.minR, THRESHOLD), Math.max(res.minG, THRESHOLD), Math.max(res.minB, THRESHOLD)],
    max: [Math.max(res.maxR, THRESHOLD), Math.max(res.maxG, THRESHOLD), Math.max(res.maxB, THRESHOLD)],
    validRatio: res.count / Math.max(pixelCount, 1),
  };
}

/**
 * Solves standard NegadoctorParams from robust ROI percentile stats for casual / non-standard
 * handheld viewing (no visible film border required, neutral shadows, handles tinted backlights
 * and low-CRI crossover without injecting wbHigh*offset shadow casts).
 */
export function solveCasualAutoParams(
  base: NegadoctorParams,
  stats: RoiColorStats
): NegadoctorParams {
  const next = cloneParams(base);

  if (next.filmStock === 'bw') {
    const p97L = 0.2126 * stats.p97[0] + 0.7152 * stats.p97[1] + 0.0722 * stats.p97[2];
    const p02L = 0.2126 * stats.p02[0] + 0.7152 * stats.p02[1] + 0.0722 * stats.p02[2];
    const dmin = clamp(p97L * 1.04, 0.015, 1.45);
    const span = clamp(Math.log10(dmin / Math.max(p02L, 0.002)), 0.32, 3.6);
    next.Dmin = [dmin, dmin, dmin];
    next.Dmax = clamp(span * 1.03, PARAM_BOUNDS.Dmax[0], PARAM_BOUNDS.Dmax[1]);
    next.wbHigh = [1.0, 1.0, 1.0];
    next.wbLow = [1.0, 1.0, 1.0];
    next.offset = 0.0;
    next.black = 0.045;
    next.exposure = 1.01;
    return next;
  }

  // Color negative: estimate virtual film base from robust 97th percentile + small headroom
  const dmin: Vec3 = [
    clamp(stats.p97[0] * 1.04, 0.015, 1.45),
    clamp(stats.p97[1] * 1.04, 0.015, 1.45),
    clamp(stats.p97[2] * 1.04, 0.015, 1.45),
  ];

  // Initial per-channel density spans between shadows (p97) and highlights (p02)
  const spans: Vec3 = [
    clamp(Math.log10(dmin[0] / Math.max(stats.p02[0], 0.002)), 0.32, 3.4),
    clamp(Math.log10(dmin[1] / Math.max(stats.p02[1], 0.002)), 0.32, 3.4),
    clamp(Math.log10(dmin[2] / Math.max(stats.p02[2], 0.002)), 0.32, 3.4),
  ];

  // Gentle midtone neutralization: if p50 sits asymmetrically in one channel due to border/color bias,
  // nudge Dmin slightly (35% damped) to remove residual cyan/green/magenta midtone cast.
  const midNorm: Vec3 = [
    Math.log10(dmin[0] / Math.max(stats.p50[0], 0.002)) / spans[0],
    Math.log10(dmin[1] / Math.max(stats.p50[1], 0.002)) / spans[1],
    Math.log10(dmin[2] / Math.max(stats.p50[2], 0.002)) / spans[2],
  ];
  const avgMidNorm = (midNorm[0] + midNorm[1] + midNorm[2]) / 3.0;
  for (let c = 0; c < 3; c++) {
    const deltaD = clamp((avgMidNorm - midNorm[c]) * spans[c] * 0.35, -0.18, 0.18);
    dmin[c] = clamp(dmin[c] * Math.pow(10, deltaD), 0.015, 1.45);
    spans[c] = clamp(Math.log10(dmin[c] / Math.max(stats.p02[c], 0.002)), 0.32, 3.4);
  }

  const avgSpan = (spans[0] + spans[1] + spans[2]) / 3.0;
  // Blend 88% per-channel slope equalization (kills low-CRI & screen crossover) + 12% uniform
  const blend = 0.88;
  const wbHigh: Vec3 = [
    clamp((1 - blend) + blend * (avgSpan / spans[0]), PARAM_BOUNDS.wbHigh[0], PARAM_BOUNDS.wbHigh[1]),
    clamp((1 - blend) + blend * (avgSpan / spans[1]), PARAM_BOUNDS.wbHigh[0], PARAM_BOUNDS.wbHigh[1]),
    clamp((1 - blend) + blend * (avgSpan / spans[2]), PARAM_BOUNDS.wbHigh[0], PARAM_BOUNDS.wbHigh[1]),
  ];

  next.Dmin = dmin;
  next.Dmax = clamp(avgSpan * 1.03, PARAM_BOUNDS.Dmax[0], PARAM_BOUNDS.Dmax[1]);
  next.wbHigh = wbHigh;
  next.wbLow = [1.0, 1.0, 1.0];
  // Keep offset = 0 so unequal wbHigh channels never inject color casts into shadows (density = 0);
  // channel-uniform paper black = 0.045 preserves shadow toe cleanly.
  next.offset = 0.0;
  next.black = 0.045;
  next.exposure = 1.01;
  return next;
}

/** Exponential Moving Average (EMA) smoothing to prevent flicker in live handheld tracking */
export function smoothParamsEMA(
  current: NegadoctorParams,
  target: NegadoctorParams,
  alpha = 0.22
): NegadoctorParams {
  const a = clamp(alpha, 0.02, 1.0);
  const lerp = (x: number, y: number) => x + (y - x) * a;
  return {
    filmStock: target.filmStock,
    Dmin: [
      lerp(current.Dmin[0], target.Dmin[0]),
      lerp(current.Dmin[1], target.Dmin[1]),
      lerp(current.Dmin[2], target.Dmin[2]),
    ],
    wbHigh: [
      lerp(current.wbHigh[0], target.wbHigh[0]),
      lerp(current.wbHigh[1], target.wbHigh[1]),
      lerp(current.wbHigh[2], target.wbHigh[2]),
    ],
    wbLow: [
      lerp(current.wbLow[0], target.wbLow[0]),
      lerp(current.wbLow[1], target.wbLow[1]),
      lerp(current.wbLow[2], target.wbLow[2]),
    ],
    Dmax: lerp(current.Dmax, target.Dmax),
    offset: lerp(current.offset, target.offset),
    black: lerp(current.black, target.black),
    gamma: current.gamma, // Keep user's paper grade untouched
    softClip: current.softClip, // Keep user's paper gloss untouched
    exposure: lerp(current.exposure, target.exposure),
  };
}
