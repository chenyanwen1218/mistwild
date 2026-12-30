import * as THREE from 'three';
import {
  AtmosphereState,
  PlayerTransform,
  ToolSlot,
} from '../types/game';

function createProceduralTexture(
  size: number,
  draw: (ctx: CanvasRenderingContext2D, size: number) => void,
  srgb = true
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  draw(ctx, size);
  const tex = new THREE.CanvasTexture(c);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function createWoodGrainTextures(): { albedo: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 256;
  let seed = 4019;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const albedo = createProceduralTexture(size, (ctx) => {
    ctx.fillStyle = '#7b5738';
    ctx.fillRect(0, 0, size, size);
    for (let y = 0; y < size; y++) {
      const wave = Math.sin(y * 0.14) * 8 + Math.sin(y * 0.045) * 14;
      const shade = 0.78 + Math.sin((y + wave) * 0.25) * 0.14 + (rand() - 0.5) * 0.1;
      const r = Math.min(255, Math.floor(128 * shade));
      const g = Math.min(255, Math.floor(88 * shade));
      const b = Math.min(255, Math.floor(56 * shade));
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(0, y, size, 2);
    }
    // Subtle wood fibers
    for (let i = 0; i < 160; i++) {
      ctx.fillStyle = `rgba(45,28,15,${0.15 + rand() * 0.25})`;
      ctx.fillRect(rand() * size, rand() * size, 24 + rand() * 64, 1 + rand() * 1.5);
    }
  }, true);

  const bump = createProceduralTexture(size, (ctx) => {
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, size, size);
    for (let y = 0; y < size; y++) {
      const v = Math.floor(128 + Math.sin(y * 0.22 + Math.sin(y * 0.05) * 5) * 45);
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(0, y, size, 2);
    }
  }, false);

  return { albedo, bump };
}

function createKnappedFlintTexture(): THREE.CanvasTexture {
  const size = 256;
  let seed = 9203;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  return createProceduralTexture(size, (ctx) => {
    ctx.fillStyle = '#353b42';
    ctx.fillRect(0, 0, size, size);
    // Faceted conchoidal flint fractures with glossy dark slate-grey edges
    for (let i = 0; i < 65; i++) {
      const cx = rand() * size;
      const cy = rand() * size;
      const r = 14 + rand() * 36;
      const tone = 34 + Math.floor(rand() * 48);
      ctx.fillStyle = `rgb(${tone},${tone + 4},${tone + 10})`;
      ctx.beginPath();
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * Math.PI * 2 + rand() * 0.4;
        const px = cx + Math.cos(a) * r * (0.6 + rand() * 0.5);
        const py = cy + Math.sin(a) * r * (0.6 + rand() * 0.5);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = `rgba(155,168,182,${0.16 + rand() * 0.18})`;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
  }, true);
}

function createWovenFabricTexture(baseHex: string, stripeHex: string): THREE.CanvasTexture {
  const size = 256;
  return createProceduralTexture(size, (ctx) => {
    ctx.fillStyle = baseHex;
    ctx.fillRect(0, 0, size, size);
    for (let y = 0; y < size; y += 4) {
      ctx.fillStyle = y % 8 === 0 ? stripeHex : 'rgba(0,0,0,0.12)';
      ctx.fillRect(0, y, size, 2);
    }
    for (let x = 0; x < size; x += 4) {
      ctx.fillStyle = x % 8 === 0 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.14)';
      ctx.fillRect(x, 0, 2, size);
    }
  }, true);
}

function createLeatherTexture(): THREE.CanvasTexture {
  const size = 256;
  let seed = 6137;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  return createProceduralTexture(size, (ctx) => {
    ctx.fillStyle = '#5e3d28';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 650; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const r = 1 + rand() * 4;
      const dark = rand() > 0.5;
      ctx.fillStyle = dark ? 'rgba(32,18,10,0.22)' : 'rgba(125,84,55,0.18)';
      ctx.fillRect(x, y, r, r);
    }
    // Subtle saddle stitch line
    ctx.strokeStyle = 'rgba(195,165,120,0.45)';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 6]);
    ctx.strokeRect(12, 12, size - 24, size - 24);
  }, true);
}

export class FirstPersonTools {
  public group: THREE.Group;

  private equipped: ToolSlot = 'hands';
  private equipBlend = 1.0;
  private bowDraw = 0.0;
  private smoothBowDraw = 0.0;

  // Action animation timers (0..1 normalized progress)
  private swingTimer = 0;
  private useTimer = 0;
  private placeTimer = 0;
  private torchIgnitePulse = 0;

  // Articulated root rigs
  private rightArmRig = new THREE.Group();
  private leftArmRig = new THREE.Group();
  private rightHandModel = new THREE.Group();
  private leftHandModel = new THREE.Group();

  // Individual tool models attached to right/left hand sockets
  private axeRig = new THREE.Group();
  private bowRig = new THREE.Group();
  private bowUpperLimb: THREE.Mesh;
  private bowLowerLimb: THREE.Mesh;
  private bowStringUpper: THREE.Line;
  private bowStringLower: THREE.Line;
  private bowArrowGroup = new THREE.Group();

  private torchRig = new THREE.Group();
  private torchFlameGroup = new THREE.Group();
  private torchFlameOuter: THREE.Mesh;
  private torchFlameInner: THREE.Mesh;
  private torchEmberLight: THREE.PointLight;
  private torchSparks: THREE.Points;

  private canteenRig = new THREE.Group();

  // Shared materials
  private sleeveMat: THREE.MeshStandardMaterial;
  private cuffMat: THREE.MeshStandardMaterial;
  private gloveMat: THREE.MeshStandardMaterial;
  private skinMat: THREE.MeshStandardMaterial;
  private woodMat: THREE.MeshStandardMaterial;
  private darkWoodMat: THREE.MeshStandardMaterial;
  private flintMat: THREE.MeshStandardMaterial;
  private leatherMat: THREE.MeshStandardMaterial;
  private hempMat: THREE.MeshStandardMaterial;
  private flameUniforms: {
    uTime: { value: number };
    uWind: { value: number };
  };
  private torchSparkPositions: Float32Array;

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'FirstPersonTools';

    // Build rich tactile PBR materials for alpine expedition gear
    const woodTex = createWoodGrainTextures();
    const flintTex = createKnappedFlintTexture();
    const sleeveTex = createWovenFabricTexture('#3a4c3d', '#2d3c30');
    const leatherTex = createLeatherTexture();
    const cuffTex = createWovenFabricTexture('#4e4133', '#392f25');

    this.sleeveMat = new THREE.MeshStandardMaterial({
      map: sleeveTex,
      roughness: 0.92,
      metalness: 0.0,
    });
    this.cuffMat = new THREE.MeshStandardMaterial({
      map: cuffTex,
      roughness: 0.95,
    });
    this.gloveMat = new THREE.MeshStandardMaterial({
      map: leatherTex,
      color: new THREE.Color(0xb0947e),
      roughness: 0.86,
    });
    this.skinMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xc7987a),
      roughness: 0.78,
    });
    this.woodMat = new THREE.MeshStandardMaterial({
      map: woodTex.albedo,
      bumpMap: woodTex.bump,
      bumpScale: 0.012,
      roughness: 0.82,
    });
    this.darkWoodMat = new THREE.MeshStandardMaterial({
      map: woodTex.albedo,
      color: new THREE.Color(0x8f765e),
      roughness: 0.88,
    });
    this.flintMat = new THREE.MeshStandardMaterial({
      map: flintTex,
      roughness: 0.34,
      metalness: 0.14,
    });
    this.leatherMat = new THREE.MeshStandardMaterial({
      map: leatherTex,
      roughness: 0.84,
    });
    this.hempMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xb7a284),
      roughness: 0.94,
    });

    // Assemble articulated right & left expedition sleeves + gloved hands
    this.buildExpeditionArm(this.rightHandModel, true);
    this.buildExpeditionArm(this.leftHandModel, false);
    this.rightArmRig.add(this.rightHandModel);
    this.leftArmRig.add(this.leftHandModel);
    this.group.add(this.rightArmRig, this.leftArmRig);

    // 1. Flint & Hardwood Handaxe
    this.buildHandaxe();

    // 2. Curved Recurve Hunting Bow + bending limbs + dynamic bowstring + nocked arrow
    const bowParts = this.buildHuntingBow();
    this.bowUpperLimb = bowParts.upperLimb;
    this.bowLowerLimb = bowParts.lowerLimb;
    this.bowStringUpper = bowParts.stringUpper;
    this.bowStringLower = bowParts.stringLower;

    // 3. Glowing Pine-Resin Torch + animated volumetric flame + PointLight + sparks
    const torchParts = this.buildPineResinTorch();
    this.torchFlameOuter = torchParts.flameOuter;
    this.torchFlameInner = torchParts.flameInner;
    this.torchEmberLight = torchParts.light;
    this.torchSparks = torchParts.sparks;
    this.torchSparkPositions = new Float32Array(this.torchSparks.geometry.attributes.position.array as Float32Array);
    this.flameUniforms = torchParts.flameUniforms;

    // 4. Crafted Expedition Canteen
    this.buildCanteen();

    // Attach all tools to right hand (bow attaches to left hand!)
    this.rightHandModel.add(this.axeRig, this.torchRig, this.canteenRig);
    this.leftHandModel.add(this.bowRig);

    // Sleek natural AAA first-person proportions (never oversized or blocking center view!)
    this.rightArmRig.scale.setScalar(0.76);
    this.leftArmRig.scale.setScalar(0.76);

    // Subtle dedicated soft fill light attached to camera tools so dark-side hand detail stays readable
    const fpFill = new THREE.DirectionalLight(0xdce6f0, 0.28);
    fpFill.position.set(0.5, 1.0, 0.6);
    this.group.add(fpFill);

    // Enforce strict single-tool visibility right on construction
    this.applyToolVisibility('hands');
  }

  private applyToolVisibility(slot: ToolSlot): void {
    this.axeRig.visible = slot === 'axe';
    this.bowRig.visible = slot === 'bow';
    this.torchRig.visible = slot === 'torch';
    this.canteenRig.visible = slot === 'canteen';
    this.torchEmberLight.visible = slot === 'torch';
  }

  private buildExpeditionArm(target: THREE.Group, isRight: boolean): void {
    const dir = isRight ? 1 : -1;

    // Forearm expedition wool/canvas jacket sleeve extending cleanly back toward bottom screen corner
    const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.062, 0.34, 12), this.sleeveMat);
    sleeve.rotation.x = Math.PI * 0.42;
    sleeve.rotation.z = dir * 0.14;
    sleeve.position.set(dir * 0.035, -0.07, 0.15);

    // Ribbed weatherproof wrist cuff
    const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.043, 0.048, 0.065, 12), this.cuffMat);
    cuff.rotation.x = Math.PI * 0.42;
    cuff.rotation.z = dir * 0.14;
    cuff.position.set(dir * 0.012, -0.022, 0.028);

    // Gloved palm & wrist
    const palm = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.042, 0.105), this.gloveMat);
    palm.position.set(0, 0, -0.032);

    const knucklePad = new THREE.Mesh(new THREE.BoxGeometry(0.074, 0.02, 0.052), this.leatherMat);
    knucklePad.position.set(0, 0.022, -0.052);

    // Curled fingers (fingerless alpine expedition glove tips showing weathered fingertips)
    const fingerGroup = new THREE.Group();
    for (let i = 0; i < 4; i++) {
      const fx = -0.026 + i * 0.0175;
      const segBase = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.022, 0.042), this.gloveMat);
      segBase.position.set(fx, -0.004, -0.086);
      const segTip = new THREE.Mesh(new THREE.CapsuleGeometry(0.0075, 0.022, 4, 6), this.skinMat);
      segTip.rotation.x = Math.PI * 0.45;
      segTip.position.set(fx, -0.022, -0.105);
      fingerGroup.add(segBase, segTip);
    }

    // Articulated thumb
    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.011, 0.042, 4, 7), this.gloveMat);
    thumb.rotation.set(0.35, dir * 0.55, dir * 0.2);
    thumb.position.set(-dir * 0.042, 0.005, -0.046);

    target.add(sleeve, cuff, palm, knucklePad, fingerGroup, thumb);
  }

  private buildHandaxe(): void {
    // Contoured ergonomic ash/hickory hardwood haft
    const haftCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, -0.14, 0.04),
      new THREE.Vector3(0, -0.02, 0.0),
      new THREE.Vector3(0, 0.11, -0.025),
      new THREE.Vector3(0, 0.21, -0.055),
    ]);
    const haftGeo = new THREE.TubeGeometry(haftCurve, 14, 0.019, 8, false);
    const haft = new THREE.Mesh(haftGeo, this.woodMat);
    haft.castShadow = true;

    // Rawhide cord grip wraps along handle
    for (let i = 0; i < 6; i++) {
      const wrap = new THREE.Mesh(new THREE.TorusGeometry(0.022, 0.005, 6, 12), this.hempMat);
      wrap.rotation.x = Math.PI / 2;
      wrap.position.set(0, -0.06 + i * 0.022, 0.015 - i * 0.004);
      this.axeRig.add(wrap);
    }

    // Sculpted knapped alpine flint wedge lashed into notched hardwood head
    const headCore = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.085, 0.078), this.darkWoodMat);
    headCore.position.set(0, 0.205, -0.058);
    headCore.rotation.x = -0.22;

    // Tapered knapped flint blade bit jutting forward-left
    const bladeShape = new THREE.Shape();
    bladeShape.moveTo(0, -0.052);
    bladeShape.lineTo(0.09, -0.068);
    bladeShape.lineTo(0.135, -0.048);
    bladeShape.lineTo(0.145, 0.002);
    bladeShape.lineTo(0.13, 0.052);
    bladeShape.lineTo(0.085, 0.064);
    bladeShape.lineTo(0, 0.048);
    bladeShape.closePath();

    const bladeGeo = new THREE.ExtrudeGeometry(bladeShape, {
      depth: 0.028,
      bevelEnabled: true,
      bevelThickness: 0.008,
      bevelSize: 0.007,
      bevelSegments: 2,
    });
    bladeGeo.center();
    const blade = new THREE.Mesh(bladeGeo, this.flintMat);
    blade.position.set(-0.068, 0.202, -0.062);
    blade.rotation.y = Math.PI * 0.5;
    blade.rotation.z = 0.14;
    blade.castShadow = true;

    // Fine knapped stone cutting edge bevel sheen
    const edgeAccent = new THREE.Mesh(
      new THREE.BoxGeometry(0.012, 0.115, 0.056),
      new THREE.MeshStandardMaterial({ color: 0x6a7885, roughness: 0.18, metalness: 0.22 })
    );
    edgeAccent.position.set(-0.13, 0.202, -0.062);
    edgeAccent.rotation.z = 0.12;

    // Crossed sinew lashing securing flint head to hardwood haft
    for (let i = 0; i < 4; i++) {
      const lashing = new THREE.Mesh(new THREE.TorusGeometry(0.034, 0.0065, 6, 14), this.hempMat);
      lashing.position.set(0, 0.175 + i * 0.019, -0.055);
      lashing.rotation.y = 0.25;
      lashing.rotation.z = i % 2 === 0 ? 0.18 : -0.18;
      this.axeRig.add(lashing);
    }

    this.axeRig.add(haft, headCore, blade, edgeAccent);
    this.axeRig.position.set(-0.01, -0.01, -0.07);
    this.axeRig.rotation.set(0.12, 0.08, -0.18);
  }

  private buildHuntingBow(): {
    upperLimb: THREE.Mesh;
    lowerLimb: THREE.Mesh;
    stringUpper: THREE.Line;
    stringLower: THREE.Line;
  } {
    // Laminated leather-wrapped central riser grip
    const riser = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.022, 0.22, 10), this.leatherMat);
    this.bowRig.add(riser);

    // Upper & lower sculpted recurve wooden limbs (sleek graceful recurve proportion!)
    const makeLimb = (signY: number): THREE.Mesh => {
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0, signY * 0.16, -0.02),
        new THREE.Vector3(0, signY * 0.34, -0.052),
        new THREE.Vector3(0, signY * 0.48, 0.032), // Classic recurve forward flick!
      ]);
      const geo = new THREE.TubeGeometry(curve, 16, 0.013, 6, false);
      geo.scale(1.32, 1.0, 0.62);
      const mesh = new THREE.Mesh(geo, this.woodMat);
      mesh.position.set(0, signY * 0.095, 0);
      return mesh;
    };

    const upperLimb = makeLimb(1);
    const lowerLimb = makeLimb(-1);
    this.bowRig.add(upperLimb, lowerLimb);

    // Bowstring (two taut hemp/parchment lines meeting at the nock point!)
    const stringMat = new THREE.LineBasicMaterial({ color: 0xe4dac4 });
    const stringUpperGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0.575, 0.055),
      new THREE.Vector3(0, 0.045, 0.085),
    ]);
    const stringLowerGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, -0.575, 0.055),
      new THREE.Vector3(0, 0.045, 0.085),
    ]);
    const stringUpper = new THREE.Line(stringUpperGeo, stringMat);
    const stringLower = new THREE.Line(stringLowerGeo, stringMat);
    this.bowRig.add(stringUpper, stringLower);

    // Nocked hunting arrow (wooden shaft + knapped flint broadhead + feathered fletching)
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.52, 6), this.woodMat);
    shaft.rotation.x = Math.PI / 2;

    const arrowHead = new THREE.Mesh(new THREE.ConeGeometry(0.016, 0.062, 4), this.flintMat);
    arrowHead.rotation.x = -Math.PI / 2;
    arrowHead.position.z = -0.29;

    const fletchMat = new THREE.MeshStandardMaterial({ color: 0xd9d2c3, roughness: 0.92, side: THREE.DoubleSide });
    for (let i = 0; i < 3; i++) {
      const f = new THREE.Mesh(new THREE.PlaneGeometry(0.024, 0.095), fletchMat);
      f.position.z = 0.19;
      f.rotation.z = (i * Math.PI * 2) / 3;
      f.position.x = Math.cos((i * Math.PI * 2) / 3) * 0.012;
      f.position.y = Math.sin((i * Math.PI * 2) / 3) * 0.012;
      this.bowArrowGroup.add(f);
    }
    this.bowArrowGroup.add(shaft, arrowHead);
    this.bowArrowGroup.position.set(0, 0.045, -0.19);
    this.bowArrowGroup.visible = false;
    this.bowRig.add(this.bowArrowGroup);

    // Diagonal arrow rest ledge on riser
    const rest = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.014, 0.024), this.darkWoodMat);
    rest.position.set(0.014, 0.045, 0);
    this.bowRig.add(rest);

    this.bowRig.position.set(0.01, 0.02, -0.07);
    this.bowRig.rotation.set(0.06, -0.14, 0.08);

    return { upperLimb, lowerLimb, stringUpper, stringLower };
  }

  private buildPineResinTorch(): {
    flameOuter: THREE.Mesh;
    flameInner: THREE.Mesh;
    light: THREE.PointLight;
    sparks: THREE.Points;
    flameUniforms: { uTime: { value: number }; uWind: { value: number } };
  } {
    // Rough pine branch torch shaft
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.017, 0.58, 8), this.darkWoodMat);
    shaft.position.set(0, 0.14, -0.04);

    // Pitch-soaked wrapped pine-resin crown head
    const pitchHead = new THREE.Mesh(
      new THREE.CylinderGeometry(0.044, 0.03, 0.16, 10),
      new THREE.MeshStandardMaterial({ color: 0x261b14, roughness: 0.96 })
    );
    pitchHead.position.set(0, 0.44, -0.04);

    // Glowing ember cracks inside torch head
    const emberCore = new THREE.Mesh(
      new THREE.SphereGeometry(0.042, 8, 8),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(3.6, 1.15, 0.18) })
    );
    emberCore.scale.set(1.0, 1.3, 1.0);
    emberCore.position.set(0, 0.49, -0.04);

    // Hemp pitch wraps
    for (let i = 0; i < 4; i++) {
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.036, 0.008, 5, 10), this.hempMat);
      band.rotation.x = Math.PI / 2;
      band.position.set(0, 0.39 + i * 0.032, -0.04);
      this.torchRig.add(band);
    }

    // Volumetric animated GLSL torch flame tongues (outer amber-orange + inner white-gold core)
    const flameUniforms = {
      uTime: { value: 0 },
      uWind: { value: 0 },
    };
    const flameVert = /* glsl */ `
      varying vec2 vUv;
      uniform float uTime;
      void main() {
        vUv = uv;
        vec3 pos = position;
        float h = clamp((pos.y + 0.14) / 0.32, 0.0, 1.0);
        float flicker = sin(uTime * 15.0 + pos.x * 16.0) * 0.025 * h
                      + cos(uTime * 21.0 + pos.z * 14.0) * 0.018 * h;
        pos.x += flicker;
        pos.z += flicker * 0.6;
        pos.y *= 0.94 + sin(uTime * 17.0) * 0.08;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
      }
    `;
    const makeFlameMat = (core: boolean) =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: flameUniforms.uTime,
          uWind: flameUniforms.uWind,
          uCore: { value: core ? 1.0 : 0.0 },
        },
        vertexShader: flameVert,
        fragmentShader: /* glsl */ `
          varying vec2 vUv;
          uniform float uTime;
          uniform float uCore;
          void main() {
            float y = vUv.y;
            float edge = sin(vUv.x * 3.1415926);
            float alpha = smoothstep(0.0, 0.22, y) * (1.0 - smoothstep(0.18, 1.0, y)) * edge;
            vec3 outerCol = mix(vec3(3.4, 0.95, 0.14), vec3(2.2, 0.35, 0.04), y);
            vec3 innerCol = mix(vec3(4.4, 3.1, 1.25), vec3(3.8, 1.75, 0.35), y);
            vec3 col = mix(outerCol, innerCol, uCore);
            gl_FragColor = vec4(col, alpha * (0.78 + uCore * 0.22));
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        toneMapped: false,
      });

    const flameGeo = new THREE.ConeGeometry(0.068, 0.30, 8, 4, true);
    flameGeo.translate(0, 0.14, 0);
    const flameOuter = new THREE.Mesh(flameGeo, makeFlameMat(false));
    flameOuter.position.set(0, 0.50, -0.04);
    const flameInner = new THREE.Mesh(flameGeo, makeFlameMat(true));
    flameInner.scale.set(0.58, 0.74, 0.58);
    flameInner.position.set(0, 0.49, -0.04);
    this.torchFlameGroup.add(flameOuter, flameInner, emberCore);

    // Subtle rising ember sparks above torch
    const sparkCount = 16;
    const sparkPos = new Float32Array(sparkCount * 3);
    for (let i = 0; i < sparkCount; i++) {
      sparkPos[i * 3] = (Math.random() - 0.5) * 0.06;
      sparkPos[i * 3 + 1] = 0.54 + Math.random() * 0.24;
      sparkPos[i * 3 + 2] = -0.04 + (Math.random() - 0.5) * 0.06;
    }
    const sparkGeo = new THREE.BufferGeometry();
    sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3));
    const sparks = new THREE.Points(
      sparkGeo,
      new THREE.PointsMaterial({
        color: new THREE.Color(3.5, 1.8, 0.4),
        size: 0.018,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );

    // Dynamic flickering warm PointLight attached near flame crown
    const light = new THREE.PointLight(0xff8d38, 4.2, 22, 1.65);
    light.position.set(0, 0.62, -0.08);
    light.castShadow = false; // Keep crisp 60fps; world fires cast shadows

    this.torchRig.add(shaft, pitchHead, this.torchFlameGroup, sparks, light);
    this.torchRig.position.set(-0.01, -0.02, -0.06);
    this.torchRig.rotation.set(0.06, 0.0, -0.1);

    return { flameOuter, flameInner, light, sparks, flameUniforms };
  }

  private buildCanteen(): void {
    // Sculpted compact oval expedition canteen wrapped in stitched rawhide & carrying strap
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.084, 16, 12), this.leatherMat);
    body.scale.set(1.16, 1.24, 0.6);

    // Wooden pine collar & carved stopper
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.028, 0.046, 10), this.darkWoodMat);
    neck.position.set(0, 0.118, 0);
    const stopper = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.021, 0.032, 10), this.woodMat);
    stopper.position.set(0, 0.148, 0);

    // Embossed cross-stitched hemp harness bands around canteen
    const strapV = new THREE.Mesh(new THREE.TorusGeometry(0.084, 0.0075, 6, 18), this.hempMat);
    strapV.scale.set(1.16, 1.22, 0.62);
    const strapH = new THREE.Mesh(new THREE.TorusGeometry(0.084, 0.0075, 6, 18), this.hempMat);
    strapH.rotation.y = Math.PI / 2;
    strapH.scale.set(0.62, 1.22, 1.16);

    this.canteenRig.add(body, neck, stopper, strapV, strapH);
    this.canteenRig.position.set(-0.02, 0.0, -0.07);
    this.canteenRig.rotation.set(0.1, 0.15, 0.05);
  }

  public setEquipped(slot: ToolSlot): void {
    if (this.equipped === slot) {
      this.applyToolVisibility(slot);
      return;
    }
    this.equipped = slot;
    this.equipBlend = 0.0; // Smooth raise animation when switching tools!
    this.applyToolVisibility(slot);
  }

  public setBowDraw(amount: number): void {
    this.bowDraw = Math.max(0, Math.min(1, amount));
  }

  public triggerSwing(): void {
    this.swingTimer = 1.0;
  }

  public triggerUse(): void {
    this.useTimer = 1.0;
  }

  public triggerPlace(): void {
    this.placeTimer = 1.0;
  }

  public update(
    dt: number,
    elapsed: number,
    player: PlayerTransform,
    atmo: AtmosphereState,
    torchLit: boolean
  ): void {
    // Smooth equip raise
    this.equipBlend = Math.min(1, this.equipBlend + dt * 4.8);
    const easeEquip = 1 - Math.pow(1 - this.equipBlend, 3);

    // Advance action curves
    if (this.swingTimer > 0) this.swingTimer = Math.max(0, this.swingTimer - dt * 2.35);
    if (this.useTimer > 0) this.useTimer = Math.max(0, this.useTimer - dt * 1.85);
    if (this.placeTimer > 0) this.placeTimer = Math.max(0, this.placeTimer - dt * 2.2);

    this.smoothBowDraw += (this.bowDraw - this.smoothBowDraw) * Math.min(1, dt * 12.0);

    // Breathing micro-sway & walk/sprint stride bob synced to PhysicsController bobPhase
    const speedNorm = Math.min(1, player.speed / 6.5);
    const bobAmp = player.grounded && player.speed > 0.15 ? (player.sprinting ? 1.55 : player.crouching ? 0.45 : 0.95) : 0.0;
    const phase = player.bobPhase;
    const bobX = Math.cos(phase) * 0.011 * bobAmp;
    const bobY = Math.abs(Math.sin(phase)) * -0.013 * bobAmp;
    const breathX = Math.sin(elapsed * 1.45) * 0.0032;
    const breathY = Math.sin(elapsed * 2.1) * 0.0038;
    const landDip = Math.max(0, player.landingImpact) * 0.045;
    const leanOffset = player.lean * 0.018;

    // Enforce strict single-tool visibility every frame
    this.applyToolVisibility(this.equipped);

    // Base resting anchor positions in camera-local space (clean lower foreground, unobstructed center!)
    let rX = 0.28;
    let rY = -0.285;
    let rZ = -0.45;
    let rRotX = 0.14;
    let rRotY = -0.14;
    let rRotZ = 0.04;

    let lX = -0.29;
    let lY = -0.30;
    let lZ = -0.46;
    let lRotX = 0.14;
    let lRotY = 0.16;
    let lRotZ = -0.06;
    let leftVisible = false;

    // Equip raise transition offset
    const equipDrop = (1 - easeEquip) * -0.22;

    if (this.equipped === 'axe') {
      rX = 0.29;
      rY = -0.275;
      rZ = -0.45;
      rRotX = 0.16;
      rRotY = -0.18;
      rRotZ = -0.14;

      // Authentic handaxe anticipation -> overhead diagonal strike -> follow-through recovery!
      if (this.swingTimer > 0) {
        const t = 1 - this.swingTimer; // 0 -> 1
        let swingCurve: number;
        if (t < 0.28) {
          // Wind-up anticipation pull back & up
          const p = t / 0.28;
          swingCurve = -Math.sin(p * Math.PI * 0.5);
        } else if (t < 0.58) {
          // Crisp heavy chop strike forward & down-left
          const p = (t - 0.28) / 0.3;
          swingCurve = -1 + p * 2.45;
        } else {
          // Natural recovery back to ready guard
          const p = (t - 0.58) / 0.42;
          swingCurve = 1.45 * (1 - p) * (1 - p);
        }

        rX -= swingCurve * 0.19;
        rY += Math.abs(swingCurve) * 0.075 - swingCurve * 0.11;
        rZ -= swingCurve * 0.14;
        rRotX -= swingCurve * 1.15;
        rRotY += swingCurve * 0.45;
        rRotZ += swingCurve * 0.72;
      }
    } else if (this.equipped === 'bow') {
      // Left arm holds recurve bow gracefully in left third; right arm draws string back toward cheek!
      leftVisible = true;
      const d = this.smoothBowDraw;

      lX = -0.27 + d * 0.15;
      lY = -0.21 + d * 0.095;
      lZ = -0.56 + d * 0.04;
      lRotX = 0.03 - d * 0.04;
      lRotY = 0.22 - d * 0.2;
      lRotZ = 0.06;

      // Right hand pulls bowstring smoothly back toward cheek as draw approaches 1.0
      rX = 0.16 - d * 0.2;
      rY = -0.24 + d * 0.14;
      rZ = -0.43 + d * 0.1;
      rRotX = 0.06;
      rRotY = -0.45 - d * 0.32;
      rRotZ = 0.18;

      // Bow release twang recoil
      if (this.swingTimer > 0) {
        const twang = Math.sin((1 - this.swingTimer) * Math.PI * 2.5) * this.swingTimer;
        lZ += twang * 0.025;
        lRotX += twang * 0.08;
        rZ += this.swingTimer * 0.045;
      }

      // Physically flex upper & lower recurve bow limbs inward under tension!
      const flex = d * 0.24;
      this.bowUpperLimb.rotation.x = flex;
      this.bowLowerLimb.rotation.x = -flex;

      // Compute exact 3D limb tip world-in-bowRig coordinates & dynamically update bowstring + nocked arrow
      const upperTipY = 0.095 + Math.cos(flex) * 0.475;
      const upperTipZ = Math.sin(flex) * 0.475 + Math.cos(flex) * 0.032;
      const lowerTipY = -0.095 - Math.cos(flex) * 0.475;
      const lowerTipZ = Math.sin(-flex) * 0.475 + Math.cos(flex) * 0.032;

      const nockY = 0.045;
      const nockZ = 0.085 + d * 0.22;

      const uPos = this.bowStringUpper.geometry.attributes.position as THREE.BufferAttribute;
      uPos.setXYZ(0, 0, upperTipY, upperTipZ);
      uPos.setXYZ(1, 0, nockY, nockZ);
      uPos.needsUpdate = true;

      const lPos = this.bowStringLower.geometry.attributes.position as THREE.BufferAttribute;
      lPos.setXYZ(0, 0, lowerTipY, lowerTipZ);
      lPos.setXYZ(1, 0, nockY, nockZ);
      lPos.needsUpdate = true;

      // Nocked hunting arrow visible when drawing
      this.bowArrowGroup.visible = d > 0.04;
      this.bowArrowGroup.position.set(0.012, nockY, nockZ - 0.27);
    } else if (this.equipped === 'torch') {
      leftVisible = true;
      rX = 0.30;
      rY = -0.33;
      rZ = -0.43;
      lX = -0.28;
      lY = -0.28;
      lZ = -0.45;

      // Hold torch naturally in lower right foreground (higher at night)
      const holdUp = atmo.isNight ? 0.045 : -0.02;
      rX = 0.30;
      rY = -0.26 + holdUp;
      rZ = -0.46;
      rRotX = 0.05;
      rRotY = -0.12;
      rRotZ = -0.08;

      // Animate dynamic pine-resin torch flame, sparks & flickering warm PointLight
      const lit = torchLit && !atmo.isUnderwater;
      this.torchFlameGroup.visible = lit;
      this.torchSparks.visible = lit;
      this.torchEmberLight.visible = lit;

      if (lit) {
        this.torchIgnitePulse = Math.min(1, this.torchIgnitePulse + dt * 3.0);
        const windFlicker = (0.75 + atmo.windSpeed * 1.4) * (0.8 + atmo.rainIntensity * 0.4);
        this.flameUniforms.uTime.value = elapsed;
        this.flameUniforms.uWind.value = atmo.windSpeed;

        const gust = Math.sin(elapsed * 17.3) * 0.12 + Math.cos(elapsed * 29.1) * 0.08 + Math.sin(elapsed * 8.7) * 0.1;
        const flameScale = (0.78 + gust * 0.22) * (atmo.rainIntensity > 0.6 ? 0.68 : 0.84);
        this.torchFlameGroup.scale.set(0.76 - gust * 0.06, flameScale, 0.76 - gust * 0.06);
        this.torchFlameOuter.rotation.y = elapsed * 3.1;
        this.torchFlameInner.rotation.y = -elapsed * 4.4;

        // Dynamic firelight intensity & warm flicker (stronger at night, warm readable glow in daylight)
        const nightBoost = atmo.isNight ? 1.65 : 0.95;
        this.torchEmberLight.intensity = (6.2 + gust * 1.8) * nightBoost * windFlicker * this.torchIgnitePulse;

        // Animate rising glowing ember sparks
        const posAttr = this.torchSparks.geometry.attributes.position as THREE.BufferAttribute;
        for (let i = 0; i < posAttr.count; i++) {
          let sy = posAttr.getY(i) + dt * (0.35 + (i % 3) * 0.12);
          let sx = posAttr.getX(i) + (atmo.windDirX * atmo.windSpeed * 0.25 + Math.sin(elapsed * 5 + i) * 0.04) * dt;
          let sz = posAttr.getZ(i) + (atmo.windDirZ * atmo.windSpeed * 0.25) * dt;
          if (sy > 0.82) {
            sy = 0.52;
            sx = Math.sin(i * 3.7 + elapsed * 2) * 0.03;
            sz = -0.04 + Math.cos(i * 2.9 + elapsed * 2) * 0.03;
          }
          posAttr.setXYZ(i, sx, sy, sz);
        }
        posAttr.needsUpdate = true;
      } else {
        this.torchIgnitePulse = 0;
        this.torchEmberLight.intensity = 0;
      }
    } else if (this.equipped === 'canteen') {
      rX = 0.265;
      rY = -0.225;
      rZ = -0.41;
      rRotX = 0.12;
      rRotY = -0.22;
      rRotZ = 0.08;

      // Smooth lift-and-tilt drinking arc during triggerUse()
      if (this.useTimer > 0) {
        const t = 1 - this.useTimer;
        const drinkArc = Math.sin(t * Math.PI);
        rX -= drinkArc * 0.21;
        rY += drinkArc * 0.16;
        rZ += drinkArc * 0.09;
        rRotX -= drinkArc * 0.75;
        rRotZ += drinkArc * 0.65;
      }
    } else {
      // Natural bare expedition hands ready posture
      leftVisible = true;
      rX = 0.285;
      rY = -0.265;
      rZ = -0.415;
      rRotX = 0.18;
      rRotY = -0.16;
      rRotZ = 0.05;

      lX = -0.285;
      lY = -0.275;
      lZ = -0.425;
      lRotX = 0.18;
      lRotY = 0.16;
      lRotZ = -0.05;

      // Forage / gather / interact reach animation
      if (this.useTimer > 0) {
        const reach = Math.sin((1 - this.useTimer) * Math.PI);
        rX -= reach * 0.14;
        rY += reach * 0.05;
        rZ -= reach * 0.18;
        rRotX -= reach * 0.35;
        leftVisible = true;
      }
    }

    // Structure placement reach (both hands push timber/stones forward naturally!)
    if (this.placeTimer > 0) {
      leftVisible = true;
      const push = Math.sin((1 - this.placeTimer) * Math.PI);
      rX -= push * 0.14;
      rY += push * 0.04;
      rZ -= push * 0.16;
      lX += push * 0.14;
      lY += push * 0.04;
      lZ -= push * 0.16;
    }

    // Sprint tuck (lowers arms slightly out of view for athletic feel!)
    const sprintTuck = player.sprinting ? speedNorm * 0.06 : 0;

    this.rightArmRig.position.set(
      rX + bobX + breathX - leanOffset,
      Math.min(-0.08, rY + bobY + breathY + equipDrop - landDip - sprintTuck),
      Math.min(-0.26, rZ)
    );
    this.rightArmRig.rotation.set(
      rRotX + Math.sin(phase) * 0.03 * bobAmp,
      rRotY,
      rRotZ - bobX * 1.4
    );

    this.leftArmRig.visible = leftVisible;
    if (leftVisible) {
      const lBobSign = -1;
      this.leftArmRig.position.set(
        lX + bobX * lBobSign + breathX,
        Math.min(-0.08, lY + bobY + breathY + equipDrop - landDip - sprintTuck),
        Math.min(-0.28, lZ)
      );
      this.leftArmRig.rotation.set(
        lRotX - Math.sin(phase) * 0.03 * bobAmp,
        lRotY,
        lRotZ - bobX * 1.4
      );
    }
  }
}
