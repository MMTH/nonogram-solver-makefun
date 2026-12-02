// main.ts — entry for make.fun bounty "nonogram-solver-01-run-20261202".
//
// Kit interface (confirmed from the official kit, 2026-12-02):
//   Run:        node /bot/main.ts            (Node 22, erasable TS only)
//   Input dir:  $MAKEFUN_INPUT_DIR  ?? /input    (read-only in the sandbox)
//   Output dir: $MAKEFUN_OUTPUT_DIR ?? /output   (writable)
//   Instances:  every subdirectory <id> of the input dir (i001..i010),
//               processed in sorted order, each holding puzzle.txt:
//                 line 1: "<width> <height>"
//                 next <height> lines: row clues, top to bottom
//                 next <width>  lines: column clues, left to right
//               a clue is block lengths separated by one space; an
//               empty line's clue is written "0".
//   Answer:     <output>/<id>/solution.txt (the program creates the dir):
//               <height> lines of exactly <width> chars, '#' filled,
//               '.' empty, '\n' after each line (last optional), UTF-8,
//               at most 8,192 bytes.
//   Scoring:    per instance 1,000 pts iff the grid satisfies EVERY row
//               and column clue (any valid grid counts, planted or not),
//               else 0. Set score = 1,000 x mean, max 1,000,000. A reward
//               also needs beating the house baseline line-guess 1.0.0
//               and answering every instance in format.
//   Determinism: the entry is executed twice and the outputs must match
//               byte for byte. This program never reads the wall clock,
//               the network, or anything outside the input/output dirs;
//               the search budget is counted in WORK (search nodes),
//               identically on every run.
//
// The solver core lives in src/solver.ts and knows nothing of this file
// format; everything kit-specific is in this file.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { propagate, solve, UNKNOWN, type Clue, type Grid } from "./src/solver.ts";

// Deterministic per-puzzle work budget for solve() (half is spent as
// propagation-search nodes, half as row-DFS steps x50 across the four
// flip orientations). Measured on the official practice set with the
// current solver (local Node v24, 2026-12-02): budgets 3,000, 6,000
// and 20,000 all solve the SAME 5 of 10 puzzles (i001-i004, i006;
// score 500,000 vs the house baseline's 200,000) — the five large
// puzzles (44x43 and the four 60-70 ones) do not fall even at 20,000,
// they only burn wall time. Whole-set wall time locally: ~8 s at
// 3,000, ~16 s at 6,000, ~65 s at 20,000. The grader runs ONE slower
// CPU with a 60 s wall for the whole set, and a timed-out run earns
// nothing at all, so 3,000 is chosen for wall safety. Raise it only
// if a solver improvement is measured to crack a large puzzle.
export const PER_PUZZLE_WORK_BUDGET = 3_000;

export interface PuzzleInput {
  width: number;
  height: number;
  rowClues: Clue[];
  colClues: Clue[];
}

/** Parse one puzzle.txt exactly as the kit's generator writes it. */
export function parseInput(text: string): PuzzleInput {
  const lines = text.trim().split("\n");
  const [width, height] = lines[0]!.split(" ").map(Number) as [number, number];
  const clue = (l: string): Clue => (l.trim() === "0" ? [] : l.trim().split(/\s+/).map(Number));
  const rowClues = lines.slice(1, 1 + height).map(clue);
  const colClues = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rowClues, colClues };
}

/**
 * Solve one puzzle; returns the grid as rows of 0/1. If the search does
 * not finish within the work budget, falls back to the propagation-only
 * partial grid (unknowns become 0/empty) so the instance is still
 * answered in the stated format, exactly like the house baseline does.
 */
export function solvePuzzle(p: PuzzleInput, workBudget = PER_PUZZLE_WORK_BUDGET): number[][] {
  const solved: Grid | null = solve(p.rowClues, p.colClues, workBudget);
  let grid: Grid;
  if (solved) {
    grid = solved;
  } else {
    grid = new Int8Array(p.width * p.height).fill(UNKNOWN);
    propagate(grid, p.rowClues, p.colClues); // best deterministic partial
  }
  const out: number[][] = [];
  for (let r = 0; r < p.height; r++) {
    const row: number[] = [];
    for (let c = 0; c < p.width; c++) row.push(grid[r * p.width + c] === 1 ? 1 : 0);
    out.push(row);
  }
  return out;
}

/** Format a 0/1 grid as solution.txt text ('#' filled, '.' empty). */
export function formatOutput(grid: number[][]): string {
  return grid.map((row) => row.map((v) => (v === 1 ? "#" : ".")).join("")).join("\n") + "\n";
}

// ---- Entry point ---------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? "/input";
const O = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
for (const id of readdirSync(I).sort()) {
  const puzzle = parseInput(readFileSync(join(I, id, "puzzle.txt"), "utf8"));
  const answer = formatOutput(solvePuzzle(puzzle));
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, "solution.txt"), answer);
}
