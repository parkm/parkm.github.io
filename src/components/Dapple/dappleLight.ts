import { growLeaves, FLOATS_PER_LEAF } from "./leaves";

// One quad per leaf. Leaves hang off (undrawn) twigs that bend as a whole, so
// a spray moves together the way it would in wind.
const LEAF_VERTEX = /* glsl */ `#version 300 es
layout(location = 0) in vec4 aTwig;  // base x, base y, angle, distance along
layout(location = 1) in vec4 aLeaf;  // twig length, side angle, size, softness
layout(location = 2) in vec4 aLook;  // opacity, phase, width, sway
uniform vec2 uSize;
uniform float uTime;
out vec2 vPos;
flat out vec3 vShape;                // half length, half width, softness
flat out float vOpacity;

void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  float phase = aLook.y;

  // Slow gusts roll in from the right; a little of each twig's own rhythm on top.
  float roll = uTime * 0.26 + aTwig.x * 0.0021 - aTwig.y * 0.0013;
  float gust = 0.5 + 0.5 * sin(uTime * 0.09 + aTwig.x * 0.0009);
  float bend = (sin(roll) * 0.045 + sin(roll * 1.73 + phase) * 0.018) * (0.45 + gust);
  bend *= aLook.w;

  // The bend builds toward the tip.
  float along = aTwig.w / aLeaf.x;
  float mid = aTwig.z + bend * along;
  vec2 stem = aTwig.xy + aTwig.w * vec2(cos(mid), sin(mid));

  float flutter = sin(uTime * 0.6 + phase * 5.0 + along * 3.0) * (0.008 + 0.016 * gust);
  float angle = aTwig.z + bend * (0.6 + along) + aLeaf.y + flutter;
  // Leaves also turn about their own length, which narrows the shadow.
  float turn = 0.88 + 0.12 * sin(uTime * 0.25 + phase * 3.0 + along * 4.0);

  vShape = vec3(aLeaf.z * 0.5, aLeaf.z * aLook.z * 0.5 * turn, aLeaf.w);
  vOpacity = aLook.x;
  vPos = corner * (vShape.xy + vShape.z * 1.5);
  vec2 dir = vec2(cos(angle), sin(angle));
  vec2 local = vPos + vec2(vShape.x, 0.0);
  vec2 p = stem + dir * local.x + vec2(-dir.y, dir.x) * local.y;
  gl_Position = vec4(p / uSize * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
}`;

// Writes how much light gets past this leaf; blending multiplies them together,
// so overlapping leaves deepen like real ones.
const LEAF_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 vPos;
flat in vec3 vShape;
flat in float vOpacity;
out vec4 outColor;

void main() {
  float x = vPos.x / vShape.x;
  // Slight curve down the midrib.
  float y = vPos.y - vShape.y * 0.35 * (x * x - 0.4);
  // Round at the stem, widest a third of the way up, drawn out to a point.
  float u = clamp((x + 1.0) * 0.5, 0.0, 1.0);
  float halfWidth = vShape.y * 2.05 * pow(u, 0.62) * pow(1.0 - u, 0.95);
  float across = (halfWidth - abs(y)) * 0.92;
  float ends = (1.0 - abs(x)) * vShape.x;
  float inside = min(across, ends + vShape.z * 0.5);
  float cover = smoothstep(-vShape.z, vShape.z, inside);
  outColor = vec4(1.0 - cover * vOpacity);
}`;

const SCREEN_VERTEX = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const SCREEN_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uLight;
out vec4 outColor;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  vec2 res = vec2(textureSize(uLight, 0));
  float light = texelFetch(uLight, ivec2(gl_FragCoord.xy), 0).r;
  vec2 uv = vec2(gl_FragCoord.x, res.y - gl_FragCoord.y) / max(res.x, res.y);
  float reach = length(uv - vec2(res.x / max(res.x, res.y) * 1.02, -0.08));

  // Moonlight falls from the corner and the leaves cut into it.
  float moon = 1.0 - smoothstep(0.05, 0.95, reach);
  vec3 col = vec3(0.075, 0.105, 0.135) * moon * light;
  // Dither, so the soft gradients don't band.
  col += (hash(gl_FragCoord.xy) - 0.5) / 255.0;
  outColor = vec4(col, 1.0);
}`;

/** Slightly under 60 so a 60Hz display never skips a frame. */
const FRAME_INTERVAL = 1000 / 64;
/** The shadows are soft, so one pixel per CSS pixel is plenty. */
const MAX_PIXELS = 2_600_000;

function createProgram(
  gl: WebGL2RenderingContext,
  vertex: string,
  fragment: string,
) {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn("Light disabled:", gl.getShaderInfoLog(shader));
      return null;
    }
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  return program;
}

/**
 * Renders leaf shadows into a fixed full-window canvas for the page to blend
 * with. Holds still for visitors who ask for reduced motion. No-op without WebGL.
 */
export function startDappleLight(canvas: HTMLCanvasElement) {
  // Alpha so an undrawn buffer (e.g. right after a resize) is transparent
  // until the next draw.
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    antialias: false,
    depth: false,
    powerPreference: "low-power",
  });
  if (!gl) return;

  const leafProgram = createProgram(gl, LEAF_VERTEX, LEAF_FRAGMENT);
  const screenProgram = createProgram(gl, SCREEN_VERTEX, SCREEN_FRAGMENT);
  if (!leafProgram || !screenProgram) return;

  const uSize = gl.getUniformLocation(leafProgram, "uSize");
  const uTime = gl.getUniformLocation(leafProgram, "uTime");

  const leafArray = gl.createVertexArray();
  gl.bindVertexArray(leafArray);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  for (let i = 0; i < 3; i++) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, 4, gl.FLOAT, false, FLOATS_PER_LEAF * 4, i * 16);
    gl.vertexAttribDivisor(i, 1);
  }
  const emptyArray = gl.createVertexArray();

  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  const target = gl.createFramebuffer();

  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let leafCount = 0;
  let width = 1;
  let height = 1;
  let time = 40;
  let last = 0;
  let raf = 0;
  let lost = false;

  const draw = () => {
    gl.viewport(0, 0, canvas.width, canvas.height);

    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.clearColor(1, 1, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(leafProgram);
    gl.uniform2f(uSize, width, height);
    gl.uniform1f(uTime, time);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.DST_COLOR, gl.ZERO);
    gl.bindVertexArray(leafArray);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, leafCount);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.BLEND);
    gl.useProgram(screenProgram);
    gl.bindVertexArray(emptyArray);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    canvas.classList.add("is-live");
  };

  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    if (now - last < FRAME_INTERVAL) return;
    time += Math.min((now - last) / 1000, 0.1);
    last = now;
    draw();
  };

  const moving = () => !lost && !reduceMotion.matches && !document.hidden;
  const sync = () => {
    if (moving() && !raf) {
      last = performance.now();
      raf = requestAnimationFrame(frame);
    } else if (!moving() && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  };

  const resize = () => {
    width = Math.max(1, canvas.clientWidth);
    height = Math.max(1, canvas.clientHeight);
    const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (width * height)));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));

    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      canvas.width,
      canvas.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      texture,
      0,
    );

    const leaves = growLeaves(width, height);
    leafCount = leaves.length / FLOATS_PER_LEAF;
    gl.bufferData(gl.ARRAY_BUFFER, leaves, gl.STATIC_DRAW);
    draw();
  };

  new ResizeObserver(resize).observe(canvas);
  document.addEventListener("visibilitychange", sync);
  reduceMotion.addEventListener("change", sync);
  canvas.addEventListener("webglcontextlost", () => {
    lost = true;
    sync();
    canvas.classList.remove("is-live");
  });

  resize();
  sync();
}
