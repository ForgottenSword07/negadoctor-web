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
  p05: Vec3;
  p50: Vec3;
  p99: Vec3;
  min: Vec3;
  max: Vec3;
  validRatio: number;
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
 * Rejects bare backlight / sprocket holes (luma > 0.98) and dark fingers / holders (luma < 0.005).
 */
export function computeRobustRoiStats(
  rgba: Uint8ClampedArray,
  flare = 0,
  flatFieldLinear?: Float32Array | null
): RoiColorStats {
  const pixelCount = rgba.length >>> 2;
  const histR = new Uint32Array(HIST_BINS);
  const histG = new Uint32Array(HIST_BINS);
  const histB = new Uint32Array(HIST_BINS);

  const accumulate = (rejectOutliers: boolean) => {
    histR.fill(0);
    histG.fill(0);
    histB.fill(0);
    let count = 0;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let minR = 1;
    let minG = 1;
    let minB = 1;
    let maxR = 0;
    let maxG = 0;
    let maxB = 0;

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
      if (rejectOutliers) {
        // Reject bare backlight / sprocket holes and finger/border shadows
        if (luma > 0.98 || r > 0.992 || g > 0.992 || b > 0.992 || luma < 0.005) {
          continue;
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

      // Map linear [0, 1.5] to histogram bins
      const br = Math.min(HIST_BINS - 1, Math.max(0, Math.floor((r / 1.5) * (HIST_BINS - 1))));
      const bg = Math.min(HIST_BINS - 1, Math.max(0, Math.floor((g / 1.5) * (HIST_BINS - 1))));
      const bb = Math.min(HIST_BINS - 1, Math.max(0, Math.floor((b / 1.5) * (HIST_BINS - 1))));
      histR[br]++;
      histG[bg]++;
      histB[bb]++;
    }
    return { count, sumR, sumG, sumB, minR, minG, minB, maxR, maxG, maxB };
  };

  let res = accumulate(true);
  // Fallback without outlier rejection if nearly the whole ROI was outside bounds
  if (res.count < Math.max(16, pixelCount * 0.04)) {
    res = accumulate(false);
  }

  const safeCount = Math.max(res.count, 1);
  const quantile = (hist: Uint32Array, q: number): number => {
    const target = q * safeCount;
    let acc = 0;
    for (let i = 0; i < HIST_BINS; i++) {
      acc += hist[i];
      if (acc >= target) {
        return Math.max(((i + 0.5) / HIST_BINS) * 1.5, THRESHOLD);
      }
    }
    return 1.5;
  };

  return {
    mean: [res.sumR / safeCount, res.sumG / safeCount, res.sumB / safeCount],
    p01: [quantile(histR, 0.01), quantile(histG, 0.01), quantile(histB, 0.01)],
    p05: [quantile(histR, 0.05), quantile(histG, 0.05), quantile(histB, 0.05)],
    p50: [quantile(histR, 0.5), quantile(histG, 0.5), quantile(histB, 0.5)],
    p99: [quantile(histR, 0.99), quantile(histG, 0.99), quantile(histB, 0.99)],
    min: [Math.max(res.minR, THRESHOLD), Math.max(res.minG, THRESHOLD), Math.max(res.minB, THRESHOLD)],
    max: [Math.max(res.maxR, THRESHOLD), Math.max(res.maxG, THRESHOLD), Math.max(res.maxB, THRESHOLD)],
    validRatio: res.count / Math.max(pixelCount, 1),
  };
}

/**
 * Solves standard NegadoctorParams from robust ROI percentile stats for casual / non-standard
 * handheld viewing (no visible film border required, handles tinted backlights & low-CRI crossover).
 */
export function solveCasualAutoParams(
  base: NegadoctorParams,
  stats: RoiColorStats
): NegadoctorParams {
  const next = cloneParams(base);

  if (next.filmStock === 'bw') {
    const p99L = 0.2126 * stats.p99[0] + 0.7152 * stats.p99[1] + 0.0722 * stats.p99[2];
    const p01L = 0.2126 * stats.p01[0] + 0.7152 * stats.p01[1] + 0.0722 * stats.p01[2];
    const dmin = clamp(p99L * 1.05, 0.02, 1.45);
    const span = clamp(Math.log10(dmin / Math.max(p01L, 0.002)), 0.35, 3.6);
    next.Dmin = [dmin, dmin, dmin];
    next.Dmax = clamp(span * 1.02, PARAM_BOUNDS.Dmax[0], PARAM_BOUNDS.Dmax[1]);
    next.wbHigh = [1.0, 1.0, 1.0];
    next.wbLow = [1.0, 1.0, 1.0];
    next.offset = -0.03;
    next.black = 0.06;
    next.exposure = 0.96;
    return next;
  }

  // Color negative: estimate per-channel virtual film base from 99th percentile + small headroom
  const dmin: Vec3 = [
    clamp(stats.p99[0] * 1.05, 0.015, 1.45),
    clamp(stats.p99[1] * 1.05, 0.015, 1.45),
    clamp(stats.p99[2] * 1.05, 0.015, 1.45),
  ];

  // Per-channel density spans between shadows (p99) and highlights (p01)
  const spans: Vec3 = [
    clamp(Math.log10(dmin[0] / Math.max(stats.p01[0], 0.0015)), 0.3, 3.4),
    clamp(Math.log10(dmin[1] / Math.max(stats.p01[1], 0.0015)), 0.3, 3.4),
    clamp(Math.log10(dmin[2] / Math.max(stats.p01[2], 0.0015)), 0.3, 3.4),
  ];

  const avgSpan = (spans[0] + spans[1] + spans[2]) / 3.0;
  // Blend 82% per-channel slope equalization (kills low-CRI crossover) + 18% uniform (preserves scene mood)
  const blend = 0.82;
  const wbHigh: Vec3 = [
    clamp((1 - blend) + blend * (avgSpan / spans[0]), PARAM_BOUNDS.wbHigh[0], PARAM_BOUNDS.wbHigh[1]),
    clamp((1 - blend) + blend * (avgSpan / spans[1]), PARAM_BOUNDS.wbHigh[0], PARAM_BOUNDS.wbHigh[1]),
    clamp((1 - blend) + blend * (avgSpan / spans[2]), PARAM_BOUNDS.wbHigh[0], PARAM_BOUNDS.wbHigh[1]),
  ];

  next.Dmin = dmin;
  next.Dmax = clamp(avgSpan * 1.04, PARAM_BOUNDS.Dmax[0], PARAM_BOUNDS.Dmax[1]);
  next.wbHigh = wbHigh;
  next.wbLow = [1.0, 1.0, 1.0];
  next.offset = -0.03;
  next.black = 0.065;
  next.exposure = 0.94;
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
