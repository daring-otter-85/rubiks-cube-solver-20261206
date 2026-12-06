// Two-phase Rubik's Cube solver, written from scratch for
// make.fun's rubiks-cube-solver-01-run-20261206 ($150, 1st $30).
//
// Kociemba two-phase search over the cubie model: phase 1 reaches the
// subgroup H (all corners/edges oriented, UD-slice edges in the slice)
// with pruning tables built by BFS; phase 2 finishes inside H with the
// 10 moves {U, U2, U', D, D2, D', R2, L2, F2, B2}. A shared node budget
// (never wall clock, so two runs write identical bytes) drives an
// iterative-deepening pass that keeps shortening each solution while
// budget lasts. Node 22, no dependencies, single file.
//
// Input:  $MAKEFUN_INPUT_DIR/<id>/cube.txt (54-letter facelet string,
//          Kociemba order, faces U R F D L B) for ids i001..i010.
// Output: $MAKEFUN_OUTPUT_DIR/<id>/solution.txt, moves separated by
//          spaces, half-turn metric.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------
// Small combinatorics
// ------------------------------------------------------------------
const FACT: number[] = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800];
const POW3: number[] = [1, 3, 9, 27, 81, 243, 729];
const POW2: number[] = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024];

function Cnk(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

// ------------------------------------------------------------------
// Cubie model. Faces U=0 R=1 F=2 D=3 L=4 B=5. A move is face*3+power:
// power 0 = quarter turn clockwise, 1 = half turn, 2 = counter-quarter.
// ------------------------------------------------------------------
type CubeT = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

const BASIC: { cp: number[]; co: number[]; ep: number[]; eo: number[] }[] = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

const MOVE_NAMES: string[] = [
  'U', 'U2', "U'", 'R', 'R2', "R'", 'F', 'F2', "F'",
  'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'",
];
const FACE_OF_MOVE: number[] = [0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5];
// Phase-2 moves: quarter/half turns of U and D, half turns of R, L, F, B.
const P2_MOVES: number[] = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

function identityCube(): CubeT {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function cloneCube(c: CubeT): CubeT {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// Multiply cube c by one basic face turn (c * face), in place.
function applyBasic(c: CubeT, face: number): void {
  const m = BASIC[face];
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = m.cp[to];
    cp[to] = c.cp[from];
    co[to] = (c.co[from] + m.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = m.ep[to];
    ep[to] = c.ep[from];
    eo[to] = (c.eo[from] + m.eo[to]) % 2;
  }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

// Apply move m (0..17) to cube c, in place.
function applyMove(c: CubeT, m: number): void {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyBasic(c, face);
}

function isSolved(c: CubeT): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ------------------------------------------------------------------
// Facelet string <-> cubie. Facelet indices use the kit's net:
// faces U R F D L B, nine facelets each, row by row.
// ------------------------------------------------------------------
const FACES = 'URFDLB';
function fl(face: string, n: number): number {
  return 9 * FACES.indexOf(face) + n - 1;
}
// Corner positions URF UFL ULB UBR DFR DLF DBL DRB; each entry lists its
// three facelets, U/D facelet first.
const CORNER_FACELET: number[][] = [
  [fl('U', 9), fl('R', 1), fl('F', 3)],
  [fl('U', 7), fl('F', 1), fl('L', 3)],
  [fl('U', 1), fl('L', 1), fl('B', 3)],
  [fl('U', 3), fl('B', 1), fl('R', 3)],
  [fl('D', 3), fl('F', 9), fl('R', 7)],
  [fl('D', 1), fl('L', 9), fl('F', 7)],
  [fl('D', 7), fl('B', 9), fl('L', 7)],
  [fl('D', 9), fl('R', 9), fl('B', 7)],
];
// Edge positions UR UF UL UB DR DF DL DB FR FL BL BR; U/D (or F/B for the
// slice edges) facelet first.
const EDGE_FACELET: number[][] = [
  [fl('U', 6), fl('R', 2)],
  [fl('U', 8), fl('F', 2)],
  [fl('U', 4), fl('L', 2)],
  [fl('U', 2), fl('B', 2)],
  [fl('D', 6), fl('R', 8)],
  [fl('D', 2), fl('F', 8)],
  [fl('D', 4), fl('L', 8)],
  [fl('D', 8), fl('B', 8)],
  [fl('F', 6), fl('R', 4)],
  [fl('F', 4), fl('L', 6)],
  [fl('B', 6), fl('L', 4)],
  [fl('B', 4), fl('R', 6)],
];
const CORNER_COLOR: string[] = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR: string[] = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s: string): CubeT {
  const f = s.trim().split('');
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    // The corner's orientation is the position, among its three
    // facelets, of the one coloured U or D.
    let ori = 0;
    while (ori < 3 && f[CORNER_FACELET[i][ori]] !== 'U' && f[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) throw new Error('bad corner at position ' + i);
    const a = f[CORNER_FACELET[i][ori]];
    const b = f[CORNER_FACELET[i][(ori + 1) % 3]];
    const c = f[CORNER_FACELET[i][(ori + 2) % 3]];
    let cubie = -1;
    for (let j = 0; j < 8; j++) {
      const col = CORNER_COLOR[j];
      if (col[0] === a && col[1] === b && col[2] === c) { cubie = j; break; }
    }
    if (cubie < 0) throw new Error('bad corner at position ' + i);
    cp[i] = cubie;
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = f[EDGE_FACELET[i][0]];
    const b = f[EDGE_FACELET[i][1]];
    let edge = -1;
    for (let j = 0; j < 12; j++) {
      const col = EDGE_COLOR[j];
      if ((col[0] === a && col[1] === b) || (col[0] === b && col[1] === a)) { edge = j; break; }
    }
    if (edge < 0) throw new Error('bad edge at position ' + i);
    ep[i] = edge;
    eo[i] = EDGE_COLOR[edge].indexOf(a);
  }
  return { cp, co, ep, eo };
}

// ------------------------------------------------------------------
// Coordinates. Twist 0..2186, flip 0..2047, UD-slice 0..494,
// corner perm 0..40319, UD-edge perm 0..40319, slice perm 0..23.
// ------------------------------------------------------------------
function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t += co[i] * POW3[6 - i];
  return t;
}

function flipOf(eo: number[]): number {
  let v = 0;
  for (let i = 0; i < 11; i++) v += eo[i] * POW2[10 - i];
  return v;
}

// Rank of the 4-subset holding the slice edges (FR FL BL BR = 8..11).
// The solved subset {8,9,10,11} ranks 0: rank the reversed positions
// q_j = 11 - p_{3-j} combinadically, rank = sum C(q_j, j+1).
function sliceOf(ep: number[]): number {
  const p: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) p.push(i);
  return Cnk(11 - p[3], 1) + Cnk(11 - p[2], 2) + Cnk(11 - p[1], 3) + Cnk(11 - p[0], 4);
}

function permRank(arr: number[]): number {
  const n = arr.length;
  let r = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (arr[j] < arr[i]) c++;
    r += c * FACT[n - 1 - i];
  }
  return r;
}

function cpermOf(cp: number[]): number { return permRank(cp); }
function epermOf(ep: number[]): number { return permRank(ep.slice(0, 8)); }
function spermOf(ep: number[]): number {
  return permRank([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8]);
}

// Inverse mappings, to build representative cubes for the move tables.
function twistToCo(t: number): number[] {
  const co = new Array(8).fill(0);
  let s = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = Math.floor(t / POW3[6 - i]) % 3;
    s += co[i];
  }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}

function flipToEo(v: number): number[] {
  const eo = new Array(12).fill(0);
  let s = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = Math.floor(v / POW2[10 - i]) % 2;
    s += eo[i];
  }
  eo[11] = s % 2;
  return eo;
}

function sliceToEp(s: number): number[] {
  const q = [0, 0, 0, 0];
  let rem = s;
  for (let k = 3; k >= 0; k--) {
    const bound = k < 3 ? q[k + 1] : 12;
    let pp = k;
    while (pp + 1 < bound && Cnk(pp + 1, k + 1) <= rem) pp++;
    q[k] = pp;
    rem -= Cnk(pp, k + 1);
  }
  // Slice positions, ascending: p_j = 11 - q_{3-j}.
  const p = [11 - q[3], 11 - q[2], 11 - q[1], 11 - q[0]];
  const ep = new Array(12);
  let si = 0;
  let ui = 0;
  for (let i = 0; i < 12; i++) {
    if (si < 4 && p[si] === i) { ep[i] = 8 + si; si++; }
    else { ep[i] = ui; ui++; }
  }
  return ep;
}

function permToArr(rank: number, n: number): number[] {
  const pool: number[] = [];
  for (let i = 0; i < n; i++) pool.push(i);
  const out: number[] = [];
  let r = rank;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = Math.floor(r / f);
    r %= f;
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

// ------------------------------------------------------------------
// Move tables. twistMove/flipMove/sliceMove cover all 18 moves;
// cpermMove/epermMove/spermMove cover the 10 phase-2 moves only.
// ------------------------------------------------------------------
// cperm/eperm reach 40319, past Int16's 32767, so every move table is
// Int32. (Int16 silently wrapped those values negative and left
// 181,248 sliceCorner/sliceEdge states unvisited.)
let twistMove: Int32Array;
let flipMove: Int32Array;
let sliceMove: Int32Array;
let cpermMove: Int32Array;
let epermMove: Int32Array;
let spermMove: Int32Array;

function buildMoveTables(): void {
  twistMove = new Int32Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const base = identityCube();
    base.co = twistToCo(t);
    for (let m = 0; m < 18; m++) {
      const c = cloneCube(base);
      applyMove(c, m);
      twistMove[t * 18 + m] = twistOf(c.co);
    }
  }
  flipMove = new Int32Array(2048 * 18);
  for (let v = 0; v < 2048; v++) {
    const base = identityCube();
    base.eo = flipToEo(v);
    for (let m = 0; m < 18; m++) {
      const c = cloneCube(base);
      applyMove(c, m);
      flipMove[v * 18 + m] = flipOf(c.eo);
    }
  }
  sliceMove = new Int32Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const base = identityCube();
    base.ep = sliceToEp(s);
    for (let m = 0; m < 18; m++) {
      const c = cloneCube(base);
      applyMove(c, m);
      sliceMove[s * 18 + m] = sliceOf(c.ep);
    }
  }
  cpermMove = new Int32Array(40320 * 10);
  epermMove = new Int32Array(40320 * 10);
  spermMove = new Int32Array(24 * 10);
  for (let c = 0; c < 40320; c++) {
    const base = identityCube();
    base.cp = permToArr(c, 8);
    for (let j = 0; j < 10; j++) {
      const cube = cloneCube(base);
      applyMove(cube, P2_MOVES[j]);
      cpermMove[c * 10 + j] = cpermOf(cube.cp);
    }
  }
  for (let e = 0; e < 40320; e++) {
    const base = identityCube();
    base.ep = permToArr(e, 8).concat([8, 9, 10, 11]);
    for (let j = 0; j < 10; j++) {
      const cube = cloneCube(base);
      applyMove(cube, P2_MOVES[j]);
      epermMove[e * 10 + j] = epermOf(cube.ep);
    }
  }
  for (let s = 0; s < 24; s++) {
    const base = identityCube();
    const sp = permToArr(s, 4);
    base.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8 + sp[0], 8 + sp[1], 8 + sp[2], 8 + sp[3]];
    for (let j = 0; j < 10; j++) {
      const cube = cloneCube(base);
      applyMove(cube, P2_MOVES[j]);
      spermMove[s * 10 + j] = spermOf(cube.ep);
    }
  }
}

// ------------------------------------------------------------------
// Pruning tables by BFS over a pair of coordinates. Index a*sizeB+b.
// Depths are small (<= 12), Int8 is plenty.
// ------------------------------------------------------------------
let sliceTwistPrun: Int8Array;
let sliceFlipPrun: Int8Array;
let twistFlipPrun: Int8Array;
let sliceCornerPrun: Int8Array;
let sliceEdgePrun: Int8Array;

function buildPrun(
  moveA: Int32Array, sizeA: number,
  moveB: Int32Array, sizeB: number,
  nMoves: number,
): Int8Array {
  const total = sizeA * sizeB;
  const prun = new Int8Array(total).fill(-1);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  prun[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const idx = queue[head++];
    const d = prun[idx];
    const a = (idx / sizeB) | 0;
    const b = idx % sizeB;
    const baseA = a * nMoves;
    const baseB = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const idx2 = moveA[baseA + m] * sizeB + moveB[baseB + m];
      if (prun[idx2] === -1) {
        prun[idx2] = d + 1;
        queue[tail++] = idx2;
      }
    }
  }
  return prun;
}

function buildPruningTables(): void {
  sliceTwistPrun = buildPrun(sliceMove, 495, twistMove, 2187, 18);
  sliceFlipPrun = buildPrun(sliceMove, 495, flipMove, 2048, 18);
  twistFlipPrun = buildPrun(twistMove, 2187, flipMove, 2048, 18);
  sliceCornerPrun = buildPrun(spermMove, 24, cpermMove, 40320, 10);
  sliceEdgePrun = buildPrun(spermMove, 24, epermMove, 40320, 10);
}

// Phase-1 lower bound for a (twist, flip, slice) state.
function phase1Bound(tw: number, fl: number, sl: number): number {
  const a = sliceTwistPrun[sl * 2187 + tw];
  const b = sliceFlipPrun[sl * 2048 + fl];
  const c = twistFlipPrun[tw * 2048 + fl];
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
}

// Phase-2 lower bound for a (corner perm, edge perm, slice perm) state.
function phase2Bound(cp: number, ep: number, sp: number): number {
  const a = sliceCornerPrun[sp * 40320 + cp];
  const b = sliceEdgePrun[sp * 40320 + ep];
  return a > b ? a : b;
}

// Two faces are opposite when they differ by 3 (U/D, R/L, F/B).
function opposite(f: number, g: number): boolean {
  return f - g === 3 || g - f === 3;
}

// ------------------------------------------------------------------
// Search. One shared node budget across the whole set; the budget is
// the only stopping rule, so runs are byte-identical.
// ------------------------------------------------------------------
let nodesLeft = 0; // global budget across the set
let callLeft = 0; // budget left for the current solve() call
let aborted = false;
let tickCount = 0;

function tick(): boolean {
  nodesLeft--;
  callLeft--;
  if ((++tickCount & 1023) === 0) {
    if (nodesLeft <= 0 || callLeft <= 0) aborted = true;
  }
  return !aborted;
}

// --- Phase 2: IDA* inside H, moves P2_MOVES only. -----------------
let p2Solution: number[] | null = null;

function p2dfs(
  cp: number, ep: number, sp: number,
  depth: number, prevFace: number, path: number[],
): boolean {
  if (!tick()) return false;
  if (depth === 0) {
    if (cp === 0 && ep === 0 && sp === 0) {
      p2Solution = path.slice();
      return true;
    }
    return false;
  }
  if (phase2Bound(cp, ep, sp) > depth) return false;
  for (let j = 0; j < 10; j++) {
    const m = P2_MOVES[j];
    const f = FACE_OF_MOVE[m];
    if (f === prevFace) continue;
    if (prevFace !== -1 && opposite(f, prevFace) && f < prevFace) continue;
    path.push(m);
    if (
      p2dfs(
        cpermMove[cp * 10 + j],
        epermMove[ep * 10 + j],
        spermMove[sp * 10 + j],
        depth - 1, f, path,
      )
    ) return true;
    path.pop();
    if (aborted) return false;
  }
  return false;
}

function phase2Search(cp: number, ep: number, sp: number, maxDepth: number): number[] | null {
  const lb = phase2Bound(cp, ep, sp);
  for (let d = lb; d <= maxDepth; d++) {
    p2Solution = null;
    if (p2dfs(cp, ep, sp, d, -1, [])) return p2Solution;
    if (aborted) return null;
  }
  return null;
}

// --- Phase 1: enumerate paths of exactly d1 moves ending in H. -----
// On each phase-1 solution, tryPhase2 runs; it returns true to stop
// everything (complete solution found), false to keep enumerating.
let p1Stop = false; // set when the phase-1 cap for this d1 is spent

function p1dfs(
  tw: number, fl: number, sl: number,
  depth: number, prevFace: number, path: number[],
  tryPhase2: (path: number[]) => boolean,
): boolean {
  if (!tick()) return false;
  if (depth === 0) {
    if (tw === 0 && fl === 0 && sl === 0) return tryPhase2(path);
    return false;
  }
  if (phase1Bound(tw, fl, sl) > depth) return false;
  for (let m = 0; m < 18; m++) {
    const f = FACE_OF_MOVE[m];
    if (f === prevFace) continue;
    if (prevFace !== -1 && opposite(f, prevFace) && f < prevFace) continue;
    path.push(m);
    if (
      p1dfs(
        twistMove[tw * 18 + m],
        flipMove[fl * 18 + m],
        sliceMove[sl * 18 + m],
        depth - 1, f, path, tryPhase2,
      )
    ) return true;
    path.pop();
    if (aborted || p1Stop) return false;
  }
  return false;
}

// Solve one cube. Iterates the phase-1 depth d1 from its lower bound
// upward; at each d1 it enumerates phase-1 prefixes (up to phase1Cap
// of them reaching H) and runs a phase-2 IDA* on each, keeping the
// shortest total found. Stops once a larger d1 cannot beat the best
// total. Returns the best solution up to maxTotal moves, or null when
// the call's node budget ran out before any solution was found.
function solveCube(
  cube: CubeT, maxTotal: number, phase1Cap: number,
): number[] | null {
  const tw0 = twistOf(cube.co);
  const fl0 = flipOf(cube.eo);
  const sl0 = sliceOf(cube.ep);
  const lb1 = phase1Bound(tw0, fl0, sl0);
  let best: number[] | null = null;
  for (let d1 = lb1; d1 <= 12 && !aborted; d1++) {
    // A larger d1 can only win while d1 + 1 < best length (phase 2
    // needs at least one move in practice, and 0 in theory).
    if (best !== null && d1 + 1 >= best.length) break;
    const d2max = Math.min(maxTotal, best !== null ? best.length - 1 : maxTotal) - d1;
    if (d2max < 0) continue;
    let tried = 0;
    p1Stop = false;
    p1dfs(tw0, fl0, sl0, d1, -1, [], (path) => {
      tried++;
      if (tried >= phase1Cap) p1Stop = true;
      // Replay the prefix to get the phase-1 end state.
      const end = cloneCube(cube);
      for (const m of path) applyMove(end, m);
      const cp = cpermOf(end.cp);
      const ep = epermOf(end.ep);
      const sp = spermOf(end.ep);
      if (phase2Bound(cp, ep, sp) > d2max) return false;
      const p2 = phase2Search(cp, ep, sp, d2max);
      if (p2 !== null) {
        const total = path.concat(p2);
        if (best === null || total.length < best.length) best = total;
      }
      // Keep enumerating: a later prefix at this d1 may give a
      // shorter phase 2. The cap (p1Stop) bounds the prefixes tried.
      return false;
    });
  }
  return best;
}

// One solve attempt with its own node allowance drawn from the global
// budget. Returns the solution or null.
function attempt(cube: CubeT, maxTotal: number, phase1Cap: number, allowance: number): number[] | null {
  callLeft = Math.min(allowance, nodesLeft);
  aborted = false;
  tickCount = 0;
  if (callLeft <= 0) return null;
  return solveCube(cube, maxTotal, phase1Cap);
}

// ------------------------------------------------------------------
// Driver: pass 1 solves every cube cheaply; pass 2 spends the rest
// of the budget shortening, round by round, until nothing improves
// or the budget is gone. A cube that pass 1 missed gets a deeper
// fallback before anything is written.
// ------------------------------------------------------------------
const TOTAL_BUDGET = 600_000_000;
const MAX_TOTAL = 22;

function solveAll(cubes: CubeT[]): number[][] {
  nodesLeft = TOTAL_BUDGET;
  const sols: (number[] | null)[] = cubes.map(() => null);

  for (let i = 0; i < cubes.length; i++) {
    sols[i] = attempt(cubes[i], MAX_TOTAL, 2000, Math.floor(TOTAL_BUDGET / 10));
    if (sols[i] !== null) continue;
    // Fallback: deeper total, more prefixes, bigger allowance.
    sols[i] = attempt(cubes[i], 26, 10, 30_000_000);
  }

  // Shortening rounds.
  for (let round = 0; round < 8 && nodesLeft > 1_000_000; round++) {
    let improved = false;
    for (let i = 0; i < cubes.length; i++) {
      if (nodesLeft <= 1_000_000) break;
      const cur = sols[i];
      if (cur === null || cur.length <= 14) continue;
      const shorter = attempt(cubes[i], cur.length - 1, 20000, 60_000_000);
      if (shorter !== null && shorter.length < cur.length) {
        sols[i] = shorter;
        improved = true;
      }
    }
    if (!improved) break;
  }

  return sols.map((s) => (s === null ? [] : s));
}

// ------------------------------------------------------------------
// I/O
// ------------------------------------------------------------------
function main(): void {
  const t0 = Date.now();
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(inputDir).sort();
  const cubes: CubeT[] = [];
  for (const id of ids) {
    const text = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8');
    cubes.push(fromFacelets(text));
  }
  buildMoveTables();
  console.error(`move tables built in ${Date.now() - t0}ms`);
  buildPruningTables();
  console.error(`pruning tables built in ${Date.now() - t0}ms`);
  const sols = solveAll(cubes);
  for (let i = 0; i < ids.length; i++) {
    const moves = sols[i].map((m) => MOVE_NAMES[m]).join(' ');
    mkdirSync(join(outputDir, ids[i]), { recursive: true });
    writeFileSync(join(outputDir, ids[i], 'solution.txt'), moves + '\n');
    console.error(`${ids[i]}: ${sols[i].length} moves`);
  }
  console.error(`done in ${Date.now() - t0}ms, nodes left ${nodesLeft}`);
}

main();
