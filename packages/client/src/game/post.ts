import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { FXAAShader } from 'three/examples/jsm/shaders/FXAAShader.js';

/**
 * The frame pipeline. The scene renders in HDR, bright things (the sun, water glints, muzzle
 * flashes, loot glows, crystals) bloom, then a single finishing pass does tone mapping, sRGB
 * and the colour grade together, and FXAA smooths edges.
 *
 * Low graphics skips all of it and renders straight to the screen (the canvas's own
 * anti-aliasing, the renderer's tone mapping), which is much cheaper on weak GPUs.
 */
export interface PostOptions { bloom: boolean; fxaa: boolean; direct: boolean; ink?: boolean }

/**
 * Ink: ambient occlusion and outlines, both from the depth buffer.
 *
 * - Occlusion compares a ring of nearby depths against the plane through the centre pixel (from
 *   its depth slope), so flat ground seen at a low angle doesn't darken itself; only real
 *   corners, wall bases, gaps under things and crowded foliage do.
 * - Outlines go on the near side of depth jumps (silhouettes) and on creases (where the inverse
 *   depth stops being linear across the screen, which it is on any flat surface).
 *
 * Grass and clouds write alpha 0: they get no lines (a meadow would turn into scribbles) and
 * don't count as occluders.
 */
const InkShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null }, tDepth: { value: null as THREE.Texture | null },
    texel: { value: new THREE.Vector2(1 / 1280, 1 / 720) }, near: { value: 0.3 }, far: { value: 9000 },
    projX: { value: 0.8 }, projY: { value: 1.4 }, line: { value: 1 }, ao: { value: 0.9 }, ink: { value: 0.8 },
  },
  vertexShader: /* glsl */ `
    precision highp float;
    uniform mat4 modelViewMatrix; uniform mat4 projectionMatrix;
    attribute vec3 position; attribute vec2 uv;
    varying vec2 vUv;
    void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    precision highp float;
    uniform sampler2D tDiffuse, tDepth;
    uniform vec2 texel; uniform float near, far, projX, projY, line, ao, ink;
    varying vec2 vUv;
    float viewZ(vec2 uv){
      float d = texture2D(tDepth, uv).x;
      return (near * far) / (far - d * (far - near));
    }
    vec3 vpos(vec2 uv, float z){ return vec3((uv * 2.0 - 1.0) / vec2(projX, projY) * z, -z); }
    bool soft(vec2 uv){ return texture2D(tDiffuse, uv).a < 0.5; }
    void main(){
      vec4 src = texture2D(tDiffuse, vUv);
      vec3 col = src.rgb;
      float z = viewZ(vUv);
      if (z > far * 0.98 || src.a < 0.5) { gl_FragColor = vec4(col, src.a); return; }
      // ---- outlines
      vec2 o = texel * line;
      vec2 uL = vUv - vec2(o.x, 0.0), uR = vUv + vec2(o.x, 0.0), uD = vUv - vec2(0.0, o.y), uU = vUv + vec2(0.0, o.y);
      float zl = viewZ(uL), zr = viewZ(uR), zd = viewZ(uD), zu = viewZ(uU);
      bool sl = soft(uL), sr = soft(uR), sd = soft(uD), su = soft(uU);
      float gap = z * 0.035 + 0.25;
      float sil = 0.0;
      if (!sl) sil = max(sil, smoothstep(gap, gap * 2.0, zl - z));
      if (!sr) sil = max(sil, smoothstep(gap, gap * 2.0, zr - z));
      if (!sd) sil = max(sil, smoothstep(gap, gap * 2.0, zd - z));
      if (!su) sil = max(sil, smoothstep(gap, gap * 2.0, zu - z));
      float crease = 0.0;
      if (!(sl || sr || sd || su)) {
        float ic = 1.0 / z;
        float lap = abs(1.0 / zl + 1.0 / zr + 1.0 / zd + 1.0 / zu - 4.0 * ic) / ic;
        crease = smoothstep(0.006, 0.02, lap) * 0.7;
      }
      float edge = max(sil, crease) * (1.0 - smoothstep(120.0, 700.0, z) * 0.75);
      // ---- ambient occlusion: rebuild view-space points and the surface normal from depth, then
      // a 12-tap spiral about 1.8 m across; nearby points above the surface occlude it
      vec3 P = vpos(vUv, z);
      vec3 dl = P - vpos(uL, zl), dr = vpos(uR, zr) - P, dd = P - vpos(uD, zd), du = vpos(uU, zu) - P;
      vec3 tx = abs(dl.z) < abs(dr.z) ? dl : dr, ty = abs(dd.z) < abs(du.z) ? dd : du;
      vec3 n = normalize(cross(tx, ty));
      if (n.z < 0.0) n = -n;
      const float R = 1.5;
      float rPx = clamp(R * projY * 0.5 / (z * texel.y), 3.0, 60.0);
      float occ = 0.0, wsum = 0.0;
      float rot = fract(sin(dot(vUv, vec2(12.9898, 78.233))) * 43758.5453) * 6.2832;
      for (int i = 0; i < 12; i++) {
        float fi = float(i);
        float a = fi * 2.39996 + rot;
        float r = rPx * (0.2 + 0.8 * (fi + 0.5) / 12.0);
        vec2 uv = vUv + vec2(cos(a), sin(a)) * r * texel;
        wsum += 1.0;
        if (soft(uv)) continue;
        vec3 v = vpos(uv, viewZ(uv)) - P;
        float len = length(v);
        occ += max(0.0, dot(n, v / max(len, 1e-3)) - 0.12) * (1.0 - smoothstep(R, R * 2.5, len));
      }
      float a0 = clamp(occ / wsum * 1.7, 0.0, 1.0);
      a0 *= 1.0 - smoothstep(120.0, 500.0, z);
      col *= 1.0 - ao * a0;
      col *= 1.0 - ink * edge;
      gl_FragColor = vec4(col, src.a);
    }`,
};

/** Tone mapping + sRGB + grade in one full-screen pass (it used to be two). */
const FinishShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null }, toneMappingExposure: { value: 1 },
    saturation: { value: 1.04 }, contrast: { value: 1.06 }, vignette: { value: 0.28 }, time: { value: 0 },
  },
  vertexShader: /* glsl */ `
    precision highp float;
    uniform mat4 modelViewMatrix; uniform mat4 projectionMatrix;
    attribute vec3 position; attribute vec2 uv;
    varying vec2 vUv;
    void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    precision highp float;
    uniform sampler2D tDiffuse; uniform float saturation, contrast, vignette, time;
    #include <tonemapping_pars_fragment>
    #include <colorspace_pars_fragment>
    varying vec2 vUv;
    void main(){
      vec4 c = texture2D(tDiffuse, vUv);
      vec3 col = NeutralToneMapping(c.rgb);
      col = sRGBTransferOETF(vec4(col, 1.0)).rgb;
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      // vibrance: dull colours gain more than already-vivid ones, so nothing turns neon
      float mx = max(col.r, max(col.g, col.b)), mn = min(col.r, min(col.g, col.b));
      float sat = (mx - mn) / max(mx, 1e-4);
      col = mix(vec3(l), col, saturation + 0.22 * (1.0 - sat));
      // greens lean a little warm (toward yellow-green) and lose their electric edge
      float greenish = smoothstep(0.04, 0.2, col.g - max(col.r, col.b));
      col.r += greenish * (col.g - col.r) * 0.16;
      col.b *= 1.0 - greenish * 0.12;
      col = (col - 0.5) * contrast + 0.5;
      // a bright cartoon grade: shadows lifted and cool (a touch of blue), highlights warm
      col += vec3(-0.01, 0.012, 0.06) * (1.0 - smoothstep(0.0, 0.45, l));
      col += vec3(0.04, 0.018, -0.03) * smoothstep(0.5, 1.0, l);
      vec2 q = vUv - 0.5;
      col *= 1.0 - vignette * dot(q, q) * 1.5;
      // a whisper of noise so gradients (sky, fog) never band
      col += (fract(sin(dot(vUv * 1000.0 + time, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }`,
};

export class Post {
  readonly composer: EffectComposer | null = null;
  private bloom: UnrealBloomPass | null = null;
  private fxaa: ShaderPass | null = null;
  private finish: ShaderPass | null = null;
  private ink: ShaderPass | null = null;

  constructor(private renderer: THREE.WebGLRenderer, private scene: THREE.Scene, private camera: THREE.Camera, o: PostOptions) {
    if (o.direct) return;
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(Math.max(1, size.x), Math.max(1, size.y), { type: THREE.HalfFloatType, depthBuffer: true, stencilBuffer: false });
    if (o.ink) rt.depthTexture = new THREE.DepthTexture(rt.width, rt.height, THREE.UnsignedIntType);
    this.composer = new EffectComposer(renderer, rt);
    this.composer.addPass(new RenderPass(scene, camera));
    if (o.ink) {
      // the composer's second buffer is a clone, and a cloned depth texture shares the same GL
      // texture: give it its own, or the ink pass would read the depth it's writing to
      this.composer.renderTarget2.depthTexture = new THREE.DepthTexture(rt.width, rt.height, THREE.UnsignedIntType);
      const mat = new THREE.RawShaderMaterial({ uniforms: THREE.UniformsUtils.clone(InkShader.uniforms), vertexShader: InkShader.vertexShader, fragmentShader: InkShader.fragmentShader, depthTest: false, depthWrite: false });
      const pass = new ShaderPass(mat);
      const base = pass.render.bind(pass);
      // the scene went into whichever buffer is "read" this frame: use that one's depth
      pass.render = (r, write, read, dt, mask) => {
        const u = mat.uniforms, cam = camera as THREE.PerspectiveCamera;
        u.tDepth.value = read.depthTexture; u.near.value = cam.near; u.far.value = cam.far;
        u.projX.value = cam.projectionMatrix.elements[0]; u.projY.value = cam.projectionMatrix.elements[5];
        base(r, write, read, dt, mask);
      };
      this.ink = pass;
      this.composer.addPass(pass);
    }
    if (o.bloom) {
      // threshold sits above anything lit by the sun, so only glowing things bloom
      this.bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.42, 0.55, 3.4);
      this.composer.addPass(this.bloom);
    }
    this.finish = new ShaderPass(new THREE.RawShaderMaterial({ uniforms: THREE.UniformsUtils.clone(FinishShader.uniforms), vertexShader: FinishShader.vertexShader, fragmentShader: FinishShader.fragmentShader, depthTest: false, depthWrite: false }));
    this.composer.addPass(this.finish);
    if (o.fxaa) {
      this.fxaa = new ShaderPass(FXAAShader);
      this.composer.addPass(this.fxaa);
    }
  }

  setSize(w: number, h: number, pixelRatio: number) {
    if (!this.composer) return;
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(w, h);
    // bloom is soft anyway: run its blur chain at half the size again
    this.bloom?.setSize(Math.round(w * pixelRatio * 0.5), Math.round(h * pixelRatio * 0.5));
    if (this.ink) {
      const u = this.ink.material.uniforms, W = w * pixelRatio, H = h * pixelRatio;
      (u.texel.value as THREE.Vector2).set(1 / W, 1 / H);
      // lines about 1 px at 1080p, a little thicker on bigger screens
      u.line.value = Math.max(1, H / 1100);
    }
    if (this.fxaa) (this.fxaa.material.uniforms.resolution.value as THREE.Vector2).set(1 / (w * pixelRatio), 1 / (h * pixelRatio));
  }

  render(dt: number) {
    if (!this.composer) { this.renderer.render(this.scene, this.camera); return; }
    const u = this.finish!.uniforms.time;
    u.value = (u.value + dt) % 100;
    this.composer.render(dt);
  }

  dispose() { this.composer?.dispose(); }
}

/** Mark a material as "soft" for the ink pass (alpha 0: no outlines, not an occluder): grass, flowers, clouds. */
export function inkSoft<T extends THREE.Material>(m: T): T {
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r);
    sh.fragmentShader = sh.fragmentShader.replace(/}\s*$/, '  gl_FragColor.a = 0.0;\n}\n');
  };
  const key = m.customProgramCacheKey.bind(m);
  m.customProgramCacheKey = () => key() + '|soft';
  return m;
}
