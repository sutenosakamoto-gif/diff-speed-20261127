// The harness driver: node runs this file (node /bot/main.ts). It
// reads every case from cases.json in the input directory, answers
// each one with run() from ./solve.js, and writes the answers, in the
// cases' order, to answers.json in the output directory. Outside the
// sandbox the MAKEFUN_INPUT_DIR and MAKEFUN_OUTPUT_DIR environment
// variables stand in for /input and /output.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';

// Turn V8's incremental marking off before solve.js is imported, so
// all of its work runs under that setting (the house baseline runs
// the same way, and entries may tune V8's flags likewise).
setFlagsFromString('--no-incremental-marking');

const { run } = (await import(new URL('./solve.js', import.meta.url).href)) as {
  run: (input: unknown) => unknown;
};

const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const cases = JSON.parse(readFileSync(join(inputDir, 'cases.json'), 'utf8')) as {
  id: string;
  input: unknown;
}[];

const answers: unknown[] = [];
for (const c of cases) answers.push(run(c.input));
writeFileSync(join(outputDir, 'answers.json'), JSON.stringify(answers));
