#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const { parseArgs } = require('node:util');
const { parseJsonl } = require('../src/core/run-trace');
const { compare, markdown } = require('../src/core/eval-compare');

const usage = 'node desktop/scripts/eval-compare.js (--input <文件> [--baseline-arm <组名>] | --baseline <文件> --candidate <文件>)'
  + ' [--stage auto|screen|final] [--format md|json] [--out <文件>]';

function main() {
  const options = Object.fromEntries(['input', 'baseline-arm', 'baseline', 'candidate', 'stage', 'format', 'out']
    .map(key => [key, { type: 'string' }]));
  const { values: args } = parseArgs({ options: { ...options, help: { type: 'boolean' } } });
  if (args.help) return console.log(usage);
  const { input, baseline, candidate, stage, format = 'md', out } = args;
  if (!['md', 'json'].includes(format)) throw Error('输出格式只能是 md 或 json');
  const read = file => file && parseJsonl(fs.readFileSync(file, 'utf8'));
  const report = compare({ input: read(input), baseline: read(baseline), candidate: read(candidate),
    stage, baselineArm: args['baseline-arm'] });
  const text = format === 'json' ? JSON.stringify(report, null, 2) + '\n' : markdown(report);
  if (out) fs.writeFileSync(out, text, { mode: 0o600, flag: 'wx' }); // never truncate a frozen input
  else process.stdout.write(text);
}

try { main(); }
catch (error) {
  console.error(error.code === 'EEXIST' ? '输出文件已存在，请另选文件名' : error.code || error.message);
  console.error(usage);
  process.exitCode = 1;
}
