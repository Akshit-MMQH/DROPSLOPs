// A build as a solid block: one cube for every few milliseconds, stacked in the order the stages ran.
import { STAGES, type Stage, type Trace } from "../timeline.ts";

/** Milliseconds that one cube can stand for. */
const UNITS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000];
const MOST_CUBES = 10_500;
/** Height of the block compared to its width. */
const SLENDERNESS = 1.8;
const SMALLEST_SIDE = 9;
/** When a cube is covered that can always be seen. */
export const NEVER = 1e9;

export interface Layer {
  stage: Stage;
  cubes: number;
  /** The first row of the layer, and how many it has. */
  bottom: number;
  rows: number;
}

export interface Block {
  /** Milliseconds for each cube. */
  unit: number;
  /** Cubes along the bottom edge. Always odd, so that a single cube on top stands in the middle. */
  side: number;
  height: number;
  count: number;
  layers: Layer[];
  /** For each cube its place (x, y, z) and the second at which it was earned. */
  cubes: Float32Array;
  /** For each cube the index of its stage, how many cubes lie between it and the outside, and when it is covered. */
  looks: Float32Array;
}

/** The finest scale at which the block still has a size that every device can draw. */
export function unitFor(seconds: number): number {
  return UNITS.find((unit) => (seconds * 1000) / unit <= MOST_CUBES) ?? 5000;
}

function sideFor(cubes: number): number {
  const side = Math.cbrt(cubes / SLENDERNESS);
  return Math.max(SMALLEST_SIDE, 2 * Math.round((side - 1) / 2) + 1);
}

/** A place in a row, and which of its four neighbours is filled last. */
type Cell = [x: number, z: number, last: number];
const orders = new Map<number, Cell[]>();

/** The places in a row, from the middle outwards in squares. */
function orderOf(side: number): Cell[] {
  const known = orders.get(side);
  if (known) return known;
  const reach = (side - 1) / 2;
  const cells: Cell[] = [];
  for (let x = -reach; x <= reach; x++) for (let z = -reach; z <= reach; z++) cells.push([x, z, NEVER]);
  const ring = ([x, z]: Cell) => Math.max(Math.abs(x), Math.abs(z));
  const corner = ([x, z]: Cell) => Math.abs(x) + Math.abs(z);
  cells.sort((a, b) => ring(a) - ring(b) || corner(a) - corner(b) || a[0] - b[0] || a[1] - b[1]);
  const numbers = new Map(cells.map(([x, z], number) => [x * side + z, number]));
  for (const cell of cells) {
    if (ring(cell) === reach) continue;
    const here = cell[0] * side + cell[1];
    cell[2] = Math.max(...[here - side, here + side, here - 1, here + 1].map((place) => numbers.get(place)!));
  }
  orders.set(side, cells);
  return cells;
}

/**
 * Stacks what had happened `at` seconds after the first stage started. Every stage starts a new row, so an
 * unfinished row below it shows as a groove. A stage that took less time than one cube still gets one.
 * `expected` is how long the whole build will probably take. It keeps a running one from changing its scale.
 */
export function layOut(trace: Trace, at: number, expected = 0): Block {
  const whole = Math.max(at, expected);
  const unit = unitFor(whole);
  const side = sideFor((whole * 1000) / unit);
  const order = orderOf(side);
  const reach = (side - 1) / 2;

  const layers: Layer[] = [];
  const spans: { start: number; seconds: number; index: number }[] = [];
  let count = 0;
  let height = 0;
  for (const { stage, start, end } of trace.segments) {
    if (start > at) break;
    const seconds = Math.max(0, Math.min(end ?? at, at) - start);
    const cubes = Math.max(1, Math.round((seconds * 1000) / unit));
    const rows = Math.ceil(cubes / order.length);
    layers.push({ stage, cubes, bottom: height, rows });
    spans.push({ start, seconds, index: STAGES.indexOf(stage) });
    count += cubes;
    height += rows;
  }

  const cubes = new Float32Array(count * 4);
  const looks = new Float32Array(count * 3);
  let next = 0;
  layers.forEach(({ cubes: amount, bottom }, layer) => {
    const { start, seconds, index } = spans[layer]!;
    for (let i = 0; i < amount; i++, next++) {
      const [x, z] = order[i % order.length]!;
      cubes[next * 4] = x;
      cubes[next * 4 + 1] = bottom + Math.floor(i / order.length) + 0.5;
      cubes[next * 4 + 2] = z;
      cubes[next * 4 + 3] = start + (seconds * (i + 1)) / amount;
      looks[next * 3] = index;
      looks[next * 3 + 1] = reach - Math.max(Math.abs(x), Math.abs(z));
    }
  });

  // Once a cube has a neighbour on every side, nobody can see it any more. The one above it always comes last.
  const sizes = layers.flatMap(({ cubes: amount, rows }) =>
    Array.from({ length: rows }, (_, row) => Math.min(order.length, amount - row * order.length)),
  );
  let first = 0;
  sizes.forEach((size, row) => {
    const below = sizes[row - 1] ?? order.length;
    const above = sizes[row + 1] ?? 0;
    for (let i = 0; i < size; i++) {
      const isCovered = i < below && i < above && order[i]![2] < size;
      looks[(first + i) * 3 + 2] = isCovered ? cubes[(first + size + i) * 4 + 3]! : NEVER;
    }
    first += size;
  });
  return { unit, side, height, count, layers, cubes, looks };
}

/** The rows of each stage in a block that is still waiting for its first build, and the air between them. */
const WAITING = [3, 6, 4, 2, 1];
const AIR = 2.5;

/**
 * Before anything was ever built: a whole block, but its layers hover above each other and wait to be pressed together.
 * It takes one second to come together.
 */
export function apart(): Block {
  const side = 13;
  const order = orderOf(side);
  const reach = (side - 1) / 2;
  const count = WAITING.reduce((sum, rows) => sum + rows, 0) * order.length;
  const cubes = new Float32Array(count * 4);
  const looks = new Float32Array(count * 3);
  let next = 0;
  let bottom = 0;
  WAITING.forEach((rows, stage) => {
    for (let row = 0; row < rows; row++) {
      for (const [x, z] of order) {
        const depth = reach - Math.max(Math.abs(x), Math.abs(z));
        const isInside = depth > 0 && row < rows - 1 && (row > 0 || stage === 0);
        cubes.set([x, bottom + row + 0.5, z, next / count], next * 4);
        // The cube above it always comes last, one whole row later.
        looks.set([stage, depth, isInside ? (next + order.length) / count : NEVER], next * 3);
        next++;
      }
    }
    bottom += rows + AIR;
  });
  return { unit: 1, side, height: bottom - AIR, count, layers: [], cubes, looks };
}

/** For example "5 ms" or "1 s". */
export const describeUnit = (unit: number) => (unit < 1000 ? `${unit} ms` : `${unit / 1000} s`);
