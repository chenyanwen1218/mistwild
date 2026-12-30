import * as THREE from 'three';
import { AtmosphereState, GameSettings, QualityPreset, Vec3 } from '../types/game';

const MAX_FIRES = 8;

export type ColorGradePresetId = 0 | 1 | 2 | 3;

const FS_QUAD_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// Half-res depth reconstruction + contact SSAO with edge-aware normal estimation
const SSAO_FRAG = /* glsl */ `
precision highp float;

varying vec2 vUv;
uniform sampler2D tDepth;
uniform mat4 uProjInv;
uniform vec2 uFullTexelSize;
uniform vec2 uNearFar;
uniform float uRadius;
uniform float uIntensity;
uniform float uTime;

vec3 reconstructViewPos(vec2 uv, float depth) {
  vec4 clip = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 view = uProjInv * clip;
  return view.xyz / max(abs(view.w), 1e-6) * sign(view.w);
}

// Interleaved gradient noise for clean rotation without tiled banding
float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

void main() {
  float depth = texture2D(tDepth, vUv).r;
  if (depth >= 0.99998) {
    gl_FragColor = vec4(1.0, 1.0, 1.0, 1.0);
    return;
  }

  vec3 viewPos = reconstructViewPos(vUv, depth);
  float viewDist = -viewPos.z;

  // Keep first-person close-up hands/tools completely artifact-free
  float nearFade = smoothstep(max(0.65, uNearFar.x + 0.45), max(1.05, uNearFar.x + 0.85), viewDist);
  float farFade = 1.0 - smoothstep(50.0, 125.0, viewDist);
  if (nearFade <= 0.001 || farFade <= 0.001) {
    gl_FragColor = vec4(1.0, 1.0, 1.0, 1.0);
    return;
  }

  // Best-of-4 view-space normal reconstruction using full-res depth texels to prevent halos
  vec2 dTex = uFullTexelSize;
  vec3 posR = reconstructViewPos(vUv + vec2(dTex.x, 0.0), texture2D(tDepth, vUv + vec2(dTex.x, 0.0)).r);
  vec3 posL = reconstructViewPos(vUv - vec2(dTex.x, 0.0), texture2D(tDepth, vUv - vec2(dTex.x, 0.0)).r);
  vec3 posU = reconstructViewPos(vUv + vec2(0.0, dTex.y), texture2D(tDepth, vUv + vec2(0.0, dTex.y)).r);
  vec3 posD = reconstructViewPos(vUv - vec2(0.0, dTex.y), texture2D(tDepth, vUv - vec2(0.0, dTex.y)).r);

  vec3 dx = abs(posR.z - viewPos.z) < abs(posL.z - viewPos.z) ? (posR - viewPos) : (viewPos - posL);
  vec3 dy = abs(posU.z - viewPos.z) < abs(posD.z - viewPos.z) ? (posU - viewPos) : (viewPos - posD);
  vec3 N = normalize(cross(dx, dy));
  if (dot(N, -viewPos) < 0.0) N = -N;

  // Distance-adaptive world sampling radius (meters), calibrated for 0.5x half-res execution
  float sampleRadius = clamp(uRadius * (0.9 + viewDist * 0.032), 0.48, 2.45);
  float projScale = 0.5 / max(dTex.y, 1e-4);
  vec2 screenRadius = vec2(sampleRadius * projScale * 0.22 / max(viewDist, 0.4));
  screenRadius = clamp(screenRadius, vec2(2.5) * dTex, vec2(48.0) * dTex);

  float rotAngle = ign(gl_FragCoord.xy) * 6.2831853;
  float occlusion = 0.0;

  // 12 spiral samples at 0.5x res = 4x cheaper than 16x full-res with smoother bilateral output
  const int SAMPLES = 12;
  for (int i = 0; i < SAMPLES; i++) {
    float fi = float(i);
    float r = sqrt((fi + 0.5) / float(SAMPLES));
    float theta = fi * 2.39996323 + rotAngle;
    vec2 dir = vec2(cos(theta), sin(theta));
    float scaleMix = mix(0.22, 1.0, r * r);
    vec2 sampleUV = clamp(vUv + dir * screenRadius * scaleMix, vec2(0.001), vec2(0.999));

    float sDepth = texture2D(tDepth, sampleUV).r;
    if (sDepth >= 0.9999) continue;

    vec3 sPos = reconstructViewPos(sampleUV, sDepth);
    vec3 diff = sPos - viewPos;
    float dist = length(diff);

    float cosAngle = dot(N, diff) / max(dist, 1e-4);
    float rangeCheck = 1.0 - smoothstep(sampleRadius * 0.25, sampleRadius * 1.45, dist);
    float weight = smoothstep(0.06, 0.85, cosAngle);
    occlusion += weight * rangeCheck;
  }

  float ao = clamp(1.0 - (occlusion / float(SAMPLES)) * uIntensity * 1.7, 0.0, 1.0);
  ao = mix(1.0, ao, nearFade * farFade);
  ao = mix(0.38, 1.0, ao);
  gl_FragColor = vec4(ao, ao, ao, 1.0);
}
`;

// Half-res depth-aware separable bilateral blur for SSAO
const BILATERAL_BLUR_FRAG = /* glsl */ `
precision highp float;

varying vec2 vUv;
uniform sampler2D tAO;
uniform sampler2D tDepth;
uniform vec2 uDirection;
uniform vec2 uNearFar;

float linearizeDepth(float d) {
  float z = d * 2.0 - 1.0;
  float n = uNearFar.x;
  float f = uNearFar.y;
  return (2.0 * n * f) / max((f + n - z * (f - n)), 1e-5);
}

void main() {
  float centerDepth = linearizeDepth(texture2D(tDepth, vUv).r);
  float centerAO = texture2D(tAO, vUv).r;

  float sum = centerAO * 0.30;
  float wSum = 0.30;
  float tol = 0.09 + centerDepth * 0.048;

  vec2 off1 = uDirection * 1.3846;
  float w1 = 0.24;
  vec2 uv1A = clamp(vUv + off1, vec2(0.001), vec2(0.999));
  vec2 uv1B = clamp(vUv - off1, vec2(0.001), vec2(0.999));
  float w1A = w1 * exp(-abs(linearizeDepth(texture2D(tDepth, uv1A).r) - centerDepth) / tol);
  float w1B = w1 * exp(-abs(linearizeDepth(texture2D(tDepth, uv1B).r) - centerDepth) / tol);
  sum += texture2D(tAO, uv1A).r * w1A + texture2D(tAO, uv1B).r * w1B;
  wSum += w1A + w1B;

  vec2 off2 = uDirection * 3.2307;
  float w2 = 0.11;
  vec2 uv2A = clamp(vUv + off2, vec2(0.001), vec2(0.999));
  vec2 uv2B = clamp(vUv - off2, vec2(0.001), vec2(0.999));
  float w2A = w2 * exp(-abs(linearizeDepth(texture2D(tDepth, uv2A).r) - centerDepth) / tol);
  float w2B = w2 * exp(-abs(linearizeDepth(texture2D(tDepth, uv2B).r) - centerDepth) / tol);
  sum += texture2D(tAO, uv2A).r * w2A + texture2D(tAO, uv2B).r * w2B;
  wSum += w2A + w2B;

  float blurred = sum / max(wSum, 1e-4);
  gl_FragColor = vec4(blurred, blurred, blurred, 1.0);
}
`;

// Half-res Volumetric Crepuscular God Rays pass (radial occlusion raymarch from projected sun/moon)
const GOD_RAYS_FRAG = /* glsl */ `
precision highp float;

varying vec2 vUv;
uniform sampler2D tScene;
uniform sampler2D tDepth;
uniform vec2 uSunScreenPos;
uniform float uStrength;
uniform float uAspect;
uniform float uTime;

float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

void main() {
  if (uStrength <= 0.001) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  vec2 deltaTex = (vUv - uSunScreenPos);
  deltaTex.x *= uAspect;
  float distToSun = length(deltaTex);
  deltaTex.x /= uAspect;

  const int STEPS = 14;
  vec2 stepVec = deltaTex * (1.0 / float(STEPS)) * 0.72;
  vec2 sampleUV = vUv - stepVec * ign(gl_FragCoord.xy);

  float illumination = 0.0;
  float decay = 1.0;

  for (int i = 0; i < STEPS; i++) {
    sampleUV = clamp(sampleUV - stepVec, vec2(0.001), vec2(0.999));
    float d = texture2D(tDepth, sampleUV).r;
    vec3 col = texture2D(tScene, sampleUV).rgb;
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));

    float isSky = smoothstep(0.9988, 0.99995, d);
    float brightSky = smoothstep(0.75, 2.9, luma) * isSky;
    float nearSunMask = exp(-distToSun * 1.25);
    float source = (brightSky * 1.28 + isSky * 0.14) * (0.4 + 0.6 * nearSunMask);

    illumination += source * decay;
    decay *= 0.935;
  }

  illumination /= float(STEPS);
  float sunFade = 1.0 - smoothstep(0.12, 1.45, distToSun);
  float rayVal = illumination * uStrength * sunFade;
  gl_FragColor = vec4(vec3(rayVal), 1.0);
}
`;

// Depth-aware Low-Lying Valley & Mirrorwater Tarn Mist Raymarch (0.5x half-res, 8 steps)
const VALLEY_MIST_FRAG = /* glsl */ `
precision highp float;

varying vec2 vUv;
uniform sampler2D tDepth;
uniform mat4 uProjInv;
uniform mat4 uCamWorld;
uniform vec3 uCamPos;
uniform vec2 uNearFar;
uniform float uTime;
uniform vec2 uWindDir;
uniform vec3 uLakeCenter;
uniform float uLakeLevel;
uniform float uMistStrength;
uniform float uMistFalloff;
uniform vec3 uMistColor;
uniform vec3 uSunDir;
uniform vec3 uSunScatterColor;
uniform float uNightFactor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

void main() {
  if (uMistStrength <= 0.002) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 0.0);
    return;
  }

  float depth = texture2D(tDepth, vUv).r;
  vec4 clip = vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 view4 = uProjInv * clip;
  vec3 viewPos = view4.xyz / max(abs(view4.w), 1e-6) * sign(view4.w);

  vec3 rayDir = normalize((uCamWorld * vec4(normalize(viewPos), 0.0)).xyz);
  float sceneDist = (depth >= 0.9999) ? 135.0 : min(length(viewPos), 135.0);

  // Altitude slab intersection for low-lying valley mist clinging around Mirrorwater Tarn (y in [-1.2, 9.5])
  float yMin = uLakeLevel - 1.2;
  float yMax = uLakeLevel + 9.5;
  float camY = uCamPos.y;
  float tStart = 0.25;
  float tEnd = sceneDist;

  if (abs(rayDir.y) < 1e-4) {
    if (camY < yMin || camY > yMax) {
      gl_FragColor = vec4(0.0, 0.0, 0.0, 0.0);
      return;
    }
  } else {
    float t0 = (yMin - camY) / rayDir.y;
    float t1 = (yMax - camY) / rayDir.y;
    float tNear = min(t0, t1);
    float tFar = max(t0, t1);
    tStart = max(tStart, tNear);
    tEnd = min(tEnd, tFar);
  }

  if (tEnd <= tStart + 0.1) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 0.0);
    return;
  }
  tEnd = min(tEnd, 135.0);

  const int STEPS = 8;
  float stepLen = (tEnd - tStart) / float(STEPS);
  float jitter = ign(gl_FragCoord.xy);
  vec2 windOffset = uWindDir * (uTime * 0.55);

  // Forward scattering phase toward sun for luminous dawn valley mist
  float sunDot = max(0.0, dot(rayDir, uSunDir));
  float forwardScatter = pow(sunDot, 4.0) * (1.0 - uNightFactor * 0.65);

  float accumDensity = 0.0;
  vec3 accumLight = vec3(0.0);

  for (int i = 0; i < STEPS; i++) {
    float t = tStart + (float(i) + jitter) * stepLen;
    vec3 p = uCamPos + rayDir * t;

    float h = max(0.0, p.y - uLakeLevel);
    float heightProfile = exp(-h * uMistFalloff);
    if (heightProfile < 0.015) continue;

    // Gentle basin pooling around Mirrorwater Tarn & valley floor
    vec2 lakeDelta = (p.xz - uLakeCenter.xz) / vec2(58.0, 46.0);
    float lakeBasin = exp(-dot(lakeDelta, lakeDelta) * 0.95);
    float basinBoost = 0.58 + 0.72 * lakeBasin;

    // Drifting wispy stratified alpine valley mist ribbons
    vec2 uvA = p.xz * 0.048 + windOffset * 0.14 + vec2(p.y * 0.09, -p.y * 0.06);
    float nA = vnoise(uvA);
    float nB = vnoise(uvA * 2.15 - windOffset * 0.09);
    float wisp = smoothstep(0.24, 0.82, nA * 0.68 + nB * 0.32);

    // Fade smoothly right next to camera lens so mist never fogs player's own hands
    float nearFade = smoothstep(1.6, 7.5, t);
    float distFade = 1.0 - smoothstep(95.0, 135.0, t);

    float localDensity = heightProfile * basinBoost * (0.38 + 0.72 * wisp) * nearFade * distFade * uMistStrength;
    float stepAlpha = 1.0 - exp(-localDensity * stepLen * 0.038);
    float weight = (1.0 - accumDensity) * stepAlpha;
    accumDensity += weight;

    vec3 sampleCol = mix(uMistColor, uSunScatterColor, clamp(forwardScatter * 0.72 + 0.12 * wisp, 0.0, 1.0));
    accumLight += sampleCol * weight;

    if (accumDensity > 0.88) break;
  }

  float alpha = clamp(accumDensity, 0.0, 0.82);
  gl_FragColor = vec4(accumLight, alpha);
}
`;

// Separable Gaussian blur for god rays & tight optical HDR micro-glow
const SEPARABLE_BLUR_FRAG = /* glsl */ `
precision highp float;

varying vec2 vUv;
uniform sampler2D tInput;
uniform vec2 uDirection;

void main() {
  vec3 sum = texture2D(tInput, vUv).rgb * 0.227027;
  sum += texture2D(tInput, clamp(vUv + uDirection * 1.384615, vec2(0.001), vec2(0.999))).rgb * 0.316216;
  sum += texture2D(tInput, clamp(vUv - uDirection * 1.384615, vec2(0.001), vec2(0.999))).rgb * 0.316216;
  sum += texture2D(tInput, clamp(vUv + uDirection * 3.230769, vec2(0.001), vec2(0.999))).rgb * 0.070270;
  sum += texture2D(tInput, clamp(vUv - uDirection * 3.230769, vec2(0.001), vec2(0.999))).rgb * 0.070270;
  gl_FragColor = vec4(sum, 1.0);
}
`;

// Selective high-threshold optical extract strictly for HDR emitters (sun disc, moon shimmer, campfire flame)
const BLOOM_EXTRACT_FRAG = /* glsl */ `
precision highp float;

varying vec2 vUv;
uniform sampler2D tScene;
uniform vec2 uTexelSize;
uniform float uThreshold;

void main() {
  vec3 c = 0.25 * (
    texture2D(tScene, clamp(vUv + uTexelSize * vec2(-1.0, -1.0), vec2(0.001), vec2(0.999))).rgb +
    texture2D(tScene, clamp(vUv + uTexelSize * vec2( 1.0, -1.0), vec2(0.001), vec2(0.999))).rgb +
    texture2D(tScene, clamp(vUv + uTexelSize * vec2(-1.0,  1.0), vec2(0.001), vec2(0.999))).rgb +
    texture2D(tScene, clamp(vUv + uTexelSize * vec2( 1.0,  1.0), vec2(0.001), vec2(0.999))).rgb
  );
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  // Soft-knee HDR threshold: rejects normal sky/terrain completely (ZERO washed-out screen!)
  float soft = smoothstep(uThreshold, uThreshold + 1.85, luma);
  // Also preserve saturated warm campfire flame cores cleanly
  float maxComp = max(c.r, max(c.g, c.b));
  float flameBoost = smoothstep(uThreshold * 0.9, uThreshold + 1.4, maxComp) * step(c.b * 1.35, c.r);
  float weight = max(soft, flameBoost * 0.72);
  vec3 bright = c * (luma / (luma + 0.9)) * weight;
  gl_FragColor = vec4(bright, 1.0);
}
`;

// Final AAA HDR Filmic Composite Pass:
// - Crisp fast single-pass FXAA + luminance-adaptive sharpen (replaces 4x HalfFloat MSAA)
// - Edge-aware bilateral upsample for 0.5x SSAO, 0.5x God Rays & 0.5x Valley Mist
// - Optimized 3D-depth-accurate localized campfire heat shimmer
// - Underwater aqueous absorption, Snell's window & caustics
// - AgX / ACES Filmic Hybrid tone mapping + authentic split-toning + micro-contrast
// - Photo Mode color filter presets (uColorGrade: 0 Natural Alpine, 1 Misty Slate, 2 Golden Amber, 3 Silver Night)
const COMPOSITE_FRAG = /* glsl */ `
precision highp float;

varying vec2 vUv;

uniform sampler2D tScene;
uniform sampler2D tDepth;
uniform sampler2D tAO;
uniform sampler2D tGodRays;
uniform sampler2D tBloom;
uniform sampler2D tValleyMist;

uniform vec2 uResolution;
uniform vec2 uTexelSize;
uniform vec2 uHalfTexelSize;
uniform mat4 uProjInv;
uniform mat4 uCamWorld;
uniform vec3 uCamPos;
uniform float uNearFarX;
uniform float uNearFarY;

uniform float uAoEnabled;
uniform float uAoStrength;
uniform float uGodRaysEnabled;
uniform vec3 uGodRaysColor;
uniform float uBloomStrength;
uniform float uValleyMistEnabled;
uniform float uFxaaStrength;

uniform float uTime;
uniform float uExposure;
uniform float uWarmth;
uniform float uUnderwater;
uniform float uNightFactor;
uniform float uGoldenFactor;
uniform float uFreezeFactor;
uniform float uFireWarmthRim;
uniform float uColorGrade;

uniform int uFireCount;
uniform vec3 uFirePos[8];
uniform float uFireIntensity[8];

float luma709(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float linearizeDepth(float d) {
  float z = d * 2.0 - 1.0;
  return (2.0 * uNearFarX * uNearFarY) / max((uNearFarY + uNearFarX - z * (uNearFarY - uNearFarX)), 1e-5);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

vec3 reconstructViewPos(vec2 uv, float depth) {
  vec4 clip = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 view = uProjInv * clip;
  return view.xyz / max(abs(view.w), 1e-6) * sign(view.w);
}

// Fast, crisp single-pass FXAA (replaces 4x MSAA at fraction of bandwidth)
vec3 sampleSceneAA(vec2 uv) {
  vec3 rgbM = texture2D(tScene, uv).rgb;
  if (uFxaaStrength <= 0.001) return rgbM;

  vec2 px = uTexelSize;
  vec3 rgbNW = texture2D(tScene, uv + vec2(-px.x, -px.y)).rgb;
  vec3 rgbNE = texture2D(tScene, uv + vec2( px.x, -px.y)).rgb;
  vec3 rgbSW = texture2D(tScene, uv + vec2(-px.x,  px.y)).rgb;
  vec3 rgbSE = texture2D(tScene, uv + vec2( px.x,  px.y)).rgb;

  float lM = luma709(rgbM);
  float lNW = luma709(rgbNW);
  float lNE = luma709(rgbNE);
  float lSW = luma709(rgbSW);
  float lSE = luma709(rgbSE);

  float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
  float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
  float lRange = lMax - lMin;

  float threshold = max(0.06 * lMax, 0.048);
  if (lRange < threshold) return rgbM;

  vec2 dir;
  dir.x = -((lNW + lNE) - (lSW + lSE));
  dir.y =  ((lNW + lSW) - (lNE + lSE));
  float dirReduce = max((lNW + lNE + lSW + lSE) * 0.03125, 0.0078125);
  float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
  dir = clamp(dir * rcpDirMin, vec2(-4.0), vec2(4.0)) * px;

  vec3 rgbA = 0.5 * (
    texture2D(tScene, uv + dir * (1.0 / 3.0 - 0.5)).rgb +
    texture2D(tScene, uv + dir * (2.0 / 3.0 - 0.5)).rgb
  );
  vec3 rgbB = rgbA * 0.5 + 0.25 * (
    texture2D(tScene, uv + dir * -0.5).rgb +
    texture2D(tScene, uv + dir *  0.5).rgb
  );

  float lB = luma709(rgbB);
  vec3 aaCol = (lB < lMin || lB > lMax) ? rgbA : rgbB;
  return mix(rgbM, aaCol, uFxaaStrength);
}

// Edge-aware bilateral upsample for 0.5x scalar buffers (SSAO, God Rays)
float upsampleHalfScalar(sampler2D tex, vec2 uv, float centerLinDepth) {
  vec2 gridPos = uv / uHalfTexelSize - 0.5;
  vec2 f = fract(gridPos);
  vec2 base = (floor(gridPos) + 0.5) * uHalfTexelSize;

  vec2 uv00 = clamp(base, vec2(0.001), vec2(0.999));
  vec2 uv10 = clamp(base + vec2(uHalfTexelSize.x, 0.0), vec2(0.001), vec2(0.999));
  vec2 uv01 = clamp(base + vec2(0.0, uHalfTexelSize.y), vec2(0.001), vec2(0.999));
  vec2 uv11 = clamp(base + uHalfTexelSize, vec2(0.001), vec2(0.999));

  float tol = 0.12 + centerLinDepth * 0.06;
  float d00 = abs(linearizeDepth(texture2D(tDepth, uv00).r) - centerLinDepth);
  float d10 = abs(linearizeDepth(texture2D(tDepth, uv10).r) - centerLinDepth);
  float d01 = abs(linearizeDepth(texture2D(tDepth, uv01).r) - centerLinDepth);
  float d11 = abs(linearizeDepth(texture2D(tDepth, uv11).r) - centerLinDepth);

  float w00 = (1.0 - f.x) * (1.0 - f.y) * exp(-d00 / tol);
  float w10 = f.x * (1.0 - f.y) * exp(-d10 / tol);
  float w01 = (1.0 - f.x) * f.y * exp(-d01 / tol);
  float w11 = f.x * f.y * exp(-d11 / tol);

  float wSum = w00 + w10 + w01 + w11;
  if (wSum < 1e-4) return texture2D(tex, uv).r;

  return (
    texture2D(tex, uv00).r * w00 +
    texture2D(tex, uv10).r * w10 +
    texture2D(tex, uv01).r * w01 +
    texture2D(tex, uv11).r * w11
  ) / wSum;
}

// Edge-aware bilateral upsample for 0.5x RGBA premultiplied buffers (Valley Mist)
vec4 upsampleHalfRGBA(sampler2D tex, vec2 uv, float centerLinDepth) {
  vec2 gridPos = uv / uHalfTexelSize - 0.5;
  vec2 f = fract(gridPos);
  vec2 base = (floor(gridPos) + 0.5) * uHalfTexelSize;

  vec2 uv00 = clamp(base, vec2(0.001), vec2(0.999));
  vec2 uv10 = clamp(base + vec2(uHalfTexelSize.x, 0.0), vec2(0.001), vec2(0.999));
  vec2 uv01 = clamp(base + vec2(0.0, uHalfTexelSize.y), vec2(0.001), vec2(0.999));
  vec2 uv11 = clamp(base + uHalfTexelSize, vec2(0.001), vec2(0.999));

  float tol = 0.18 + centerLinDepth * 0.08;
  float w00 = (1.0 - f.x) * (1.0 - f.y) * exp(-abs(linearizeDepth(texture2D(tDepth, uv00).r) - centerLinDepth) / tol);
  float w10 = f.x * (1.0 - f.y) * exp(-abs(linearizeDepth(texture2D(tDepth, uv10).r) - centerLinDepth) / tol);
  float w01 = (1.0 - f.x) * f.y * exp(-abs(linearizeDepth(texture2D(tDepth, uv01).r) - centerLinDepth) / tol);
  float w11 = f.x * f.y * exp(-abs(linearizeDepth(texture2D(tDepth, uv11).r) - centerLinDepth) / tol);

  float wSum = w00 + w10 + w01 + w11;
  if (wSum < 1e-4) return texture2D(tex, uv);

  return (
    texture2D(tex, uv00) * w00 +
    texture2D(tex, uv10) * w10 +
    texture2D(tex, uv01) * w01 +
    texture2D(tex, uv11) * w11
  ) / wSum;
}

// Troy Sobotka / Filament Rec.2020 AgX Filmic Tone Mapping (Linear sRGB -> Linear sRGB)
vec3 agxDefaultContrastApprox(vec3 x) {
  vec3 x2 = x * x;
  vec3 x4 = x2 * x2;
  return + 15.5  * x4 * x2
         - 40.14 * x4 * x
         + 31.96 * x4
         - 6.868 * x2 * x
         + 0.4298 * x2
         + 0.1191 * x
         - 0.00232;
}

vec3 agxFilmic(vec3 color) {
  const mat3 LINEAR_SRGB_TO_LINEAR_REC2020 = mat3(
    vec3(0.6274, 0.0691, 0.0164),
    vec3(0.3293, 0.9195, 0.0880),
    vec3(0.0433, 0.0113, 0.8956)
  );
  const mat3 LINEAR_REC2020_TO_LINEAR_SRGB = mat3(
    vec3( 1.6605, -0.1246, -0.0182),
    vec3(-0.5876,  1.1329, -0.1006),
    vec3(-0.0728, -0.0083,  1.1187)
  );
  const mat3 AgXInsetMatrix = mat3(
    vec3(0.856627153315983, 0.137318972929847, 0.11189821299995),
    vec3(0.0951212405381588, 0.761241990602591, 0.0767994186031903),
    vec3(0.0482516061458583, 0.101439036467562, 0.811302368396859)
  );
  const mat3 AgXOutsetMatrix = mat3(
    vec3( 1.1271005818144368, -0.1413297634984383, -0.14132976349843826),
    vec3(-0.11060664309660323, 1.157823702216272,  -0.11060664309660294),
    vec3(-0.016493938717834573,-0.016493938717834257,1.2519364065950405)
  );
  const float AgxMinEv = -12.47393;
  const float AgxMaxEv = 4.026069;

  vec3 val = LINEAR_SRGB_TO_LINEAR_REC2020 * max(color, vec3(1e-7));
  val = AgXInsetMatrix * val;
  val = log2(max(val, 1e-10));
  val = clamp((val - AgxMinEv) / (AgxMaxEv - AgxMinEv), 0.0, 1.0);
  val = agxDefaultContrastApprox(val);

  // Subtle AgX Alpine Punchy Look (in AgX log display space) for crisp natural contrast
  float lumaAgx = dot(val, vec3(0.2126, 0.7152, 0.0722));
  val = pow(max(val, vec3(0.0)), vec3(1.08));
  val = lumaAgx + 1.14 * (val - lumaAgx);
  val = clamp(val, 0.0, 1.0);

  val = AgXOutsetMatrix * val;
  val = pow(max(vec3(0.0), val), vec3(2.2));
  val = LINEAR_REC2020_TO_LINEAR_SRGB * val;
  return clamp(val, 0.0, 1.0);
}

// Stephen Hill fitted ACES RRT+ODT calibrated to middle grey (0.18 -> ~0.50 sRGB)
vec3 acesFilmic(vec3 x) {
  const mat3 ACESInputMat = mat3(
    0.59719, 0.07600, 0.02840,
    0.35458, 0.90834, 0.13383,
    0.04823, 0.01566, 0.83777
  );
  const mat3 ACESOutputMat = mat3(
     1.60475, -0.10208, -0.00327,
    -0.53108,  1.10813, -0.07276,
    -0.07367, -0.00605,  1.07602
  );
  vec3 v = ACESInputMat * (x / 0.6);
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return clamp(ACESOutputMat * (a / b), 0.0, 1.0);
}

// Refined AgX / ACES Filmic Hybrid (luminous highlights, velvety deep indigo shadows, natural color)
vec3 toneMapAgxAces(vec3 exposed) {
  vec3 cAgx = agxFilmic(exposed);
  vec3 cAces = acesFilmic(exposed);
  vec3 col = mix(cAces, cAgx, 0.58);
  // Subtle filmic micro-contrast S-curve
  col = clamp(col + (col - col * col) * (col - 0.18) * 0.34, 0.0, 1.0);
  return col;
}

// Exact IEC 61966-2-1 linear -> sRGB transfer
vec3 linearToSRGB(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

void main() {
  vec2 uv = vUv;
  float depth = texture2D(tDepth, uv).r;
  float linDepth = linearizeDepth(depth);
  vec3 viewPos = reconstructViewPos(uv, depth);

  // Subtle underwater aqueous wave refraction when submerged
  if (uUnderwater > 0.5) {
    float waveX = sin(uv.y * 24.0 + uTime * 2.4) * cos(uv.x * 14.0 - uTime * 1.6);
    float waveY = cos(uv.x * 22.0 - uTime * 2.1) * sin(uv.y * 16.0 + uTime * 1.9);
    uv = clamp(uv + vec2(waveX, waveY) * 0.0045, vec2(0.002), vec2(0.998));
  }

  // Optimized localized 3D campfire heat-shimmer UV refraction (early distance-out + fast 2-octave wave)
  if (uFireCount > 0 && uUnderwater < 0.5 && depth < 0.9999 && linDepth < 44.0) {
    vec4 worldPos4 = uCamWorld * vec4(viewPos, 1.0);
    vec3 worldPos = worldPos4.xyz / max(abs(worldPos4.w), 1e-5);

    for (int i = 0; i < 8; i++) {
      if (i >= uFireCount) break;
      float fi = uFireIntensity[i];
      if (fi <= 0.01) continue;
      vec3 fp = uFirePos[i];
      float dy = worldPos.y - (fp.y - 0.15);
      if (dy < -0.25 || dy > 3.0) continue;
      float dx = worldPos.x - fp.x;
      float dz = worldPos.z - fp.z;
      float dxzSq = dx * dx + dz * dz;
      float rise = clamp(dy / 2.5, 0.0, 1.0);
      float radius = 0.62 + rise * 0.92;
      if (dxzSq > radius * radius) continue;

      float radialMask = 1.0 - smoothstep(radius * 0.12, radius, sqrt(dxzSq));
      float verticalMask = smoothstep(-0.15, 0.3, dy) * (1.0 - smoothstep(0.85, 3.0, dy));
      float distFade = 1.0 - smoothstep(14.0, 42.0, linDepth);
      float strength = radialMask * verticalMask * distFade * min(fi, 1.3);

      if (strength > 0.002) {
        vec2 hp = vec2(worldPos.x * 2.8 + worldPos.z * 2.1, worldPos.y * 3.6 - uTime * 3.2);
        float n1 = valueNoise(hp) * 0.65 + valueNoise(hp * 2.15 + vec2(4.1, -2.3)) * 0.35;
        float n2 = valueNoise(hp.yx * 1.15 + vec2(-3.2, 5.4)) * 0.65 + valueNoise(hp.yx * 2.3) * 0.35;
        vec2 shimmer = vec2(n1 - 0.5, (n2 - 0.5) * 0.85) * 0.0082 * strength;
        uv = clamp(uv + shimmer, vec2(0.002), vec2(0.998));
        break; // Single dominant nearby fire shimmer keeps ALU ultra-low
      }
    }
  }

  // Sample HDR scene with crisp single-pass FXAA
  vec3 hdrColor = sampleSceneAA(uv);

  // Subtle luminance-adaptive sharpen (compensates for 0x MSAA without shimmering sky/flames)
  vec3 n1 = texture2D(tScene, clamp(uv + vec2(0.0,  uTexelSize.y), vec2(0.001), vec2(0.999))).rgb;
  vec3 n2 = texture2D(tScene, clamp(uv + vec2(0.0, -uTexelSize.y), vec2(0.001), vec2(0.999))).rgb;
  vec3 n3 = texture2D(tScene, clamp(uv + vec2( uTexelSize.x, 0.0), vec2(0.001), vec2(0.999))).rgb;
  vec3 n4 = texture2D(tScene, clamp(uv + vec2(-uTexelSize.x, 0.0), vec2(0.001), vec2(0.999))).rgb;
  vec3 avgN = 0.25 * (n1 + n2 + n3 + n4);
  vec3 detail = hdrColor - avgN;
  float lumaHdr = luma709(hdrColor);
  float clarityMask = smoothstep(0.015, 0.14, lumaHdr) * (1.0 - smoothstep(2.2, 4.8, lumaHdr));
  hdrColor = max(vec3(0.0), hdrColor + detail * 0.22 * clarityMask);

  // Half-res SSAO with edge-aware bilateral upsample (skip sky & close first-person hands)
  if (uAoEnabled > 0.5 && depth < 0.99998 && linDepth > 0.55) {
    float ao = upsampleHalfScalar(tAO, uv, linDepth);
    float emissiveProtect = 1.0 - smoothstep(1.1, 2.6, lumaHdr);
    float nearProtect = smoothstep(0.55, 0.95, linDepth);
    float aoFactor = mix(1.0, ao, uAoStrength * emissiveProtect * nearProtect);
    hdrColor *= aoFactor;
  }

  // Depth-aware low-lying valley mist (clinging to Mirrorwater Tarn & alpine valley hollows)
  if (uValleyMistEnabled > 0.5 && uUnderwater < 0.5) {
    vec4 mistSample = upsampleHalfRGBA(tValleyMist, uv, linDepth);
    hdrColor = hdrColor * (1.0 - mistSample.a) + mistSample.rgb;
  }

  // Half-res Volumetric Crepuscular Sun / Moon Shafts with edge-aware upsample
  if (uGodRaysEnabled > 0.5) {
    float shaft = upsampleHalfScalar(tGodRays, uv, linDepth);
    hdrColor += uGodRaysColor * shaft;
  }

  // Restrained selective optical HDR bloom (sun disc, moon shimmer, roaring campfire embers)
  if (uBloomStrength > 0.001) {
    vec3 glow = texture2D(tBloom, uv).rgb;
    hdrColor += glow * uBloomStrength;
  }

  // Underwater Beer-Lambert aqueous absorption, Snell's window & caustics
  if (uUnderwater > 0.5) {
    float viewDist = (depth < 0.9999) ? length(viewPos) : 28.0;
    vec3 viewDir = normalize(viewPos);

    vec3 transmittance = exp(-vec3(0.34, 0.13, 0.09) * min(viewDist, 34.0));
    vec3 deepWaterTint = vec3(0.016, 0.088, 0.115) * (0.45 + 0.85 * (1.0 - uNightFactor * 0.78));
    hdrColor = hdrColor * transmittance + deepWaterTint * (1.0 - transmittance);

    float snell = smoothstep(0.46, 0.84, viewDir.y);
    vec3 snellLight = mix(vec3(0.04, 0.22, 0.28), vec3(0.24, 0.62, 0.72), 1.0 - uNightFactor * 0.7);
    hdrColor += snellLight * snell * 0.34 * (1.0 - smoothstep(0.95, 0.999, depth));

    if (depth < 0.9995) {
      vec2 cUv = uv * uResolution / 18.0;
      float c1 = sin(cUv.x + sin(cUv.y * 1.3 + uTime * 1.8)) * cos(cUv.y - sin(cUv.x * 1.1 - uTime * 1.4));
      float c2 = sin((cUv.x - cUv.y) * 1.4 - uTime * 1.3) * cos((cUv.x + cUv.y) * 1.2 + uTime * 1.6);
      float caustic = pow(clamp(0.5 + 0.25 * (c1 + c2), 0.0, 1.0), 3.2);
      float surfFade = exp(-viewDist * 0.12);
      hdrColor += vec3(0.14, 0.28, 0.26) * caustic * surfFade * (1.0 - uNightFactor * 0.8);
    }
  }

  // Apply physically calibrated Day / Dawn / Storm / Night eye-adaptation exposure
  vec3 exposed = max(vec3(0.0), hdrColor * uExposure);

  // AgX / ACES Filmic Hybrid tone mapping
  vec3 mapped = toneMapAgxAces(exposed);

  // Authentic cinematic split-toning:
  // - Day: crisp cool blue-indigo shadows + warm luminous golden sunlit highlights
  // - Night: rich deep sapphire-indigo shadows + glowing warm amber campfire highlights
  float mappedLuma = luma709(mapped);
  float highlightMask = smoothstep(0.14, 0.78, mappedLuma);
  vec3 shadowTintDay = vec3(0.90, 0.975, 1.075);
  vec3 highlightTintDay = vec3(1.045, 1.008, 0.948);
  vec3 shadowTintGolden = vec3(0.93, 0.92, 1.08);
  vec3 highlightTintGolden = vec3(1.095, 0.995, 0.855);
  vec3 shadowTintNight = vec3(0.76, 0.90, 1.16);

  vec3 shadowTint = mix(shadowTintDay, shadowTintGolden, uGoldenFactor * 0.85);
  shadowTint = mix(shadowTint, shadowTintNight, uNightFactor);

  vec3 highlightTint = mix(highlightTintDay, highlightTintGolden, uGoldenFactor);
  // At night, preserve warm amber firelight contrast vs cool silver-blue moonlight!
  float warmFirePixel = uNightFactor * smoothstep(0.06, 0.35, mapped.r - mapped.b * 0.85);
  vec3 highlightTintNight = mix(vec3(0.95, 1.00, 1.08), vec3(1.16, 1.00, 0.80), clamp(warmFirePixel + uFireWarmthRim * 0.45, 0.0, 1.0));
  highlightTint = mix(highlightTint, highlightTintNight, uNightFactor);

  mapped *= mix(shadowTint, highlightTint, highlightMask);

  // Photo Mode Color Filter Presets (uColorGrade: 0 Natural Alpine, 1 Misty Slate, 2 Golden Amber, 3 Silver Night)
  if (uColorGrade > 0.5) {
    float grade1 = clamp(1.0 - abs(uColorGrade - 1.0), 0.0, 1.0); // Misty Slate
    float grade2 = clamp(1.0 - abs(uColorGrade - 2.0), 0.0, 1.0); // Golden Amber
    float grade3 = clamp(1.0 - abs(uColorGrade - 3.0), 0.0, 1.0); // Silver Night
    float gluma = luma709(mapped);

    // 1: Misty Slate — cool editorial highland teal-slate, silky gentle shoulder
    if (grade1 > 0.001) {
      vec3 slateCol = mix(vec3(gluma), mapped, 0.72);
      slateCol = mix(vec3(0.86, 0.96, 1.06), vec3(1.01, 1.03, 1.04), smoothstep(0.08, 0.82, gluma)) * slateCol;
      slateCol = slateCol * 0.94 + vec3(0.018, 0.024, 0.030);
      mapped = mix(mapped, clamp(slateCol, 0.0, 1.0), grade1);
    }
    // 2: Golden Amber — rich Kodachrome alpine sunset warmth with deep cool shadow anchor
    if (grade2 > 0.001) {
      vec3 amberCol = pow(max(mapped, vec3(0.0)), vec3(0.94, 0.98, 1.07));
      vec3 amberTint = mix(vec3(0.94, 0.91, 1.04), vec3(1.13, 0.99, 0.79), smoothstep(0.10, 0.76, gluma));
      amberCol *= amberTint;
      float aLuma = luma709(amberCol);
      amberCol = mix(vec3(aLuma), amberCol, 1.16);
      mapped = mix(mapped, clamp(amberCol, 0.0, 1.0), grade2);
    }
    // 3: Silver Night — iconic silver-halide moonlit nocturne with luminous silver shimmer
    if (grade3 > 0.001) {
      float lum = pow(max(gluma, 0.0), 0.92);
      vec3 silverCol = mix(vec3(0.055, 0.085, 0.14), vec3(0.88, 0.94, 1.02), smoothstep(0.02, 0.88, lum));
      // Keep subtle warm firelight sparks alive against the silver nocturne
      float warmSpark = smoothstep(0.10, 0.40, mapped.r - mapped.b * 0.9);
      silverCol = mix(silverCol, mapped * vec3(1.08, 0.96, 0.84), warmSpark * 0.55);
      mapped = mix(mapped, clamp(silverCol, 0.0, 1.0), grade3);
    }
  }

  mapped = clamp(mapped, 0.0, 1.0);
  vec3 srgb = linearToSRGB(mapped);

  // Gentle optical lens vignette
  vec2 centered = vUv * 2.0 - 1.0;
  float aspect = uResolution.x / max(uResolution.y, 1.0);
  float vigDist = length(vec2(centered.x * mix(0.85, 1.12, clamp(aspect - 1.0, 0.0, 1.0)), centered.y));
  float vignette = 1.0 - smoothstep(0.58, 1.55, vigDist) * 0.22;
  srgb *= vignette;

  // Subtle cozy golden amber edge comfort when warmed beside a campfire
  if (uFireWarmthRim > 0.001) {
    float rim = smoothstep(0.62, 1.45, vigDist) * uFireWarmthRim;
    srgb += vec3(0.12, 0.058, 0.016) * rim;
  }

  // Subtle freezing frost vignette when warmth < 28
  if (uFreezeFactor > 0.001) {
    float angle = atan(centered.y, centered.x);
    float cornerBias = pow(clamp(vigDist * 0.72, 0.0, 1.0), 1.55);
    float breath = 0.92 + 0.08 * sin(uTime * 2.1);
    float frostNoise = valueNoise(vec2(angle * 3.8 + uTime * 0.04, vigDist * 5.5 - uTime * 0.03));
    float crystal = abs(sin(angle * 18.0 + frostNoise * 5.0) * cos(angle * 11.0 - frostNoise * 4.0));
    float frostEdge = smoothstep(0.32, 0.98, cornerBias * (0.85 + 0.35 * frostNoise)) * uFreezeFactor * breath;
    float iceRim = smoothstep(0.45, 0.92, frostEdge + crystal * 0.28 * uFreezeFactor) * uFreezeFactor;

    float gray = luma709(srgb);
    srgb = mix(srgb, mix(srgb, vec3(gray) * vec3(0.84, 0.94, 1.04), 0.42), frostEdge);
    vec3 frostColor = vec3(0.78, 0.91, 0.99);
    srgb = mix(srgb, frostColor, clamp(iceRim * 0.72, 0.0, 0.78));
  }

  // Ultra-fine cinema film grain (prevents 8-bit banding in deep midnight indigo skies)
  float grain = (hash21(gl_FragCoord.xy + fract(uTime * 17.3) * 100.0) - 0.5);
  float grainAmt = mix(0.009, 0.017, uNightFactor) * (1.0 - 0.5 * smoothstep(0.75, 1.0, mappedLuma));
  srgb = clamp(srgb + grain * grainAmt, 0.0, 1.0);

  gl_FragColor = vec4(srgb, 1.0);
}
`;

interface FirePositionEntry {
  pos: Vec3;
  intensity: number;
}

export class PostProcessPipeline {
  private renderer: THREE.WebGLRenderer;
  private width: number;
  private height: number;
  private pixelRatio: number;
  private quality: QualityPreset = 'high';

  private supportsHalfFloat = true;

  // Render targets (NO 4x MSAA! Half-res 0.5x SSAO / GodRays / ValleyMist)
  private mainRT!: THREE.WebGLRenderTarget;
  private depthTexture!: THREE.DepthTexture;
  private aoRawRT!: THREE.WebGLRenderTarget;
  private aoTempRT!: THREE.WebGLRenderTarget;
  private aoBlurRT!: THREE.WebGLRenderTarget;
  private godRaysRawRT!: THREE.WebGLRenderTarget;
  private godRaysBlurRT!: THREE.WebGLRenderTarget;
  private godRaysFinalRT!: THREE.WebGLRenderTarget;
  private bloomRawRT!: THREE.WebGLRenderTarget;
  private bloomTempRT!: THREE.WebGLRenderTarget;
  private bloomBlurRT!: THREE.WebGLRenderTarget;
  private valleyMistRT!: THREE.WebGLRenderTarget;

  // Fullscreen pass infrastructure
  private fsScene: THREE.Scene;
  private fsCamera: THREE.OrthographicCamera;
  private fsQuad: THREE.Mesh;

  // Pass materials
  private ssaoMat: THREE.ShaderMaterial;
  private bilateralBlurMat: THREE.ShaderMaterial;
  private godRaysMat: THREE.ShaderMaterial;
  private valleyMistMat: THREE.ShaderMaterial;
  private separableBlurMat: THREE.ShaderMaterial;
  private bloomExtractMat: THREE.ShaderMaterial;
  private compositeMat: THREE.ShaderMaterial;

  // Pre-allocated reusable math & fire scratch objects (ZERO per-frame GC pressure)
  private readonly sunWorldPos = new THREE.Vector3();
  private readonly camForward = new THREE.Vector3();
  private readonly sunDirVec = new THREE.Vector3();
  private readonly mistColorTmp = new THREE.Vector3();
  private readonly mistScatterTmp = new THREE.Vector3();
  private readonly firePool: FirePositionEntry[] = [];
  private readonly visibleLayer1Targets: THREE.Object3D[] = [];

  // Dynamic eye-adaptation exposure & grade state
  private currentExposure = 1.08;
  private lastFrameTime = 0;
  private elapsed = 0;
  private colorGrade = 0;
  private smoothedColorGrade = 0;
  private valleyMistOverride: number | null = null;

  // Tracked AO, God Ray & Valley Mist strengths (smoothed smoothly to prevent popping)
  private smoothedAoStrength = 0.62;
  private smoothedGodRayStrength = 0.0;
  private smoothedMistStrength = 0.0;

  constructor(renderer: THREE.WebGLRenderer, width: number, height: number) {
    this.renderer = renderer;
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.pixelRatio = Math.max(0.5, Math.min(renderer.getPixelRatio() || 1, 2.0));

    this.supportsHalfFloat = renderer.extensions.has('EXT_color_buffer_float');

    for (let i = 0; i < MAX_FIRES; i++) {
      this.firePool.push({ pos: { x: 0, y: -999, z: 0 }, intensity: 0 });
    }

    this.fsScene = new THREE.Scene();
    this.fsCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const quadGeo = new THREE.PlaneGeometry(2, 2);
    this.fsQuad = new THREE.Mesh(quadGeo);
    this.fsQuad.frustumCulled = false;
    this.fsScene.add(this.fsQuad);

    this.ssaoMat = this.createShaderMaterial(SSAO_FRAG, {
      tDepth: { value: null },
      uProjInv: { value: new THREE.Matrix4() },
      uFullTexelSize: { value: new THREE.Vector2(1 / this.width, 1 / this.height) },
      uNearFar: { value: new THREE.Vector2(0.1, 900) },
      uRadius: { value: 0.94 },
      uIntensity: { value: 0.88 },
      uTime: { value: 0 },
    });

    this.bilateralBlurMat = this.createShaderMaterial(BILATERAL_BLUR_FRAG, {
      tAO: { value: null },
      tDepth: { value: null },
      uDirection: { value: new THREE.Vector2(1, 0) },
      uNearFar: { value: new THREE.Vector2(0.1, 900) },
    });

    this.godRaysMat = this.createShaderMaterial(GOD_RAYS_FRAG, {
      tScene: { value: null },
      tDepth: { value: null },
      uSunScreenPos: { value: new THREE.Vector2(0.5, 0.5) },
      uStrength: { value: 0.0 },
      uAspect: { value: this.width / Math.max(1, this.height) },
      uTime: { value: 0 },
    });

    this.valleyMistMat = this.createShaderMaterial(VALLEY_MIST_FRAG, {
      tDepth: { value: null },
      uProjInv: { value: new THREE.Matrix4() },
      uCamWorld: { value: new THREE.Matrix4() },
      uCamPos: { value: new THREE.Vector3() },
      uNearFar: { value: new THREE.Vector2(0.1, 900) },
      uTime: { value: 0 },
      uWindDir: { value: new THREE.Vector2(0.82, 0.57) },
      uLakeCenter: { value: new THREE.Vector3(26.0, 0.0, -18.0) },
      uLakeLevel: { value: 0.0 },
      uMistStrength: { value: 0.0 },
      uMistFalloff: { value: 0.44 },
      uMistColor: { value: new THREE.Vector3(0.56, 0.68, 0.78) },
      uSunDir: { value: new THREE.Vector3(0.4, 0.5, -0.6) },
      uSunScatterColor: { value: new THREE.Vector3(1.0, 0.84, 0.66) },
      uNightFactor: { value: 0.0 },
    });

    this.separableBlurMat = this.createShaderMaterial(SEPARABLE_BLUR_FRAG, {
      tInput: { value: null },
      uDirection: { value: new THREE.Vector2(1, 0) },
    });

    this.bloomExtractMat = this.createShaderMaterial(BLOOM_EXTRACT_FRAG, {
      tScene: { value: null },
      uTexelSize: { value: new THREE.Vector2(1 / this.width, 1 / this.height) },
      uThreshold: { value: 2.15 },
    });

    const firePosArray: THREE.Vector3[] = [];
    const fireIntensityArray: number[] = [];
    for (let i = 0; i < MAX_FIRES; i++) {
      firePosArray.push(new THREE.Vector3(0, -999, 0));
      fireIntensityArray.push(0);
    }

    this.compositeMat = this.createShaderMaterial(COMPOSITE_FRAG, {
      tScene: { value: null },
      tDepth: { value: null },
      tAO: { value: null },
      tGodRays: { value: null },
      tBloom: { value: null },
      tValleyMist: { value: null },
      uResolution: { value: new THREE.Vector2(this.width, this.height) },
      uTexelSize: { value: new THREE.Vector2(1 / this.width, 1 / this.height) },
      uHalfTexelSize: { value: new THREE.Vector2(2 / this.width, 2 / this.height) },
      uProjInv: { value: new THREE.Matrix4() },
      uCamWorld: { value: new THREE.Matrix4() },
      uCamPos: { value: new THREE.Vector3() },
      uNearFarX: { value: 0.1 },
      uNearFarY: { value: 900 },
      uAoEnabled: { value: 1.0 },
      uAoStrength: { value: 0.62 },
      uGodRaysEnabled: { value: 0.0 },
      uGodRaysColor: { value: new THREE.Vector3(1.0, 0.85, 0.62) },
      uBloomStrength: { value: 0.11 },
      uValleyMistEnabled: { value: 0.0 },
      uFxaaStrength: { value: 0.72 },
      uTime: { value: 0 },
      uExposure: { value: 1.08 },
      uWarmth: { value: 100.0 },
      uUnderwater: { value: 0.0 },
      uNightFactor: { value: 0.0 },
      uGoldenFactor: { value: 0.0 },
      uFreezeFactor: { value: 0.0 },
      uFireWarmthRim: { value: 0.0 },
      uColorGrade: { value: 0.0 },
      uFireCount: { value: 0 },
      uFirePos: { value: firePosArray },
      uFireIntensity: { value: fireIntensityArray },
    });

    this.allocateRenderTargets();
    this.lastFrameTime = performance.now();
  }

  private createShaderMaterial(fragmentShader: string, uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      vertexShader: FS_QUAD_VERT,
      fragmentShader,
      uniforms,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
  }

  private getHdrType(): THREE.TextureDataType {
    return this.supportsHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;
  }

  /**
   * Disable 4x HalfFloat MSAA on ALL quality presets (was burning ~108 MB/frame bandwidth on Intel Arc).
   * Crisp single-pass FXAA + subtle luminance sharpen handles anti-aliasing cleanly & fast.
   */
  private getDesiredMsaaSamples(): number {
    return 0;
  }

  private disposeRenderTargets(): void {
    this.mainRT?.dispose();
    this.depthTexture?.dispose();
    this.aoRawRT?.dispose();
    this.aoTempRT?.dispose();
    this.aoBlurRT?.dispose();
    this.godRaysRawRT?.dispose();
    this.godRaysBlurRT?.dispose();
    this.godRaysFinalRT?.dispose();
    this.bloomRawRT?.dispose();
    this.bloomTempRT?.dispose();
    this.bloomBlurRT?.dispose();
    this.valleyMistRT?.dispose();
  }

  private allocateRenderTargets(): void {
    this.disposeRenderTargets();

    const rw = Math.max(1, Math.floor(this.width * this.pixelRatio));
    const rh = Math.max(1, Math.floor(this.height * this.pixelRatio));
    const hdrType = this.getHdrType();

    this.depthTexture = new THREE.DepthTexture(rw, rh, THREE.UnsignedIntType);
    this.depthTexture.format = THREE.DepthFormat;
    this.depthTexture.minFilter = THREE.NearestFilter;
    this.depthTexture.magFilter = THREE.NearestFilter;

    this.mainRT = new THREE.WebGLRenderTarget(rw, rh, {
      type: hdrType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture: this.depthTexture,
      samples: this.getDesiredMsaaSamples(),
    });
    this.mainRT.texture.colorSpace = THREE.LinearSRGBColorSpace;

    // Half-resolution (0.5x) SSAO, God Rays & Valley Mist for 2.5x+ faster GPU performance & smoother upsample
    const aoW = Math.max(1, Math.floor(rw * 0.5));
    const aoH = Math.max(1, Math.floor(rh * 0.5));
    const aoOpts: THREE.RenderTargetOptions = {
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    };
    this.aoRawRT = new THREE.WebGLRenderTarget(aoW, aoH, aoOpts);
    this.aoTempRT = new THREE.WebGLRenderTarget(aoW, aoH, aoOpts);
    this.aoBlurRT = new THREE.WebGLRenderTarget(aoW, aoH, aoOpts);

    const grW = Math.max(1, Math.floor(rw * 0.5));
    const grH = Math.max(1, Math.floor(rh * 0.5));
    const grOpts: THREE.RenderTargetOptions = {
      type: hdrType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    };
    this.godRaysRawRT = new THREE.WebGLRenderTarget(grW, grH, grOpts);
    this.godRaysBlurRT = new THREE.WebGLRenderTarget(grW, grH, grOpts);
    this.godRaysFinalRT = new THREE.WebGLRenderTarget(grW, grH, grOpts);

    // Depth-aware low-lying valley mist buffer at 0.5x resolution
    this.valleyMistRT = new THREE.WebGLRenderTarget(grW, grH, {
      type: hdrType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });

    // Quarter-res selective HDR bloom (sun disc, moon shimmer, campfire flame only)
    const blW = Math.max(1, Math.floor(rw * 0.25));
    const blH = Math.max(1, Math.floor(rh * 0.25));
    const blOpts: THREE.RenderTargetOptions = {
      type: hdrType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    };
    this.bloomRawRT = new THREE.WebGLRenderTarget(blW, blH, blOpts);
    this.bloomTempRT = new THREE.WebGLRenderTarget(blW, blH, blOpts);
    this.bloomBlurRT = new THREE.WebGLRenderTarget(blW, blH, blOpts);

    const texelX = 1 / rw;
    const texelY = 1 / rh;
    const halfTexelX = 1 / grW;
    const halfTexelY = 1 / grH;

    this.ssaoMat.uniforms.uFullTexelSize.value.set(texelX, texelY);
    this.bloomExtractMat.uniforms.uTexelSize.value.set(texelX, texelY);
    this.godRaysMat.uniforms.uAspect.value = rw / Math.max(1, rh);
    this.compositeMat.uniforms.uResolution.value.set(rw, rh);
    this.compositeMat.uniforms.uTexelSize.value.set(texelX, texelY);
    this.compositeMat.uniforms.uHalfTexelSize.value.set(halfTexelX, halfTexelY);
    this.compositeMat.uniforms.uFxaaStrength.value = this.quality === 'balanced' ? 0.62 : 0.72;
  }

  /**
   * Photo Mode Color Filter Presets:
   * 0 = Natural Alpine, 1 = Misty Slate, 2 = Golden Amber, 3 = Silver Night
   */
  public setColorGrade(mode: number | string): void {
    if (typeof mode === 'number') {
      this.colorGrade = Math.max(0, Math.min(3, Math.round(mode)));
      return;
    }
    const key = String(mode).toLowerCase().trim();
    if (key === '1' || key === 'misty' || key === 'misty_slate' || key === 'slate') {
      this.colorGrade = 1;
    } else if (key === '2' || key === 'golden' || key === 'golden_amber' || key === 'amber') {
      this.colorGrade = 2;
    } else if (key === '3' || key === 'silver' || key === 'silver_night' || key === 'night') {
      this.colorGrade = 3;
    } else {
      this.colorGrade = 0;
    }
  }

  public getColorGrade(): number {
    return this.colorGrade;
  }

  public setValleyMistOverride(amount: number | null): void {
    this.valleyMistOverride = amount === null ? null : Math.max(0, Math.min(2, amount));
  }

  public setSize(w: number, h: number, pixelRatio: number): void {
    this.width = Math.max(1, Math.floor(w));
    this.height = Math.max(1, Math.floor(h));
    this.pixelRatio = Math.max(0.5, Math.min(pixelRatio || 1, 2.0));
    this.allocateRenderTargets();
  }

  public setQuality(preset: QualityPreset): void {
    if (this.quality === preset) return;
    this.quality = preset;
    this.allocateRenderTargets();
  }

  private renderPass(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null): void {
    this.fsQuad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.fsScene, this.fsCamera);
  }

  /**
   * Detects whether the camera currently has visible Layer 1 (first-person hands/tools)
   * objects attached so we can render them in a dedicated Layer 1 pass with ZERO world light pollution.
   */
  private hasVisibleLayer1(camera: THREE.Camera): boolean {
    this.visibleLayer1Targets.length = 0;
    const children = camera.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.visible && child.layers.isEnabled(1)) {
        this.visibleLayer1Targets.push(child);
      }
    }
    if (this.visibleLayer1Targets.length === 0) return false;
    for (let i = 0; i < this.visibleLayer1Targets.length; i++) {
      const target = this.visibleLayer1Targets[i];
      if (target.name === 'FirstPersonTools' || target.children.length > 0) {
        return true;
      }
    }
    return false;
  }

  render(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    atmo: AtmosphereState,
    settings: GameSettings,
    firePositions: FirePositionEntry[],
    warmth = 100,
    exposureBias = 0,
    colorGrade?: number
  ): void {
    const now = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameTime) / 1000));
    this.lastFrameTime = now;
    this.elapsed += dt;

    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();

    // Sync optional external colorGrade cleanly without GC
    const atmoWithGrade = atmo as AtmosphereState & { colorGrade?: number };
    const targetGrade =
      typeof colorGrade === 'number'
        ? Math.max(0, Math.min(3, Math.round(colorGrade)))
        : typeof atmoWithGrade.colorGrade === 'number'
          ? Math.max(0, Math.min(3, Math.round(atmoWithGrade.colorGrade)))
          : this.colorGrade;
    this.smoothedColorGrade += (targetGrade - this.smoothedColorGrade) * Math.min(1, dt * 8.0);
    if (Math.abs(this.smoothedColorGrade - targetGrade) < 0.002) {
      this.smoothedColorGrade = targetGrade;
    }

    // =========================================================================
    // PASS 1: Main HDR Scene Render (World Layer 0 -> Dedicated FP Layer 1)
    // Rendering World strictly on Layer 0 guarantees Layer 1 first-person lights
    // NEVER pollute world shaders or night exposure!
    // =========================================================================
    const prevAutoClear = this.renderer.autoClear;
    const prevLayerMask = camera.layers.mask;
    const hasLayer1 = this.hasVisibleLayer1(camera);

    this.renderer.autoClear = true;
    this.renderer.setRenderTarget(this.mainRT);
    this.renderer.clear(true, true, false);

    // 1A: 3D World Pass (Layer 0 ONLY — zero first-person light pollution!)
    const prevShadowAutoUpdate = this.renderer.shadowMap.autoUpdate;
    camera.layers.set(0);
    this.renderer.render(scene, camera);

    // 1B: Dedicated First-Person Hands & Tools Pass (Layer 1 ONLY — bespoke key/rim/campfire lighting!)
    if (hasLayer1) {
      const prevBg = scene.background;
      scene.background = null; // CRITICAL: prevent Three.js from clearing Layer 0 world with solid scene.background color!
      this.renderer.shadowMap.autoUpdate = false;
      camera.layers.set(1);
      this.renderer.autoClear = false;
      this.renderer.render(scene, camera);
      this.renderer.shadowMap.autoUpdate = prevShadowAutoUpdate;
      scene.background = prevBg;
    }

    // Restore camera layers cleanly (keeping Layer 1 enabled if FirstPersonTools is attached)
    camera.layers.mask = prevLayerMask;

    // =========================================================================
    // PASS 2: Half-Resolution (0.5x) Contact SSAO + Bilateral Depth-Aware Blur
    // =========================================================================
    const wantsAo = settings.ssaoEnabled && !atmo.isUnderwater;
    const targetAoStrength = wantsAo ? (this.quality === 'ultra' ? 0.70 : 0.62) : 0.0;
    this.smoothedAoStrength += (targetAoStrength - this.smoothedAoStrength) * Math.min(1, dt * 6.0);

    const aoActive = wantsAo || this.smoothedAoStrength > 0.01;
    if (aoActive) {
      const su = this.ssaoMat.uniforms;
      su.tDepth.value = this.depthTexture;
      su.uProjInv.value.copy(camera.projectionMatrixInverse);
      su.uNearFar.value.set(camera.near, camera.far);
      su.uRadius.value = 0.92;
      su.uIntensity.value = 0.88;
      su.uTime.value = this.elapsed;
      this.renderPass(this.ssaoMat, this.aoRawRT);

      const aoW = this.aoRawRT.width;
      const aoH = this.aoRawRT.height;
      const bu = this.bilateralBlurMat.uniforms;
      bu.tDepth.value = this.depthTexture;
      bu.uNearFar.value.set(camera.near, camera.far);
      bu.tAO.value = this.aoRawRT.texture;
      bu.uDirection.value.set(1 / aoW, 0);
      this.renderPass(this.bilateralBlurMat, this.aoTempRT);

      bu.tAO.value = this.aoTempRT.texture;
      bu.uDirection.value.set(0, 1 / aoH);
      this.renderPass(this.bilateralBlurMat, this.aoBlurRT);
    }

    // =========================================================================
    // PASS 3: Half-Resolution (0.5x) Volumetric Crepuscular God Rays
    // =========================================================================
    this.sunDirVec.set(atmo.sunDirection.x, atmo.sunDirection.y, atmo.sunDirection.z).normalize();
    camera.getWorldDirection(this.camForward);
    const sunForwardDot = this.camForward.dot(this.sunDirVec);

    this.sunWorldPos.copy(camera.position).addScaledVector(this.sunDirVec, 420);
    this.sunWorldPos.project(camera);
    const sunU = this.sunWorldPos.x * 0.5 + 0.5;
    const sunV = this.sunWorldPos.y * 0.5 + 0.5;

    const onScreenFadeX = 1.0 - THREE.MathUtils.smoothstep(Math.abs(sunU - 0.5), 0.5, 1.05);
    const onScreenFadeY = 1.0 - THREE.MathUtils.smoothstep(Math.abs(sunV - 0.5), 0.5, 1.05);
    const onScreenFade = onScreenFadeX * onScreenFadeY;

    let targetGodRays = 0.0;
    if (
      settings.godRaysEnabled &&
      !atmo.isUnderwater &&
      sunForwardDot > 0.08 &&
      onScreenFade > 0.005
    ) {
      if (!atmo.isNight && atmo.sunElevation > 0.03) {
        const elevFactor =
          Math.exp(-Math.pow((atmo.sunElevation - 0.28) / 0.42, 2)) * 0.85 +
          (atmo.sunElevation > 0.08 ? 0.35 : 0.0);
        const cloudTransmittance = Math.max(0, 1.0 - atmo.cloudCover * 0.88);
        const mistBoost = 1.0 + Math.min(0.35, (atmo.fogDensity - 0.0035) * 35.0);
        targetGodRays =
          elevFactor *
          cloudTransmittance *
          mistBoost *
          onScreenFade *
          Math.min(1.1, atmo.sunIntensity * 0.38) *
          0.24;
      } else if (atmo.isNight && atmo.sunElevation > 0.05) {
        const cloudTransmittance = Math.max(0, 1.0 - atmo.cloudCover * 0.85);
        targetGodRays = 0.08 * cloudTransmittance * onScreenFade;
      }
    }
    this.smoothedGodRayStrength += (targetGodRays - this.smoothedGodRayStrength) * Math.min(1, dt * 5.0);

    const godRaysActive = this.smoothedGodRayStrength > 0.004;
    if (godRaysActive) {
      const gu = this.godRaysMat.uniforms;
      gu.tScene.value = this.mainRT.texture;
      gu.tDepth.value = this.depthTexture;
      gu.uSunScreenPos.value.set(sunU, sunV);
      gu.uStrength.value = this.smoothedGodRayStrength;
      gu.uTime.value = this.elapsed;
      this.renderPass(this.godRaysMat, this.godRaysRawRT);

      const grW = this.godRaysRawRT.width;
      const grH = this.godRaysRawRT.height;
      this.separableBlurMat.uniforms.tInput.value = this.godRaysRawRT.texture;
      this.separableBlurMat.uniforms.uDirection.value.set(1.4 / grW, 0);
      this.renderPass(this.separableBlurMat, this.godRaysBlurRT);

      this.separableBlurMat.uniforms.tInput.value = this.godRaysBlurRT.texture;
      this.separableBlurMat.uniforms.uDirection.value.set(0, 1.4 / grH);
      this.renderPass(this.separableBlurMat, this.godRaysFinalRT);
    }

    // =========================================================================
    // PASS 4: Selective High-Threshold Optical HDR Bloom (Sun / Moon / Fire)
    // =========================================================================
    const blW = this.bloomRawRT.width;
    const blH = this.bloomRawRT.height;
    this.bloomExtractMat.uniforms.tScene.value = this.mainRT.texture;
    this.bloomExtractMat.uniforms.uThreshold.value = atmo.isNight ? 1.75 : 2.25;
    this.renderPass(this.bloomExtractMat, this.bloomRawRT);

    this.separableBlurMat.uniforms.tInput.value = this.bloomRawRT.texture;
    this.separableBlurMat.uniforms.uDirection.value.set(1.55 / blW, 0);
    this.renderPass(this.separableBlurMat, this.bloomTempRT);

    this.separableBlurMat.uniforms.tInput.value = this.bloomTempRT.texture;
    this.separableBlurMat.uniforms.uDirection.value.set(0, 1.55 / blH);
    this.renderPass(this.separableBlurMat, this.bloomBlurRT);

    // =========================================================================
    // Collect Nearby Active Campfires (Zero GC — reused pool!)
    // =========================================================================
    let nearestFireNorm = 0;
    const camPos = camera.position;
    const firePosUniforms = this.compositeMat.uniforms.uFirePos.value as THREE.Vector3[];
    const fireIntUniforms = this.compositeMat.uniforms.uFireIntensity.value as number[];
    let nearbyFireCount = 0;

    for (let i = 0; i < MAX_FIRES; i++) {
      if (i < firePositions.length) {
        const fp = firePositions[i];
        const dx = fp.pos.x - camPos.x;
        const dy = fp.pos.y - camPos.y;
        const dz = fp.pos.z - camPos.z;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d < 14 && fp.intensity > 0.05) {
          const prox = (1 - d / 14) * Math.min(1, fp.intensity);
          if (prox > nearestFireNorm) nearestFireNorm = prox;
        }
        // Only pack fires within heat-shimmer range (44m) into shader uniforms
        if (d < 44.0 && fp.intensity > 0.01) {
          firePosUniforms[nearbyFireCount].set(fp.pos.x, fp.pos.y, fp.pos.z);
          fireIntUniforms[nearbyFireCount] = Math.max(0, fp.intensity);
          nearbyFireCount++;
        }
      }
    }
    for (let i = nearbyFireCount; i < MAX_FIRES; i++) {
      firePosUniforms[i].set(0, -999, 0);
      fireIntUniforms[i] = 0;
    }

    // =========================================================================
    // Dynamic Eye-Adaptation Exposure Curve (FIX 21:48 white night disaster!)
    // - Bright alpine day: ~1.08 (crisp luminous daylight, rich contrast)
    // - Dawn / Golden Hour: ~1.15 (warm cinematic glow)
    // - Stormy / Rainy dusk: ~1.06 (moody storm clarity)
    // - Starry Night (atmo.isNight): 0.84 - nearestFireNorm * 0.14 (deep midnight indigo!)
    // =========================================================================
    let targetExposure = 1.08;
    if (atmo.isUnderwater) {
      targetExposure = 1.04;
    } else if (atmo.isNight) {
      // True physically calibrated starry night exposure (NEVER 1.52!)
      const nightWeatherAdj =
        atmo.rainIntensity > 0.3 || atmo.weather === 'storm'
          ? -0.04
          : atmo.weather === 'misty'
            ? -0.02
            : 0.0;
      targetExposure = 0.84 + nightWeatherAdj - nearestFireNorm * 0.14;
    } else {
      const hour = atmo.timeOfDay;
      const isDawn = hour >= 5.3 && hour <= 7.9;
      const isGoldenHour = hour >= 16.1 && hour <= 19.5;
      const isStormOrRain = atmo.rainIntensity > 0.22 || atmo.weather === 'storm' || atmo.weather === 'rain';
      const isOvercast = atmo.cloudCover > 0.65 || atmo.weather === 'overcast';

      let dayBase = 1.08;
      if (isDawn || isGoldenHour) {
        const elevGlow = Math.max(0, 1.0 - Math.min(1, Math.abs(atmo.sunElevation - 0.16) / 0.36));
        dayBase = 1.08 + elevGlow * 0.07; // Smoothly hits 1.15 during Dawn & Golden Hour
      }
      if (isStormOrRain) {
        dayBase = THREE.MathUtils.lerp(dayBase, 1.06, THREE.MathUtils.clamp(atmo.rainIntensity * 1.2, 0.45, 1.0));
      } else if (isOvercast) {
        dayBase = THREE.MathUtils.lerp(dayBase, 1.06, THREE.MathUtils.clamp((atmo.cloudCover - 0.6) / 0.35, 0.0, 1.0));
      }

      // Smooth twilight ramp into 0.84 starry night around dusk/dawn boundaries
      const duskRamp =
        hour >= 18.8
          ? THREE.MathUtils.clamp((hour - 18.8) / 0.9, 0, 1)
          : hour <= 5.6
            ? THREE.MathUtils.clamp((5.6 - hour) / 0.8, 0, 1)
            : 0;
      const dayFireComp = nearestFireNorm * 0.10;
      targetExposure = THREE.MathUtils.lerp(dayBase - dayFireComp, 0.84 - nearestFireNorm * 0.14, duskRamp * 0.82);
    }

    // Photographic EV bias control (Photo Mode exposureBias in EV stops, -1..+1)
    targetExposure = THREE.MathUtils.clamp(targetExposure * Math.pow(1.28, exposureBias), 0.54, 1.72);

    const adaptRate = targetExposure < this.currentExposure ? 2.6 : 1.4;
    this.currentExposure += (targetExposure - this.currentExposure) * Math.min(1, dt * adaptRate);

    // =========================================================================
    // Depth-Aware Low-Lying Valley Mist Calibration (Mirrorwater Tarn & Valley)
    // =========================================================================
    const hour = atmo.timeOfDay;
    const isDawnWindow = !atmo.isNight && hour >= 5.2 && hour <= 8.4;
    const isGoldenWindow = !atmo.isNight && ((hour >= 5.5 && hour <= 7.9) || (hour >= 16.1 && hour <= 19.4));
    const goldenFactor = isGoldenWindow
      ? Math.max(0, 1.0 - Math.min(1, Math.abs(atmo.sunElevation - 0.16) / 0.36))
      : 0.0;
    const nightFactor = atmo.isNight ? 1.0 : Math.max(0, 1.0 - Math.max(0, atmo.sunElevation) / 0.18);

    let targetMistStrength = 0.0;
    let mistFalloff = 0.46;
    if (!atmo.isUnderwater) {
      if (this.valleyMistOverride !== null) {
        targetMistStrength = this.valleyMistOverride;
      } else {
        if (atmo.weather === 'misty') {
          targetMistStrength = atmo.isNight ? 0.85 : 1.18;
          mistFalloff = 0.34;
        } else if (atmo.weather === 'rain') {
          targetMistStrength = atmo.isNight ? 0.78 : 1.05;
          mistFalloff = 0.38;
        } else if (atmo.weather === 'storm') {
          targetMistStrength = atmo.isNight ? 0.85 : 1.12;
          mistFalloff = 0.36;
        } else if (atmo.weather === 'overcast') {
          targetMistStrength = atmo.isNight ? 0.45 : 0.62;
          mistFalloff = 0.44;
        } else if (isDawnWindow) {
          // Luminous iconic alpine dawn mist clinging to Mirrorwater Tarn!
          const dawnBell = Math.sin(THREE.MathUtils.clamp((hour - 5.2) / 3.2, 0, 1) * Math.PI);
          targetMistStrength = 0.95 * (0.45 + 0.55 * dawnBell);
          mistFalloff = 0.40;
        } else if (atmo.isNight) {
          // Whisper-thin nocturnal silver-blue lake vapor skimming Mirrorwater Tarn
          targetMistStrength = 0.36;
          mistFalloff = 0.54;
        } else if (isGoldenWindow) {
          targetMistStrength = 0.44;
          mistFalloff = 0.48;
        } else {
          // Crisp alpine midday: ultra-delicate low water shimmer right on the tarn (near-zero cost)
          targetMistStrength = 0.08;
          mistFalloff = 0.68;
        }
      }
    }
    this.smoothedMistStrength += (targetMistStrength - this.smoothedMistStrength) * Math.min(1, dt * 2.5);

    const valleyMistActive = !atmo.isUnderwater && this.smoothedMistStrength > 0.03;
    if (valleyMistActive) {
      const mu = this.valleyMistMat.uniforms;
      mu.tDepth.value = this.depthTexture;
      mu.uProjInv.value.copy(camera.projectionMatrixInverse);
      mu.uCamWorld.value.copy(camera.matrixWorld);
      mu.uCamPos.value.copy(camera.position);
      mu.uNearFar.value.set(camera.near, camera.far);
      mu.uTime.value = this.elapsed;
      mu.uWindDir.value.set(atmo.windDirX * (0.6 + atmo.windSpeed), atmo.windDirZ * (0.6 + atmo.windSpeed));
      mu.uMistStrength.value = this.smoothedMistStrength;
      mu.uMistFalloff.value = mistFalloff;
      mu.uSunDir.value.copy(this.sunDirVec);
      mu.uNightFactor.value = nightFactor;

      if (atmo.isNight) {
        // Deep sapphire-indigo nocturnal mist with delicate silver moon rim
        this.mistColorTmp.set(0.045, 0.075, 0.135);
        this.mistScatterTmp.set(0.12, 0.17, 0.26);
      } else if (isDawnWindow) {
        // Luminous pearlescent rose-gold & ice-blue alpine dawn mist!
        this.mistColorTmp.set(0.56, 0.68, 0.80);
        this.mistScatterTmp.set(1.02, 0.78, 0.58);
      } else if (atmo.rainIntensity > 0.25 || atmo.weather === 'storm' || atmo.weather === 'rain') {
        // Moody cold rain mist clinging to Mirrorwater Tarn
        this.mistColorTmp.set(0.32, 0.39, 0.46);
        this.mistScatterTmp.set(0.45, 0.52, 0.60);
      } else if (atmo.weather === 'misty') {
        this.mistColorTmp.set(0.64, 0.72, 0.78);
        this.mistScatterTmp.set(0.86, 0.84, 0.78);
      } else if (isGoldenWindow) {
        this.mistColorTmp.set(0.56, 0.56, 0.66);
        this.mistScatterTmp.set(1.04, 0.72, 0.44);
      } else {
        // Crisp midday subtle pale lake veil
        this.mistColorTmp.set(0.66, 0.78, 0.88);
        this.mistScatterTmp.set(0.88, 0.92, 0.98);
      }
      mu.uMistColor.value.copy(this.mistColorTmp);
      mu.uSunScatterColor.value.copy(this.mistScatterTmp);
      this.renderPass(this.valleyMistMat, this.valleyMistRT);
    }

    // =========================================================================
    // PASS 5: Final AAA Filmic Composite Pass -> Screen
    // =========================================================================
    const freezeFactor = warmth < 28 ? Math.min(1, (28 - warmth) / 28) : 0;
    const fireWarmthRim =
      warmth > 60 && nearestFireNorm > 0.05
        ? Math.min(1, ((warmth - 60) / 40) * nearestFireNorm * 1.15)
        : 0;

    const cu = this.compositeMat.uniforms;
    cu.tScene.value = this.mainRT.texture;
    cu.tDepth.value = this.depthTexture;
    cu.tAO.value = this.aoBlurRT.texture;
    cu.tGodRays.value = this.godRaysFinalRT.texture;
    cu.tBloom.value = this.bloomBlurRT.texture;
    cu.tValleyMist.value = this.valleyMistRT.texture;
    cu.uProjInv.value.copy(camera.projectionMatrixInverse);
    cu.uCamWorld.value.copy(camera.matrixWorld);
    cu.uCamPos.value.copy(camera.position);
    cu.uNearFarX.value = camera.near;
    cu.uNearFarY.value = camera.far;

    cu.uAoEnabled.value = aoActive ? 1.0 : 0.0;
    cu.uAoStrength.value = this.smoothedAoStrength;
    cu.uGodRaysEnabled.value = godRaysActive ? 1.0 : 0.0;
    if (atmo.isNight) {
      cu.uGodRaysColor.value.set(0.48, 0.66, 1.0);
    } else {
      cu.uGodRaysColor.value.set(
        atmo.sunColor[0] * 1.08,
        atmo.sunColor[1] * 0.94,
        atmo.sunColor[2] * 0.74
      );
    }

    // Restrained optical selective bloom (crisp emitters only — ZERO washed-out screen!)
    if (this.supportsHalfFloat) {
      if (atmo.isNight) {
        cu.uBloomStrength.value = 0.19; // Glowing campfire embers & silver moon shimmer in deep night
      } else if (goldenFactor > 0.2) {
        cu.uBloomStrength.value = 0.14; // Subtle golden sun halo at dawn/golden hour
      } else {
        cu.uBloomStrength.value = 0.09; // Crisp bright day without milky veil
      }
    } else {
      cu.uBloomStrength.value = 0.0;
    }

    cu.uValleyMistEnabled.value = valleyMistActive ? 1.0 : 0.0;
    cu.uTime.value = this.elapsed;
    cu.uExposure.value = this.currentExposure;
    cu.uWarmth.value = warmth;
    cu.uUnderwater.value = atmo.isUnderwater ? 1.0 : 0.0;
    cu.uNightFactor.value = nightFactor;
    cu.uGoldenFactor.value = goldenFactor;
    cu.uFreezeFactor.value = freezeFactor;
    cu.uFireWarmthRim.value = fireWarmthRim;
    cu.uColorGrade.value = this.smoothedColorGrade;
    cu.uFireCount.value = nearbyFireCount;

    this.renderPass(this.compositeMat, null);
    this.renderer.autoClear = prevAutoClear;
  }

  dispose(): void {
    this.disposeRenderTargets();
    this.fsQuad.geometry.dispose();
    this.ssaoMat.dispose();
    this.bilateralBlurMat.dispose();
    this.godRaysMat.dispose();
    this.valleyMistMat.dispose();
    this.separableBlurMat.dispose();
    this.bloomExtractMat.dispose();
    this.compositeMat.dispose();
  }
}
