/*
 * Procedural physically-modeled synthetic film negative generator
 * Enables zero-camera testing of color/B&W inversion, film rebate sampling,
 * uneven backlight Flat-Field correction, and ambient glare subtraction.
 * Licensed under GNU GPL-3.0-or-later.
 */

import { linearToSrgb, srgbToLinear, type FilmStock, type Vec3 } from './negadoctor';

export interface SyntheticOptions {
  stock: FilmStock;
  /** Simulates non-standard casual conditions: warm 2900K lamp + uneven lighting + room glare */
  degradedEnv: boolean;
  width?: number;
  height?: number;
}

const COLOR_PATCHES_SRGB: Vec3[] = [
  [0.45, 0.32, 0.26], // dark skin
  [0.76, 0.58, 0.51], // light skin
  [0.36, 0.48, 0.62], // blue sky
  [0.34, 0.42, 0.26], // foliage
  [0.52, 0.5, 0.69],  // blue flower
  [0.4, 0.74, 0.67],  // bluish green
  [0.84, 0.49, 0.17], // orange
  [0.29, 0.36, 0.65], // purplish blue
  [0.76, 0.33, 0.38], // moderate red
  [0.37, 0.23, 0.42], // purple
  [0.62, 0.74, 0.25], // yellow green
  [0.88, 0.64, 0.18], // orange yellow
];

/**
 * Generates an sRGB canvas simulating a scanned/photographed 35mm film negative strip
 * with unexposed film rebate, sprocket holes, and physically encoded Cineon dye density.
 */
export function generateSyntheticNegativeCanvas(options: SyntheticOptions): HTMLCanvasElement {
  const w = options.width ?? 960;
  const h = options.height ?? 640;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // 1. First render the ground-truth positive scene onto an offscreen canvas
  const posCanvas = document.createElement('canvas');
  posCanvas.width = w;
  posCanvas.height = h;
  const pctx = posCanvas.getContext('2d')!;

  // Frame bounds inside 35mm strip (leave top/bottom rebate with sprocket holes)
  const marginY = Math.round(h * 0.13);
  const marginX = Math.round(w * 0.06);
  const frameW = w - marginX * 2;
  const frameH = h - marginY * 2;

  // Fill entire background with pure black (represents unexposed film base outside frame)
  pctx.fillStyle = '#000000';
  pctx.fillRect(0, 0, w, h);

  // Clip to active 3:2 image frame
  pctx.save();
  pctx.beginPath();
  pctx.rect(marginX, marginY, frameW, frameH);
  pctx.clip();

  // Sky gradient (blue zenith -> warm golden horizon)
  const skyGrad = pctx.createLinearGradient(0, marginY, 0, marginY + frameH * 0.6);
  skyGrad.addColorStop(0.0, '#1f5ea8');
  skyGrad.addColorStop(0.55, '#68a7d8');
  skyGrad.addColorStop(0.85, '#f2c98a');
  skyGrad.addColorStop(1.0, '#f59c6b');
  pctx.fillStyle = skyGrad;
  pctx.fillRect(marginX, marginY, frameW, frameH * 0.62);

  // Bright sun disc (tests highlight roll-off / soft_clip)
  const sunX = marginX + frameW * 0.72;
  const sunY = marginY + frameH * 0.34;
  const sunGrad = pctx.createRadialGradient(sunX, sunY, frameW * 0.01, sunX, sunY, frameW * 0.16);
  sunGrad.addColorStop(0.0, '#ffffff');
  sunGrad.addColorStop(0.25, '#fff4cc');
  sunGrad.addColorStop(0.6, 'rgba(255, 200, 120, 0.35)');
  sunGrad.addColorStop(1.0, 'rgba(255, 180, 100, 0)');
  pctx.fillStyle = sunGrad;
  pctx.fillRect(marginX, marginY, frameW, frameH * 0.65);

  // Distant mountain ridge
  pctx.fillStyle = '#384b68';
  pctx.beginPath();
  pctx.moveTo(marginX, marginY + frameH * 0.6);
  pctx.lineTo(marginX + frameW * 0.22, marginY + frameH * 0.37);
  pctx.lineTo(marginX + frameW * 0.45, marginY + frameH * 0.52);
  pctx.lineTo(marginX + frameW * 0.65, marginY + frameH * 0.41);
  pctx.lineTo(marginX + frameW, marginY + frameH * 0.56);
  pctx.lineTo(marginX + frameW, marginY + frameH);
  pctx.lineTo(marginX, marginY + frameH);
  pctx.closePath();
  pctx.fill();

  // Foreground rolling hills (rich greens & shadows)
  const hillGrad = pctx.createLinearGradient(0, marginY + frameH * 0.52, 0, marginY + frameH);
  hillGrad.addColorStop(0.0, '#3e6e3c');
  hillGrad.addColorStop(0.5, '#254a29');
  hillGrad.addColorStop(1.0, '#101d13');
  pctx.fillStyle = hillGrad;
  pctx.beginPath();
  pctx.moveTo(marginX, marginY + frameH * 0.62);
  pctx.quadraticCurveTo(
    marginX + frameW * 0.32,
    marginY + frameH * 0.48,
    marginX + frameW * 0.62,
    marginY + frameH * 0.64
  );
  pctx.quadraticCurveTo(
    marginX + frameW * 0.85,
    marginY + frameH * 0.72,
    marginX + frameW,
    marginY + frameH * 0.58
  );
  pctx.lineTo(marginX + frameW, marginY + frameH);
  pctx.lineTo(marginX, marginY + frameH);
  pctx.closePath();
  pctx.fill();

  // Warm cabin / architectural detail with crisp text (tests mirror flip & focus peaking)
  const boxX = marginX + frameW * 0.08;
  const boxY = marginY + frameH * 0.55;
  const boxW = frameW * 0.22;
  const boxH = frameH * 0.2;
  pctx.fillStyle = '#c84b31';
  pctx.fillRect(boxX, boxY, boxW, boxH);
  pctx.fillStyle = '#f2e8cf';
  pctx.fillRect(boxX + boxW * 0.14, boxY + boxH * 0.25, boxW * 0.28, boxH * 0.35);
  pctx.fillStyle = '#1f2421';
  pctx.fillRect(boxX + boxW * 0.58, boxY + boxH * 0.3, boxW * 0.24, boxH * 0.7);
  pctx.fillStyle = '#ffffff';
  pctx.font = `bold ${Math.round(frameH * 0.055)}px sans-serif`;
  pctx.fillText('FILM 35', boxX + 10, boxY - 10);

  // Miniature ColorChecker + 8-step Grayscale wedge at bottom right (for color fidelity & WB verification)
  const cardW = frameW * 0.48;
  const cardH = frameH * 0.25;
  const cardX = marginX + frameW - cardW - frameW * 0.04;
  const cardY = marginY + frameH - cardH - frameH * 0.05;
  pctx.fillStyle = '#141416';
  pctx.fillRect(cardX - 6, cardY - 6, cardW + 12, cardH + 12);

  const cols = 6;
  const cellW = cardW / cols;
  const cellH = cardH / 3;
  for (let i = 0; i < COLOR_PATCHES_SRGB.length; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const [r, g, b] = COLOR_PATCHES_SRGB[i];
    pctx.fillStyle = `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
    pctx.fillRect(cardX + col * cellW + 2, cardY + row * cellH + 2, cellW - 4, cellH - 4);
  }

  // Bottom row: 6 neutral gray steps from white to deep shadow
  for (let i = 0; i < cols; i++) {
    const t = 1.0 - i / (cols - 1);
    const v = Math.round((0.06 + t * 0.88) * 255);
    pctx.fillStyle = `rgb(${v},${v},${v})`;
    pctx.fillRect(cardX + i * cellW + 2, cardY + 2 * cellH + 2, cellW - 4, cellH - 4);
  }
  pctx.restore();

  // 2. Encode positive linear image into physical film negative transmission
  const posData = pctx.getImageData(0, 0, w, h);
  const outData = ctx.createImageData(w, h);
  const src = posData.data;
  const dst = outData.data;

  // Authentic film base transmittance (linear RGB)
  const dminBase: Vec3 = options.stock === 'color' ? [0.88, 0.39, 0.21] : [0.86, 0.86, 0.86];
  const dmaxFilm = options.stock === 'color' ? 1.55 : 2.1;
  const paperGamma = options.stock === 'color' ? 4.0 : 5.0;

  // Sprocket geometry
  const sprocketCount = 8;
  const spSpacing = w / sprocketCount;
  const spW = spSpacing * 0.42;
  const spH = marginY * 0.48;
  const spTopY = marginY * 0.26;
  const spBotY = h - marginY + marginY * 0.26;

  // Deterministic tiny grain PRNG
  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296 - 0.5;
  };

  for (let y = 0; y < h; y++) {
    const yn = y / h;
    for (let x = 0; x < w; x++) {
      const xn = x / w;
      const idx = (y * w + x) * 4;

      // Check if inside a sprocket hole (bare backlight!)
      const localX = x % spSpacing;
      const inSpX = localX > (spSpacing - spW) * 0.5 && localX < (spSpacing + spW) * 0.5;
      const inSpY =
        (y >= spTopY && y <= spTopY + spH) || (y >= spBotY && y <= spBotY + spH);
      const isSprocket = inSpX && inSpY;

      // Uneven backlight & warm tint if degradedEnv is enabled
      let lightR = 1.0;
      let lightG = 1.0;
      let lightB = 1.0;
      let flare = 0.0;
      if (options.degradedEnv) {
        // Diagonal desk lamp gradient + vignetting
        const grad = 1.15 - 0.52 * xn - 0.28 * yn;
        const dx = xn - 0.42;
        const dy = yn - 0.45;
        const vig = Math.max(0.45, 1.0 - 0.55 * (dx * dx + dy * dy));
        const uneven = grad * vig;
        // 2900K warm desk lamp spectrum
        lightR = uneven * 1.05;
        lightG = uneven * 0.78;
        lightB = uneven * 0.54;
        flare = 0.032; // Ambient room light reflection on film surface
      }

      if (isSprocket) {
        // Pure unobstructed backlight
        dst[idx] = Math.round(linearToSrgb(Math.min(lightR * 1.1, 1.0)) * 255);
        dst[idx + 1] = Math.round(linearToSrgb(Math.min(lightG * 1.1, 1.0)) * 255);
        dst[idx + 2] = Math.round(linearToSrgb(Math.min(lightB * 1.1, 1.0)) * 255);
        dst[idx + 3] = 255;
        continue;
      }

      const inFrame = x >= marginX && x < w - marginX && y >= marginY && y < h - marginY;
      const grain = rand() * 0.012;

      let linPosR = 0;
      let linPosG = 0;
      let linPosB = 0;
      if (inFrame) {
        linPosR = srgbToLinear(src[idx] / 255);
        linPosG = srgbToLinear(src[idx + 1] / 255);
        linPosB = srgbToLinear(src[idx + 2] / 255);
        if (options.stock === 'bw') {
          const l = 0.2126 * linPosR + 0.7152 * linPosG + 0.0722 * linPosB;
          linPosR = l;
          linPosG = l;
          linPosB = l;
        }
      }

      // Inverse of negadoctor print model:
      // printGamma = (exposure * (1 - 10^(-D / Dmax) + black))^gamma
      // => 10^(-D / Dmax) ≈ clamp(1 - printGamma^(1/gamma) * 0.92, 0.08, 1.0)
      const encodeChannel = (posLin: number, dminC: number, lightC: number) => {
        const printLin = Math.pow(Math.max(posLin, 0), 1.0 / paperGamma);
        const tenToNegNormD = Math.max(0.06, Math.min(1.0, 1.0 - printLin * 0.9));
        const density = -Math.log10(tenToNegNormD) * dmaxFilm;
        const transmitted = dminC * Math.pow(10, -density) * lightC + flare + grain;
        return Math.round(linearToSrgb(Math.max(0, Math.min(1, transmitted))) * 255);
      };

      dst[idx] = encodeChannel(linPosR, dminBase[0], lightR);
      dst[idx + 1] = encodeChannel(linPosG, dminBase[1], lightG);
      dst[idx + 2] = encodeChannel(linPosB, dminBase[2], lightB);
      dst[idx + 3] = 255;
    }
  }

  ctx.putImageData(outData, 0, 0);
  return canvas;
}
