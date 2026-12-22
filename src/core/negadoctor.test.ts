import { describe, expect, it } from 'vitest';
import {
  applyAutoBlack,
  applyAutoDmax,
  applyAutoDmin,
  applyAutoExposure,
  applyAutoOffset,
  applyAutoWbHigh,
  applyAutoWbLow,
  commitParams,
  computeRobustRoiStats,
  createBwFilmPreset,
  createColorFilmPreset,
  linearToSrgb,
  processPixelCPU,
  smoothParamsEMA,
  solveCasualAutoParams,
  srgbToLinear,
  type Vec3,
} from './negadoctor';
import { PARAM_HELP_LIST, PARAM_HELP_MAP } from './paramHelp';
import {
  computeRelativeSliderValue,
  computeThumbCenterX,
  isTouchNearSliderThumb,
  resolveTouchSliderIntent,
} from '../ui/touchSlider';

describe('negadoctor core math', () => {
  it('round-trips sRGB <-> Linear accurately', () => {
    for (const v of [0, 0.01, 0.04045, 0.18, 0.5, 0.85, 1.0]) {
      const roundTrip = linearToSrgb(srgbToLinear(v));
      expect(roundTrip).toBeCloseTo(v, 5);
    }
  });

  it('commits color and B&W parameters faithfully to darktable commit_params()', () => {
    const color = createColorFilmPreset();
    const committedColor = commitParams(color);
    expect(committedColor.Dmin).toEqual([1.13, 0.49, 0.27]);
    expect(committedColor.wbHigh[0]).toBeCloseTo(1.0 / 1.6, 6);
    expect(committedColor.offset[0]).toBeCloseTo(-0.05, 6);
    expect(committedColor.black).toBeCloseTo(-0.9245 * (1 + 0.0755), 6);
    expect(committedColor.softClipComp).toBeCloseTo(0.25, 6);

    const bw = createBwFilmPreset();
    bw.Dmin = [0.72, 0.3, 0.2];
    const committedBw = commitParams(bw);
    // B&W mode broadcasts Dmin[0] to all channels (negadoctor.c L253-254)
    expect(committedBw.Dmin).toEqual([0.72, 0.72, 0.72]);
  });

  it('guards against division-by-zero / NaN when softClip == 1.0 or input == 0', () => {
    const p = createColorFilmPreset();
    p.softClip = 1.0;
    const d = commitParams(p);
    expect(d.softClipComp).toBeGreaterThan(0);

    const zeroOut = processPixelCPU([0, 0, 0], d);
    const brightOut = processPixelCPU([1.0, 1.0, 1.0], d);
    for (const c of [...zeroOut, ...brightOut]) {
      expect(Number.isFinite(c)).toBe(true);
      expect(Number.isNaN(c)).toBe(false);
    }
  });

  it('inverts film base Dmin to near-black and dense highlight to bright positive', () => {
    const p = createColorFilmPreset();
    p.Dmin = [0.9, 0.42, 0.22];
    p.Dmax = 1.6;
    p.offset = 0.0;
    p.black = 0.0;
    p.exposure = 1.0;
    const d = commitParams(p);

    // Unexposed film base (input == Dmin) -> deep black
    const baseOut = processPixelCPU([0.9, 0.42, 0.22], d);
    expect(baseOut[0]).toBeCloseTo(0, 4);
    expect(baseOut[1]).toBeCloseTo(0, 4);
    expect(baseOut[2]).toBeCloseTo(0, 4);

    // Dense negative highlight (input == Dmin * 10^-Dmax) -> bright neutral highlight
    const denseIn: Vec3 = [
      0.9 * Math.pow(10, -1.6),
      0.42 * Math.pow(10, -1.6),
      0.22 * Math.pow(10, -1.6),
    ];
    const denseOut = processPixelCPU(denseIn, d);
    expect(denseOut[0]).toBeGreaterThan(0.5);
    expect(denseOut[0]).toBeCloseTo(denseOut[1], 4);
    expect(denseOut[1]).toBeCloseTo(denseOut[2], 4);
  });

  it('fixes upstream L795 apply_auto_exposure inconsistency with wb_high', () => {
    let p = createColorFilmPreset();
    p.Dmin = [0.85, 0.4, 0.2];
    p.Dmax = 1.5;
    p.wbHigh = [1.8, 1.0, 1.4];
    p.wbLow = [1.2, 1.0, 0.9];
    p.offset = -0.15;
    p.black = 0.05;

    const minIn: Vec3 = [0.05, 0.02, 0.01];
    p = applyAutoExposure(p, minIn);
    const d = commitParams(p);

    // Verify that applying the solved exposure yields pre-gamma printLinear <= ~0.96 across channels
    // matching commit_params()'s wbHigh * offset * wbLow term!
    const preGamma: number[] = [];
    for (let c = 0; c < 3; c++) {
      const density = -Math.log10(d.Dmin[c] / minIn[c]);
      const corrected = d.wbHigh[c] * density + d.offset[c];
      const printLinear = -(d.exposure * Math.pow(10, corrected) + d.black);
      preGamma.push(printLinear);
    }
    // If exposure wasn't clamped by [0.5, 2.0], max(preGamma) should be right at 0.96
    if (p.exposure > 0.5 && p.exposure < 2.0) {
      expect(Math.max(...preGamma)).toBeCloseTo(0.96, 3);
    }
  });

  it('runs full darktable auto-tuner sequence cleanly', () => {
    let p = createColorFilmPreset();
    p = applyAutoDmin(p, [0.88, 0.4, 0.22]);
    p = applyAutoDmax(p, [0.03, 0.015, 0.008]);
    p = applyAutoOffset(p, [0.82, 0.38, 0.2]);
    p = applyAutoWbLow(p, [0.7, 0.31, 0.17]);
    p = applyAutoWbHigh(p, [0.08, 0.04, 0.022]);
    p = applyAutoBlack(p, [0.82, 0.38, 0.2]);
    p = applyAutoExposure(p, [0.03, 0.015, 0.008]);

    expect(p.Dmax).toBeGreaterThan(0.5);
    expect(Number.isFinite(p.offset)).toBe(true);
    expect(Number.isFinite(p.exposure)).toBe(true);
    expect(p.wbHigh.every((v) => Number.isFinite(v) && v >= 0.1 && v <= 4.0)).toBe(true);
  });

  it('rejects sprocket-hole bare backlight and finger outliers in robust ROI stats', () => {
    // 100 pixels: 80 valid negative pixels, 10 bare white sprocket pixels (255), 10 black finger pixels (0)
    const rgba = new Uint8ClampedArray(100 * 4);
    for (let i = 0; i < 100; i++) {
      const idx = i * 4;
      if (i < 10) {
        // Sprocket hole bare backlight
        rgba[idx] = 255;
        rgba[idx + 1] = 255;
        rgba[idx + 2] = 255;
      } else if (i < 20) {
        // Black finger / border
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
      } else {
        // Negative film pixels spanning linear range
        const t = (i - 20) / 79;
        rgba[idx] = Math.round(70 + t * 140);
        rgba[idx + 1] = Math.round(45 + t * 105);
        rgba[idx + 2] = Math.round(30 + t * 80);
      }
      rgba[idx + 3] = 255;
    }

    const stats = computeRobustRoiStats(rgba);
    expect(stats.validRatio).toBeCloseTo(0.8, 2);
    // p99 should NOT be polluted by 255 white sprocket holes (linear 1.0)
    expect(stats.p99[0]).toBeLessThan(0.75);
    // p01 should NOT be polluted by 0 black finger pixels
    expect(stats.p01[0]).toBeGreaterThan(0.04);

    const solved = solveCasualAutoParams(createColorFilmPreset(), stats);
    expect(solved.Dmin[0]).toBeGreaterThan(solved.Dmin[1]);
    expect(solved.Dmin[1]).toBeGreaterThan(solved.Dmin[2]);
    expect(solved.Dmax).toBeGreaterThan(0.4);

    const smoothed = smoothParamsEMA(createColorFilmPreset(), solved, 0.25);
    expect(smoothed.Dmax).not.toBe(solved.Dmax);
  });

  it('rejects non-clipped bare monitor backlight in C-41 sprocket holes (real-device regression)', () => {
    // Reproduces real Android Chrome test: Kodak GC 400 negative over white monitor (linear 0.85, NOT clipped!)
    // 14% bare white monitor sprocket holes [0.85, 0.85, 0.85] + 86% orange-masked kitchen scene
    const count = 200;
    const rgba = new Uint8ClampedArray(count * 4);
    const toByte = (lin: number) => Math.round(linearToSrgb(Math.min(1, Math.max(0, lin))) * 255);
    const dminTrue: Vec3 = [0.52, 0.23, 0.11];

    for (let i = 0; i < count; i++) {
      const idx = i * 4;
      if (i < 28) {
        // Non-clipped bare white monitor screen shining through sprocket holes!
        rgba[idx] = toByte(0.85);
        rgba[idx + 1] = toByte(0.85);
        rgba[idx + 2] = toByte(0.85);
      } else {
        // Real C-41 neutral scene pixels spanning shadows (film base) to bright highlights (white microwave)
        const t = (i - 28) / (count - 29); // 0 = highlight (dense), 1 = shadow (film base)
        const density = (1 - t) * 0.82;
        const trans = Math.pow(10, -density);
        rgba[idx] = toByte(dminTrue[0] * trans);
        rgba[idx + 1] = toByte(dminTrue[1] * trans);
        rgba[idx + 2] = toByte(dminTrue[2] * trans);
      }
      rgba[idx + 3] = 255;
    }

    const stats = computeRobustRoiStats(rgba, { filmStock: 'color', rejectBareBacklight: true });
    // Sprocket holes must be rejected so p97 stays near real orange film base, NOT 0.85 white!
    expect(stats.p97[2]).toBeLessThan(0.16);
    expect(stats.p97[0] / stats.p97[2]).toBeGreaterThan(3.0);

    const solved = solveCasualAutoParams(createColorFilmPreset(), stats);
    expect(solved.offset).toBe(0);
    const committed = commitParams(solved);

    // Unexposed orange film rebate must invert to near-black (NOT bright blue/purple!)
    const rebateOut = processPixelCPU(dminTrue, committed);
    expect(rebateOut[0]).toBeLessThan(0.02);
    expect(rebateOut[1]).toBeLessThan(0.02);
    expect(rebateOut[2]).toBeLessThan(0.02);

    // Neutral midtone in scene must invert to neutral gray (no heavy cyan cast!)
    const midIn: Vec3 = [dminTrue[0] * 0.4, dminTrue[1] * 0.4, dminTrue[2] * 0.4];
    const midOut = processPixelCPU(midIn, committed);
    expect(Math.abs(midOut[0] - midOut[1])).toBeLessThan(0.04);
    expect(Math.abs(midOut[1] - midOut[2])).toBeLessThan(0.04);

    // Neutral white highlight in scene must invert to bright neutral white!
    const hiIn: Vec3 = [dminTrue[0] * 0.16, dminTrue[1] * 0.16, dminTrue[2] * 0.16];
    const hiOut = processPixelCPU(hiIn, committed);
    expect(hiOut[0]).toBeGreaterThan(0.45);
    expect(Math.abs(hiOut[0] - hiOut[2])).toBeLessThan(0.06);
  });

  it('provides complete help cards and keeps darkroom equivalents strictly for clear counterparts', () => {
    expect(PARAM_HELP_LIST.length).toBe(18);
    const expectedDarkroomIds = new Set([
      'filmStock',
      'Dmin',
      'Dmax',
      'offset',
      'wbHigh',
      'black',
      'gamma',
      'softClip',
      'exposure',
    ]);
    const colorParams = createColorFilmPreset();
    const bwParams = createBwFilmPreset();
    for (const entry of PARAM_HELP_LIST) {
      expect(PARAM_HELP_MAP[entry.id]).toBe(entry);
      expect(entry.summary.length).toBeGreaterThan(10);
      expect(entry.physics.length).toBeGreaterThan(20);
      if (expectedDarkroomIds.has(entry.id)) {
        expect(entry.darkroom).toBeDefined();
        expect(entry.darkroom!.equivalent.length).toBeGreaterThan(5);
        expect(entry.darkroom!.operation.length).toBeGreaterThan(20);
      } else {
        expect(entry.darkroom).toBeUndefined();
      }
      expect(entry.tips.length).toBeGreaterThan(0);
      for (const rel of entry.related) {
        expect(PARAM_HELP_MAP[rel]).toBeDefined();
      }
      if (entry.formatCurrentValue) {
        expect(
          entry.formatCurrentValue({
            params: colorParams,
            env: { flare: 0.02, antiMoire: true, useFlatField: false },
            hasFlatField: true,
            captureMode: 'stack8',
          })
        ).toBeTruthy();
        expect(
          entry.formatCurrentValue({
            params: bwParams,
            env: { flare: 0, antiMoire: false, useFlatField: false },
            hasFlatField: false,
            captureMode: 'single',
          })
        ).toBeTruthy();
      }
    }
  });

  it('guards mobile sliders with thumb proximity and directional scroll lock', () => {
    const rect = { left: 20, top: 100, width: 300, height: 28 };
    // Value 0.5 in [0, 1] -> thumb sits right at center x = 20 + 150 = 170, y = 114
    const thumbX = computeThumbCenterX(rect.left, rect.width, 0.5, 0, 1);
    expect(thumbX).toBeCloseTo(170, 1);

    // Touch on/near thumb succeeds
    expect(isTouchNearSliderThumb(170, 114, rect, 0.5, 0, 1)).toBe(true);
    expect(isTouchNearSliderThumb(195, 130, rect, 0.5, 0, 1)).toBe(true);
    // Touch elsewhere on empty track or far vertically is rejected
    expect(isTouchNearSliderThumb(60, 114, rect, 0.5, 0, 1)).toBe(false);
    expect(isTouchNearSliderThumb(280, 114, rect, 0.5, 0, 1)).toBe(false);
    expect(isTouchNearSliderThumb(170, 155, rect, 0.5, 0, 1)).toBe(false);

    // Vertical scroll & curved one-handed thumb scroll lock to 'scroll'
    expect(resolveTouchSliderIntent(0, 12)).toBe('scroll');
    expect(resolveTouchSliderIntent(11, 25)).toBe('scroll');
    // Small finger wobble stays undecided (no accidental trigger)
    expect(resolveTouchSliderIntent(8, 2)).toBe('undecided');
    // Deliberate horizontal drag locks to 'drag'
    expect(resolveTouchSliderIntent(16, 3)).toBe('drag');
    expect(resolveTouchSliderIntent(-20, 5)).toBe('drag');

    // Relative slider drag quantizes cleanly without jump or floating-point noise
    const next = computeRelativeSliderValue(1.6, 50, 300, 0.1, 6.0, 0.01, 0.82);
    expect(next).toBeGreaterThan(1.6);
    expect(next).toBeLessThan(3.0);
    expect(computeRelativeSliderValue(1.6, -5000, 300, 0.1, 6.0, 0.01)).toBe(0.1);
    expect(computeRelativeSliderValue(1.6, 5000, 300, 0.1, 6.0, 0.01)).toBe(6.0);
  });
});
