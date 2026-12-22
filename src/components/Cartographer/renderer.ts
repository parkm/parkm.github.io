import { FULL, METRES, N, type Rect } from "./grid";

export const STYLES = ["topo", "relief", "natural", "slope", "height"] as const;
export type MapStyle = (typeof STYLES)[number];

export interface DrawOptions {
  sea: number;
  style: MapStyle;
  contours: boolean;
  /** Metres between contour lines. */
  interval: number;
  rivers: boolean;
  cellMetres: number;
  /** Sun direction in degrees: compass bearing and angle above the horizon. */
  azimuth: number;
  altitude: number;
  /** Vertical exaggeration for shading only. 1 is true to scale. */
  relief: number;
}

/** Where the map square sits on the canvas, in device pixels. */
export interface View {
  x: number;
  y: number;
  size: number;
  /** Device pixels per CSS pixel, so lines keep their weight. */
  scale: number;
}

/** Slope classes in degrees, with the colours the slope style gives them. */
export const SLOPE_CLASSES = [
  { from: 0, colour: "#cfe3c4" },
  { from: 5, colour: "#f3eeb0" },
  { from: 15, colour: "#f6c667" },
  { from: 25, colour: "#ea8a45" },
  { from: 35, colour: "#cf4a3c" },
  { from: 45, colour: "#7c2f6b" },
];

const glsl = (hex: string) =>
  `vec3(${[1, 3, 5]
    .map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(4))
    .join(", ")})`;

/** River mask resolution. Rivers are drawn as vectors, then sampled here. */
const RIVER_SIZE = 4096;

const VERT = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
precision highp sampler2D;

uniform sampler2D uHeight;
uniform sampler2D uLake;
uniform sampler2D uRiver;
uniform vec3 uView;      // map origin x, y and size in pixels
uniform float uCanvasH;
uniform float uSea;
uniform int uStyle;
uniform float uContours;
uniform float uRivers;
uniform float uFlipY;
uniform float uScale;
uniform float uInterval;   // contour interval in height units
uniform float uSteepness;  // turns a gradient per cell into rise over run
uniform float uRelief;
uniform vec3 uSun;
uniform vec3 uFill;

out vec4 outColor;

const float LAST = ${N - 1}.0;

ivec2 clampCell(ivec2 c) {
  return clamp(c, ivec2(0), ivec2(int(LAST)));
}

// Catmull-Rom sample of the height grid, with the same weights as grid.ts.
// Returns the height and its gradient per cell. The curve passes through
// every grid point, so summits and contours land where the data says.
vec3 sampleHeight(vec2 m) {
  vec2 p = m * LAST;
  vec2 ip = floor(p);
  vec2 f = p - ip;
  vec2 f2 = f * f;
  vec2 f3 = f2 * f;
  vec2 w[4];
  w[0] = (-f3 + 2.0 * f2 - f) / 2.0;
  w[1] = (3.0 * f3 - 5.0 * f2 + 2.0) / 2.0;
  w[2] = (-3.0 * f3 + 4.0 * f2 + f) / 2.0;
  w[3] = (f3 - f2) / 2.0;
  vec2 d[4];
  d[0] = (-3.0 * f2 + 4.0 * f - 1.0) / 2.0;
  d[1] = (9.0 * f2 - 10.0 * f) / 2.0;
  d[2] = (-9.0 * f2 + 8.0 * f + 1.0) / 2.0;
  d[3] = (3.0 * f2 - 2.0 * f) / 2.0;
  ivec2 base = ivec2(ip) - 1;
  vec3 acc = vec3(0.0);
  for (int j = 0; j < 4; j++) {
    for (int i = 0; i < 4; i++) {
      float h = texelFetch(uHeight, clampCell(base + ivec2(i, j)), 0).r;
      acc += h * vec3(w[i].x * w[j].y, d[i].x * w[j].y, w[i].x * d[j].y);
    }
  }
  return acc;
}

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
    f.y);
}

// Antialiased line where v crosses a whole number. fw is how much v
// changes per pixel. Fades out where lines would merge into a solid tone, and
// on dead flat ground, where a line would smear into a wide band.
float isoline(float v, float fw, float width) {
  float dist = abs(fract(v - 0.5) - 0.5) / max(fw, 1e-7);
  float line = 1.0 - smoothstep(width - 0.5, width + 0.5, dist);
  return line * smoothstep(0.0002, 0.001, fw) *
    (1.0 - smoothstep(0.3, 0.6, fw * uScale));
}

float edgeLine(float v, float fw, float width) {
  float w = width * uScale;
  return 1.0 - smoothstep(w - 0.5, w + 0.5, abs(v) / max(fw, 1e-7));
}

vec3 ramp5(float t, vec3 a, vec3 b, vec3 c, vec3 d, vec3 e) {
  t = clamp(t, 0.0, 1.0) * 4.0;
  if (t < 1.0) return mix(a, b, t);
  if (t < 2.0) return mix(b, c, t - 1.0);
  if (t < 3.0) return mix(c, d, t - 2.0);
  return mix(d, e, t - 3.0);
}

// Hillshade from true slopes, with a weaker second light to the side of the
// sun. Returns a signed value: negative in shadow, positive on lit slopes.
float hillshade(vec2 grad) {
  float k = uSteepness * uRelief;
  vec3 n = normalize(vec3(-grad.x * k, grad.y * k, 1.0));
  return (max(dot(n, uSun), 0.0) / uSun.z - 1.0) * 0.75 +
    (max(dot(n, uFill), 0.0) / uFill.z - 1.0) * 0.25;
}

vec3 applyShade(vec3 col, float s, float strength) {
  vec3 shadow = col * vec3(0.32, 0.34, 0.46);
  vec3 lit = mix(col, vec3(1.0, 0.99, 0.93), 0.55);
  if (s < 0.0) return mix(col, shadow, clamp(-s * strength, 0.0, 1.0));
  return mix(col, lit, clamp(s * strength * 0.8, 0.0, 1.0));
}

void main() {
  float py = mix(uCanvasH - gl_FragCoord.y, gl_FragCoord.y, uFlipY);
  vec2 m = (vec2(gl_FragCoord.x, py) - uView.xy) / uView.z;
  if (m.x < 0.0 || m.y < 0.0 || m.x > 1.0 || m.y > 1.0) {
    outColor = vec4(0.0);
    return;
  }

  float cells = LAST / uView.z;   // grid cells per pixel
  vec3 hs;
  if (cells > 0.8) {
    // Zoomed out past the grid: average a few points to avoid shimmer.
    vec2 o = vec2(0.25, -0.25) / uView.z;
    hs = (sampleHeight(m + o.xx) + sampleHeight(m + o.xy) +
      sampleHeight(m + o.yx) + sampleHeight(m + o.yy)) / 4.0;
  } else {
    hs = sampleHeight(m);
  }
  float h = hs.x;
  vec2 grad = hs.yz;
  float perPixel = length(grad) * cells;   // height change per pixel
  float slope = length(grad) * uSteepness;
  float shade = hillshade(grad);

  if (uStyle == 4) {
    outColor = vec4(vec3(h), 1.0);
    return;
  }

  float e = (h - uSea) / max(1.0 - uSea, 1e-4);     // 0..1 above sea level
  float depth = (uSea - h) / max(uSea, 1e-4);       // 0..1 below it
  float lakeLevel = texelFetch(uLake, clampCell(ivec2(m * LAST + 0.5)), 0).r;
  bool ocean = h < uSea;
  bool lake = !ocean && lakeLevel > h;
  float river = texture(uRiver, m).r * uRivers;
  float grain = vnoise(m * 870.0) - 0.5;

  // Every fifth contour is a heavier index line.
  float cv = (h - uSea) / uInterval;
  float cw = perPixel / uInterval;
  float minor = isoline(cv, cw, 0.4 * uScale);
  float major = isoline(cv / 5.0, cw / 5.0, 0.75 * uScale);

  vec3 col;

  if (uStyle == 0) {
    // Topographic sheet: pale tints, brown contours, blue water.
    vec3 land = ramp5(e * 1.25,
      vec3(0.84, 0.90, 0.76), vec3(0.93, 0.93, 0.82), vec3(0.96, 0.92, 0.82),
      vec3(0.95, 0.91, 0.86), vec3(0.98, 0.97, 0.96));
    col = applyShade(land, shade, 0.42);
    vec3 ink = vec3(0.62, 0.42, 0.26);
    if (ocean) {
      col = mix(vec3(0.80, 0.90, 0.95), vec3(0.62, 0.79, 0.90),
        smoothstep(0.0, 0.7, depth));
      ink = vec3(0.42, 0.62, 0.78);
      minor *= 0.0;
      major = isoline(cv / 5.0, cw / 5.0, 0.45 * uScale) * 0.7;
    } else if (lake) {
      col = vec3(0.74, 0.87, 0.94);
      minor = 0.0;
      major = 0.0;
    } else {
      col = mix(col, vec3(0.30, 0.55, 0.76), river);
    }
    col = mix(col, ink, max(minor * 0.55, major * 0.85) * uContours);
    float shore = ocean || !lake
      ? edgeLine(h - uSea, perPixel, 0.8)
      : 0.0;
    if (lakeLevel > 0.0 && !ocean) shore = max(shore, edgeLine(h - lakeLevel, perPixel, 0.7));
    col = mix(col, vec3(0.24, 0.47, 0.66), shore);
  } else if (uStyle == 1) {
    // Shaded relief with hypsometric tints, in the style of a wall atlas.
    vec3 land = ramp5(pow(max(e, 0.0), 0.8),
      vec3(0.52, 0.69, 0.50), vec3(0.80, 0.83, 0.58), vec3(0.87, 0.74, 0.52),
      vec3(0.72, 0.58, 0.48), vec3(0.97, 0.97, 0.97));
    col = applyShade(land, shade, 0.95);
    col *= 1.0 + grain * 0.04;
    vec3 ink = col * 0.62;
    if (ocean) {
      col = ramp5(depth * 1.3,
        vec3(0.74, 0.87, 0.92), vec3(0.56, 0.76, 0.88), vec3(0.40, 0.63, 0.82),
        vec3(0.28, 0.50, 0.74), vec3(0.20, 0.38, 0.62));
      col = applyShade(col, shade, 0.12);
      minor = 0.0;
      major = 0.0;
    } else if (lake) {
      col = vec3(0.50, 0.72, 0.87);
      minor = 0.0;
      major = 0.0;
    } else {
      col = mix(col, vec3(0.25, 0.48, 0.72), river);
    }
    col = mix(col, ink, max(minor * 0.3, major * 0.5) * uContours);
    float shore = edgeLine(h - uSea, perPixel, 0.7);
    if (lakeLevel > 0.0 && !ocean) shore = max(shore, edgeLine(h - lakeLevel, perPixel, 0.6));
    col = mix(col, vec3(0.16, 0.34, 0.52), shore * 0.8);
  } else if (uStyle == 3) {
    // Steepness in classes, shaded lightly so landforms stay readable.
    float deg = degrees(atan(slope));
    ${SLOPE_CLASSES.map(
      ({ from, colour }) => `if (deg >= ${from}.0) col = ${glsl(colour)};`,
    ).join("\n    ")}
    col = applyShade(col, shade, 0.3);
    vec3 ink = vec3(0.25, 0.20, 0.18);
    if (ocean || lake) {
      col = vec3(0.60, 0.70, 0.78);
      minor = 0.0;
      major = 0.0;
    } else {
      col = mix(col, vec3(0.30, 0.45, 0.60), river);
    }
    col = mix(col, ink, max(minor * 0.3, major * 0.55) * uContours);
    col = mix(col, vec3(0.20, 0.32, 0.45), edgeLine(h - uSea, perPixel, 0.7));
  } else {
    // Ground cover picked from height and slope, like a satellite image.
    // The same rules produce the exported splatmap.
    float patches = vnoise(m * 40.0) * 0.6 + vnoise(m * 110.0) * 0.4;
    vec3 grass = mix(vec3(0.33, 0.47, 0.22), vec3(0.50, 0.53, 0.30),
      smoothstep(0.05, 0.5, e + (patches - 0.5) * 0.12));
    grass = mix(grass, vec3(0.20, 0.33, 0.18),
      smoothstep(0.5, 0.75, patches) * (1.0 - smoothstep(0.3, 0.5, e)) * 0.7);
    vec3 rockCol = mix(vec3(0.46, 0.42, 0.37), vec3(0.56, 0.54, 0.52), e);
    float rock = smoothstep(0.55, 1.05, slope + grain * 0.2);
    float snow = smoothstep(0.60, 0.70, e + (patches - 0.5) * 0.10) *
      (1.0 - smoothstep(1.2, 2.2, slope));
    float sand = 1.0 - smoothstep(0.004, 0.022, e + grain * 0.006);
    col = mix(grass, rockCol, rock);
    col = mix(col, vec3(0.94, 0.96, 0.98), snow);
    col = mix(col, vec3(0.82, 0.76, 0.58), sand);
    col = applyShade(col, shade, 1.05);
    col *= 1.0 + grain * 0.07;
    vec3 ink = col * 0.7;
    if (ocean) {
      col = ramp5(depth * 2.2,
        vec3(0.30, 0.62, 0.64), vec3(0.16, 0.44, 0.58), vec3(0.10, 0.31, 0.50),
        vec3(0.07, 0.22, 0.40), vec3(0.05, 0.16, 0.32));
      col = applyShade(col, shade, 0.2);
      // A thin line of surf along the coast.
      col = mix(col, vec3(0.86, 0.93, 0.92), edgeLine(h - uSea, perPixel, 0.9) * 0.6);
      minor = 0.0;
      major = 0.0;
    } else if (lake) {
      col = mix(vec3(0.22, 0.47, 0.56), vec3(0.10, 0.28, 0.44),
        smoothstep(0.0, 0.03, lakeLevel - h));
      minor = 0.0;
      major = 0.0;
    } else {
      col = mix(col, vec3(0.15, 0.36, 0.50), river);
    }
    col = mix(col, ink, max(minor * 0.25, major * 0.4) * uContours);
  }

  outColor = vec4(col, 1.0);
}`;

function compile(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader) ?? "Shader failed to compile");
  }
  return shader;
}

/** Unit vector toward a light, with x east, y north and z up. */
function direction(azimuth: number, altitude: number) {
  const a = (azimuth * Math.PI) / 180;
  const b = (altitude * Math.PI) / 180;
  return [Math.sin(a) * Math.cos(b), Math.cos(a) * Math.cos(b), Math.sin(b)];
}

export class Renderer {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private heightTex: WebGLTexture;
  private lakeTex: WebGLTexture;
  private riverTex: WebGLTexture;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};

  /** Side of the river mask this device can hold. */
  readonly riverSize: number;

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      antialias: false,
      premultipliedAlpha: true,
    });
    if (!gl) throw new Error("WebGL2 is not available in this browser.");
    this.gl = gl;
    this.riverSize = Math.min(
      RIVER_SIZE,
      gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
    );

    const program = gl.createProgram()!;
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(
        gl.getProgramInfoLog(program) ?? "Program failed to link",
      );
    }
    this.program = program;
    gl.useProgram(program);

    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW,
    );
    const aPos = gl.getAttribLocation(program, "aPos");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    for (const name of [
      "uHeight",
      "uLake",
      "uRiver",
      "uView",
      "uCanvasH",
      "uSea",
      "uStyle",
      "uContours",
      "uRivers",
      "uFlipY",
      "uScale",
      "uInterval",
      "uSteepness",
      "uRelief",
      "uSun",
      "uFill",
    ]) {
      this.uniforms[name] = gl.getUniformLocation(program, name);
    }

    this.heightTex = this.floatTexture();
    this.lakeTex = this.floatTexture();

    this.riverTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.riverTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R8,
      1,
      1,
      0,
      gl.RED,
      gl.UNSIGNED_BYTE,
      new Uint8Array([0]),
    );
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_MIN_FILTER,
      gl.LINEAR_MIPMAP_LINEAR,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  private floatTexture() {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, N, N);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  /** Upload heights, or just the part inside `rect`. */
  setHeight(data: Float32Array, rect?: Rect) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.heightTex);
    const r = rect ?? FULL;
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, N);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, r.x0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, r.y0);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      r.x0,
      r.y0,
      r.x1 - r.x0,
      r.y1 - r.y0,
      gl.RED,
      gl.FLOAT,
      data,
    );
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
  }

  setLakes(data: Float32Array) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.lakeTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, N, N, gl.RED, gl.FLOAT, data);
  }

  setRivers(source: ImageBitmap) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.riverTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  private bind(view: View, targetH: number, flipY: boolean, o: DrawOptions) {
    const gl = this.gl;
    const u = this.uniforms;
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.heightTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.lakeTex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.riverTex);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.uHeight, 0);
    gl.uniform1i(u.uLake, 1);
    gl.uniform1i(u.uRiver, 2);
    gl.uniform3f(u.uView, view.x, view.y, view.size);
    gl.uniform1f(u.uCanvasH, targetH);
    gl.uniform1f(u.uSea, o.sea);
    gl.uniform1i(u.uStyle, STYLES.indexOf(o.style));
    gl.uniform1f(u.uContours, o.contours ? 1 : 0);
    gl.uniform1f(u.uRivers, o.rivers ? 1 : 0);
    gl.uniform1f(u.uFlipY, flipY ? 1 : 0);
    gl.uniform1f(u.uScale, view.scale);
    gl.uniform1f(u.uInterval, o.interval / METRES);
    gl.uniform1f(u.uSteepness, METRES / o.cellMetres);
    gl.uniform1f(u.uRelief, o.relief);
    gl.uniform3fv(u.uSun, direction(o.azimuth, o.altitude));
    gl.uniform3fv(u.uFill, direction(o.azimuth - 40, o.altitude));
  }

  draw(view: View, options: DrawOptions) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.bind(view, this.canvas.height, false, options);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** Render the whole map off screen. Returns RGBA rows from the top down. */
  renderImage(size: number, scale: number, options: DrawOptions) {
    const gl = this.gl;
    const target = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, target);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, size, size);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      target,
      0,
    );
    gl.viewport(0, 0, size, size);
    // Flipped so the first row read back is the top of the map.
    this.bind({ x: 0, y: 0, size, scale }, size, true, options);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const pixels = new Uint8ClampedArray(size * size * 4);
    gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb);
    gl.deleteTexture(target);
    return pixels;
  }

  dispose() {
    const gl = this.gl;
    gl.deleteTexture(this.heightTex);
    gl.deleteTexture(this.lakeTex);
    gl.deleteTexture(this.riverTex);
    gl.deleteProgram(this.program);
  }
}
