import * as THREE from 'three';
import { AtmosphereState, GameSettings, QualityPreset, Vec3 } from '../types/game';

const MAX_FIRES = 8;

const FS_QUAD_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// Depth reconstruction + GTAO-style contact SSAO with smooth edge-aware normal estimation
const SSAO_FRAG = /* glsl */ `
precision highp float;

varying vec2 vUv;
uniform sampler2D tDepth;
uniform mat4 uProjInv;
uniform vec2 uTexelSize;
uniform vec2 uNearFar;
uniform float uRadius;
uniform float uIntensity;
uniform float uTime;

vec3 reconstructViewPos(vec2 uv, float depth) {
  vec4 clip = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 view = uProjInv * clip;
  return view.xyz / max(abs(view.w), 1e-6) * sign(view.w);
}

float linearizeDepth(float d) {
  float z = d * 2.0 - 1.0;
  float n = uNearFar.x;
  float f = uNearFar.y;
  return (2.0 * n * f) / max((f + n - z * (f - n)), 1e-5);
}

// Interleaved gradient noise for clean rotation without visible tiled banding
float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

void main() {
  float depth = texture2D(tDepth, vUv).r;
  // Sky / far plane -> fully unoccluded
  if (depth >= 0.99998) {
    gl_FragColor = vec4(1.0, 1.0, 1.0, 1.0);
    return;
  }

  vec3 viewPos = reconstructViewPos(vUv, depth);
  float viewDist = -viewPos.z;

  // Keep first-person close-up tools completely artifact-free
  float nearFade = smoothstep(uNearFar.x + 0.08, uNearFar.x + 0.42, viewDist);
  float farFade = 1.0 - smoothstep(55.0, 135.0, viewDist);
  if (nearFade <= 0.001 || farFade <= 0.001) {
    gl_FragColor = vec4(1.0, 1.0, 1.0, 1.0);
    return;
  }

  // Best-of-4 view-space normal reconstruction to prevent edge halos
  vec3 posR = reconstructViewPos(vUv + vec2(uTexelSize.x, 0.0), texture2D(tDepth, vUv + vec2(uTexelSize.x, 0.0)).r);
  vec3 posL = reconstructViewPos(vUv - vec2(uTexelSize.x, 0.0), texture2D(tDepth, vUv - vec2(uTexelSize.x, 0.0)).r);
  vec3 posU = reconstructViewPos(vUv + vec2(0.0, uTexelSize.y), texture2D(tDepth, vUv + vec2(0.0, uTexelSize.y)).r);
  vec3 posD = reconstructViewPos(vUv - vec2(0.0, uTexelSize.y), texture2D(tDepth, vUv - vec2(0.0, uTexelSize.y)).r);

  vec3 dx = abs(posR.z - viewPos.z) < abs(posL.z - viewPos.z) ? (posR - viewPos) : (viewPos - posL);
  vec3 dy = abs(posU.z - viewPos.z) < abs(posD.z - viewPos.z) ? (posU - viewPos) : (viewPos - posD);
  vec3 N = normalize(cross(dx, dy));
  // Orient normal toward camera
  if (dot(N, -viewPos) < 0.0) N = -N;

  // Distance-adaptive world sampling radius (meters)
  float sampleRadius = clamp(uRadius * (0.85 + viewDist * 0.032), 0.45, 2.35);
  float projScale = 0.5 / max(uTexelSize.y * 1.0, 1e-4);
  vec2 screenRadius = vec2(sampleRadius * projScale * 0.22 / max(viewDist, 0.4));
  screenRadius = clamp(screenRadius, vec2(2.0) * uTexelSize, vec2(48.0) * uTexelSize);

  float rotAngle = ign(gl_FragCoord.xy) * 6.2831853;
  float occlusion = 0.0;

  const int SAMPLES = 16;
  for (int i = 0; i < SAMPLES; i++) {
    float fi = float(i);
    float r = sqrt((fi + 0.5) / float(SAMPLES));
    float theta = fi * 2.39996323 + rotAngle;
    // Cosine-like hemisphere spiral in screen space
    vec2 dir = vec2(cos(theta), sin(theta));
    float scaleMix = mix(0.22, 1.0, r * r);
    vec2 sampleUV = clamp(vUv + dir * screenRadius * scaleMix, vec2(0.001), vec2(0.999));

    float sDepth = texture2D(tDepth, sampleUV).r;
    if (sDepth >= 0.9999) continue;

    vec3 sPos = reconstructViewPos(sampleUV, sDepth);
    vec3 diff = sPos - viewPos;
    float distSq = dot(diff, diff);
    float dist = sqrt(distSq);

    // Horizon-based hemisphere contribution
    float cosAngle = dot(N, diff) / max(dist, 1e-4);
    float rangeCheck = 1.0 - smoothstep(sampleRadius * 0.25, sampleRadius * 1.45, dist);
    float weight = smoothstep(0.06, 0.85, cosAngle);
    occlusion += weight * rangeCheck;
  }

  float ao = clamp(1.0 - (occlusion / float(SAMPLES)) * uIntensity * 1.65, 0.0, 1.0);
  ao = mix(1.0, ao, nearFade * farFade);
  // Gentle curve so crevices ground surfaces richly without ever turning pitch black
  ao = mix(0.36, 1.0, ao);
  gl_FragColor = vec4(ao, ao, ao, 1.0);
}
`;

// Depth-aware separable bilateral blur for SSAO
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

  float sum = centerAO * 0.28;
  float wSum = 0.28;

  float tol = 0.08 + centerDepth * 0.045;

  vec2 off1 = uDirection * 1.3846;
  float w1 = 0.22;
  vec2 uv1A = clamp(vUv + off1, vec2(0.001), vec2(0.999));
  vec2 uv1B = clamp(vUv - off1, vec2(0.001), vec2(0.999));
  float w1A = w1 * exp(-abs(linearizeDepth(texture2D(tDepth, uv1A).r) - centerDepth) / tol);
  float w1B = w1 * exp(-abs(linearizeDepth(texture2D(tDepth, uv1B).r) - centerDepth) / tol);
  sum += texture2D(tAO, uv1A).r * w1A + texture2D(tAO, uv1B).r * w1B;
  wSum += w1A + w1B;

  vec2 off2 = uDirection * 3.2307;
  float w2 = 0.12;
  vec2 uv2A = clamp(vUv + off2, vec2(0.001), vec2(0.999));
  vec2 uv2B = clamp(vUv - off2, vec2(0.001), vec2(0.999));
  float w2A = w2 * exp(-abs(linearizeDepth(texture2D(tDepth, uv2A).r) - centerDepth) / tol);
  float w2B = w2 * exp(-abs(linearizeDepth(texture2D(tDepth, uv2B).r) - centerDepth) / tol);
  sum += texture2D(tAO, uv2A).r * w2A + texture2D(tAO, uv2B).r * w2B;
  wSum += w2A + w2B;

  vec2 off3 = uDirection * 5.1;
  float w3 = 0.04;
  vec2 uv3A = clamp(vUv + off3, vec2(0.001), vec2(0.999));
  vec2 uv3B = clamp(vUv - off3, vec2(0.001), vec2(0.999));
  float w3A = w3 * exp(-abs(linearizeDepth(texture2D(tDepth, uv3A).r) - centerDepth) / tol);
  float w3B = w3 * exp(-abs(linearizeDepth(texture2D(tDepth, uv3B).r) - centerDepth) / tol);
  sum += texture2D(tAO, uv3A).r * w3A + texture2D(tAO, uv3B).r * w3B;
  wSum += w3A + w3B;

  float blurred = sum / max(wSum, 1e-4);
  gl_FragColor = vec4(blurred, blurred, blurred, 1.0);
}
`;

// Volumetric Crepuscular God Rays pass (radial occlusion raymarch from projected sun position)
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

  // Smooth radial decay away from sun shafts
  const int STEPS = 24;
  vec2 stepVec = deltaTex * (1.0 / float(STEPS)) * 0.72;
  vec2 sampleUV = vUv - stepVec * ign(gl_FragCoord.xy);

  float illumination = 0.0;
  float decay = 1.0;

  for (int i = 0; i < STEPS; i++) {
    sampleUV = clamp(sampleUV - stepVec, vec2(0.001), vec2(0.999));
    float d = texture2D(tDepth, sampleUV).r;
    vec3 col = texture2D(tScene, sampleUV).rgb;
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));

    // Sky dome & bright sunlit openings emit crepuscular light; foreground conifers/mountains occlude!
    float isSky = smoothstep(0.9988, 0.99995, d);
    float brightSky = smoothstep(0.65, 2.8, luma) * isSky;
    float nearSunMask = exp(-distToSun * 1.25);
    float source = (brightSky * 1.35 + isSky * 0.16) * (0.4 + 0.6 * nearSunMask);

    illumination += source * decay;
    decay *= 0.955;
  }

  illumination /= float(STEPS);
  float sunFade = 1.0 - smoothstep(0.12, 1.45, distToSun);
  float rayVal = illumination * uStrength * sunFade;
  gl_FragColor = vec4(vec3(rayVal), 1.0);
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

// Restrained high-threshold extract strictly for HDR campfire flames & solar disc micro-gleam
const BLOOM_EXTRACT_FRAG = /* glsl */ `
precision highp float;

varying vec2 vUv;
uniform sampler2D tScene;
uniform vec2 uTexelSize;

void main() {
  // 4-tap average to suppress sub-pixel sparkle aliasing
  vec3 c = 0.25 * (
    texture2D(tScene, clamp(vUv + uTexelSize * vec2(-1.0, -1.0), vec2(0.001), vec2(0.999))).rgb +
    texture2D(tScene, clamp(vUv + uTexelSize * vec2( 1.0, -1.0), vec2(0.001), vec2(0.999))).rgb +
    texture2D(tScene, clamp(vUv + uTexelSize * vec2(-1.0,  1.0), vec2(0.001), vec2(0.999))).rgb +
    texture2D(tScene, clamp(vUv + uTexelSize * vec2( 1.0,  1.0), vec2(0.001), vec2(0.999))).rgb
  );
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float soft = smoothstep(1.85, 3.2, luma);
  vec3 bright = c * soft;
  gl_FragColor = vec4(bright, 1.0);
}
`;

// Final AAA HDR Composite Pass:
// - FXAA edge smoothing
// - 3D-depth-accurate localized campfire heat shimmer
// - Underwater aqueous absorption, Snell's window & caustics
// - Bilateral SSAO grounding
// - Subtle volumetric god rays & tight optical HDR micro-gleam
// - Freezing frost vignette & warm fire edge comfort
// - ACES Filmic (Stephen Hill fitted RRT+ODT) + split-toning + micro-clarity + linear->sRGB
const COMPOSITE_FRAG = /* glsl */ `
precision highp float;

varying vec2 vUv;

uniform sampler2D tScene;
uniform sampler2D tDepth;
uniform sampler2D tAO;
uniform sampler2D tGodRays;
uniform sampler2D tBloom;

uniform vec2 uResolution;
uniform vec2 uTexelSize;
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
uniform float uFxaaStrength;

uniform float uTime;
uniform float uExposure;
uniform float uWarmth;
uniform float uUnderwater;
uniform float uNightFactor;
uniform float uGoldenFactor;
uniform float uFreezeFactor;
uniform float uFireWarmthRim;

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

float fbmHeat(vec2 p) {
  float v = 0.0;
  v += 0.55 * valueNoise(p);
  v += 0.30 * valueNoise(p * 2.07 + vec2(3.1, -1.7));
  v += 0.15 * valueNoise(p * 4.13 + vec2(-2.4, 5.2));
  return v;
}

vec3 reconstructViewPos(vec2 uv, float depth) {
  vec4 clip = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 view = uProjInv * clip;
  return view.xyz / max(abs(view.w), 1e-6) * sign(view.w);
}

// Crisp fast FXAA (reduces pine needle & alpine grass aliasing without blurring detail)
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

  // Threshold adapted to HDR brightness so subtle textures stay crisp
  float threshold = max(0.055 * lMax, 0.045);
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

// Stephen Hill fitted ACES RRT+ODT (filmic, crystal clear, organic sunset/flame rolloff)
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
  vec3 v = ACESInputMat * x;
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return clamp(ACESOutputMat * (a / b), 0.0, 1.0);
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
  vec3 viewPos = reconstructViewPos(uv, depth);

  // Subtle underwater aqueous wave refraction when submerged
  if (uUnderwater > 0.5) {
    float waveX = sin(uv.y * 24.0 + uTime * 2.4) * cos(uv.x * 14.0 - uTime * 1.6);
    float waveY = cos(uv.x * 22.0 - uTime * 2.1) * sin(uv.y * 16.0 + uTime * 1.9);
    uv = clamp(uv + vec2(waveX, waveY) * 0.0045, vec2(0.002), vec2(0.998));
  }

  // Localized 3D campfire heat-shimmer UV refraction (respects world position & depth occlusion!)
  if (uFireCount > 0 && uUnderwater < 0.5 && depth < 0.9999) {
    vec4 worldPos4 = uCamWorld * vec4(viewPos, 1.0);
    vec3 worldPos = worldPos4.xyz / max(abs(worldPos4.w), 1e-5);
    vec3 heatOffset = vec3(0.0);

    for (int i = 0; i < 8; i++) {
      if (i >= uFireCount) break;
      float fi = uFireIntensity[i];
      if (fi <= 0.01) continue;
      vec3 fp = uFirePos[i];
      float dy = worldPos.y - (fp.y - 0.15);
      if (dy < -0.25 || dy > 3.2) continue;
      float rise = clamp(dy / 2.6, 0.0, 1.0);
      float radius = 0.62 + rise * 0.95;
      float dxz = length(worldPos.xz - fp.xz);
      if (dxz > radius) continue;

      // Also check screen proximity to flame so shimmer reads cleanly through rising hot air column
      vec3 toFire = fp + vec3(0.0, 0.65, 0.0) - uCamPos;
      float distToFire = length(toFire);
      if (distToFire > 42.0 || distToFire < 0.35) continue;

      float radialMask = 1.0 - smoothstep(radius * 0.15, radius, dxz);
      float verticalMask = smoothstep(-0.15, 0.3, dy) * (1.0 - smoothstep(0.8, 3.2, dy));
      float distFade = 1.0 - smoothstep(14.0, 42.0, distToFire);
      float strength = radialMask * verticalMask * distFade * min(fi, 1.3);

      if (strength > 0.001) {
        float n1 = fbmHeat(vec2(worldPos.x * 2.8 + worldPos.z * 1.9, worldPos.y * 3.4 - uTime * 3.1));
        float n2 = fbmHeat(vec2(worldPos.z * 2.6 - worldPos.x * 1.7 + 7.3, worldPos.y * 3.1 - uTime * 2.8));
        vec2 shimmer = vec2(n1 - 0.5, (n2 - 0.5) * 0.85) * 0.0085 * strength;
        uv = clamp(uv + shimmer, vec2(0.002), vec2(0.998));
      }
    }
  }

  // Sample HDR scene with edge-aware AA
  vec3 hdrColor = sampleSceneAA(uv);

  // Subtle unsharp micro-contrast clarity (keeps needles, rock, moss & bark crisp!)
  vec3 n1 = texture2D(tScene, clamp(uv + vec2(0.0,  uTexelSize.y), vec2(0.001), vec2(0.999))).rgb;
  vec3 n2 = texture2D(tScene, clamp(uv + vec2(0.0, -uTexelSize.y), vec2(0.001), vec2(0.999))).rgb;
  vec3 n3 = texture2D(tScene, clamp(uv + vec2( uTexelSize.x, 0.0), vec2(0.001), vec2(0.999))).rgb;
  vec3 n4 = texture2D(tScene, clamp(uv + vec2(-uTexelSize.x, 0.0), vec2(0.001), vec2(0.999))).rgb;
  vec3 avgN = 0.25 * (n1 + n2 + n3 + n4);
  vec3 detail = hdrColor - avgN;
  float lumaHdr = luma709(hdrColor);
  float clarityMask = smoothstep(0.02, 0.16, lumaHdr) * (1.0 - smoothstep(2.2, 4.5, lumaHdr));
  hdrColor = max(vec3(0.0), hdrColor + detail * 0.16 * clarityMask);

  // Contact SSAO grounding (skip emissives & sky so campfires and sun stay luminous)
  if (uAoEnabled > 0.5 && depth < 0.99998) {
    float ao = texture2D(tAO, uv).r;
    float emissiveProtect = 1.0 - smoothstep(1.15, 2.7, lumaHdr);
    float aoFactor = mix(1.0, ao, uAoStrength * emissiveProtect);
    hdrColor *= aoFactor;
  }

  // Volumetric Crepuscular Sun Shafts (subtle, physical)
  if (uGodRaysEnabled > 0.5) {
    float shaft = texture2D(tGodRays, uv).r;
    hdrColor += uGodRaysColor * shaft;
  }

  // Ultra-restrained optical HDR micro-gleam (campfire flame core & sun disc only)
  if (uBloomStrength > 0.001) {
    vec3 glow = texture2D(tBloom, uv).rgb;
    hdrColor += glow * uBloomStrength;
  }

  // Underwater Beer-Lambert aqueous absorption, Snell's window & dancing caustics
  if (uUnderwater > 0.5) {
    float viewDist = (depth < 0.9999) ? length(viewPos) : 28.0;
    vec3 viewDir = normalize(viewPos);

    // Beer-Lambert spectral absorption (red absorbed fastest, crystal glacial teal-green persists)
    vec3 transmittance = exp(-vec3(0.34, 0.13, 0.09) * min(viewDist, 34.0));
    vec3 deepWaterTint = vec3(0.018, 0.095, 0.115) * (0.45 + 0.85 * (1.0 - uNightFactor * 0.78));
    hdrColor = hdrColor * transmittance + deepWaterTint * (1.0 - transmittance);

    // Snell's window bright luminous aperture looking upward toward the sky
    float snell = smoothstep(0.46, 0.84, viewDir.y);
    vec3 snellLight = mix(vec3(0.04, 0.22, 0.28), vec3(0.24, 0.62, 0.72), 1.0 - uNightFactor * 0.7);
    hdrColor += snellLight * snell * 0.34 * (1.0 - smoothstep(0.95, 0.999, depth));

    // Subtle caustic shimmer dancing on submerged terrain/logs
    if (depth < 0.9995) {
      vec2 cUv = uv * uResolution / 18.0;
      float c1 = sin(cUv.x + sin(cUv.y * 1.3 + uTime * 1.8)) * cos(cUv.y - sin(cUv.x * 1.1 - uTime * 1.4));
      float c2 = sin((cUv.x - cUv.y) * 1.4 - uTime * 1.3) * cos((cUv.x + cUv.y) * 1.2 + uTime * 1.6);
      float caustic = pow(clamp(0.5 + 0.25 * (c1 + c2), 0.0, 1.0), 3.2);
      float surfFade = exp(-viewDist * 0.12);
      hdrColor += vec3(0.14, 0.28, 0.26) * caustic * surfFade * (1.0 - uNightFactor * 0.8);
    }
  }

  // Apply dynamic eye-adaptation exposure
  vec3 exposed = max(vec3(0.0), hdrColor * uExposure);

  // ACES Filmic tone mapping with organic highlight rolloff
  vec3 mapped = acesFilmic(exposed);

  // Subtle cinematic split-toning (cool alpine shadows, warm sunlit highlights)
  float mappedLuma = luma709(mapped);
  vec3 shadowTint = mix(vec3(0.95, 0.995, 1.03), vec3(0.86, 0.94, 1.10), uNightFactor);
  shadowTint = mix(shadowTint, vec3(1.035, 0.985, 0.93), uGoldenFactor * 0.75);
  vec3 highlightTint = mix(vec3(1.025, 1.005, 0.975), vec3(1.06, 0.98, 0.89), uGoldenFactor);
  mapped *= mix(shadowTint, highlightTint, smoothstep(0.12, 0.78, mappedLuma));

  // Subtle gentle saturation & micro-contrast S-curve (photorealistic, never garish)
  mapped = clamp(mapped, 0.0, 1.0);
  vec3 srgb = linearToSRGB(mapped);

  // Convert mapped split-toned result cleanly in display space with gentle optical vignette
  vec2 centered = vUv * 2.0 - 1.0;
  float aspect = uResolution.x / max(uResolution.y, 1.0);
  float vigDist = length(vec2(centered.x * mix(0.85, 1.12, clamp(aspect - 1.0, 0.0, 1.0)), centered.y));
  float vignette = 1.0 - smoothstep(0.55, 1.55, vigDist) * 0.20;
  srgb *= vignette;

  // Subtle cozy golden edge comfort when warmed beside a campfire
  if (uFireWarmthRim > 0.001) {
    float rim = smoothstep(0.65, 1.45, vigDist) * uFireWarmthRim;
    srgb += vec3(0.11, 0.055, 0.015) * rim;
  }

  // Subtle freezing frost vignette when warmth < 28
  if (uFreezeFactor > 0.001) {
    float angle = atan(centered.y, centered.x);
    float cornerBias = pow(clamp(vigDist * 0.72, 0.0, 1.0), 1.55);
    float breath = 0.92 + 0.08 * sin(uTime * 2.1);
    float frostNoise = fbmHeat(vec2(angle * 4.5 + uTime * 0.04, vigDist * 6.2 - uTime * 0.03));
    float crystal = abs(sin(angle * 18.0 + frostNoise * 5.0) * cos(angle * 11.0 - frostNoise * 4.0));
    float frostEdge = smoothstep(0.32, 0.98, cornerBias * (0.85 + 0.35 * frostNoise)) * uFreezeFactor * breath;
    float iceRim = smoothstep(0.45, 0.92, frostEdge + crystal * 0.28 * uFreezeFactor) * uFreezeFactor;

    // Cool peripheral desaturation & pale alpine ice crystal border
    float gray = luma709(srgb);
    srgb = mix(srgb, mix(srgb, vec3(gray) * vec3(0.84, 0.94, 1.04), 0.42), frostEdge);
    vec3 frostColor = vec3(0.78, 0.91, 0.99);
    srgb = mix(srgb, frostColor, clamp(iceRim * 0.72, 0.0, 0.78));
  }

  gl_FragColor = vec4(clamp(srgb, 0.0, 1.0), 1.0);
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
  private maxSupportedHdrMsaa = 0;

  // Render targets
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

  // Fullscreen pass infrastructure
  private fsScene: THREE.Scene;
  private fsCamera: THREE.OrthographicCamera;
  private fsQuad: THREE.Mesh;

  // Pass materials
  private ssaoMat: THREE.ShaderMaterial;
  private bilateralBlurMat: THREE.ShaderMaterial;
  private godRaysMat: THREE.ShaderMaterial;
  private separableBlurMat: THREE.ShaderMaterial;
  private bloomExtractMat: THREE.ShaderMaterial;
  private compositeMat: THREE.ShaderMaterial;

  // Reusable math scratch vectors (zero per-frame GC pressure)
  private sunWorldPos = new THREE.Vector3();
  private camForward = new THREE.Vector3();
  private sunDirVec = new THREE.Vector3();

  // Dynamic eye-adaptation exposure state
  private currentExposure = 1.04;
  private lastFrameTime = 0;
  private elapsed = 0;

  // Tracked AO & God Ray strengths (smoothed smoothly to prevent popping)
  private smoothedAoStrength = 0.65;
  private smoothedGodRayStrength = 0.0;

  constructor(renderer: THREE.WebGLRenderer, width: number, height: number) {
    this.renderer = renderer;
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.pixelRatio = Math.min(renderer.getPixelRatio() || 1, 2.0);

    // Detect HDR HalfFloat and hardware MSAA support safely
    const gl = renderer.getContext();
    this.supportsHalfFloat = renderer.extensions.has('EXT_color_buffer_float');
    this.maxSupportedHdrMsaa = this.detectMaxHdrSamples(gl);

    this.fsScene = new THREE.Scene();
    this.fsCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const quadGeo = new THREE.PlaneGeometry(2, 2);
    this.fsQuad = new THREE.Mesh(quadGeo);
    this.fsQuad.frustumCulled = false;
    this.fsScene.add(this.fsQuad);

    // Build all post-processing shaders
    this.ssaoMat = this.createShaderMaterial(SSAO_FRAG, {
      tDepth: { value: null },
      uProjInv: { value: new THREE.Matrix4() },
      uTexelSize: { value: new THREE.Vector2(1 / this.width, 1 / this.height) },
      uNearFar: { value: new THREE.Vector2(0.1, 900) },
      uRadius: { value: 0.95 },
      uIntensity: { value: 0.85 },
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

    this.separableBlurMat = this.createShaderMaterial(SEPARABLE_BLUR_FRAG, {
      tInput: { value: null },
      uDirection: { value: new THREE.Vector2(1, 0) },
    });

    this.bloomExtractMat = this.createShaderMaterial(BLOOM_EXTRACT_FRAG, {
      tScene: { value: null },
      uTexelSize: { value: new THREE.Vector2(1 / this.width, 1 / this.height) },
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
      uResolution: { value: new THREE.Vector2(this.width, this.height) },
      uTexelSize: { value: new THREE.Vector2(1 / this.width, 1 / this.height) },
      uProjInv: { value: new THREE.Matrix4() },
      uCamWorld: { value: new THREE.Matrix4() },
      uCamPos: { value: new THREE.Vector3() },
      uNearFarX: { value: 0.1 },
      uNearFarY: { value: 900 },
      uAoEnabled: { value: 1.0 },
      uAoStrength: { value: 0.62 },
      uGodRaysEnabled: { value: 0.0 },
      uGodRaysColor: { value: new THREE.Vector3(1.0, 0.85, 0.62) },
      uBloomStrength: { value: 0.12 },
      uFxaaStrength: { value: 0.5 },
      uTime: { value: 0 },
      uExposure: { value: 1.04 },
      uWarmth: { value: 100.0 },
      uUnderwater: { value: 0.0 },
      uNightFactor: { value: 0.0 },
      uGoldenFactor: { value: 0.0 },
      uFreezeFactor: { value: 0.0 },
      uFireWarmthRim: { value: 0.0 },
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

  private detectMaxHdrSamples(gl: WebGLRenderingContext | WebGL2RenderingContext): number {
    if (typeof (gl as WebGL2RenderingContext).getInternalformatParameter !== 'function') {
      return 0;
    }
    const gl2 = gl as WebGL2RenderingContext;
    const internalFmt = this.supportsHalfFloat ? gl2.RGBA16F : gl2.RGBA8;
    try {
      const raw = gl2.getInternalformatParameter(gl2.RENDERBUFFER, internalFmt, gl2.SAMPLES) as Int32Array | null;
      if (!raw || raw.length === 0) return 0;
      let best = 0;
      for (let i = 0; i < raw.length; i++) {
        if (raw[i] <= 4 && raw[i] > best) best = raw[i];
      }
      return best;
    } catch {
      return 0;
    }
  }

  private getHdrType(): THREE.TextureDataType {
    return this.supportsHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;
  }

  private getDesiredMsaaSamples(): number {
    if (this.quality === 'balanced') return 0;
    if (this.maxSupportedHdrMsaa >= 4) return 4;
    if (this.maxSupportedHdrMsaa >= 2) return 2;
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
  }

  private allocateRenderTargets(): void {
    this.disposeRenderTargets();

    const rw = Math.max(1, Math.floor(this.width * this.pixelRatio));
    const rh = Math.max(1, Math.floor(this.height * this.pixelRatio));
    const hdrType = this.getHdrType();
    const msaaSamples = this.getDesiredMsaaSamples();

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
      samples: msaaSamples,
    });
    this.mainRT.texture.colorSpace = THREE.LinearSRGBColorSpace;

    // Verify MSAA + DepthTexture framebuffer completeness; fall back gracefully if driver dislikes it
    if (msaaSamples > 0) {
      try {
        const prev = this.renderer.getRenderTarget();
        this.renderer.setRenderTarget(this.mainRT);
        const gl = this.renderer.getContext();
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        this.renderer.setRenderTarget(prev);
        if (status !== gl.FRAMEBUFFER_COMPLETE) {
          this.mainRT.dispose();
          this.depthTexture.dispose();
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
            samples: 0,
          });
          this.mainRT.texture.colorSpace = THREE.LinearSRGBColorSpace;
          this.maxSupportedHdrMsaa = 0;
        }
      } catch {
        this.mainRT.samples = 0;
      }
    }

    const aoScale = this.quality === 'ultra' ? 1.0 : this.quality === 'high' ? 0.65 : 0.5;
    const aoW = Math.max(1, Math.floor(rw * aoScale));
    const aoH = Math.max(1, Math.floor(rh * aoScale));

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

    const grScale = this.quality === 'ultra' ? 0.5 : this.quality === 'high' ? 0.45 : 0.36;
    const grW = Math.max(1, Math.floor(rw * grScale));
    const grH = Math.max(1, Math.floor(rh * grScale));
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

    const blScale = 0.25;
    const blW = Math.max(1, Math.floor(rw * blScale));
    const blH = Math.max(1, Math.floor(rh * blScale));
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
    this.ssaoMat.uniforms.uTexelSize.value.set(texelX, texelY);
    this.bloomExtractMat.uniforms.uTexelSize.value.set(texelX, texelY);
    this.godRaysMat.uniforms.uAspect.value = rw / rh;
    this.compositeMat.uniforms.uResolution.value.set(rw, rh);
    this.compositeMat.uniforms.uTexelSize.value.set(texelX, texelY);
    this.compositeMat.uniforms.uFxaaStrength.value = this.mainRT.samples > 0 ? 0.22 : 0.62;
  }

  setSize(w: number, h: number, pixelRatio: number): void {
    this.width = Math.max(1, Math.floor(w));
    this.height = Math.max(1, Math.floor(h));
    this.pixelRatio = Math.max(0.5, Math.min(pixelRatio || 1, 2.0));
    this.allocateRenderTargets();
  }

  setQuality(preset: QualityPreset): void {
    if (this.quality === preset) return;
    this.quality = preset;
    this.allocateRenderTargets();
  }

  private renderPass(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null): void {
    this.fsQuad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.fsScene, this.fsCamera);
  }

  render(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    atmo: AtmosphereState,
    settings: GameSettings,
    firePositions: FirePositionEntry[],
    warmth = 100,
    exposureBias = 0
  ): void {
    const now = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameTime) / 1000));
    this.lastFrameTime = now;
    this.elapsed += dt;

    // Ensure camera matrices are strictly up-to-date before post projection math
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();

    // =========================================================================
    // PASS 1: Main HDR Scene Render (Linear space, NoToneMapping, HalfFloat + Depth)
    // =========================================================================
    const prevAutoClear = this.renderer.autoClear;
    this.renderer.autoClear = true;
    this.renderer.setRenderTarget(this.mainRT);
    this.renderer.clear(true, true, false);
    this.renderer.render(scene, camera);

    // =========================================================================
    // PASS 2: High-Quality Contact SSAO + Bilateral Depth-Aware Blur
    // =========================================================================
    const wantsAo = settings.ssaoEnabled && !atmo.isUnderwater;
    const targetAoStrength = wantsAo ? (this.quality === 'ultra' ? 0.72 : 0.64) : 0.0;
    this.smoothedAoStrength += (targetAoStrength - this.smoothedAoStrength) * Math.min(1, dt * 6.0);

    const aoActive = wantsAo || this.smoothedAoStrength > 0.01;
    if (aoActive) {
      this.ssaoMat.uniforms.tDepth.value = this.depthTexture;
      this.ssaoMat.uniforms.uProjInv.value.copy(camera.projectionMatrixInverse);
      this.ssaoMat.uniforms.uNearFar.value.set(camera.near, camera.far);
      this.ssaoMat.uniforms.uRadius.value = 0.92;
      this.ssaoMat.uniforms.uIntensity.value = 0.9;
      this.ssaoMat.uniforms.uTime.value = this.elapsed;
      this.renderPass(this.ssaoMat, this.aoRawRT);

      // Horizontal bilateral blur
      const aoW = this.aoRawRT.width;
      const aoH = this.aoRawRT.height;
      this.bilateralBlurMat.uniforms.tDepth.value = this.depthTexture;
      this.bilateralBlurMat.uniforms.uNearFar.value.set(camera.near, camera.far);
      this.bilateralBlurMat.uniforms.tAO.value = this.aoRawRT.texture;
      this.bilateralBlurMat.uniforms.uDirection.value.set(1 / aoW, 0);
      this.renderPass(this.bilateralBlurMat, this.aoTempRT);

      // Vertical bilateral blur
      this.bilateralBlurMat.uniforms.tAO.value = this.aoTempRT.texture;
      this.bilateralBlurMat.uniforms.uDirection.value.set(0, 1 / aoH);
      this.renderPass(this.bilateralBlurMat, this.aoBlurRT);
    }

    // =========================================================================
    // PASS 3: Volumetric Crepuscular God Rays (Radial Occlusion Raymarch + Blur)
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
        // Subtle & physical shafts: strongest at dawn/golden hour & crisp morning mist, gentle at noon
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
          0.22;
      } else if (atmo.isNight && atmo.sunElevation > 0.05) {
        // Very delicate silver moonbeams on clear/misty nights
        const cloudTransmittance = Math.max(0, 1.0 - atmo.cloudCover * 0.85);
        targetGodRays = 0.09 * cloudTransmittance * onScreenFade;
      }
    }
    this.smoothedGodRayStrength += (targetGodRays - this.smoothedGodRayStrength) * Math.min(1, dt * 5.0);

    const godRaysActive = this.smoothedGodRayStrength > 0.004;
    if (godRaysActive) {
      this.godRaysMat.uniforms.tScene.value = this.mainRT.texture;
      this.godRaysMat.uniforms.tDepth.value = this.depthTexture;
      this.godRaysMat.uniforms.uSunScreenPos.value.set(sunU, sunV);
      this.godRaysMat.uniforms.uStrength.value = this.smoothedGodRayStrength;
      this.godRaysMat.uniforms.uTime.value = this.elapsed;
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
    // PASS 4: Ultra-Restrained HDR Optical Micro-Gleam (flames & sun disc only)
    // =========================================================================
    const blW = this.bloomRawRT.width;
    const blH = this.bloomRawRT.height;
    this.bloomExtractMat.uniforms.tScene.value = this.mainRT.texture;
    this.renderPass(this.bloomExtractMat, this.bloomRawRT);

    this.separableBlurMat.uniforms.tInput.value = this.bloomRawRT.texture;
    this.separableBlurMat.uniforms.uDirection.value.set(1.6 / blW, 0);
    this.renderPass(this.separableBlurMat, this.bloomTempRT);

    this.separableBlurMat.uniforms.tInput.value = this.bloomTempRT.texture;
    this.separableBlurMat.uniforms.uDirection.value.set(0, 1.6 / blH);
    this.renderPass(this.separableBlurMat, this.bloomBlurRT);

    // =========================================================================
    // Dynamic Eye-Adaptation Exposure & Atmospheric Grading Parameters
    // =========================================================================
    let nearestFireNorm = 0;
    const activeFires: FirePositionEntry[] = [];
    const firePosUniforms = this.compositeMat.uniforms.uFirePos.value as THREE.Vector3[];
    const fireIntUniforms = this.compositeMat.uniforms.uFireIntensity.value as number[];

    const camPos = camera.position;
    for (let i = 0; i < MAX_FIRES; i++) {
      if (i < firePositions.length) {
        const fp = firePositions[i];
        firePosUniforms[i].set(fp.pos.x, fp.pos.y, fp.pos.z);
        fireIntUniforms[i] = Math.max(0, fp.intensity);
        activeFires.push(fp);
        const d = Math.hypot(fp.pos.x - camPos.x, fp.pos.y - camPos.y, fp.pos.z - camPos.z);
        if (d < 14 && fp.intensity > 0.05) {
          const prox = (1 - d / 14) * Math.min(1, fp.intensity);
          if (prox > nearestFireNorm) nearestFireNorm = prox;
        }
      } else {
        firePosUniforms[i].set(0, -999, 0);
        fireIntUniforms[i] = 0;
      }
    }

    let targetExposure = 1.22;
    if (atmo.isUnderwater) {
      targetExposure = 1.38;
    } else if (atmo.isNight) {
      // Moonlit night: readable atmospheric blue-silver, subtly dimmer right next to a bright campfire
      targetExposure = 1.52 - nearestFireNorm * 0.28;
    } else {
      // Daylight / Dawn / Golden Hour / Rain calibrated to SkyWeatherSystem physical light intensities
      const dayBase = 1.14 + (1 - Math.min(1, atmo.sunIntensity / 3.0)) * 0.28;
      const cloudComp = atmo.cloudCover * 0.18;
      const rainComp = atmo.rainIntensity * 0.16;
      const fireComp = nearestFireNorm * 0.14;
      targetExposure = dayBase + cloudComp + rainComp - fireComp;
    }
    targetExposure = Math.max(0.72, Math.min(1.95, targetExposure * (1 + exposureBias * 0.55)));

    // Asymmetric human eye dark/bright adaptation
    const adaptRate = targetExposure < this.currentExposure ? 2.1 : 1.05;
    this.currentExposure += (targetExposure - this.currentExposure) * Math.min(1, dt * adaptRate);

    const isGolden =
      !atmo.isNight &&
      ((atmo.timeOfDay >= 5.5 && atmo.timeOfDay <= 7.8) ||
        (atmo.timeOfDay >= 16.1 && atmo.timeOfDay <= 19.4));
    const goldenFactor = isGolden
      ? 1.0 - Math.min(1, Math.abs(atmo.sunElevation - 0.16) / 0.35)
      : 0.0;
    const nightFactor = atmo.isNight ? 1.0 : Math.max(0, 1.0 - Math.max(0, atmo.sunElevation) / 0.18);

    const freezeFactor = warmth < 28 ? Math.min(1, (28 - warmth) / 28) : 0;
    const fireWarmthRim =
      warmth > 60 && nearestFireNorm > 0.05
        ? Math.min(1, ((warmth - 60) / 40) * nearestFireNorm * 1.15)
        : 0;

    // =========================================================================
    // PASS 5: Final Composite Pass -> Screen
    // =========================================================================
    const cu = this.compositeMat.uniforms;
    cu.tScene.value = this.mainRT.texture;
    cu.tDepth.value = this.depthTexture;
    cu.tAO.value = this.aoBlurRT.texture;
    cu.tGodRays.value = this.godRaysFinalRT.texture;
    cu.tBloom.value = this.bloomBlurRT.texture;
    cu.uProjInv.value.copy(camera.projectionMatrixInverse);
    cu.uCamWorld.value.copy(camera.matrixWorld);
    cu.uCamPos.value.copy(camera.position);
    cu.uNearFarX.value = camera.near;
    cu.uNearFarY.value = camera.far;

    cu.uAoEnabled.value = aoActive ? 1.0 : 0.0;
    cu.uAoStrength.value = this.smoothedAoStrength;
    cu.uGodRaysEnabled.value = godRaysActive ? 1.0 : 0.0;
    if (atmo.isNight) {
      cu.uGodRaysColor.value.set(0.55, 0.72, 1.0);
    } else {
      cu.uGodRaysColor.value.set(
        atmo.sunColor[0] * 1.05,
        atmo.sunColor[1] * 0.92,
        atmo.sunColor[2] * 0.74
      );
    }
    cu.uBloomStrength.value = this.supportsHalfFloat ? 0.12 : 0.0;
    cu.uTime.value = this.elapsed;
    cu.uExposure.value = this.currentExposure;
    cu.uWarmth.value = warmth;
    cu.uUnderwater.value = atmo.isUnderwater ? 1.0 : 0.0;
    cu.uNightFactor.value = nightFactor;
    cu.uGoldenFactor.value = goldenFactor;
    cu.uFreezeFactor.value = freezeFactor;
    cu.uFireWarmthRim.value = fireWarmthRim;
    cu.uFireCount.value = activeFires.length;

    this.renderPass(this.compositeMat, null);
    this.renderer.autoClear = prevAutoClear;
  }

  dispose(): void {
    this.disposeRenderTargets();
    this.fsQuad.geometry.dispose();
    this.ssaoMat.dispose();
    this.bilateralBlurMat.dispose();
    this.godRaysMat.dispose();
    this.separableBlurMat.dispose();
    this.bloomExtractMat.dispose();
    this.compositeMat.dispose();
  }
}
