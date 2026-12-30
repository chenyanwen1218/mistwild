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
// Wave 2: Deeper sculptural shadow grounding (AO floor lowered 0.38 -> 0.12!)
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
  float nearFade = smoothstep(max(0.62, uNearFar.x + 0.42), max(0.98, uNearFar.x + 0.80), viewDist);
  float farFade = 1.0 - smoothstep(65.0, 145.0, viewDist);
  if (nearFade <= 0.001 || farFade <= 0.001) {
    gl_FragColor = vec4(1.0, 1.0, 1.0, 1.0);
    return;
  }

  vec2 dTex = uFullTexelSize;
  vec3 posR = reconstructViewPos(vUv + vec2(dTex.x, 0.0), texture2D(tDepth, vUv + vec2(dTex.x, 0.0)).r);
  vec3 posL = reconstructViewPos(vUv - vec2(dTex.x, 0.0), texture2D(tDepth, vUv - vec2(dTex.x, 0.0)).r);
  vec3 posU = reconstructViewPos(vUv + vec2(0.0, dTex.y), texture2D(tDepth, vUv + vec2(0.0, dTex.y)).r);
  vec3 posD = reconstructViewPos(vUv - vec2(0.0, dTex.y), texture2D(tDepth, vUv - vec2(0.0, dTex.y)).r);

  vec3 dx = abs(posR.z - viewPos.z) < abs(posL.z - viewPos.z) ? (posR - viewPos) : (viewPos - posL);
  vec3 dy = abs(posU.z - viewPos.z) < abs(posD.z - viewPos.z) ? (posU - viewPos) : (viewPos - posD);
  vec3 N = normalize(cross(dx, dy));
  if (dot(N, -viewPos) < 0.0) N = -N;

  // Distance-adaptive world sampling radius (meters) with tighter near-contact grounding
  float sampleRadius = clamp(uRadius * (0.85 + viewDist * 0.028), 0.44, 2.35);
  float projScale = 0.5 / max(dTex.y, 1e-4);
  vec2 screenRadius = vec2(sampleRadius * projScale * 0.23 / max(viewDist, 0.4));
  screenRadius = clamp(screenRadius, vec2(2.2) * dTex, vec2(48.0) * dTex);

  float rotAngle = ign(gl_FragCoord.xy) * 6.2831853;
  float occlusion = 0.0;
  float weightSum = 0.0;

  const int SAMPLES = 12;
  for (int i = 0; i < SAMPLES; i++) {
    float fi = float(i);
    float r = sqrt((fi + 0.5) / float(SAMPLES));
    float theta = fi * 2.39996323 + rotAngle;
    vec2 dir = vec2(cos(theta), sin(theta));
    float scaleMix = mix(0.18, 1.0, r * r);
    vec2 sampleUV = clamp(vUv + dir * screenRadius * scaleMix, vec2(0.001), vec2(0.999));

    float sDepth = texture2D(tDepth, sampleUV).r;
    if (sDepth >= 0.9999) continue;

    vec3 sPos = reconstructViewPos(sampleUV, sDepth);
    vec3 diff = sPos - viewPos;
    float dist = length(diff);

    float cosAngle = dot(N, diff) / max(dist, 1e-4);
    float rangeCheck = 1.0 - smoothstep(sampleRadius * 0.22, sampleRadius * 1.45, dist);
    float contactBias = mix(1.35, 0.90, r); // Stronger grounding right where grass/rocks/trees meet earth
    float weight = smoothstep(0.05, 0.78, cosAngle) * contactBias;
    occlusion += weight * rangeCheck;
    weightSum += contactBias;
  }

  float normOcc = occlusion / max(weightSum, 1e-4);
  float ao = clamp(1.0 - normOcc * uIntensity * 2.25, 0.0, 1.0);
  ao = mix(1.0, ao, nearFade * farFade);
  // Richer sculptural contact shadow floor (0.12 instead of 0.38!) for grounded AAA shadows
  ao = mix(0.12, 1.0, ao);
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

  const int STEPS = 12;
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
    float brightSky = smoothstep(0.85, 3.1, luma) * isSky;
    float nearSunMask = exp(-distToSun * 1.35);
    float source = (brightSky * 1.15 + isSky * 0.10) * (0.35 + 0.65 * nearSunMask);

    illumination += source * decay;
    decay *= 0.932;
  }

  illumination /= float(STEPS);
  float sunFade = 1.0 - smoothstep(0.12, 1.45, distToSun);
  float rayVal = illumination * uStrength * sunFade;
  gl_FragColor = vec4(vec3(rayVal), 1.0);
}
`;

// Depth-aware Low-Lying Valley & Mirrorwater Tarn Mist Raymarch (0.5x half-res, 7 steps)
// Wave 2: Clear layered alpine dawn mist clinging low to Mirrorwater Tarn (NO milky whiteout curtain!)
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
  if (uMistStrength <= 0.004) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 0.0);
    return;
  }

  float depth = texture2D(tDepth, vUv).r;
  vec4 clip = vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 view4 = uProjInv * clip;
  vec3 viewPos = view4.xyz / max(abs(view4.w), 1e-6) * sign(view4.w);

  vec3 rayDir = normalize((uCamWorld * vec4(normalize(viewPos), 0.0)).xyz);
  float sceneDist = (depth >= 0.9999) ? 130.0 : min(length(viewPos), 130.0);

  // Low-lying alpine lake & valley basin slab (y in [-0.9, +5.8]) so peaks remain crisp & golden!
  float yMin = uLakeLevel - 0.9;
  float yMax = uLakeLevel + 5.8;
  float camY = uCamPos.y;
  float tStart = 0.5;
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
  tEnd = min(tEnd, 130.0);

  const int STEPS = 7;
  float stepLen = (tEnd - tStart) / float(STEPS);
  float jitter = ign(gl_FragCoord.xy);
  vec2 windOffset = uWindDir * (uTime * 0.42);

  // Controlled forward scattering phase for gentle golden dawn glow without milky whiteout
  float sunDot = max(0.0, dot(rayDir, uSunDir));
  float forwardScatter = pow(sunDot, 3.0) * (1.0 - uNightFactor * 0.72) * 0.52;

  float accumDensity = 0.0;
  vec3 accumLight = vec3(0.0);

  for (int i = 0; i < STEPS; i++) {
    float t = tStart + (float(i) + jitter) * stepLen;
    vec3 p = uCamPos + rayDir * t;

    float h = max(0.0, p.y - uLakeLevel);
    float heightProfile = exp(-h * uMistFalloff);
    if (heightProfile < 0.015) continue;

    // Gentle basin pooling around Mirrorwater Tarn & valley hollows
    vec2 lakeDelta = (p.xz - uLakeCenter.xz) / vec2(54.0, 44.0);
    float lakeBasin = exp(-dot(lakeDelta, lakeDelta) * 1.15);
    float basinBoost = 0.45 + 0.85 * lakeBasin;

    // Domain-warped silky alpine lake mist (feathery, organic, zero sharp streaks!)
    vec2 baseUv = p.xz * 0.042 + windOffset * 0.14 + vec2(p.y * 0.12, -p.y * 0.08);
    float warp = vnoise(baseUv * 1.4 + vec2(3.7, 1.9));
    vec2 uvA = baseUv + (warp - 0.5) * 0.42;
    float nA = vnoise(uvA);
    float nB = vnoise(uvA * 2.05 - windOffset * 0.08);
    float wisp = smoothstep(0.26, 0.84, nA * 0.66 + nB * 0.34);

    // Clean clear air near camera lens so mist NEVER fogs player's hands or immediate foreground
    float nearFade = smoothstep(2.4, 10.5, t);
    float distFade = 1.0 - smoothstep(88.0, 130.0, t);

    float localDensity = heightProfile * basinBoost * (0.32 + 0.76 * wisp) * nearFade * distFade * uMistStrength;
    float stepAlpha = 1.0 - exp(-localDensity * stepLen * 0.032);
    float weight = (1.0 - accumDensity) * stepAlpha;
    accumDensity += weight;

    vec3 sampleCol = mix(uMistColor, uSunScatterColor, clamp(forwardScatter * 0.65 + 0.10 * wisp, 0.0, 1.0));
    accumLight += sampleCol * weight;

    if (accumDensity > 0.62) break;
  }

  // Cap opacity strictly below milky curtain so jagged snow peaks shine through clearly!
  float alpha = clamp(accumDensity, 0.0, 0.54);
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

// True GPU Optical 3D Bokeh Blur Pass (Vogel Golden-Angle Circular Aperture Gather)
// Used behind crisp UI modals (Crafting, Map, Pause) with ZERO CSS backdrop-filter overhead!
const BOKEH_BLUR_FRAG = /* glsl */ `
precision highp float;

varying vec2 vUv;
uniform sampler2D tInput;
uniform vec2 uTexelSize;
uniform float uRadius;
uniform float uHighlightBoost;
uniform float uTapCount;

const float GOLDEN_ANGLE = 2.39996323;

void main() {
  vec3 center = texture2D(tInput, vUv).rgb;
  if (uRadius <= 0.05) {
    gl_FragColor = vec4(center, 1.0);
    return;
  }

  vec3 colorAccum = center;
  float weightAccum = 1.0;
  float aspect = uTexelSize.y / max(uTexelSize.x, 1e-6);

  for (int i = 0; i < 16; i++) {
    if (float(i) >= uTapCount) break;
    float fi = float(i) + 0.5;
    float r = sqrt(fi / uTapCount) * uRadius;
    float theta = fi * GOLDEN_ANGLE;
    vec2 offset = vec2(cos(theta) / max(aspect, 0.5), sin(theta)) * r * uTexelSize;
    vec2 sUv = clamp(vUv + offset, vec2(0.001), vec2(0.999));
    vec3 sCol = texture2D(tInput, sUv).rgb;

    // Optical bokeh highlight disc preservation (warm campfires & sunlit sky blossom into creamy bokeh discs!)
    float sLuma = dot(sCol, vec3(0.2126, 0.7152, 0.0722));
    float bokehWeight = 1.0 + smoothstep(0.35, 1.85, sLuma) * uHighlightBoost;
    colorAccum += sCol * bokehWeight;
    weightAccum += bokehWeight;
  }

  gl_FragColor = vec4(colorAccum / max(weightAccum, 1e-4), 1.0);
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
  float soft = smoothstep(uThreshold, uThreshold + 1.85, luma);
  float maxComp = max(c.r, max(c.g, c.b));
  float flameBoost = smoothstep(uThreshold * 0.9, uThreshold + 1.4, maxComp) * step(c.b * 1.35, c.r);
  float weight = max(soft, flameBoost * 0.72);
  vec3 bright = c * (luma / (luma + 0.9)) * weight;
  gl_FragColor = vec4(bright, 1.0);
}
`;

// Final AAA HDR Filmic Composite Pass (Wave 2: 36 taps -> ~10-13 taps/pixel for locked 60 FPS!):
// - Fast crisp 7-tap FXAA Lite (redundant 4-tap full-res Sharpen REMOVED!)
// - Fast 1-tap hardware-bilinear upsample for pre-blurred SSAO, God Rays & Valley Mist (3x9-tap loops REMOVED!)
// - True GPU 3D Bokeh Blur blend behind UI modals (uUiBlur)
// - Subtle peripheral raindrop lens refraction + moody steel-blue storm-dusk grading (uRainLens, uStormFactor)
// - Richer shadow contrast (AO floor 0.12) & Leica-calibrated AgX/ACES hybrid (38% AgX wash instead of 58%!)
const COMPOSITE_FRAG = /* glsl */ `
precision highp float;

varying vec2 vUv;

uniform sampler2D tScene;
uniform sampler2D tDepth;
uniform sampler2D tAO;
uniform sampler2D tGodRays;
uniform sampler2D tBloom;
uniform sampler2D tValleyMist;
uniform sampler2D tBokeh;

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
uniform float uUiBlur;
uniform float uRainLens;
uniform float uStormFactor;

uniform float uTime;
uniform float uExposure;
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

// Fast crisp 7-tap FXAA Lite (5 taps on flat pixels, 7 taps max on high-contrast edges!)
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

  float threshold = max(0.068 * lMax, 0.052);
  if (lRange < threshold) return rgbM;

  vec2 dir;
  dir.x = -((lNW + lNE) - (lSW + lSE));
  dir.y =  ((lNW + lSW) - (lNE + lSE));
  float dirReduce = max((lNW + lNE + lSW + lSE) * 0.03125, 0.008);
  float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
  dir = clamp(dir * rcpDirMin, vec2(-3.5), vec2(3.5)) * px;

  vec3 rgbEdge = 0.5 * (
    texture2D(tScene, uv - dir * 0.42).rgb +
    texture2D(tScene, uv + dir * 0.42).rgb
  );
  float lE = luma709(rgbEdge);
  vec3 aaCol = (lE < lMin || lE > lMax) ? rgbM : rgbEdge;
  return mix(rgbM, aaCol, uFxaaStrength);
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

  // Richer AgX Alpine Punchy Look for deeper velvety shadows & vibrant natural midtones
  float lumaAgx = dot(val, vec3(0.2126, 0.7152, 0.0722));
  val = pow(max(val, vec3(0.0)), vec3(1.06));
  val = lumaAgx + 1.19 * (val - lumaAgx);
  val = clamp(val, 0.0, 1.0);

  val = AgXOutsetMatrix * val;
  val = pow(max(vec3(0.0), val), vec3(2.2));
  val = LINEAR_REC2020_TO_LINEAR_SRGB * val;
  return clamp(val, 0.0, 1.0);
}

// Stephen Hill fitted ACES RRT+ODT calibrated to middle grey (richer Leica-style chroma & contrast!)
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
  vec3 v = ACESInputMat * (x / 0.58);
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return clamp(ACESOutputMat * (a / b), 0.0, 1.0);
}

// Leica-Calibrated AgX / ACES Filmic Hybrid (38% AgX blend instead of 58% -> emerald meadows, cobalt skies & fiery campfire pop!)
vec3 toneMapAgxAces(vec3 exposed) {
  vec3 cAgx = agxFilmic(exposed);
  vec3 cAces = acesFilmic(exposed);
  // Reduce AgX desaturation wash from 58% -> 38% for richer alpine color fidelity!
  vec3 col = mix(cAces, cAgx, 0.38);
  // Refined photographic micro-contrast S-curve (sculpted shadows without crushing detail)
  col = clamp(col + (col - col * col) * (col - 0.20) * 0.42, 0.0, 1.0);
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

  // Subtle underwater aqueous wave refraction when submerged
  if (uUnderwater > 0.5) {
    float waveX = sin(uv.y * 24.0 + uTime * 2.4) * cos(uv.x * 14.0 - uTime * 1.6);
    float waveY = cos(uv.x * 22.0 - uTime * 2.1) * sin(uv.y * 16.0 + uTime * 1.9);
    uv = clamp(uv + vec2(waveX, waveY) * 0.0045, vec2(0.002), vec2(0.998));
  }

  // Localized 3D campfire heat-shimmer UV refraction (early-out + skipped during UI blur!)
  if (uFireCount > 0 && uUnderwater < 0.5 && uUiBlur < 0.15 && depth < 0.9999 && linDepth < 44.0) {
    vec3 viewPos = reconstructViewPos(uv, depth);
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
        vec2 shimmer = vec2(n1 - 0.5, (n2 - 0.5) * 0.85) * 0.0072 * strength;
        uv = clamp(uv + shimmer, vec2(0.002), vec2(0.998));
        break;
      }
    }
  }

  // Subtle cinematic peripheral raindrop lens refraction (only during rain/storm when gameplay active!)
  vec3 rainLensGlint = vec3(0.0);
  if (uRainLens > 0.01) {
    vec2 centeredLens = vUv * 2.0 - 1.0;
    float asp = uResolution.x / max(uResolution.y, 1.0);
    float vDist = length(vec2(centeredLens.x * mix(0.85, 1.12, clamp(asp - 1.0, 0.0, 1.0)), centeredLens.y));
    // Strictly confined to outer periphery of lens so aiming & center view stay 100% clean!
    float peripheryMask = smoothstep(0.56, 1.22, vDist);
    if (peripheryMask > 0.01) {
      vec2 lensP = vec2(vUv.x * asp, vUv.y);
      for (int d = 0; d < 3; d++) {
        float fd = float(d);
        vec2 seed = vec2(1.18 + fd * 2.37, 0.74 + fd * 1.61);
        float slide = fract((uTime * (0.045 + fd * 0.018) + seed.y) * 0.55);
        vec2 dropCenter = vec2(
          fract(seed.x) * asp,
          1.12 - slide * 1.24
        );
        vec2 diff = lensP - dropCenter;
        diff.x *= 1.15;
        float dropR = 0.026 + 0.012 * sin(fd * 2.1 + 0.5);
        float dLen = length(diff);
        if (dLen < dropR * 1.45) {
          float meniscus = smoothstep(dropR * 1.45, 0.0, dLen);
          vec2 refrOffset = normalize(diff + vec2(1e-4)) * meniscus * 0.0048 * peripheryMask * uRainLens;
          uv = clamp(uv + refrOffset, vec2(0.002), vec2(0.998));
          float crescent = smoothstep(dropR * 0.35, dropR * 0.92, dLen) * meniscus;
          float catchLight = clamp(0.5 - diff.y / max(dropR, 1e-4) * 0.5, 0.0, 1.0);
          rainLensGlint += vec3(0.78, 0.88, 1.0) * crescent * catchLight * 0.085 * peripheryMask * uRainLens;
        }
      }
    }
  }

  // Sample HDR scene: fast 7-tap FXAA Lite during gameplay, OR silky GPU 3D Bokeh Blur behind UI modals!
  vec3 hdrColor;
  if (uUiBlur > 0.005) {
    vec3 bokehCol = texture2D(tBokeh, uv).rgb;
    if (uUiBlur >= 0.98) {
      hdrColor = bokehCol;
    } else {
      vec3 sharpCol = sampleSceneAA(uv);
      hdrColor = mix(sharpCol, bokehCol, smoothstep(0.0, 1.0, uUiBlur));
    }
  } else {
    hdrColor = sampleSceneAA(uv);
  }

  float lumaHdr = luma709(hdrColor);

  // Fast 1-tap bilinear upsample for pre-blurred 0.5x SSAO (cuts 9-tap loop -> 1 tap!)
  if (uAoEnabled > 0.5 && depth < 0.99998 && linDepth > 0.60 && uUiBlur < 0.95) {
    float ao = texture2D(tAO, uv).r;
    float emissiveProtect = 1.0 - smoothstep(0.95, 2.25, lumaHdr);
    float nearProtect = smoothstep(0.58, 0.98, linDepth);
    // Sculpted shadow contrast curve preserving grounded depth in crevices
    float aoSculpted = pow(clamp(ao, 0.0, 1.0), 1.16);
    float aoFactor = mix(1.0, aoSculpted, uAoStrength * emissiveProtect * nearProtect);
    hdrColor *= aoFactor;
  }

  // Fast 1-tap bilinear upsample for depth-aware low-lying valley mist (skipped when clear / UI blur!)
  if (uValleyMistEnabled > 0.5 && uUnderwater < 0.5 && uUiBlur < 0.85) {
    vec4 mistSample = texture2D(tValleyMist, uv);
    float mistWeight = 1.0 - smoothstep(0.05, 0.85, uUiBlur);
    hdrColor = hdrColor * (1.0 - mistSample.a * mistWeight) + mistSample.rgb * mistWeight;
  }

  // Fast 1-tap bilinear upsample for pre-blurred Crepuscular Sun / Moon Shafts
  if (uGodRaysEnabled > 0.5 && uUiBlur < 0.85) {
    float shaft = texture2D(tGodRays, uv).r;
    hdrColor += uGodRaysColor * shaft * (1.0 - uUiBlur);
  }

  // Restrained selective optical HDR bloom (sun disc, moon shimmer, roaring campfire embers)
  if (uBloomStrength > 0.001) {
    vec3 glow = texture2D(tBloom, uv).rgb;
    hdrColor += glow * uBloomStrength;
  }

  // Underwater Beer-Lambert aqueous absorption, Snell's window & caustics
  if (uUnderwater > 0.5) {
    vec3 viewPos = reconstructViewPos(uv, depth);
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

  hdrColor += rainLensGlint;

  // Apply physically calibrated Day / Dawn / Storm / Night eye-adaptation exposure
  vec3 exposed = max(vec3(0.0), hdrColor * uExposure);

  // Leica-Calibrated AgX / ACES Filmic Hybrid tone mapping (richer contrast & vibrant alpine color!)
  vec3 mapped = toneMapAgxAces(exposed);

  // Subtle vibrance lift on sunlit daytime/golden-hour alpine tones (kept disciplined at night!)
  float postLuma = luma709(mapped);
  float vibrance = mix(1.10, 1.03, uNightFactor) * (1.0 - smoothstep(0.84, 1.0, postLuma));
  mapped = max(vec3(0.0), mix(vec3(postLuma), mapped, vibrance));

  // Authentic cinematic split-toning (including cold brooding steel-blue storm dusk — NEVER pink/magenta!)
  float mappedLuma = luma709(mapped);
  float highlightMask = smoothstep(0.13, 0.78, mappedLuma);
  vec3 shadowTintDay = vec3(0.90, 0.975, 1.08);
  vec3 highlightTintDay = vec3(1.045, 1.008, 0.945);
  vec3 shadowTintGolden = vec3(0.91, 0.91, 1.09);
  vec3 highlightTintGolden = vec3(1.10, 0.995, 0.84);
  vec3 shadowTintStorm = vec3(0.84, 0.93, 1.07);
  vec3 highlightTintStorm = vec3(0.93, 0.99, 1.06);
  vec3 shadowTintNight = vec3(0.74, 0.89, 1.16);

  vec3 shadowTint = mix(shadowTintDay, shadowTintGolden, uGoldenFactor * 0.85);
  shadowTint = mix(shadowTint, shadowTintStorm, uStormFactor * 0.88);
  shadowTint = mix(shadowTint, shadowTintNight, uNightFactor);

  vec3 highlightTint = mix(highlightTintDay, highlightTintGolden, uGoldenFactor);
  highlightTint = mix(highlightTint, highlightTintStorm, uStormFactor * 0.85);

  // At night & storm dusk, preserve blazing warm amber campfire contrast against cold blue-slate shadows!
  float warmFirePixel = smoothstep(0.06, 0.34, mapped.r - mapped.b * 0.88);
  vec3 highlightTintNight = mix(
    vec3(0.94, 0.99, 1.08),
    vec3(1.18, 1.00, 0.78),
    clamp(warmFirePixel + uFireWarmthRim * 0.52, 0.0, 1.0)
  );
  vec3 highlightTintStormFire = mix(
    highlightTintStorm,
    vec3(1.14, 0.99, 0.84),
    clamp(warmFirePixel * 0.90 + uFireWarmthRim * 0.45, 0.0, 1.0)
  );
  highlightTint = mix(highlightTint, highlightTintStormFire, uStormFactor * 0.75);
  highlightTint = mix(highlightTint, highlightTintNight, uNightFactor);

  mapped *= mix(shadowTint, highlightTint, highlightMask);

  // Moody storm contrast anchor (cold steel-slate atmosphere, NOT pastel pink/lavender!)
  if (uStormFactor > 0.01) {
    vec3 stormTone = pow(max(mapped, vec3(0.0)), vec3(1.05, 1.03, 1.01));
    float warmKeep = smoothstep(0.08, 0.34, mapped.r - mapped.b * 0.88);
    mapped = mix(mapped, stormTone, uStormFactor * (1.0 - warmKeep * 0.75));
  }

  // Photo Mode Color Filter Presets (uColorGrade: 0 Natural Alpine, 1 Misty Slate, 2 Golden Amber, 3 Silver Night)
  if (uColorGrade > 0.5) {
    float grade1 = clamp(1.0 - abs(uColorGrade - 1.0), 0.0, 1.0); // Misty Slate
    float grade2 = clamp(1.0 - abs(uColorGrade - 2.0), 0.0, 1.0); // Golden Amber
    float grade3 = clamp(1.0 - abs(uColorGrade - 3.0), 0.0, 1.0); // Silver Night
    float gluma = luma709(mapped);

    if (grade1 > 0.001) {
      vec3 slateCol = mix(vec3(gluma), mapped, 0.74);
      slateCol = mix(vec3(0.86, 0.96, 1.06), vec3(1.01, 1.03, 1.04), smoothstep(0.08, 0.82, gluma)) * slateCol;
      slateCol = slateCol * 0.94 + vec3(0.018, 0.024, 0.030);
      mapped = mix(mapped, clamp(slateCol, 0.0, 1.0), grade1);
    }
    if (grade2 > 0.001) {
      vec3 amberCol = pow(max(mapped, vec3(0.0)), vec3(0.94, 0.98, 1.07));
      vec3 amberTint = mix(vec3(0.94, 0.91, 1.04), vec3(1.13, 0.99, 0.79), smoothstep(0.10, 0.76, gluma));
      amberCol *= amberTint;
      float aLuma = luma709(amberCol);
      amberCol = mix(vec3(aLuma), amberCol, 1.18);
      mapped = mix(mapped, clamp(amberCol, 0.0, 1.0), grade2);
    }
    if (grade3 > 0.001) {
      float lum = pow(max(gluma, 0.0), 0.92);
      vec3 silverCol = mix(vec3(0.055, 0.085, 0.14), vec3(0.88, 0.94, 1.02), smoothstep(0.02, 0.88, lum));
      float warmSpark = smoothstep(0.10, 0.40, mapped.r - mapped.b * 0.9);
      silverCol = mix(silverCol, mapped * vec3(1.08, 0.96, 0.84), warmSpark * 0.55);
      mapped = mix(mapped, clamp(silverCol, 0.0, 1.0), grade3);
    }
  }

  mapped = clamp(mapped, 0.0, 1.0);
  vec3 srgb = linearToSRGB(mapped);

  // Gentle optical lens vignette (subtly deeper framing when blurred behind UI modals)
  vec2 centered = vUv * 2.0 - 1.0;
  float aspect = uResolution.x / max(uResolution.y, 1.0);
  float vigDist = length(vec2(centered.x * mix(0.85, 1.12, clamp(aspect - 1.0, 0.0, 1.0)), centered.y));
  float vignette = 1.0 - smoothstep(0.56, 1.55, vigDist) * mix(0.22, 0.32, uUiBlur);
  srgb *= vignette;

  // Subtle atmospheric dimming behind crisp UI modals so parchment/crafting UI pops cleanly
  if (uUiBlur > 0.01) {
    srgb *= mix(1.0, 0.84, uUiBlur);
  }

  // Subtle cozy golden amber edge comfort when warmed beside a campfire
  if (uFireWarmthRim > 0.001 && uUiBlur < 0.5) {
    float rim = smoothstep(0.60, 1.45, vigDist) * uFireWarmthRim * (1.0 - uUiBlur);
    srgb += vec3(0.13, 0.062, 0.018) * rim;
  }

  // Subtle freezing frost vignette when warmth < 28
  if (uFreezeFactor > 0.001 && uUiBlur < 0.5) {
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
  float grainAmt = mix(0.008, 0.015, uNightFactor) * (1.0 - 0.5 * smoothstep(0.75, 1.0, mappedLuma));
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

  // Render targets (0x MSAA, 0.5x SSAO/GodRays/ValleyMist/Bokeh)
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
  private bokehHalfRT!: THREE.WebGLRenderTarget;
  private bokehTempRT!: THREE.WebGLRenderTarget;

  // Dedicated lightweight first-person scene pass (ZERO world traversal!)
  private fpScene: THREE.Scene | null = null;
  private fpCamera: THREE.PerspectiveCamera | null = null;
  private readonly internalFpScene: THREE.Scene;
  private readonly internalFpCamera: THREE.PerspectiveCamera;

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
  private bokehBlurMat: THREE.ShaderMaterial;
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

  // Dynamic eye-adaptation exposure, grade & UI bokeh blur state
  private currentExposure = 1.02;
  private lastFrameTime = 0;
  private elapsed = 0;
  private colorGrade = 0;
  private smoothedColorGrade = 0;
  private valleyMistOverride: number | null = null;
  private targetUiBlur = 0;
  private smoothedUiBlur = 0;

  // Tracked AO, God Ray & Valley Mist strengths (smoothed smoothly to prevent popping)
  private smoothedAoStrength = 0.78;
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

    this.internalFpScene = new THREE.Scene();
    this.internalFpScene.name = 'InternalFirstPersonScene';
    this.internalFpCamera = new THREE.PerspectiveCamera(68, this.width / Math.max(1, this.height), 0.1, 900);
    this.internalFpCamera.position.set(0, 0, 0);
    this.internalFpCamera.layers.enable(0);
    this.internalFpCamera.layers.enable(1);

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
      uRadius: { value: 0.96 },
      uIntensity: { value: 1.12 },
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
      uMistFalloff: { value: 0.54 },
      uMistColor: { value: new THREE.Vector3(0.48, 0.60, 0.72) },
      uSunDir: { value: new THREE.Vector3(0.4, 0.5, -0.6) },
      uSunScatterColor: { value: new THREE.Vector3(0.96, 0.76, 0.54) },
      uNightFactor: { value: 0.0 },
    });

    this.separableBlurMat = this.createShaderMaterial(SEPARABLE_BLUR_FRAG, {
      tInput: { value: null },
      uDirection: { value: new THREE.Vector2(1, 0) },
    });

    this.bokehBlurMat = this.createShaderMaterial(BOKEH_BLUR_FRAG, {
      tInput: { value: null },
      uTexelSize: { value: new THREE.Vector2(2 / this.width, 2 / this.height) },
      uRadius: { value: 0.0 },
      uHighlightBoost: { value: 0.28 },
      uTapCount: { value: 16.0 },
    });

    this.bloomExtractMat = this.createShaderMaterial(BLOOM_EXTRACT_FRAG, {
      tScene: { value: null },
      uTexelSize: { value: new THREE.Vector2(1 / this.width, 1 / this.height) },
      uThreshold: { value: 2.20 },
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
      tBokeh: { value: null },
      uResolution: { value: new THREE.Vector2(this.width, this.height) },
      uTexelSize: { value: new THREE.Vector2(1 / this.width, 1 / this.height) },
      uHalfTexelSize: { value: new THREE.Vector2(2 / this.width, 2 / this.height) },
      uProjInv: { value: new THREE.Matrix4() },
      uCamWorld: { value: new THREE.Matrix4() },
      uCamPos: { value: new THREE.Vector3() },
      uNearFarX: { value: 0.1 },
      uNearFarY: { value: 900 },
      uAoEnabled: { value: 1.0 },
      uAoStrength: { value: 0.78 },
      uGodRaysEnabled: { value: 0.0 },
      uGodRaysColor: { value: new THREE.Vector3(1.0, 0.85, 0.62) },
      uBloomStrength: { value: 0.10 },
      uValleyMistEnabled: { value: 0.0 },
      uFxaaStrength: { value: 0.74 },
      uUiBlur: { value: 0.0 },
      uRainLens: { value: 0.0 },
      uStormFactor: { value: 0.0 },
      uTime: { value: 0 },
      uExposure: { value: 1.02 },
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
    this.bokehHalfRT?.dispose();
    this.bokehTempRT?.dispose();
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
    this.valleyMistRT = new THREE.WebGLRenderTarget(grW, grH, grOpts);

    // Dedicated 0.5x ping-pong buffers for silky GPU 3D Bokeh Blur behind UI modals
    this.bokehHalfRT = new THREE.WebGLRenderTarget(grW, grH, grOpts);
    this.bokehTempRT = new THREE.WebGLRenderTarget(grW, grH, grOpts);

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
    this.bokehBlurMat.uniforms.uTexelSize.value.set(halfTexelX, halfTexelY);
    this.godRaysMat.uniforms.uAspect.value = rw / Math.max(1, rh);
    this.compositeMat.uniforms.uResolution.value.set(rw, rh);
    this.compositeMat.uniforms.uTexelSize.value.set(texelX, texelY);
    this.compositeMat.uniforms.uHalfTexelSize.value.set(halfTexelX, halfTexelY);
    this.compositeMat.uniforms.uFxaaStrength.value = this.quality === 'balanced' ? 0.62 : 0.74;
  }

  /**
   * Registers a dedicated lightweight first-person scene (created by FirstPersonTools.createFirstPersonScene())
   * and optional first-person camera so Pass 1B renders first-person hands/tools with ZERO world scene traversal!
   */
  public setFirstPersonScene(fpScene: THREE.Scene, fpCamera?: THREE.PerspectiveCamera): void {
    this.fpScene = fpScene;
    this.fpCamera = fpCamera ?? null;
    if (this.fpCamera) {
      this.fpCamera.layers.enable(0);
      this.fpCamera.layers.enable(1);
    }
  }

  public clearFirstPersonScene(): void {
    this.fpScene = null;
    this.fpCamera = null;
  }

  /**
   * Controls true GPU 3D Bokeh Blur behind UI modals (0 = crisp gameplay, 1 = full optical bokeh blur).
   * Smoothly interpolated each frame with ZERO CSS backdrop-filter overhead!
   */
  public setUiBlurAmount(amount: number): void {
    this.targetUiBlur = Math.max(0, Math.min(1, amount));
  }

  public getUiBlurAmount(): number {
    return this.smoothedUiBlur;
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

  private syncFpCamera(source: THREE.PerspectiveCamera, target: THREE.PerspectiveCamera): void {
    target.position.set(0, 0, 0);
    target.quaternion.identity();
    target.scale.set(1, 1, 1);
    target.near = source.near;
    target.far = source.far;
    target.fov = source.fov;
    target.aspect = source.aspect;
    target.projectionMatrix.copy(source.projectionMatrix);
    target.projectionMatrixInverse.copy(source.projectionMatrixInverse);
    target.updateMatrixWorld(true);
    target.layers.enable(0);
    target.layers.enable(1);
  }

  /**
   * Detects whether the main camera currently has visible Layer 1 (first-person hands/tools)
   * objects attached to it (fallback when FirstPersonTools.group was added directly to camera).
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

  /**
   * Checks whether a dedicated fpScene currently has visible first-person content to draw.
   */
  private hasVisibleFpScene(fpScene: THREE.Scene): boolean {
    const children = fpScene.children;
    for (let i = 0; i < children.length; i++) {
      const ch = children[i];
      if (ch.visible && (ch.name === 'FirstPersonTools' || ch.children.length > 0)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Ultra-lightweight dedicated First-Person Scene Pass (Pass 1B):
   * Renders ONLY the merged hands/tools + Layer 1 lights onto mainRT (autoClear = false)
   * WITHOUT traversing the main 3D world scene or touching scene.background!
   */
  private renderFirstPersonPass(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    const hasDedicatedScene = this.fpScene !== null && this.fpScene.children.length > 0;
    const visibleCamLayer1 = !hasDedicatedScene && this.hasVisibleLayer1(camera);

    if (hasDedicatedScene) {
      const fpScene = this.fpScene!;
      if (!this.hasVisibleFpScene(fpScene)) return;
      const fpCam = this.fpCamera ?? this.internalFpCamera;
      this.syncFpCamera(camera, fpCam);

      const prevShadowAutoUpdate = this.renderer.shadowMap.autoUpdate;
      const prevEnv = fpScene.environment;
      const prevEnvInt = fpScene.environmentIntensity;

      fpScene.background = null;
      fpScene.environment = scene.environment;
      fpScene.environmentIntensity = scene.environmentIntensity * 0.45;

      this.renderer.shadowMap.autoUpdate = false;
      this.renderer.autoClear = false;
      this.renderer.setRenderTarget(this.mainRT);
      this.renderer.render(fpScene, fpCam);

      fpScene.environment = prevEnv;
      fpScene.environmentIntensity = prevEnvInt;
      this.renderer.shadowMap.autoUpdate = prevShadowAutoUpdate;
      return;
    }

    if (visibleCamLayer1) {
      // Camera-mounted FirstPersonTools detected: render ONLY those target objects in a dedicated
      // lightweight fpScene so we NEVER re-traverse the 3D world scene or touch scene.background!
      const targetScene = this.fpScene ?? this.internalFpScene;
      const fpCam = this.fpCamera ?? this.internalFpCamera;
      this.syncFpCamera(camera, fpCam);

      const count = this.visibleLayer1Targets.length;
      for (let i = 0; i < count; i++) {
        targetScene.add(this.visibleLayer1Targets[i]);
      }

      const prevShadowAutoUpdate = this.renderer.shadowMap.autoUpdate;
      const prevEnv = targetScene.environment;
      const prevEnvInt = targetScene.environmentIntensity;

      targetScene.background = null;
      targetScene.environment = scene.environment;
      targetScene.environmentIntensity = scene.environmentIntensity * 0.45;

      this.renderer.shadowMap.autoUpdate = false;
      this.renderer.autoClear = false;
      this.renderer.setRenderTarget(this.mainRT);
      this.renderer.render(targetScene, fpCam);

      targetScene.environment = prevEnv;
      targetScene.environmentIntensity = prevEnvInt;
      this.renderer.shadowMap.autoUpdate = prevShadowAutoUpdate;

      // Immediately restore original camera attachment cleanly
      for (let i = 0; i < count; i++) {
        camera.add(this.visibleLayer1Targets[i]);
      }
    }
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

    // Update world matrix once; skip redundant camera.updateProjectionMatrix() every frame!
    camera.updateMatrixWorld();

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

    // Smoothly animate GPU 3D Bokeh UI Blur transition (0..1)
    this.smoothedUiBlur += (this.targetUiBlur - this.smoothedUiBlur) * Math.min(1, dt * 14.0);
    if (Math.abs(this.smoothedUiBlur - this.targetUiBlur) < 0.004) {
      this.smoothedUiBlur = this.targetUiBlur;
    }
    const uiBlurActive = this.smoothedUiBlur > 0.008;

    // =========================================================================
    // PASS 1: Main HDR Scene Render (World Layer 0 -> Dedicated Lightweight fpScene)
    // =========================================================================
    const prevAutoClear = this.renderer.autoClear;
    const prevLayerMask = camera.layers.mask;

    this.renderer.autoClear = true;
    this.renderer.setRenderTarget(this.mainRT);
    this.renderer.clear(true, true, false);

    // 1A: 3D World Pass (Layer 0 ONLY — zero first-person light pollution!)
    camera.layers.set(0);
    this.renderer.render(scene, camera);

    // 1B: Dedicated First-Person Hands & Tools Pass (ZERO world scene traversal!)
    this.renderFirstPersonPass(scene, camera);

    camera.layers.mask = prevLayerMask;

    // =========================================================================
    // PASS 2: Half-Resolution (0.5x) Contact SSAO + Bilateral Depth-Aware Blur
    // =========================================================================
    const wantsAo = settings.ssaoEnabled && !atmo.isUnderwater;
    const targetAoStrength = wantsAo
      ? this.quality === 'ultra'
        ? 0.84
        : this.quality === 'high'
          ? 0.78
          : 0.66
      : 0.0;
    this.smoothedAoStrength += (targetAoStrength - this.smoothedAoStrength) * Math.min(1, dt * 6.0);

    const aoActive = wantsAo || this.smoothedAoStrength > 0.01;
    if (aoActive) {
      const su = this.ssaoMat.uniforms;
      su.tDepth.value = this.depthTexture;
      su.uProjInv.value.copy(camera.projectionMatrixInverse);
      su.uNearFar.value.set(camera.near, camera.far);
      su.uRadius.value = 0.96;
      su.uIntensity.value = 1.12;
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
    // Skips blur & pass completely when smoothedGodRayStrength < 0.008!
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
      this.smoothedUiBlur < 0.35 &&
      sunForwardDot > 0.08 &&
      onScreenFade > 0.005
    ) {
      if (!atmo.isNight && atmo.sunElevation > 0.03) {
        const elevFactor =
          Math.exp(-Math.pow((atmo.sunElevation - 0.24) / 0.36, 2)) * 0.85 +
          (atmo.sunElevation > 0.08 ? 0.25 : 0.0);
        const cloudTransmittance = Math.max(0, 1.0 - atmo.cloudCover * 0.88);
        const mistBoost = 1.0 + Math.min(0.22, (atmo.fogDensity - 0.0035) * 24.0);
        targetGodRays =
          elevFactor *
          cloudTransmittance *
          mistBoost *
          onScreenFade *
          Math.min(1.0, atmo.sunIntensity * 0.34) *
          0.19;
      } else if (atmo.isNight && atmo.sunElevation > 0.05) {
        const cloudTransmittance = Math.max(0, 1.0 - atmo.cloudCover * 0.85);
        targetGodRays = 0.06 * cloudTransmittance * onScreenFade;
      }
    }
    this.smoothedGodRayStrength += (targetGodRays - this.smoothedGodRayStrength) * Math.min(1, dt * 5.0);

    const godRaysActive = this.smoothedGodRayStrength >= 0.008;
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
    this.bloomExtractMat.uniforms.uThreshold.value = atmo.isNight ? 1.85 : 2.35;
    this.renderPass(this.bloomExtractMat, this.bloomRawRT);

    this.separableBlurMat.uniforms.tInput.value = this.bloomRawRT.texture;
    this.separableBlurMat.uniforms.uDirection.value.set(1.55 / blW, 0);
    this.renderPass(this.separableBlurMat, this.bloomTempRT);

    this.separableBlurMat.uniforms.tInput.value = this.bloomTempRT.texture;
    this.separableBlurMat.uniforms.uDirection.value.set(0, 1.55 / blH);
    this.renderPass(this.separableBlurMat, this.bloomBlurRT);

    // =========================================================================
    // PASS 4B: True GPU 3D Bokeh Blur Behind UI Modals (only when uUiBlur > 0.008!)
    // =========================================================================
    if (uiBlurActive) {
      const bu = this.bokehBlurMat.uniforms;
      const blurRadiusPx = THREE.MathUtils.lerp(1.5, 14.0, this.smoothedUiBlur);

      // Pass 1: 16-tap Vogel Golden-Angle circular bokeh gather -> bokehHalfRT
      bu.tInput.value = this.mainRT.texture;
      bu.uRadius.value = blurRadiusPx;
      bu.uHighlightBoost.value = 0.32;
      bu.uTapCount.value = 16.0;
      this.renderPass(this.bokehBlurMat, this.bokehHalfRT);

      // Pass 2: 10-tap smooth bokeh disc polish -> bokehTempRT
      bu.tInput.value = this.bokehHalfRT.texture;
      bu.uRadius.value = blurRadiusPx * 0.58;
      bu.uHighlightBoost.value = 0.16;
      bu.uTapCount.value = 10.0;
      this.renderPass(this.bokehBlurMat, this.bokehTempRT);
    }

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
    // Dynamic Eye-Adaptation Exposure Curve (Wave 2: Richer Leica contrast!)
    // =========================================================================
    const isStormOrRain = atmo.rainIntensity > 0.22 || atmo.weather === 'storm' || atmo.weather === 'rain';
    let targetExposure = 1.02;
    if (atmo.isUnderwater) {
      targetExposure = 1.00;
    } else if (atmo.isNight) {
      const nightWeatherAdj = isStormOrRain ? -0.05 : atmo.weather === 'misty' ? -0.02 : 0.0;
      targetExposure = 0.80 + nightWeatherAdj - nearestFireNorm * 0.14;
    } else {
      const hour = atmo.timeOfDay;
      const isDawn = hour >= 5.3 && hour <= 8.0;
      const isGoldenHour = !isStormOrRain && hour >= 16.1 && hour <= 19.5;
      const isOvercast = atmo.cloudCover > 0.65 || atmo.weather === 'overcast';

      let dayBase = 1.02;
      if (isDawn || isGoldenHour) {
        const elevGlow = Math.max(0, 1.0 - Math.min(1, Math.abs(atmo.sunElevation - 0.16) / 0.34));
        dayBase = 1.02 + elevGlow * 0.05; // Luminous dawn/golden glow without milky washout
      }
      if (isStormOrRain) {
        // Moody brooding storm-dusk contrast so warm campfire pops dramatically against cold steel rain!
        dayBase = THREE.MathUtils.lerp(dayBase, 0.94, THREE.MathUtils.clamp(atmo.rainIntensity * 1.25, 0.55, 1.0));
      } else if (isOvercast) {
        dayBase = THREE.MathUtils.lerp(dayBase, 0.98, THREE.MathUtils.clamp((atmo.cloudCover - 0.6) / 0.35, 0.0, 1.0));
      }

      const duskRamp =
        hour >= 18.8
          ? THREE.MathUtils.clamp((hour - 18.8) / 0.9, 0, 1)
          : hour <= 5.6
            ? THREE.MathUtils.clamp((5.6 - hour) / 0.8, 0, 1)
            : 0;
      const dayFireComp = nearestFireNorm * 0.10;
      targetExposure = THREE.MathUtils.lerp(dayBase - dayFireComp, 0.80 - nearestFireNorm * 0.14, duskRamp * 0.84);
    }

    targetExposure = THREE.MathUtils.clamp(targetExposure * Math.pow(1.28, exposureBias), 0.54, 1.68);

    const adaptRate = targetExposure < this.currentExposure ? 2.6 : 1.4;
    this.currentExposure += (targetExposure - this.currentExposure) * Math.min(1, dt * adaptRate);

    // =========================================================================
    // Clear Layered Dawn & Valley Mist Calibration (FIX milky whiteout on 02!)
    // Skips valleyMistRT pass completely when targetMistStrength < 0.04!
    // =========================================================================
    const hour = atmo.timeOfDay;
    const isDawnWindow = !atmo.isNight && hour >= 5.2 && hour <= 8.4;
    const isGoldenWindow = !atmo.isNight && !isStormOrRain && ((hour >= 5.5 && hour <= 7.9) || (hour >= 16.1 && hour <= 19.4));
    const rawGolden = isGoldenWindow
      ? Math.max(0, 1.0 - Math.min(1, Math.abs(atmo.sunElevation - 0.15) / 0.32))
      : 0.0;
    // Suppress warm/pink golden-hour tint during rain/storm dusk (kills pink-purple 04!)
    const goldenFactor = rawGolden * (1.0 - THREE.MathUtils.clamp(atmo.rainIntensity * 1.45, 0.0, 1.0));
    const stormFactor = isStormOrRain
      ? THREE.MathUtils.clamp(Math.max(atmo.rainIntensity * 1.15, atmo.weather === 'storm' ? 0.95 : 0.72), 0.0, 1.0)
      : 0.0;
    const nightFactor = atmo.isNight ? 1.0 : Math.max(0, 1.0 - Math.max(0, atmo.sunElevation) / 0.18);

    let targetMistStrength = 0.0;
    let mistFalloff = 0.54;
    if (!atmo.isUnderwater && this.smoothedUiBlur < 0.35) {
      if (this.valleyMistOverride !== null) {
        targetMistStrength = this.valleyMistOverride;
      } else {
        if (atmo.weather === 'misty') {
          // Clear layered alpine dawn/morning mist (0.54-0.60 instead of overexposed 1.18!)
          if (atmo.isNight) {
            targetMistStrength = 0.40;
            mistFalloff = 0.62;
          } else if (isDawnWindow) {
            targetMistStrength = 0.54;
            mistFalloff = 0.58;
          } else {
            targetMistStrength = 0.60;
            mistFalloff = 0.52;
          }
        } else if (atmo.weather === 'storm') {
          targetMistStrength = atmo.isNight ? 0.48 : 0.68;
          mistFalloff = 0.48;
        } else if (atmo.weather === 'rain') {
          targetMistStrength = atmo.isNight ? 0.44 : 0.58;
          mistFalloff = 0.50;
        } else if (atmo.weather === 'overcast') {
          targetMistStrength = atmo.isNight ? 0.26 : 0.36;
          mistFalloff = 0.58;
        } else if (isDawnWindow) {
          // Luminous golden dawn vapor curling low over Mirrorwater Tarn while peaks stay crisp!
          const dawnBell = Math.sin(THREE.MathUtils.clamp((hour - 5.2) / 3.2, 0, 1) * Math.PI);
          targetMistStrength = 0.56 * (0.42 + 0.58 * dawnBell);
          mistFalloff = 0.58;
        } else if (isGoldenWindow) {
          // Whisper-delicate warm amber veil skimming lake surface on clear golden hour
          targetMistStrength = 0.28;
          mistFalloff = 0.64;
        } else {
          // Clear alpine noon & clear starry night: SKIP valleyMistRT pass completely! (Instant +3ms!)
          targetMistStrength = 0.0;
          mistFalloff = 0.70;
        }
      }
    }
    this.smoothedMistStrength += (targetMistStrength - this.smoothedMistStrength) * Math.min(1, dt * 2.8);

    // Skip valleyMistRT pass entirely when strength < 0.04 (clear noon & clear night!)
    const valleyMistActive = !atmo.isUnderwater && this.smoothedUiBlur < 0.35 && targetMistStrength >= 0.04 && this.smoothedMistStrength >= 0.04;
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
        // Deep sapphire-indigo nocturnal vapor (restrained silver moon kiss)
        this.mistColorTmp.set(0.036, 0.064, 0.118);
        this.mistScatterTmp.set(0.10, 0.15, 0.24);
      } else if (isStormOrRain) {
        // Cold brooding steel-slate storm rain mist (ZERO pink/lavender!)
        this.mistColorTmp.set(0.20, 0.27, 0.34);
        this.mistScatterTmp.set(0.31, 0.39, 0.47);
      } else if (isDawnWindow) {
        // Clear pearlescent alpine dawn mist kissed by golden sunrise!
        this.mistColorTmp.set(0.44, 0.56, 0.68);
        this.mistScatterTmp.set(0.94, 0.72, 0.50);
      } else if (atmo.weather === 'misty') {
        this.mistColorTmp.set(0.52, 0.62, 0.70);
        this.mistScatterTmp.set(0.78, 0.76, 0.72);
      } else if (isGoldenWindow) {
        this.mistColorTmp.set(0.42, 0.46, 0.56);
        this.mistScatterTmp.set(1.00, 0.70, 0.40);
      } else {
        this.mistColorTmp.set(0.56, 0.68, 0.78);
        this.mistScatterTmp.set(0.82, 0.88, 0.95);
      }
      mu.uMistColor.value.copy(this.mistColorTmp);
      mu.uSunScatterColor.value.copy(this.mistScatterTmp);
      this.renderPass(this.valleyMistMat, this.valleyMistRT);
    }

    // =========================================================================
    // PASS 5: Final AAA Filmic Composite Pass -> Screen (~10-13 taps/pixel!)
    // =========================================================================
    const freezeFactor = warmth < 28 ? Math.min(1, (28 - warmth) / 28) : 0;
    const fireWarmthRim =
      warmth > 60 && nearestFireNorm > 0.05
        ? Math.min(1, ((warmth - 60) / 40) * nearestFireNorm * 1.15)
        : 0;
    const rainLensFactor =
      atmo.rainIntensity > 0.2 && !atmo.isUnderwater && !uiBlurActive
        ? THREE.MathUtils.clamp((atmo.rainIntensity - 0.2) / 0.8, 0.0, 1.0) * 0.95
        : 0.0;

    const cu = this.compositeMat.uniforms;
    cu.tScene.value = this.mainRT.texture;
    cu.tDepth.value = this.depthTexture;
    cu.tAO.value = this.aoBlurRT.texture;
    cu.tGodRays.value = this.godRaysFinalRT.texture;
    cu.tBloom.value = this.bloomBlurRT.texture;
    cu.tValleyMist.value = this.valleyMistRT.texture;
    cu.tBokeh.value = this.bokehTempRT.texture;
    cu.uProjInv.value.copy(camera.projectionMatrixInverse);
    cu.uCamWorld.value.copy(camera.matrixWorld);
    cu.uCamPos.value.copy(camera.position);
    cu.uNearFarX.value = camera.near;
    cu.uNearFarY.value = camera.far;

    cu.uAoEnabled.value = aoActive ? 1.0 : 0.0;
    cu.uAoStrength.value = this.smoothedAoStrength;
    cu.uGodRaysEnabled.value = godRaysActive ? 1.0 : 0.0;
    if (atmo.isNight) {
      cu.uGodRaysColor.value.set(0.44, 0.64, 1.0);
    } else {
      cu.uGodRaysColor.value.set(
        atmo.sunColor[0] * 1.06,
        atmo.sunColor[1] * 0.94,
        atmo.sunColor[2] * 0.74
      );
    }

    if (this.supportsHalfFloat) {
      if (atmo.isNight) {
        cu.uBloomStrength.value = 0.18;
      } else if (goldenFactor > 0.2) {
        cu.uBloomStrength.value = 0.13;
      } else {
        cu.uBloomStrength.value = 0.09;
      }
    } else {
      cu.uBloomStrength.value = 0.0;
    }

    cu.uValleyMistEnabled.value = valleyMistActive ? 1.0 : 0.0;
    cu.uFxaaStrength.value = this.quality === 'balanced' ? 0.62 : 0.74;
    cu.uUiBlur.value = this.smoothedUiBlur;
    cu.uRainLens.value = rainLensFactor;
    cu.uStormFactor.value = stormFactor;
    cu.uTime.value = this.elapsed;
    cu.uExposure.value = this.currentExposure;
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
    this.bokehBlurMat.dispose();
    this.bloomExtractMat.dispose();
    this.compositeMat.dispose();
  }
}
