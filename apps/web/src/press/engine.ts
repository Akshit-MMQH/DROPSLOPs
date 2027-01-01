// Draws the block. Plain WebGL 2, because all it needs is one cube, many times. No React in here.
import { type Block, NEVER } from "./layout.ts";

/** How long a cube falls, in real seconds. */
export const FLIGHT = 0.9;
const FIELD_OF_VIEW = 0.26;
const YAW = 0.66;
const PITCH = 0.2;
/** How far around the pointer cubes come loose, compared to the width of the block. */
const REACH = 0.36;
/** Cubes are drawn from the front to the back, sorted into this many slices. */
const SLICES = 64;
/** The menu lies over the top of the picture, this many pixels high. Nothing bright may fall behind its words. */
const ROOF = 56;

export interface Frame {
  /** Where the middle of the block stands, from 0 to 1 of the canvas. */
  x: number;
  floor: number;
  /** The most it may fill of the height and of the width. */
  height: number;
  width: number;
}

/** A point on the left edge of a layer, in CSS pixels. */
export interface Anchor {
  x: number;
  y: number;
}

export interface Press {
  setBlock(block: Block, options: { live: boolean; failed: boolean }): void;
  /** Shows the build `at` seconds after it started. `speed` is how many of those pass in a real second. */
  setClock(at: number, speed: number): void;
  setFrame(frame: Frame): void;
  /** In CSS pixels from the corner of the canvas. Returns the layer under it. Null when it is gone. */
  point(x: number, y: number): number | null;
  leave(): void;
  resize(): void;
  destroy(): void;
}

const CUBE_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec3 corner;
layout(location = 1) in vec3 side;
layout(location = 2) in vec4 home;
layout(location = 3) in vec2 look; // stage, depth
layout(location = 4) in vec4 loose;
uniform mat4 view;
uniform mat4 projection;
uniform vec3 clock; // at, seconds of the build that pass during a fall, top of the picture
uniform float broken; // the stage that failed, or -1
uniform float mirror;
uniform float moment;
out vec3 vLocal;
out vec3 vWorld;
flat out vec3 vX;
flat out vec3 vY;
flat out vec3 vZ;
flat out vec4 vLook; // stage, depth, looseness, chance
out vec3 vSide;

float chance(vec3 p, float n) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719)) + n * 4.1414) * 43758.5453); }
mat3 turn(vec3 axis, float angle) {
  vec3 a = normalize(axis); float s = sin(angle), c = cos(angle), o = 1.0 - c;
  return mat3(o*a.x*a.x+c, o*a.x*a.y+a.z*s, o*a.z*a.x-a.y*s, o*a.x*a.y-a.z*s, o*a.y*a.y+c, o*a.y*a.z+a.x*s, o*a.z*a.x+a.y*s, o*a.y*a.z-a.x*s, o*a.z*a.z+c);
}
void main() {
  vec4 r = vec4(chance(home.xyz, 1.0), chance(home.xyz, 2.0), chance(home.xyz, 3.0), chance(home.xyz, 4.0));
  float fallen = clamp((clock.x - home.w) / max(clock.y, 1e-4), 0.0, 1.0);
  // A stage that failed does not land. What it left behind stays in the air.
  if (abs(look.x - broken) < 0.5) fallen = min(fallen, 0.45 + 0.5 * r.x);
  float angle = r.x * 6.2832, away = 3.0 + 9.0 * sqrt(r.y);
  vec3 from = vec3(cos(angle) * away, clock.z + 4.0 + 10.0 * r.z, sin(angle) * away);
  float gather = 1.0 - pow(1.0 - min(fallen / 0.86, 1.0), 3.0);
  vec3 place = vec3(mix(from.x, home.x, gather), mix(from.y, home.y, fallen * fallen), mix(from.z, home.z, gather));
  float tumble = pow(1.0 - min(fallen / 0.94, 1.0), 1.4) * (3.0 + 6.0 * r.w);
  mat3 rotation = turn(r.xyz - 0.5 + vec3(0.01), tumble + loose.w * (1.2 + 2.0 * r.w + 0.25 * sin(moment * (0.6 + r.y) + r.z * 6.0)));
  // Nothing appears out of thin air: a cube grows while it is still above the picture.
  float scale = smoothstep(0.0, 0.08, fallen);
  vec3 world = place + loose.xyz + vec3(0.0, 0.3 * loose.w * sin(moment * 0.9 + r.x * 6.0), 0.0) + rotation * corner * scale;
  world.y *= mirror;
  mat3 flip = mat3(1.0, 0.0, 0.0, 0.0, mirror, 0.0, 0.0, 0.0, 1.0);
  vLocal = corner; vSide = side; vWorld = world;
  vX = flip * rotation[0]; vY = flip * rotation[1]; vZ = flip * rotation[2];
  vLook = vec4(look, max(loose.w, 1.0 - fallen), r.w);
  gl_Position = projection * view * vec4(world, 1.0);
}`;

const CUBE_FRAGMENT = `#version 300 es
precision highp float;
in vec3 vLocal;
in vec3 vWorld;
in vec3 vSide;
flat in vec3 vX;
flat in vec3 vY;
flat in vec3 vZ;
flat in vec4 vLook;
uniform vec3 eye;
uniform vec4 lamp; // where the light on top is, and how strong
uniform vec4 opening; // where the pointer has opened the block, and how far
uniform vec2 extent; // width and height of the block
uniform float mirror;
uniform vec2 roof; // the heights between which falling cubes come out of the dark
out vec4 color;

const vec3 AMBER = vec3(0.89, 0.36, 0.035);
float lobe(vec3 r, vec3 d, float n) { return pow(max(dot(r, normalize(d)), 0.0), n); }

void main() {
  // Rounds the edges of the flat faces, which is where metal catches the light.
  vec3 a = abs(vLocal), f = abs(vSide), s = sign(vLocal);
  vec2 uv = f.x > 0.5 ? a.yz : f.y > 0.5 ? a.xz : a.xy;
  float edge = 0.5 - max(uv.x, uv.y);
  float pixel = max(fwidth(edge), 1e-4);
  float bevel = 1.0 - smoothstep(0.0, max(0.11, pixel * 1.3), edge);
  float seam = smoothstep(0.0, max(0.04, pixel * 0.8), edge);
  vec3 toEdge = f.x > 0.5 ? (uv.x > uv.y ? vec3(0.0, s.y, 0.0) : vec3(0.0, 0.0, s.z))
              : f.y > 0.5 ? (uv.x > uv.y ? vec3(s.x, 0.0, 0.0) : vec3(0.0, 0.0, s.z))
              : (uv.x > uv.y ? vec3(s.x, 0.0, 0.0) : vec3(0.0, s.y, 0.0));
  // No two cubes lie perfectly straight, so each one mirrors a slightly different part of the room.
  float own = vLook.w;
  vec3 tilt = (fract(own * vec3(17.13, 91.7, 43.3)) - 0.5) * 0.17;
  vec3 n = normalize(mat3(vX, vY, vZ) * normalize(vSide + toEdge * bevel * 0.8 + tilt));
  vec3 p = vec3(vWorld.x, vWorld.y * mirror, vWorld.z);
  n.y *= mirror;
  vec3 v = normalize(vec3(eye.x, eye.y * mirror, eye.z) - p);
  vec3 r = reflect(-v, n);

  float up = p.y / extent.y;
  float flying = clamp(vLook.z * 2.0, 0.0, 1.0);
  float stage = vLook.x;
  float shade = (stage < 0.5 ? 0.42 : stage < 1.5 ? 0.6 : stage < 2.5 ? 0.82 : 1.0) * mix(0.8, 1.12, fract(own * 7.7));
  float polish = mix(0.3, 2.1, pow(fract(own * 31.7), 3.0));

  // A large soft light above, a tall one on the left that reaches the upper half, and an edge light behind.
  float fall = mix(0.05, 1.0, pow(clamp(up, 0.0, 1.0), 1.5));
  float spot = exp(-pow(length(vec2((p.x - p.z) / extent.x + 0.7, (up - 0.86) * 1.45)), 2.0) * 1.5);
  float left = max(dot(n, normalize(vec3(-0.45, 0.25, 0.85))), 0.0);
  float light = 1.9 * max(n.y, 0.0) * mix(0.22, 1.0, clamp(up, 0.0, 1.0)) + 0.78 * left * left * (0.07 * fall + spot) + 0.03 * fall;
  float gloss = 2.1 * lobe(r, vec3(-0.25, 1.0, -0.3), 9.0) * fall
              + 1.6 * lobe(r, vec3(-0.95, 0.22, 0.1), 7.0) * (0.08 * fall + spot)
              + 0.8 * lobe(r, vec3(1.0, 0.3, -0.55), 12.0) * fall;
  float covered = mix(1.0 / (1.0 + 2.4 * vLook.y), 1.0, max(max(n.y, 0.0) * 0.85, flying));
  vec3 metal = vec3(0.80, 0.81, 0.85) * shade * (light + gloss * polish * 0.55) * covered;
  metal += vec3(0.80, 0.82, 0.88) * bevel * seam * (0.04 + 0.5 * max(n.y, 0.0)) * fall * covered * 0.6;
  metal *= mix(0.42, 1.0, seam);

  // Amber is what is live: the last cube on top, and the inside when the block is opened.
  vec3 toLamp = lamp.xyz - p;
  metal += AMBER * lamp.w * (0.25 + shade) * 1.5 * max(dot(n, normalize(toLamp)) * 0.7 + 0.3, 0.0) / (1.0 + dot(toLamp, toLamp) * 22.0 / (extent.x * extent.x)) * step(-0.5, p.y - lamp.y + 3.0) * seam;
  vec3 toOpening = opening.xyz - p;
  float close = exp(-dot(toOpening, toOpening) * 13.0 / (extent.x * extent.x)) * opening.w;
  float inside = smoothstep(0.5, 2.5, vLook.y) * (1.0 - smoothstep(0.3, 0.9, vLook.z));
  metal += AMBER * close * (inside * (0.5 + 2.6 * own * own) + 2.4 * flying * max(dot(n, normalize(toOpening)), 0.0)) * mix(0.35, 1.0, seam);
  if (stage > 3.5) metal = mix(metal, AMBER * (1.0 + 0.7 * max(n.y, 0.0) + 0.5 * bevel) * mix(0.55, 1.0, seam), lamp.w * (1.0 - 0.6 * flying));

  vec3 mapped = metal * (1.0 + metal * 0.12) / (1.0 + metal);
  mapped = pow(clamp(mapped * 1.18, 0.0, 1.0), vec3(1.0 / 2.2));
  float fade = mirror > 0.0 ? smoothstep(roof.x, roof.y, gl_FragCoord.y) : 0.42 * exp(-p.y * 7.0 / extent.y);
  color = vec4(mapped * fade, fade);
}`;

const AIR_VERTEX = `#version 300 es
void main() { gl_Position = vec4(vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0), 0.0, 1.0); }`;

/** A shaft of light, a pool of it on the floor, and grain, which also hides the steps in dark gradients. */
const AIR_FRAGMENT = `#version 300 es
precision highp float;
uniform vec4 stage; // middle, floor, width and height of the block in pixels
uniform vec4 lamp;  // place and size of the amber light in pixels, how strong it is
uniform vec2 size;
out vec4 color;
float chance(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec2 p = gl_FragCoord.xy;
  float x = (p.x - stage.x) / stage.z, y = (p.y - stage.y) / stage.w;
  float width = mix(1.15, 0.62, clamp(y / 1.3, 0.0, 1.0));
  float shaft = exp(-pow(abs(x) / width, 2.2) * 1.4) * smoothstep(-0.05, 0.9, y) * mix(0.5, 1.25, clamp(y, 0.0, 1.4));
  shaft *= 1.0 - 0.8 * smoothstep(1.4, 2.1, y); // The lamp hangs not far above the block. Text can stand over it.
  float haze = exp(-x * x * 0.16) * smoothstep(-0.25, 0.9, y) * 0.4;
  float pool = exp(-(x * x * 0.4 + pow(y * (y < 0.0 ? 9.0 : 16.0), 2.0)));
  vec3 light = vec3(0.214, 0.218, 0.228) * (shaft + haze) + vec3(0.2, 0.204, 0.212) * pool;
  float d = length(p - lamp.xy) / lamp.z;
  light += vec3(0.95, 0.5, 0.1) * lamp.w * (0.3 * exp(-d * 0.9) + 0.07 * exp(-d * 0.3));
  light += (chance(p) - 0.5) * 0.022 * smoothstep(0.0, 0.04, light.r + light.g);
  light = max(light, 0.0);
  color = vec4(light, max(light.r, max(light.g, light.b)) * 0.5);
}`;

// The corners of each face with its direction, and the two triangles between them. Seen from outside, they run
// counterclockwise.
const TRIANGLES = new Uint16Array([0, 1, 2, 3, 4, 5].flatMap((face) => [0, 1, 2, 0, 2, 3].map((corner) => face * 4 + corner)));
const CORNERS = (() => {
  const data: number[] = [];
  for (let axis = 0; axis < 3; axis++) {
    for (const sign of [-1, 1]) {
      for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
        const corner = [0, 0, 0];
        const side = [0, 0, 0];
        corner[axis] = sign / 2;
        corner[(axis + 1) % 3] = (u * sign) / 2;
        corner[(axis + 2) % 3] = v / 2;
        side[axis] = sign;
        data.push(...corner, ...side);
      }
    }
  }
  return new Float32Array(data);
})();

/** Browsers do this in the background, and it can take most of a second. Asking earlier would stop the whole page. */
async function compile(gl: WebGL2RenderingContext, vertex: string, fragment: string) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  const background = gl.getExtension("KHR_parallel_shader_compile");
  while (background && !gl.isContextLost() && !gl.getProgramParameter(program, background.COMPLETION_STATUS_KHR)) {
    await new Promise(requestAnimationFrame);
  }
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) || "The shaders do not work here");
  }
  const places = new Map<string, WebGLUniformLocation | null>();
  return {
    program,
    at(name: string) {
      if (!places.has(name)) places.set(name, gl.getUniformLocation(program, name));
      return places.get(name) ?? null;
    },
  };
}

type Vector = [x: number, y: number, z: number];

/** Fails if the browser cannot do it. The caller then shows a picture. */
export async function createPress(
  canvas: HTMLCanvasElement,
  { onDraw, onFail, still }: { onDraw: (anchors: Anchor[]) => void; onFail: () => void; still: boolean },
): Promise<Press> {
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    antialias: true,
    powerPreference: "low-power",
    // Without a graphics chip this would be a slide show. A still picture is better.
    failIfMajorPerformanceCaveat: true,
  });
  if (!gl) throw new Error("No WebGL 2");
  const [cubes, air] = await Promise.all([
    compile(gl, CUBE_VERTEX, CUBE_FRAGMENT),
    compile(gl, AIR_VERTEX, AIR_FRAGMENT),
  ]);

  const vertices = gl.createVertexArray();
  gl.bindVertexArray(vertices);
  const attribute = (location: number, size: number, stride: number, offset: number, each: number) => {
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset);
    gl.vertexAttribDivisor(location, each);
  };
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, CORNERS, gl.STATIC_DRAW);
  attribute(0, 3, 24, 0, 0);
  attribute(1, 3, 24, 12, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, TRIANGLES, gl.STATIC_DRAW);
  /** The cubes of one picture, first those in the mirror and then all: place and time, look, offset and looseness. */
  let packed = new Float32Array(0);
  const instances = gl.createBuffer();
  const startAt = (cube: number) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, instances);
    attribute(2, 4, 40, cube * 40, 1);
    attribute(3, 2, 40, cube * 40 + 16, 1);
    attribute(4, 4, 40, cube * 40 + 24, 1);
  };
  /** The cubes that can be seen, and in which slice of the block each one stands. */
  let seen = new Uint16Array(0);
  let slices = new Uint8Array(0);
  /** For each slice, where its next cube belongs. */
  const turns = new Uint16Array(SLICES + 1);

  let block: Block | null = null;
  let live = false;
  let broken = -1;
  let at = 0;
  let speed = 1;
  let frame: Frame = { x: 0.5, floor: 0.9, height: 0.8, width: 0.8 };
  let width = 1;
  let height = 1;
  let ratio = 1;
  /** Offset (3) and looseness of each cube, and how fast they change. */
  let loose = new Float32Array(0);
  let pace = new Float32Array(0);
  let anyLoose = false;
  /** Around all cubes that are not in their place, with one more on every side, because those can be seen too. */
  const open = { from: [NEVER, NEVER, NEVER] as Vector, to: [-NEVER, -NEVER, -NEVER] as Vector };
  let pointer: Vector | null = null;
  let push: Vector = [0, 0, 1];
  /** Where the block was last opened. It closes a moment after the pointer has gone. */
  const opening = { at: [0, 0, 0] as Vector, width: 0 };
  // The view follows the pointer a little.
  const lean = { x: 0, y: 0, toX: 0, toY: 0 };
  let request = 0;
  let last = 0;
  let isProven = false;
  /** Nothing is drawn while the block is out of view. */
  let isSeen = true;
  const view = new IntersectionObserver((entries) => {
    isSeen = entries.at(-1)!.isIntersecting;
    wake();
  });
  view.observe(canvas);

  /** Everything about the camera that the drawing, the pointer and the anchors share. */
  function camera() {
    const side = block?.side ?? 11;
    const tall = Math.max(block?.height ?? 0, side * 1.45);
    const yaw = YAW + lean.x * 0.16;
    const pitch = PITCH + lean.y * 0.05;
    // Seen over the corner, a block is 1.41 times as wide as its side.
    const rows = Math.max((tall * 1.06) / frame.height, (side * 1.42 * height) / width / frame.width);
    const distance = rows / (2 * Math.tan(FIELD_OF_VIEW / 2));
    const target: Vector = [0, tall * 0.5, 0];
    const eye: Vector = [
      Math.sin(yaw) * Math.cos(pitch) * distance,
      target[1] + Math.sin(pitch) * distance,
      Math.cos(yaw) * Math.cos(pitch) * distance,
    ];
    const back: Vector = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
    const right: Vector = [Math.cos(yaw), 0, -Math.sin(yaw)];
    const up: Vector = [
      back[1] * right[2] - back[2] * right[1],
      back[2] * right[0] - back[0] * right[2],
      back[0] * right[1] - back[1] * right[0],
    ];
    const zoom = 1 / Math.tan(FIELD_OF_VIEW / 2);
    // Moves the picture instead of the camera, so the block stands straight wherever it is on the page.
    const base = project([0, 0, 0], eye, right, up, back, zoom, 0, 0);
    const shiftX = frame.x * 2 - 1;
    const shiftY = 1 - frame.floor * 2 - base[1];
    return { eye, right, up, back, zoom, shiftX, shiftY, tall };
  }

  function project(p: Vector, eye: Vector, right: Vector, up: Vector, back: Vector, zoom: number, shiftX: number, shiftY: number) {
    const d: Vector = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]];
    const depth = -(d[0] * back[0] + d[1] * back[1] + d[2] * back[2]);
    const x = ((d[0] * right[0] + d[1] * right[1] + d[2] * right[2]) * zoom * height) / width / depth + shiftX;
    const y = ((d[0] * up[0] + d[1] * up[1] + d[2] * up[2]) * zoom) / depth + shiftY;
    return [x, y] as const;
  }

  function draw() {
    if (!block || !gl) return;
    const c = camera();
    const toPixels = (p: Vector) => {
      const [x, y] = project(p, c.eye, c.right, c.up, c.back, c.zoom, c.shiftX, c.shiftY);
      return { x: ((x + 1) / 2) * width, y: ((1 - y) / 2) * height };
    };
    const lampOn = live ? Math.min(1, Math.max(0, (at - endOf(block)) / Math.max(speed * FLIGHT, 1e-3))) : 0;
    const top: Vector = [0, block.height + 0.4, 0];

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const foot = toPixels([0, 0, 0]);
    const head = toPixels([0, c.tall, 0]);
    const lampAt = toPixels(top);
    const cube = (foot.y - head.y) / c.tall;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.useProgram(air.program);
    gl.uniform4f(air.at("stage"), foot.x * ratio, (height - foot.y) * ratio, cube * block.side * ratio, (foot.y - head.y) * ratio);
    gl.uniform4f(air.at("lamp"), lampAt.x * ratio, (height - lampAt.y) * ratio, cube * block.side * 0.2 * ratio, lampOn);
    gl.uniform2f(air.at("size"), canvas.width, canvas.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.enable(gl.DEPTH_TEST);
    gl.useProgram(cubes.program);
    const { eye, right, up, back } = c;
    const dot = (a: Vector) => -(a[0] * eye[0] + a[1] * eye[1] + a[2] * eye[2]);
    gl.uniformMatrix4fv(cubes.at("view"), false, [
      right[0], up[0], back[0], 0, right[1], up[1], back[1], 0, right[2], up[2], back[2], 0, dot(right), dot(up), dot(back), 1,
    ]);
    const near = 1;
    const far = 2000;
    gl.uniformMatrix4fv(cubes.at("projection"), false, [
      (c.zoom * height) / width, 0, 0, 0, 0, c.zoom, 0, 0, -c.shiftX, -c.shiftY, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0,
    ]);
    gl.uniform3f(cubes.at("clock"), at, speed * FLIGHT, c.tall);
    gl.uniform1f(cubes.at("broken"), broken);
    gl.uniform3f(cubes.at("eye"), eye[0], eye[1], eye[2]);
    gl.uniform4f(cubes.at("lamp"), top[0], top[1], top[2], lampOn);
    gl.uniform4f(cubes.at("opening"), opening.at[0], opening.at[1], opening.at[2], opening.width * lampOn);
    gl.uniform2f(cubes.at("extent"), block.side, c.tall);
    gl.uniform1f(cubes.at("moment"), last / 1000);
    gl.uniform2f(cubes.at("roof"), canvas.height - ROOF * ratio, canvas.height - ROOF * 2.2 * ratio);
    // The floor only mirrors the lower half.
    const { count, low } = pack(block, c.tall / 2, back);
    gl.bindVertexArray(vertices);
    gl.enable(gl.CULL_FACE);
    for (const mirror of [-1, 1]) {
      if (mirror === 1) gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.frontFace(mirror === 1 ? gl.CCW : gl.CW);
      gl.uniform1f(cubes.at("mirror"), mirror);
      startAt(mirror === 1 ? low : 0);
      gl.drawElementsInstanced(gl.TRIANGLES, TRIANGLES.length, gl.UNSIGNED_SHORT, 0, mirror === 1 ? count : low);
    }

    if (!isProven) {
      // Some drivers only find out that they cannot run the shaders when they have to draw.
      isProven = true;
      if (gl.getError() !== gl.NO_ERROR) return onFail();
    }
    const { side, layers } = block;
    onDraw(
      layers.map(({ bottom, rows, cubes }) => {
        // A layer of a few cubes is a small plate in the middle, not as wide as the block.
        const reach = cubes < side * side ? Math.floor((Math.sqrt(cubes) - 1) / 2) + 0.5 : side / 2;
        return toPixels([-reach, bottom + rows / 2, reach]);
      }),
    );
  }

  function endOf({ cubes: list, count }: Block) {
    return count === 0 ? 0 : (list[(count - 1) * 4 + 3] ?? 0);
  }

  /**
   * Hands over the cubes that can be seen. Three of four are somewhere inside, and some have not been earned yet.
   * They are stored from the bottom to the top, which is also how the mirror gets the `low` ones below `limit`.
   * The picture itself gets the nearest first, so that no time is spent on what they hide.
   */
  function pack(block: Block, limit: number, near: Vector) {
    const { cubes: list, looks, count: all, side, height: tall } = block;
    // A stage that failed never covers anything.
    const landed = Math.min(at - speed * FLIGHT, broken < 0 ? NEVER : startOf(block));
    const { from, to } = open;
    const reach = side + tall * near[1];
    let count = 0;
    let low = 0;
    turns.fill(0);
    for (let i = 0; i < all; i++) {
      const o = i * 4;
      const x = list[o]!;
      const y = list[o + 1]!;
      const z = list[o + 2]!;
      if (list[o + 3]! >= at) break;
      const isCovered = looks[i * 3 + 2]! < landed;
      if (isCovered && (x < from[0] || y < from[1] || z < from[2] || x > to[0] || y > to[1] || z > to[2])) continue;
      const depth = (x + loose[o]!) * near[0] + (y + loose[o + 1]!) * near[1] + (z + loose[o + 2]!) * near[2];
      const slice = Math.min(SLICES - 1, Math.max(0, Math.floor(((reach - depth) / (reach + side)) * SLICES)));
      seen[count] = i;
      slices[count] = slice;
      turns[slice + 1]!++;
      count++;
      if (y < limit) low = count;
    }
    for (let slice = 1; slice < SLICES; slice++) turns[slice]! += turns[slice - 1]!;
    for (let k = 0; k < count; k++) {
      if (k < low) write(block, seen[k]!, k);
      write(block, seen[k]!, low + turns[slices[k]!]!++);
    }
    gl!.bindBuffer(gl!.ARRAY_BUFFER, instances);
    gl!.bufferSubData(gl!.ARRAY_BUFFER, 0, packed, 0, (low + count) * 10);
    return { count, low };
  }

  function write({ cubes: list, looks }: Block, i: number, place: number) {
    const p = place * 10;
    for (let k = 0; k < 4; k++) {
      packed[p + k] = list[i * 4 + k]!;
      packed[p + 6 + k] = loose[i * 4 + k]!;
    }
    packed[p + 4] = looks[i * 3]!;
    packed[p + 5] = looks[i * 3 + 1]!;
  }

  /** When the first cube of the last stage was earned. */
  function startOf({ cubes: list, count, layers }: Block) {
    return list[(count - (layers.at(-1)?.cubes ?? 0)) * 4 + 3] ?? 0;
  }

  /** Pushes cubes near the pointer out, and lets the others snap back. */
  function relax(seconds: number) {
    if (!block || (!pointer && !anyLoose)) return;
    const step = Math.min(seconds, 1 / 30);
    const reach = block.side * REACH;
    const far = block.side * 0.3;
    anyLoose = false;
    open.from.fill(NEVER);
    open.to.fill(-NEVER);
    for (let i = 0; i < block.count; i++) {
      const o = i * 4;
      const wanted: [number, number, number, number] = [0, 0, 0, 0];
      if (pointer) {
        const dx = block.cubes[o]! - pointer[0];
        const dy = block.cubes[o + 1]! - pointer[1];
        const dz = block.cubes[o + 2]! - pointer[2];
        const near = 1 - Math.sqrt(dx * dx + dy * dy + dz * dz) / reach;
        if (near > 0) {
          const amount = near * near * (3 - 2 * near);
          const own = (i * 0.61803) % 1;
          // Out of the opening and to its edge, so that you can look inside.
          const depth = dx * push[0] + dy * push[1] + dz * push[2];
          const sideways = [dx - depth * push[0], dy - depth * push[1], dz - depth * push[2]] as const;
          const aside = Math.hypot(...sideways) || 1;
          const wide = ((reach * (0.8 + 0.5 * own) - aside * 0.6) / aside) * Math.min(1, near * 2.2);
          const out = far * (0.25 + own) * amount;
          wanted[0] = push[0] * out + sideways[0] * wide;
          wanted[1] = push[1] * out + sideways[1] * wide;
          wanted[2] = push[2] * out + sideways[2] * wide;
          wanted[3] = Math.min(1, near * 1.8);
        }
      }
      const isWanted = wanted[3] > 0;
      if (!isWanted && loose[o + 3] === 0 && pace[o + 3] === 0) continue;
      let moving = 0;
      for (let k = 0; k < 4; k++) {
        const force = (wanted[k]! - loose[o + k]!) * (isWanted ? 90 : 150) - pace[o + k]! * (isWanted ? 13 : 19);
        pace[o + k]! += force * step;
        loose[o + k]! += pace[o + k]! * step;
        moving += Math.abs(loose[o + k]!) + Math.abs(pace[o + k]!) * 0.05;
      }
      if (!isWanted && moving < 0.004) {
        for (let k = 0; k < 4; k++) loose[o + k] = pace[o + k] = 0;
        continue;
      }
      anyLoose = true;
      for (let k = 0; k < 3; k++) {
        open.from[k] = Math.min(open.from[k]!, block.cubes[o + k]! - 1.5);
        open.to[k] = Math.max(open.to[k]!, block.cubes[o + k]! + 1.5);
      }
    }
  }

  function loop(now: number) {
    request = 0;
    const seconds = Math.min((now - last) / 1000, 0.1);
    last = now;
    relax(seconds);
    opening.width += ((pointer ? 1 : 0) - opening.width) * (1 - Math.exp(-seconds * 7));
    if (!pointer && opening.width < 0.01) opening.width = 0;
    const ease = 1 - Math.exp(-seconds * 5);
    lean.x += (lean.toX - lean.x) * ease;
    lean.y += (lean.toY - lean.y) * ease;
    draw();
    const leaning = Math.abs(lean.toX - lean.x) + Math.abs(lean.toY - lean.y) > 0.002;
    if (anyLoose || pointer || leaning || opening.width > 0) wake();
  }

  /** Draws the next frame, and then only as long as something moves. */
  function wake() {
    if (request || document.hidden || !isSeen) return;
    request = requestAnimationFrame((now) => {
      if (now - last > 200) last = now - 16;
      loop(now);
    });
  }

  function resize() {
    width = canvas.clientWidth || 1;
    height = canvas.clientHeight || 1;
    // More than this costs a lot and shows little.
    ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(3_200_000 / (width * height)));
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    wake();
  }
  resize();

  return {
    setBlock(next, options) {
      block = next;
      live = options.live;
      broken = options.failed && next.count > 0 ? next.looks[(next.count - 1) * 3]! : -1;
      if (loose.length !== next.count * 4) {
        // A running build only adds cubes, so what is loose stays loose.
        const before = loose;
        const beforePace = pace;
        loose = new Float32Array(next.count * 4);
        pace = new Float32Array(next.count * 4);
        loose.set(before.subarray(0, loose.length));
        pace.set(beforePace.subarray(0, pace.length));
      }
      if (seen.length < next.count) {
        // With some room to spare, because a running build adds more cubes all the time.
        const room = Math.ceil(next.count * 1.25);
        seen = new Uint16Array(room);
        slices = new Uint8Array(room);
        packed = new Float32Array(room * 20);
        gl.bindBuffer(gl.ARRAY_BUFFER, instances);
        gl.bufferData(gl.ARRAY_BUFFER, packed.byteLength, gl.DYNAMIC_DRAW);
      }
      wake();
    },
    setClock(seconds, pace) {
      at = seconds;
      speed = pace;
      wake();
    },
    setFrame(next) {
      frame = next;
      wake();
    },
    point(x, y) {
      if (still || !block) return null;
      lean.toX = (x / width - frame.x) * 1.4;
      lean.toY = (y / height - 0.5) * 1.2;
      const c = camera();
      const nx = ((x / width) * 2 - 1 - c.shiftX) * (width / height) / c.zoom;
      const ny = (1 - (y / height) * 2 - c.shiftY) / c.zoom;
      const ray = [0, 1, 2].map((k) => c.right[k]! * nx + c.up[k]! * ny - c.back[k]!) as Vector;
      const hit = enter(c.eye, ray, block.side / 2, block.height);
      pointer = hit?.place ?? null;
      if (hit) {
        push = hit.side;
        // The light sits a little below the surface.
        opening.at = [0, 1, 2].map((k) => hit.place[k]! - hit.side[k]! * block!.side * 0.12) as Vector;
      }
      wake();
      if (!hit) return null;
      const row = Math.min(Math.max(hit.place[1], 0), block.height - 0.01);
      const layer = block.layers.findIndex(({ bottom, rows }) => row >= bottom && row < bottom + rows);
      return layer < 0 ? null : layer;
    },
    leave() {
      pointer = null;
      lean.toX = lean.toY = 0;
      wake();
    },
    resize,
    destroy() {
      cancelAnimationFrame(request);
      view.disconnect();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

/** Where a ray enters the block, and through which side. */
function enter(from: Vector, ray: Vector, half: number, height: number): { place: Vector; side: Vector } | null {
  const low: Vector = [-half, 0, -half];
  const high: Vector = [half, height, half];
  let near = 0;
  let far = Number.POSITIVE_INFINITY;
  let axis = -1;
  for (let k = 0; k < 3; k++) {
    if (Math.abs(ray[k]!) < 1e-9) {
      if (from[k]! < low[k]! || from[k]! > high[k]!) return null;
      continue;
    }
    const a = (low[k]! - from[k]!) / ray[k]!;
    const b = (high[k]! - from[k]!) / ray[k]!;
    if (Math.min(a, b) > near) {
      near = Math.min(a, b);
      axis = k;
    }
    far = Math.min(far, Math.max(a, b));
  }
  if (near > far || axis === -1) return null;
  const side: Vector = [0, 0, 0];
  side[axis] = -Math.sign(ray[axis]!);
  return { place: [0, 1, 2].map((k) => from[k]! + ray[k]! * near) as Vector, side };
}
