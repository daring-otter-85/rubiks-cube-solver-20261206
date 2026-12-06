# Rubik's Cube solver — make.fun `rubiks-cube-solver-01-run-20261206`

A from-scratch Kociemba two-phase solver in a single `main.ts`
(Node 22, no dependencies), built for make.fun's
"Build the best Rubik's Cube solver, 6 December 2026" bounty
($150 total, 1st $30).

## How it works

- Cubie model (`cp`/`co`/`ep`/`eo`) with the 18 half-turn-metric moves.
- Coordinates: twist (2187), flip (2048), UD-slice (495), corner perm
  (40320), UD-edge perm (40320), slice perm (24).
- Move tables built from representative cubes; pruning tables built by
  BFS (slice-twist, slice-flip, twist-flip, slice-corner, slice-edge).
- Phase 1 (IDA\*) reaches the subgroup H; phase 2 (IDA\* over the 10
  moves U, U2, U', D, D2, D', R2, L2, F2, B2) finishes inside H.
- One node budget is shared across the set's ten cubes; pass 1 solves
  every cube, pass 2 spends the rest of the budget shortening. The
  budget — never wall clock — is the only stopping rule, so two runs
  write identical bytes.

## Run

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `$MAKEFUN_INPUT_DIR/<id>/cube.txt` (54-letter facelet string,
Kociemba order) for ids `i001`..`i010` and writes
`$MAKEFUN_OUTPUT_DIR/<id>/solution.txt` (space-separated moves).

## Local results

| set | score | lengths | runtime |
| --- | --- | --- | --- |
| practice (kit) | 663744 | 18–21 | ~12 s |
| fresh random set 1 | 718600 | 16–20 | ~14 s |
| fresh random set 2 | 696408 | 18–21 | ~14 s |
| fresh random set 3 | 656016 | 18–21 | ~14 s |

House baseline (two-phase 1.0.0) scores 585405 on the practice set.
All 10/10 solved on every set; two runs on the practice set are
byte-identical.
