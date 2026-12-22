/*
 * WebGL2 GLSL ES 3.0 Shaders for negadoctor-web
 * Exact port of darktable negadoctor.cl with sRGB<->Linear EOTF/OETF,
 * mobile GPU NaN guards, non-standard backlight compensations, and viewfinder overlays.
 * Licensed under GNU GPL-3.0-or-later.
 */

export const FULLSCREEN_VERT = `#version 300 es
precision highp float;

uniform int u_flipY;
out vec2 v_uv;

void main() {
  // Fullscreen triangle covering clip space [-1, 1] without VBO
  vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  vec2 uv = 0.5 * (pos + 1.0);
  // HTML video/canvas row 0 is at top (v=0). Screen y=+1 is top; FBO y=-1 is row 0.
  v_uv = vec2(uv.x, (u_flipY == 1) ? uv.y : (1.0 - uv.y));
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

export const NEGADOCTOR_FRAG = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_tex;
uniform sampler2D u_flatField;

uniform int u_inputIsLinear;
uniform int u_useFlatField;
uniform int u_mirror;
uniform int u_rotation; // 0, 1 (90cw), 2 (180), 3 (270cw)
uniform vec4 u_cropRect; // x, y, w, h in transformed UV space
uniform vec2 u_texelSize;

uniform int u_bypass;
uniform float u_flare;
uniform int u_antiMoire;

// Committed negadoctor parameters (matches negadoctor.cl)
uniform vec3 u_Dmin;
uniform vec3 u_wbHigh;
uniform vec3 u_offset;
uniform float u_exposure;
uniform float u_black;
uniform float u_gamma;
uniform float u_softClip;
uniform float u_softClipComp;

// Viewfinder-only overlays (always 0 during capture/export)
uniform int u_showZebra;
uniform int u_showPeaking;
uniform float u_time;

const float THRESHOLD = 2.3283064365386963e-10; // -32 EV
const float INV_LN10 = 0.4342944819032518;
const float LN10 = 2.302585092994046;

vec3 srgbToLinear(vec3 c) {
  vec3 x = clamp(c, 0.0, 1.0);
  vec3 low = x / 12.92;
  vec3 high = pow((x + 0.055) / 1.055, vec3(2.4));
  return mix(high, low, step(x, vec3(0.04045)));
}

vec3 linearToSrgb(vec3 c) {
  vec3 x = clamp(c, 0.0, 1.0);
  vec3 low = x * 12.92;
  vec3 high = 1.055 * pow(x, vec3(1.0 / 2.4)) - 0.055;
  return mix(high, low, step(x, vec3(0.0031308)));
}

vec3 rgbToYCoCg(vec3 c) {
  float co = c.r - c.b;
  float t = c.b + 0.5 * co;
  float cg = c.g - t;
  float y = t + 0.5 * cg;
  return vec3(y, co, cg);
}

vec3 yCoCgToRgb(vec3 ycc) {
  float t = ycc.x - 0.5 * ycc.z;
  float g = ycc.z + t;
  float b = t - 0.5 * ycc.y;
  float r = b + ycc.y;
  return vec3(r, g, b);
}

vec2 transformToRawUv(vec2 uv) {
  // Apply crop window in display/transformed coordinates
  vec2 p = u_cropRect.xy + uv * u_cropRect.zw;
  // Horizontal mirror in display coordinates
  if (u_mirror == 1) {
    p.x = 1.0 - p.x;
  }
  // Inverse clockwise rotation to map display UV -> raw sensor UV
  if (u_rotation == 1) {
    return vec2(p.y, 1.0 - p.x);
  } else if (u_rotation == 2) {
    return vec2(1.0 - p.x, 1.0 - p.y);
  } else if (u_rotation == 3) {
    return vec2(1.0 - p.y, p.x);
  }
  return p;
}

vec3 sampleLinear(vec2 rawUv) {
  vec3 c = texture(u_tex, rawUv).rgb;
  return (u_inputIsLinear == 1) ? max(c, vec3(0.0)) : srgbToLinear(c);
}

vec3 negadoctorCore(vec3 lin) {
  // Convert transmission to density using Dmin as a fulcrum
  vec3 density = -log(u_Dmin / max(lin, vec3(THRESHOLD))) * INV_LN10;

  // Correct density in log space
  vec3 corrected = u_wbHigh * density + u_offset;

  // Print density on paper: ((1 - 10^corrected + black) * exposure)^gamma rewritten for FMA
  vec3 tenToX = exp(clamp(corrected * LN10, -40.0, 20.0));
  vec3 printLinear = -(u_exposure * tenToX + u_black);
  vec3 printGamma = pow(max(printLinear, vec3(0.0)), vec3(u_gamma));

  // Compress highlights with NaN-safe branchless soft-clip (Adreno/Mali safe)
  float comp = max(u_softClipComp, 1e-5);
  vec3 excess = max(printGamma - u_softClip, vec3(0.0));
  vec3 clipped = u_softClip + (1.0 - exp(-excess / comp)) * comp;
  return mix(printGamma, clipped, step(vec3(u_softClip), printGamma));
}

void main() {
  vec2 rawUv = transformToRawUv(v_uv);
  vec3 rawSample = texture(u_tex, rawUv).rgb;
  vec3 rawSrgb = (u_inputIsLinear == 1) ? linearToSrgb(rawSample) : rawSample;

  // Step 1: Linearize input
  vec3 lin = (u_inputIsLinear == 1) ? max(rawSample, vec3(0.0)) : srgbToLinear(rawSample);

  // Step 2: Optional chroma-only anti-moiré (preserves film grain sharpness)
  if (u_antiMoire == 1 && u_bypass == 0) {
    vec2 d = u_texelSize * 1.75;
    vec3 c0 = rgbToYCoCg(lin);
    vec3 c1 = rgbToYCoCg(sampleLinear(rawUv + vec2( d.x,  d.y)));
    vec3 c2 = rgbToYCoCg(sampleLinear(rawUv + vec2(-d.x,  d.y)));
    vec3 c3 = rgbToYCoCg(sampleLinear(rawUv + vec2( d.x, -d.y)));
    vec3 c4 = rgbToYCoCg(sampleLinear(rawUv + vec2(-d.x, -d.y)));
    vec3 c5 = rgbToYCoCg(sampleLinear(rawUv + vec2( d.x * 1.4, 0.0)));
    vec3 c6 = rgbToYCoCg(sampleLinear(rawUv + vec2(-d.x * 1.4, 0.0)));
    vec3 c7 = rgbToYCoCg(sampleLinear(rawUv + vec2(0.0,  d.y * 1.4)));
    vec3 c8 = rgbToYCoCg(sampleLinear(rawUv + vec2(0.0, -d.y * 1.4)));
    vec2 avgChroma = (c0.yz * 2.0 + c1.yz + c2.yz + c3.yz + c4.yz + c5.yz + c6.yz + c7.yz + c8.yz) / 10.0;
    lin = max(yCoCgToRgb(vec3(c0.x, avgChroma)), vec3(THRESHOLD));
  }

  // Step 3: Optional ambient surface glare / flare subtraction
  if (u_flare > 0.0001 && u_bypass == 0) {
    lin = max(lin - vec3(u_flare), vec3(THRESHOLD));
  }

  // Step 4: Optional Flat-Field uneven backlight division (aligned in raw sensor UV)
  if (u_useFlatField == 1 && u_bypass == 0) {
    vec3 ff = max(texture(u_flatField, rawUv).rgb, vec3(0.05));
    lin = lin / ff;
  }

  // Step 5: Core negadoctor density inversion & virtual paper print
  vec3 outSrgb = (u_bypass == 1) ? rawSrgb : linearToSrgb(negadoctorCore(lin));

  // Step 6: Optional Focus Peaking overlay (Sobel gradient on input luma)
  if (u_showPeaking == 1) {
    vec3 lumW = vec3(0.2126, 0.7152, 0.0722);
    vec2 t = u_texelSize;
    float tl = dot(texture(u_tex, rawUv + vec2(-t.x, -t.y)).rgb, lumW);
    float tc = dot(texture(u_tex, rawUv + vec2( 0.0, -t.y)).rgb, lumW);
    float tr = dot(texture(u_tex, rawUv + vec2( t.x, -t.y)).rgb, lumW);
    float ml = dot(texture(u_tex, rawUv + vec2(-t.x,  0.0)).rgb, lumW);
    float mr = dot(texture(u_tex, rawUv + vec2( t.x,  0.0)).rgb, lumW);
    float bl = dot(texture(u_tex, rawUv + vec2(-t.x,  t.y)).rgb, lumW);
    float bc = dot(texture(u_tex, rawUv + vec2( 0.0,  t.y)).rgb, lumW);
    float br = dot(texture(u_tex, rawUv + vec2( t.x,  t.y)).rgb, lumW);
    float gx = -tl - 2.0 * ml - bl + tr + 2.0 * mr + br;
    float gy = -tl - 2.0 * tc - tr + bl + 2.0 * bc + br;
    float edge = sqrt(gx * gx + gy * gy);
    float peak = smoothstep(0.18, 0.42, edge);
    outSrgb = mix(outSrgb, vec3(0.08, 0.96, 0.72), peak * 0.85);
  }

  // Step 7: Optional Raw Overexposure Zebra (monitors pre-inversion clipping)
  if (u_showZebra == 1) {
    float maxCh = max(rawSrgb.r, max(rawSrgb.g, rawSrgb.b));
    if (maxCh >= 0.982) {
      float stripe = step(0.5, fract((gl_FragCoord.x + gl_FragCoord.y) / 14.0 + u_time * 0.9));
      vec3 zebraCol = mix(vec3(0.95, 0.12, 0.35), vec3(1.0, 0.92, 0.15), stripe);
      outSrgb = mix(outSrgb, zebraCol, 0.82);
    }
  }

  fragColor = vec4(clamp(outSrgb, 0.0, 1.0), 1.0);
}
`;

/**
 * Multi-frame linear temporal accumulation shader (ping-pong FBO).
 * Works cleanly on both RGBA16F (EXT_color_buffer_float) and RGBA8 fallback
 * without requiring EXT_float_blend.
 */
export const ACCUM_FRAG = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_prev;
uniform sampler2D u_curr;
uniform float u_alpha; // 1.0 / (frameIndex + 1)

vec3 srgbToLinear(vec3 c) {
  vec3 x = clamp(c, 0.0, 1.0);
  vec3 low = x / 12.92;
  vec3 high = pow((x + 0.055) / 1.055, vec3(2.4));
  return mix(high, low, step(x, vec3(0.04045)));
}

void main() {
  vec3 currLin = srgbToLinear(texture(u_curr, v_uv).rgb);
  if (u_alpha >= 0.999) {
    fragColor = vec4(currLin, 1.0);
  } else {
    vec3 prevLin = texture(u_prev, v_uv).rgb;
    fragColor = vec4(mix(prevLin, currLin, u_alpha), 1.0);
  }
}
`;
