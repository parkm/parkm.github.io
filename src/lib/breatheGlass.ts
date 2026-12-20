type Color = [number, number, number];

export interface Glass {
  /**
   * Draws the orb. `radius` is a fraction of half the canvas, `alpha` fades
   * the whole thing, and `time` in seconds moves the light inside it.
   * `wobble`, from 0 to 1, lets the edge drift out of round like a bubble.
   */
  draw(time: number, radius: number, alpha: number, wobble?: number): void;
  /** Re-reads the colours, for when the theme changes. */
  setColors(accent: string, light: string): void;
}

const VERTEX = `
attribute vec2 position;
void main() {
  gl_Position = vec4(position, 0.0, 1.0);
}`;

// A circle of tinted glass: a crisp edge, a denser rim, a highlight,
// and light drifting slowly inside like sun through water.
const FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform vec2 size;
uniform float baseRadius;
uniform float wobble;
uniform float time;
uniform float alpha;
uniform vec3 accent;
uniform vec3 light;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float clouds(vec2 p) {
  return 0.5 * noise(p) + 0.3 * noise(p * 2.03 + 7.1) + 0.2 * noise(p * 4.01 + 3.7);
}

void main() {
  float unit = 0.5 * min(size.x, size.y);
  vec2 p = (gl_FragCoord.xy - 0.5 * size) / unit;
  float d = length(p);
  float pixel = 1.5 / unit;
  // Slow, uneven lobes drifting round the edge.
  float angle = atan(p.y, p.x);
  float lobes = 0.55 * sin(3.0 * angle + time * 1.3)
    + 0.3 * sin(5.0 * angle - time * 0.9)
    + 0.15 * sin(2.0 * angle + time * 0.6);
  // The same few pixels at any size, so a big orb doesn't turn lumpy.
  float radius = baseRadius + 0.013 * wobble * lobes;
  float inside = 1.0 - smoothstep(radius - pixel, radius + pixel, d);

  vec2 q = p / radius;
  float edge = min(d / radius, 1.0);
  // Height of a sphere over this point, which bends the light near the rim.
  float dome = sqrt(1.0 - edge * edge);

  vec2 flow = q * 1.3 * (1.35 - 0.35 * dome) + vec2(time * 0.035, time * -0.022);
  float glow = clouds(flow + clouds(flow * 0.7 - time * 0.015));
  vec3 color = mix(accent, light, 0.18 + 0.42 * glow * dome);

  float rim = pow(edge, 4.0);
  color = mix(color, accent, rim * 0.6);

  float shine = 1.0 - smoothstep(0.0, 0.7, length(q - vec2(-0.32, 0.38)));
  shine *= shine;
  color = mix(color, light, shine * 0.45);

  float body = inside * (0.5 + 0.38 * rim + 0.12 * shine) * alpha;
  float aura = exp(-max(d - radius, 0.0) * 14.0) * (1.0 - inside) * 0.2 * alpha;

  // A little grain hides banding in the soft gradients.
  float grain = (hash(gl_FragCoord.xy) - 0.5) / 255.0;
  gl_FragColor = vec4(color * body + light * aura + grain * body, body + aura);
}`;

/** Resolves any CSS colour to red, green and blue from 0 to 1. */
function readColor(css: string): Color {
  const context = document
    .createElement("canvas")
    .getContext("2d", { willReadFrequently: true })!;
  context.fillStyle = css;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
  return [r / 255, g / 255, b / 255];
}

/**
 * Sets up the WebGL orb on `canvas`, or returns null where WebGL isn't
 * available. `onLost` is called if the browser takes the graphics context away.
 */
export function createGlass(
  canvas: HTMLCanvasElement,
  onLost: () => void,
): Glass | null {
  const gl = canvas.getContext("webgl", { antialias: false });
  if (!gl) return null;

  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    return shader;
  };
  const program = gl.createProgram()!;
  gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);

  // One triangle that covers the whole canvas.
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 3, -1, -1, 3]),
    gl.STATIC_DRAW,
  );
  const position = gl.getAttribLocation(program, "position");
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const size = uniform("size");
  const radius = uniform("baseRadius");
  const time = uniform("time");
  const wobble = uniform("wobble");
  const alpha = uniform("alpha");
  const accent = uniform("accent");
  const light = uniform("light");

  let lost = false;
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    lost = true;
    onLost();
  });

  return {
    draw(seconds, r, a, w = 0) {
      if (lost) return;
      // Sharp on dense screens, without drawing more than twice the pixels.
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.round(canvas.clientWidth * scale);
      const height = Math.round(canvas.clientHeight * scale);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        gl.viewport(0, 0, width, height);
      }
      gl.uniform2f(size, width, height);
      gl.uniform1f(radius, r);
      gl.uniform1f(time, seconds);
      gl.uniform1f(wobble, w);
      gl.uniform1f(alpha, a);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    setColors(accentCss, lightCss) {
      gl.uniform3fv(accent, readColor(accentCss));
      gl.uniform3fv(light, readColor(lightCss));
    },
  };
}
