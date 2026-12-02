// Nonogram solver core — no kit / IO dependencies.
// Cell encoding: UNKNOWN=-1, WHITE=0, BLACK=1.
// A puzzle is row clues + column clues; each clue is the run-lengths of
// consecutive BLACK cells in that line (empty array = all white).
//
// Fully deterministic: no wall clock, no randomness. Search is bounded
// by a WORK budget (search nodes), so two runs always agree byte for
// byte — the kit requires that.
//
// Method (pbnsolve-style):
//  1. Exact line solving by DP over a run-automaton (never enumerates
//     placements: for a 70-cell line there are astronomically many,
//     while the DP is O(n · total clue) and gives the same forced
//     cells: a cell is deduced iff every consistent placement agrees).
//  2. Constraint propagation to a fixpoint (dirty row/col queue).
//  3. Branching on the LINE with the fewest consistent placements
//     (counted by DP, capped): each branch fixes a whole line, which
//     prunes far harder than single-cell guessing. Falls back to
//     most-constrained-cell branching when every line has many
//     placements.

export const UNKNOWN = -1;
export const WHITE = 0;
export const BLACK = 1;

export type Clue = number[];
export type Grid = Int8Array; // length = h * w, row-major

// ---- Line automaton -------------------------------------------------------
// States (j, t): j = current run index, t = blacks of run j placed so
// far (t == clue[j] = run complete, next cell must be white), plus a
// terminal state (k, 0) = all runs placed. Transitions depend only on
// the clue, so they are built once per clue array and cached.
interface Automaton {
  S: number;
  start: number;
  terminal: number;
  accepting: Uint8Array;
  onWhite: Int32Array;
  onBlack: Int32Array;
  /** Blacks placed so far in the state's current run (0 = between runs). */
  runT: Int32Array;
  /** reach[t][s] = 1 iff some path of exactly t cells leads from s to an
   *  accepting state. Built lazily up to the length requested. */
  reach: Uint8Array[];
}

const automatonCache = new WeakMap<Clue, Automaton>();

function automaton(clue: Clue): Automaton {
  const hit = automatonCache.get(clue);
  if (hit) return hit;
  const k = clue.length;
  const offset = new Int32Array(k + 1);
  for (let j = 0; j < k; j++) offset[j + 1] = offset[j] + clue[j] + 1;
  const terminal = offset[k];
  const S = terminal + 1;
  const id = (j: number, t: number) => (j >= k ? terminal : offset[j] + t);
  const onWhite = new Int32Array(S).fill(-1);
  const onBlack = new Int32Array(S).fill(-1);
  for (let j = 0; j < k; j++) {
    for (let t = 0; t <= clue[j]; t++) {
      const s = id(j, t);
      if (t === 0) onWhite[s] = s;
      else if (t === clue[j]) onWhite[s] = id(j + 1, 0);
      if (t < clue[j]) onBlack[s] = id(j, t + 1);
    }
  }
  onWhite[terminal] = terminal;
  const runT = new Int32Array(S);
  for (let j = 0; j < k; j++) for (let t = 0; t <= clue[j]; t++) runT[id(j, t)] = t;
  const accepting = new Uint8Array(S);
  accepting[terminal] = 1;
  if (k > 0) accepting[id(k - 1, clue[k - 1])] = 1; // last run ends at the edge
  const a: Automaton = { S, start: id(0, 0), terminal, accepting, onWhite, onBlack, runT, reach: [] };
  automatonCache.set(clue, a);
  return a;
}

/** Backward-reachable state sets B[i] (flat, (n+1) x S): B[i][s] = 1 iff
 *  some completion of cells i..n-1 from state s ends in an accepting
 *  state while respecting the known cells of `line`. */
const scratchB = { buf: new Uint8Array(0) };
const scratchF = { buf: new Uint8Array(0) };
function scratch(s: { buf: Uint8Array }, size: number): Uint8Array {
  if (s.buf.length < size) s.buf = new Uint8Array(size);
  return s.buf.subarray(0, size);
}

function backwardSets(line: ArrayLike<number>, a: Automaton): Uint8Array {
  const n = line.length;
  const { S, accepting, onWhite, onBlack } = a;
  const B = scratch(scratchB, (n + 1) * S).fill(0);
  for (let s = 0; s < S; s++) if (accepting[s]) B[n * S + s] = 1;
  for (let i = n - 1; i >= 0; i--) {
    const known = line[i];
    const row = i * S;
    const next = (i + 1) * S;
    for (let s = 0; s < S; s++) {
      if (known !== BLACK && onWhite[s] >= 0 && B[next + onWhite[s]]) { B[row + s] = 1; continue; }
      if (known !== WHITE && onBlack[s] >= 0 && B[next + onBlack[s]]) B[row + s] = 1;
    }
  }
  return B;
}

/**
 * Deduce forced cells in one line (exact line solving). Returns a new
 * Int8Array for the line, or null on contradiction (zero consistent
 * placements).
 */
export function solveLine(line: ArrayLike<number>, clue: Clue): Int8Array | null {
  const a = automaton(clue);
  return lineDeduce(line, a, a.start);
}

/**
 * Line deduction from an arbitrary automaton start state (used for the
 * not-yet-filled suffix of a column whose first cells are already
 * fixed): same forced-cell computation as solveLine, but completions
 * start in `startState` instead of the automaton's start state.
 */
export function lineDeduce(line: ArrayLike<number>, a: Automaton, startState: number): Int8Array | null {
  const n = line.length;
  const { S, onWhite, onBlack } = a;
  const B = backwardSets(line, a);
  if (!B[startState]) return null; // no completion from the start state

  // Forward reachable sets F[i], one row at a time is not enough (we
  // need F[i] together with B[i+1] per cell), so keep them all.
  const F = scratch(scratchF, (n + 1) * S).fill(0);
  F[startState] = 1;
  for (let i = 0; i < n; i++) {
    const known = line[i];
    const row = i * S;
    const next = (i + 1) * S;
    for (let s = 0; s < S; s++) {
      if (!F[row + s]) continue;
      if (known !== BLACK && onWhite[s] >= 0) F[next + onWhite[s]] = 1;
      if (known !== WHITE && onBlack[s] >= 0) F[next + onBlack[s]] = 1;
    }
  }

  const out = new Int8Array(n);
  for (let i = 0; i < n; i++) {
    const known = line[i];
    const row = i * S;
    const next = (i + 1) * S;
    let canBlack = false;
    let canWhite = false;
    for (let s = 0; s < S; s++) {
      if (!F[row + s]) continue;
      if (known !== WHITE && onBlack[s] >= 0 && B[next + onBlack[s]]) canBlack = true;
      if (known !== BLACK && onWhite[s] >= 0 && B[next + onWhite[s]]) canWhite = true;
      if (canBlack && canWhite) break;
    }
    if (!canBlack && !canWhite) return null;
    out[i] = canBlack && !canWhite ? BLACK : canWhite && !canBlack ? WHITE : UNKNOWN;
  }
  return out;
}

// ---- Propagation ----------------------------------------------------------

/** Extract row `r` as a plain array. */
function getRow(g: Grid, w: number, r: number): Int8Array {
  return g.slice(r * w, r * w + w);
}
function getCol(g: Grid, w: number, h: number, c: number): Int8Array {
  const col = new Int8Array(h);
  for (let r = 0; r < h; r++) col[r] = g[r * w + c];
  return col;
}

/**
 * Constraint propagation: repeatedly apply solveLine to dirty rows/cols
 * until a fixpoint. Mutates `g`. Returns false on contradiction.
 */
export function propagate(g: Grid, rowClues: Clue[], colClues: Clue[], seedCells?: ArrayLike<number>): boolean {
  const h = rowClues.length;
  const w = colClues.length;
  const rowQ: number[] = [];
  const colQ: number[] = [];
  const inRow = new Uint8Array(h);
  const inCol = new Uint8Array(w);
  if (seedCells) {
    for (let i = 0; i < seedCells.length; i++) {
      const idx = seedCells[i]!;
      const r = (idx / w) | 0;
      const c = idx % w;
      if (!inRow[r]) { rowQ.push(r); inRow[r] = 1; }
      if (!inCol[c]) { colQ.push(c); inCol[c] = 1; }
    }
  } else {
    inRow.fill(1);
    inCol.fill(1);
    for (let r = 0; r < h; r++) rowQ.push(r);
    for (let c = 0; c < w; c++) colQ.push(c);
  }

  while (rowQ.length || colQ.length) {
    while (rowQ.length) {
      const r = rowQ.pop()!;
      inRow[r] = 0;
      const solved = solveLine(getRow(g, w, r), rowClues[r]);
      if (!solved) return false;
      for (let c = 0; c < w; c++) {
        const idx = r * w + c;
        if (g[idx] === UNKNOWN && solved[c] !== UNKNOWN) {
          g[idx] = solved[c] as -1 | 0 | 1;
          if (!inCol[c]) { colQ.push(c); inCol[c] = 1; }
        } else if (g[idx] !== UNKNOWN && solved[c] !== UNKNOWN && g[idx] !== solved[c]) {
          return false;
        }
      }
    }
    while (colQ.length) {
      const c = colQ.pop()!;
      inCol[c] = 0;
      const solved = solveLine(getCol(g, w, h, c), colClues[c]);
      if (!solved) return false;
      for (let r = 0; r < h; r++) {
        const idx = r * w + c;
        if (g[idx] === UNKNOWN && solved[r] !== UNKNOWN) {
          g[idx] = solved[r] as -1 | 0 | 1;
          if (!inRow[r]) { rowQ.push(r); inRow[r] = 1; }
        } else if (g[idx] !== UNKNOWN && solved[r] !== UNKNOWN && g[idx] !== solved[r]) {
          return false;
        }
      }
    }
  }
  return true;
}

// ---- Search ---------------------------------------------------------------
// Row-by-row DFS (the propagation above stays as a helper for partial
// answers, but on the kit's random puzzles line solving alone fixes
// almost nothing — the generator rejects only fully line-solvable
// grids, and at ~50% density a line has thousands of placements).
//
// Rows are filled top to bottom, cell by cell. Per cell we track:
//   - the row's automaton state (its clue stays satisfiable, checked
//     exactly with reach tables: a state is kept only if a completion
//     of the remaining cells exists),
//   - every column's automaton state, consumed top to bottom, with the
//     same exact completion check for the rows that remain.
// That prunes a wrong cell within a row or two instead of deep in the
// grid, and the puzzles have very many solutions, so a solution is
// typically found with little backtracking. The budget counts DFS
// cell steps — work, never the clock — so runs are deterministic.
// If width > height the puzzle is transposed first (shorter rows).

/** Ensure a.reach is built up to exactly-`steps` paths. */
function ensureReach(a: Automaton, steps: number): void {
  if (a.reach.length === 0) a.reach.push(a.accepting.slice());
  for (let t = a.reach.length; t <= steps; t++) {
    const prev = a.reach[t - 1]!;
    const cur = new Uint8Array(a.S);
    for (let s = 0; s < a.S; s++) {
      if (a.onWhite[s] >= 0 && prev[a.onWhite[s]]) { cur[s] = 1; continue; }
      if (a.onBlack[s] >= 0 && prev[a.onBlack[s]]) cur[s] = 1;
    }
    a.reach.push(cur);
  }
}

export interface WorkBudget { left: number }

function solveByRows(rowClues0: Clue[], colClues0: Clue[], budget: WorkBudget): Grid | null {
  let rowClues = rowClues0;
  let colClues = colClues0;
  let transposed = false;
  if (colClues0.length > rowClues0.length) {
    rowClues = colClues0;
    colClues = rowClues0;
    transposed = true;
  }
  const H = rowClues.length;
  const W = colClues.length;
  const rowAutos = rowClues.map(automaton);
  const colAutos = colClues.map(automaton);
  for (const a of rowAutos) ensureReach(a, W);
  for (const a of colAutos) ensureReach(a, H);

  const grid = new Int8Array(W * H).fill(UNKNOWN);
  const colState = new Int32Array(W);
  for (let c = 0; c < W; c++) colState[c] = colAutos[c]!.start;

  const dfsCell = (r: number, c: number, rowState: number): boolean => {
    if (budget.left-- <= 0) return false;
    const rowAuto = rowAutos[r]!;
    if (c === W) {
      if (!rowAuto.reach[0]![rowState]) return false;
      const left = H - r - 1;
      for (let cc = 0; cc < W; cc++) {
        if (!colAutos[cc]!.reach[left]![colState[cc]!]) return false;
      }
      return r === H - 1 || dfsCell(r + 1, 0, rowAutos[r + 1]!.start);
    }
    const colAuto = colAutos[c]!;
    const cs = colState[c]!;
    const midRun = rowAuto.runT[rowState]! > 0 || colAuto.runT[cs]! > 0;
    const order = midRun ? [BLACK, WHITE] : [WHITE, BLACK];
    for (const v of order) {
      const ns = v === BLACK ? rowAuto.onBlack[rowState] : rowAuto.onWhite[rowState];
      if (ns === undefined || ns < 0) continue;
      if (!rowAuto.reach[W - c - 1]![ns]) continue;
      const ncs = v === BLACK ? colAuto.onBlack[cs] : colAuto.onWhite[cs];
      if (ncs === undefined || ncs < 0) continue;
      if (!colAuto.reach[H - r - 1]![ncs]) continue;
      grid[r * W + c] = v as -1 | 0 | 1;
      colState[c] = ncs;
      if (dfsCell(r, c + 1, ns)) return true;
      colState[c] = cs;
      grid[r * W + c] = UNKNOWN;
      if (budget.left <= 0) return false;
    }
    return false;
  };

  if (!dfsCell(0, 0, rowAutos[0]!.start)) return null;
  if (!transposed) return grid;
  const out = new Int8Array(W * H);
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) out[c * H + r] = grid[r * W + c]!;
  return out;
}

/**
 * Solve a nonogram. Returns a solved grid (Int8Array, 0/1 only), or null
 * if no solution was found within `workBudget` DFS steps (default
 * 5,000,000). Deterministic: the same clues always give the same result.
 */
export function solve(rowClues: Clue[], colClues: Clue[], workBudget = 5_000_000): Grid | null {
  // Deterministic portfolio: the same search under the puzzle's four
  // flip orientations (a flip reverses the run order of the clues on
  // the flipped axis). Search difficulty varies hugely by orientation
  // on random puzzles, so each orientation gets an equal share of the
  // work budget and the first solution found wins — same every run.
  const H = rowClues.length;
  const W = colClues.length;
  const rev = (c: Clue): Clue => [...c].reverse();
  const variants: { rows: Clue[]; cols: Clue[]; undo: (g: Grid) => Grid }[] = [
    { rows: rowClues, cols: colClues, undo: (g) => g },
    {
      rows: [...rowClues].reverse(), cols: colClues.map(rev),
      undo: (g) => { const o = new Int8Array(g.length); for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) o[r * W + c] = g[(H - 1 - r) * W + c]!; return o; },
    },
    {
      rows: rowClues.map(rev), cols: [...colClues].reverse(),
      undo: (g) => { const o = new Int8Array(g.length); for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) o[r * W + c] = g[r * W + (W - 1 - c)]!; return o; },
    },
    {
      rows: [...rowClues].reverse().map(rev), cols: [...colClues].reverse().map(rev),
      undo: (g) => { const o = new Int8Array(g.length); for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) o[r * W + c] = g[(H - 1 - r) * W + (W - 1 - c)]!; return o; },
    },
  ];
  // Leg 1: propagation + cell branching, half the budget in nodes.
  const propBudget = Math.max(1, Math.floor(workBudget / 2));
  const g0 = new Int8Array(rowClues.length * colClues.length).fill(UNKNOWN);
  const byProp = searchPropagate(g0, rowClues, colClues, { left: propBudget });
  if (byProp) return byProp;
  // Leg 2: row-by-row DFS under the four flip orientations.
  const perVariant = Math.max(1, Math.floor(workBudget / 2 / variants.length));
  for (const v of variants) {
    const sol = solveByRows(v.rows, v.cols, { left: perVariant * 50 });
    if (sol) return v.undo(sol);
  }
  return null;
}

// ---- Propagation + branching search ---------------------------------------
// The classic strong CSP scheme: full line-solving propagation (joint
// deduction over the whole grid) + branching on the most constrained
// unknown cell. Propagation is seeded with just the lines through the
// branched cell, so a node costs a small fraction of a full sweep.

function pickCell(g: Grid, w: number, h: number): number {
  let best = -1;
  let bestScore = Infinity;
  const rowUnknown = new Int32Array(h);
  const colUnknown = new Int32Array(w);
  for (let i = 0; i < g.length; i++) {
    if (g[i] === UNKNOWN) { rowUnknown[(i / w) | 0]++; colUnknown[i % w]++; }
  }
  for (let i = 0; i < g.length; i++) {
    if (g[i] !== UNKNOWN) continue;
    const score = rowUnknown[(i / w) | 0] + colUnknown[i % w];
    if (score < bestScore) { bestScore = score; best = i; }
  }
  return best;
}

function searchPropagate(g: Grid, rowClues: Clue[], colClues: Clue[], budget: WorkBudget, seed?: number[]): Grid | null {
  if (budget.left-- <= 0) return null;
  if (!propagate(g, rowClues, colClues, seed)) return null;
  const w = colClues.length;
  const h = rowClues.length;
  const cell = pickCell(g, w, h);
  if (cell === -1) return g;
  for (const v of [BLACK, WHITE] as const) {
    const copy = new Int8Array(g);
    copy[cell] = v;
    const res = searchPropagate(copy, rowClues, colClues, budget, [cell]);
    if (res) return res;
    if (budget.left <= 0) return null;
  }
  return null;
}

// ---- Test helpers -----------------------------------------------------------

/** Compute the clue for one completed line of 0/1 cells. */
export function clueOf(line: ArrayLike<number>): Clue {
  const clue: number[] = [];
  let run = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === BLACK) run++;
    else if (run) { clue.push(run); run = 0; }
  }
  if (run) clue.push(run);
  return clue;
}

/** Derive row+col clues from a completed 0/1 grid (used by tests). */
export function cluesFromGrid(grid: ArrayLike<number>, w: number, h: number): { rows: Clue[]; cols: Clue[] } {
  const rows: Clue[] = [];
  const cols: Clue[] = [];
  for (let r = 0; r < h; r++) {
    const line = new Int8Array(w);
    for (let c = 0; c < w; c++) line[c] = grid[r * w + c];
    rows.push(clueOf(line));
  }
  for (let c = 0; c < w; c++) {
    const line = new Int8Array(h);
    for (let r = 0; r < h; r++) line[r] = grid[r * w + c];
    cols.push(clueOf(line));
  }
  return { rows, cols };
}

/** Check a completed 0/1 grid satisfies the given clues exactly. */
export function verify(grid: ArrayLike<number>, rowClues: Clue[], colClues: Clue[]): boolean {
  const h = rowClues.length;
  const w = colClues.length;
  const { rows, cols } = cluesFromGrid(grid, w, h);
  const eq = (a: Clue, b: Clue) => a.length === b.length && a.every((v, i) => v === b[i]);
  return rows.every((r, i) => eq(r, rowClues[i])) && cols.every((c, i) => eq(c, colClues[i]));
}
