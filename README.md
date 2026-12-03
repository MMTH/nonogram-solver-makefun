# Nonogram Solver — make.fun bounty "nonogram-solver-01-run-20261202"

Deterministic nonogram solver in TypeScript (zero dependencies, Node 22
erasable syntax only). Run as `node main.ts`: reads `/input/<id>/puzzle.txt`
(or `$MAKEFUN_INPUT_DIR`) and writes `/output/<id>/solution.txt`
(or `$MAKEFUN_OUTPUT_DIR`).

Practice set (official kit scorer): **500,000 / 1,000,000** — 5 of 10
puzzles solved (i001–i004, i006), 10/10 answered in format, whole set in
~8.4 s of the 60 s budget. Two runs produce byte-identical output.

Method: exact line solving by automaton DP + constraint propagation with
MRV branching, then a row-by-row DFS portfolio over the four flip
orientations; falls back to the propagated partial grid so every instance
is always answered in format. All budgets are counted in work (search
nodes), never wall-clock time, so runs are deterministic.

## Live badges

![make.fun bounty](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)
![live rank](https://make.fun/badge/nonogram-solver-01-run-20261202/MMTH/nonogram-solver-makefun/rank.svg)
![live reward](https://make.fun/badge/nonogram-solver-01-run-20261202/MMTH/nonogram-solver-makefun/reward.svg)

Competition: [Build the best nonogram solver](https://make.fun/bounty/nonogram-solver-01-run-20261202)
