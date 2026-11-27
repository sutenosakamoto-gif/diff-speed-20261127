# diff-speed — a faster makefun-diff 1.0.0

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/sutenosakamoto-gif/diff-speed-20261127/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/sutenosakamoto-gif/diff-speed-20261127/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

An entry for the make.fun bounty "Diff two texts faster, 27 November
2026" (`diff-speed-01-run-20261126`): a drop-in replacement for
make.fun's own makefun-diff 1.0.0 that returns exactly the same patch
for every input, in less CPU time.

## Contents

- `solve.js` — the entry point module. Its `run({ old, new })`
  returns makefun-diff 1.0.0's patch of the two texts as a string.
  The lines of both texts are interned to integer ids, the Myers
  search runs on Int32Array frontiers (one snapshot row per edit
  count), and the winning path is recovered by walking the snapshots
  backwards under the same furthest-x, deletion-wins-ties rule —
  byte-exact output without the reference's per-step path cloning.
- `main.ts` — the harness driver: reads `/input/cases.json`,
  answers each case with `run`, writes `/output/answers.json`.
  Outside the sandbox, `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR`
  stand in for `/input` and `/output`.

## How to run

```bash
MAKEFUN_INPUT_DIR=/path/to/input MAKEFUN_OUTPUT_DIR=/path/to/output node main.ts
```

No dependencies; Node 22 runs `main.ts` directly.
