// WebGL2 renderer for a scene. Draws the generator layers into an offscreen
// target with their blend modes, measures the frame's luminance, lets the
// flash limiter decide what may be shown, and composites to the canvas.
// Lowers its resolution to hold the frame rate.
import { COMPOSITE, LUMINANCE, VERTEX, fragmentFor } from './shaders';
import { FlashLimiter, relativeLuminance } from './flash';
import { GENERATOR_PARAMS, PALETTES, evalParams, type GeneratorKind, type GeneratorLayer, type VisualScene } from './scene';
import type { TrackerOutput } from './inputs';
import type { MilkdropLayer } from './milkdrop';

export interface RenderInput {
  scene: VisualScene;
  inputs: TrackerOutput;
  /** Time-domain samples, -1..1 (any length; the first 512 are used). */
  wave: Float32Array | null;
  /** Byte frequency data. */
  spectrum: Uint8Array | null;
  nowMs: number;
}

export interface RendererOptions {
  flashLimiter: boolean;
  batterySaver: boolean;
  /** Audio for MilkDrop layers, which analyse it themselves. */
  audio?: { ctx: BaseAudioContext; node: AudioNode };
}

export interface RenderStats {
  frames: number;
  fps: number;
  scale: number;
  width: number;
  height: number;
  /** Luminance the scene wanted, and what the limiter allowed. */
  wanted: number;
  shown: number;
  limiting: boolean;
}

interface Program {
  prog: WebGLProgram;
  u: Record<string, WebGLUniformLocation | null>;
}

interface ActiveLayer {
  key: string;
  layer: GeneratorLayer;
  fade: number;
  present: boolean;
  phase: number;
}

const FADE_S = 0.8;
/** Grid the luminance pass averages over before the CPU sums it. */
const LUM_W = 64;
const LUM_H = 36;
const WAVE_N = 512;
const UNIFORMS = ['u_res', 'u_time', 'u_phase', 'u_p', 'u_c1', 'u_c2', 'u_c3', 'u_alpha', 'u_bright', 'u_wave', 'u_spec', 'u_tex'];

function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

interface Target {
  tex: WebGLTexture;
  fb: WebGLFramebuffer;
}

export class VisualRenderer {
  static supported(): boolean {
    try {
      return !!document.createElement('canvas').getContext('webgl2');
    } catch {
      return false;
    }
  }

  readonly stats: RenderStats = { frames: 0, fps: 0, scale: 1, width: 0, height: 0, wanted: 0, shown: 0, limiting: false };
  /** When set, the mean relative luminance of every shown frame is recorded (for tests). */
  probe: { t: number; l: number }[] | null = null;

  private gl: WebGL2RenderingContext;
  private programs = new Map<string, Program>();
  private composite!: Program & { u: Record<string, WebGLUniformLocation | null> };
  private vao!: WebGLVertexArrayObject;
  private sceneTarget: Target | null = null;
  private lumTarget!: Target;
  private lumProgram!: Program;
  private lumPixels = new Uint8Array(LUM_W * LUM_H * 4);
  private outTargets: Target[] = [];
  private outIndex = 0;
  private readFb!: WebGLFramebuffer;
  private waveTex!: WebGLTexture;
  private specTex!: WebGLTexture;
  private mdTex!: WebGLTexture;
  private waveBytes = new Uint8Array(WAVE_N);
  private specBytes = new Uint8Array(WAVE_N);
  private layers = new Map<string, ActiveLayer>();
  private palette = [hexRgb(PALETTES.ember.colors[0]), hexRgb(PALETTES.ember.colors[1]), hexRgb(PALETTES.ember.colors[2]), hexRgb(PALETTES.ember.colors[3])];
  private limiter = new FlashLimiter();
  private shownPrev = 0;
  private blackout = 1;
  private lastMs = NaN;
  private frameMsAvg = 16.7;
  private sinceAdjust = 0;
  private fastFrames = 0;
  private skip = false;
  private lost = false;
  private milkdrop: MilkdropLayer | null = null;
  private milkdropLoading = false;
  private disposed = false;

  constructor(
    private canvas: HTMLCanvasElement,
    private opts: RendererOptions = { flashLimiter: true, batterySaver: false },
  ) {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, premultipliedAlpha: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
    this.init();
    if (opts.batterySaver) this.stats.scale = 0.5;
  }

  private onLost = (e: Event) => {
    e.preventDefault();
    this.lost = true;
  };

  private onRestored = () => {
    this.lost = false;
    this.programs.clear();
    this.sceneTarget = null;
    this.outTargets = [];
    this.init();
  };

  setOptions(o: Partial<RendererOptions>): void {
    const wasSaver = this.opts.batterySaver;
    this.opts = { ...this.opts, ...o };
    if (!this.opts.flashLimiter) this.limiter.reset();
    if (this.opts.batterySaver && !wasSaver) this.stats.scale = Math.min(this.stats.scale, 0.5);
    if (o.audio && this.milkdrop) this.milkdrop.connect(o.audio.ctx, o.audio.node);
  }

  private init() {
    const gl = this.gl;
    this.vao = gl.createVertexArray()!;
    this.composite = this.compile(COMPOSITE, ['u_scene', 'u_prev', 'u_res', 'u_gain', 'u_hold']);
    this.lumProgram = this.compile(LUMINANCE, ['u_scene', 'u_cells']);
    this.lumTarget = this.target(LUM_W, LUM_H);
    this.readFb = gl.createFramebuffer()!;
    const tex1d = () => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, WAVE_N, 1, 0, gl.RED, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    this.waveTex = tex1d();
    this.specTex = tex1d();
    this.mdTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.mdTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  private compile(fragment: string, uniforms: string[]): Program {
    const gl = this.gl;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fragment));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(prog) ?? 'link');
    const u: Record<string, WebGLUniformLocation | null> = {};
    for (const name of uniforms) u[name] = gl.getUniformLocation(prog, name === 'u_p' ? 'u_p[0]' : name);
    return { prog, u };
  }

  private program(kind: GeneratorKind): Program {
    let p = this.programs.get(kind);
    if (!p) {
      p = this.compile(fragmentFor(kind), UNIFORMS);
      this.programs.set(kind, p);
    }
    return p;
  }

  private target(w: number, h: number): Target {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return { tex, fb };
  }

  private resize(): boolean {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(1, this.canvas.clientWidth);
    const ch = Math.max(1, this.canvas.clientHeight);
    const w = Math.max(16, Math.round(cw * dpr * this.stats.scale));
    const h = Math.max(16, Math.round(ch * dpr * this.stats.scale));
    if (w === this.stats.width && h === this.stats.height && this.sceneTarget) return false;
    const gl = this.gl;
    if (this.sceneTarget) {
      gl.deleteTexture(this.sceneTarget.tex);
      gl.deleteFramebuffer(this.sceneTarget.fb);
    }
    for (const t of this.outTargets) {
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fb);
    }
    this.canvas.width = w;
    this.canvas.height = h;
    this.stats.width = w;
    this.stats.height = h;
    this.sceneTarget = this.target(w, h);
    this.outTargets = [this.target(w, h), this.target(w, h)];
    this.milkdrop?.resize(w, h);
    return true;
  }

  /** Watch the frame time and trade resolution for frame rate. */
  private pace(nowMs: number) {
    if (!Number.isNaN(this.lastMs)) {
      const dt = nowMs - this.lastMs;
      this.frameMsAvg = this.frameMsAvg * 0.9 + Math.min(dt, 100) * 0.1;
    }
    this.stats.fps = 1000 / this.frameMsAvg;
    const max = this.opts.batterySaver ? 0.5 : 1;
    const budget = this.opts.batterySaver ? 1000 / 28 : 1000 / 55;
    if (++this.sinceAdjust < 30) return;
    if (this.frameMsAvg > budget && this.stats.scale > 0.3) {
      this.stats.scale = Math.max(0.3, this.stats.scale * 0.85);
      this.sinceAdjust = 0;
      this.fastFrames = 0;
    } else if (this.frameMsAvg < budget * 0.92) {
      // Creep back up after two seconds of headroom.
      if (++this.fastFrames > 120 && this.stats.scale < max) {
        this.stats.scale = Math.min(max, this.stats.scale * 1.1);
        this.fastFrames = 0;
        this.sinceAdjust = 0;
      }
    }
    if (this.stats.scale > max) this.stats.scale = max;
  }

  render(input: RenderInput): void {
    if (this.lost || this.disposed) return;
    const { nowMs } = input;
    // Battery saver draws every other frame.
    if (this.opts.batterySaver) {
      this.skip = !this.skip;
      if (this.skip) return;
    }
    const dt = Number.isNaN(this.lastMs) ? 1 / 60 : Math.min(0.1, (nowMs - this.lastMs) / 1000);
    this.pace(nowMs);
    this.lastMs = nowMs;
    this.resize();
    const gl = this.gl;
    const { scene, inputs } = input;
    const W = this.stats.width;
    const H = this.stats.height;

    // Palette and blackout ease toward the scene's.
    const k = 1 - Math.exp(-dt / (FADE_S / 3));
    const target = PALETTES[scene.palette].colors.map(hexRgb);
    for (let i = 0; i < 4; i++) for (let c = 0; c < 3; c++) this.palette[i][c] += (target[i][c] - this.palette[i][c]) * k;
    // Blackout as a factor on linear luminance.
    this.blackout += ((scene.blackout ? 0 : 1) - this.blackout) * (1 - Math.exp(-dt / 0.15));

    this.syncLayers(scene, dt);
    this.uploadAudio(input);

    // Draw layers into the scene target.
    const st = this.sceneTarget!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, st.fb);
    gl.viewport(0, 0, W, H);
    const bg = this.palette[0];
    gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.bindVertexArray(this.vao);
    for (const a of this.drawOrder(scene)) this.drawLayer(a, inputs, scene.intensity, nowMs, dt);
    gl.disable(gl.BLEND);

    // Mean relative luminance of the frame (linear light, per pixel).
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.lumTarget.fb);
    gl.viewport(0, 0, LUM_W, LUM_H);
    gl.useProgram(this.lumProgram.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, st.tex);
    gl.uniform1i(this.lumProgram.u.u_scene, 0);
    gl.uniform2f(this.lumProgram.u.u_cells, LUM_W, LUM_H);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.readPixels(0, 0, LUM_W, LUM_H, gl.RGBA, gl.UNSIGNED_BYTE, this.lumPixels);
    let lumSum = 0;
    for (let i = 0; i < this.lumPixels.length; i += 4) lumSum += this.lumPixels[i];
    const sceneL = lumSum / (LUM_W * LUM_H * 255);
    gl.viewport(0, 0, W, H);

    // Blackout first, then the flash limiter on what would be shown.
    const wanted = sceneL * this.blackout;
    const shown = this.opts.flashLimiter ? this.limiter.next(nowMs, wanted) : wanted;
    let gain = this.blackout;
    let hold = 0;
    if (Math.abs(shown - wanted) > 1e-4) {
      if (shown < wanted) {
        // Dim the frame (exact: the composite works in linear light).
        gain = sceneL > 1e-5 ? shown / sceneL : 0;
      } else {
        // Can't brighten without clipping: keep part of the previous frame on screen.
        gain = 1;
        hold = this.shownPrev > sceneL ? Math.min(1, (shown - sceneL) / (this.shownPrev - sceneL)) : 0;
      }
    }
    this.stats.wanted = wanted;
    this.stats.shown = shown;
    this.stats.limiting = Math.abs(shown - wanted) > 0.01;
    this.shownPrev = shown;

    // Composite into the next output target, then copy it to the canvas.
    const prev = this.outTargets[this.outIndex];
    this.outIndex ^= 1;
    const out = this.outTargets[this.outIndex];
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fb);
    gl.useProgram(this.composite.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, st.tex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, prev.tex);
    gl.uniform1i(this.composite.u.u_scene, 0);
    gl.uniform1i(this.composite.u.u_prev, 1);
    gl.uniform2f(this.composite.u.u_res, W, H);
    gl.uniform1f(this.composite.u.u_gain, gain);
    gl.uniform1f(this.composite.u.u_hold, hold);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, out.fb);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    if (this.probe) this.measureOutput(out, nowMs);
    this.stats.frames++;
  }

  /** Mean relative luminance of the shown frame, pixel by pixel (slow; tests only). */
  private measureOutput(out: Target, nowMs: number) {
    const gl = this.gl;
    const W = this.stats.width;
    const H = this.stats.height;
    const px = new Uint8Array(W * H * 4);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, out.fb);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
    let sum = 0;
    let n = 0;
    for (let i = 0; i < px.length; i += 16) {
      sum += relativeLuminance(px[i] / 255, px[i + 1] / 255, px[i + 2] / 255);
      n++;
    }
    this.probe!.push({ t: nowMs, l: sum / n });
    if (this.probe!.length > 3000) this.probe!.splice(0, 1000);
  }

  private uploadAudio({ wave, spectrum }: RenderInput) {
    const gl = this.gl;
    if (wave) {
      const step = Math.max(1, Math.floor(wave.length / WAVE_N));
      for (let i = 0; i < WAVE_N; i++) this.waveBytes[i] = Math.max(0, Math.min(255, Math.round(((wave[i * step] ?? 0) * 0.5 + 0.5) * 255)));
    } else this.waveBytes.fill(128);
    if (spectrum) this.specBytes.set(spectrum.subarray(0, WAVE_N));
    else this.specBytes.fill(0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.bindTexture(gl.TEXTURE_2D, this.waveTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, WAVE_N, 1, gl.RED, gl.UNSIGNED_BYTE, this.waveBytes);
    gl.bindTexture(gl.TEXTURE_2D, this.specTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, WAVE_N, 1, gl.RED, gl.UNSIGNED_BYTE, this.specBytes);
  }

  /** Track which layers are in the scene, so changes cross-fade. */
  private syncLayers(scene: VisualScene, dt: number) {
    for (const a of this.layers.values()) a.present = false;
    for (const l of scene.layers) {
      if (l.type !== 'generator') continue;
      const key = `${l.id}:${l.kind}`;
      const a = this.layers.get(key);
      if (a) {
        a.layer = l;
        a.present = true;
      } else {
        this.layers.set(key, { key, layer: l, fade: this.stats.frames === 0 ? 1 : 0, present: true, phase: Math.random() * 10 });
      }
    }
    const step = dt / FADE_S;
    for (const [key, a] of this.layers) {
      a.fade = Math.max(0, Math.min(1, a.fade + (a.present ? step : -step)));
      if (!a.present && a.fade <= 0) this.layers.delete(key);
    }
  }

  /** Leaving layers first (underneath), then the scene's layers in order. */
  private drawOrder(scene: VisualScene): ActiveLayer[] {
    const leaving = [...this.layers.values()].filter((a) => !a.present);
    const staying = scene.layers
      .filter((l): l is GeneratorLayer => l.type === 'generator')
      .map((l) => this.layers.get(`${l.id}:${l.kind}`)!)
      .filter(Boolean);
    return [...leaving, ...staying];
  }

  private drawLayer(a: ActiveLayer, inputs: TrackerOutput, intensity: number, nowMs: number, dt: number) {
    const gl = this.gl;
    const l = a.layer;
    const alpha = l.opacity * a.fade;
    if (alpha <= 0.002) return;
    const params = evalParams(l, inputs, intensity);
    const names = Object.keys(GENERATOR_PARAMS[l.kind]);
    const speed = params.speed ?? params.spin ?? 0.3;
    a.phase += dt * (0.1 + Math.max(0, speed) * 1.6);
    if (l.kind === 'milkdrop' && !this.prepareMilkdrop(l)) return;
    const p = this.program(l.kind);
    gl.useProgram(p.prog);
    const vals = new Float32Array(6);
    names.forEach((n, i) => i < 6 && (vals[i] = params[n]));
    gl.uniform1fv(p.u.u_p, vals);
    gl.uniform2f(p.u.u_res, this.stats.width, this.stats.height);
    gl.uniform1f(p.u.u_time, nowMs / 1000);
    gl.uniform1f(p.u.u_phase, a.phase);
    gl.uniform3fv(p.u.u_c1, this.palette[1]);
    gl.uniform3fv(p.u.u_c2, this.palette[2]);
    gl.uniform3fv(p.u.u_c3, this.palette[3]);
    gl.uniform1f(p.u.u_alpha, alpha);
    gl.uniform1f(p.u.u_bright, Math.max(0, Math.min(2, params.brightness ?? 1)));
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.waveTex);
    gl.uniform1i(p.u.u_wave, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.specTex);
    gl.uniform1i(p.u.u_spec, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.mdTex);
    gl.uniform1i(p.u.u_tex, 2);
    switch (l.blend) {
      case 'add':
        gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
        break;
      case 'screen':
        gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_COLOR, gl.ZERO, gl.ONE);
        break;
      case 'multiply':
        gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
        break;
      default:
        gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Renders the MilkDrop layer into its texture; false until it's loaded. */
  private prepareMilkdrop(l: GeneratorLayer): boolean {
    if (!this.opts.audio) return false;
    if (!this.milkdrop) {
      if (!this.milkdropLoading) {
        this.milkdropLoading = true;
        void import('./milkdrop').then(async (m) => {
          const md = await m.createMilkdrop(this.opts.audio!.ctx, this.opts.audio!.node, this.stats.width, this.stats.height);
          if (this.disposed) md.dispose();
          else this.milkdrop = md;
        });
      }
      return false;
    }
    this.milkdrop.setPreset(l.preset ?? '');
    this.milkdrop.render();
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.mdTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.milkdrop.canvas);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    return true;
  }

  dispose(): void {
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    this.milkdrop?.dispose();
    this.milkdrop = null;
    // Free GPU objects but keep the context: React may mount a new renderer on the same canvas.
    const gl = this.gl;
    for (const p of this.programs.values()) gl.deleteProgram(p.prog);
    gl.deleteProgram(this.composite.prog);
    gl.deleteProgram(this.lumProgram.prog);
    for (const t of [this.sceneTarget, this.lumTarget, ...this.outTargets]) {
      if (!t) continue;
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fb);
    }
    for (const t of [this.waveTex, this.specTex, this.mdTex]) gl.deleteTexture(t);
    gl.deleteFramebuffer(this.readFb);
    gl.deleteVertexArray(this.vao);
    this.programs.clear();
    this.sceneTarget = null;
    this.outTargets = [];
  }
}
