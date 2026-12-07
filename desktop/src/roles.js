'use strict';

// Role settings for the coordinators, kept as readable files under roles/ (district.md = 小区总管, project.md = 项目总管).
// The <!-- --> note at the top is for whoever edits the file and never reaches the model. Read once per process.
const fs = require('fs');
const path = require('path');

const cache = new Map();
function role(name) {
  if (!cache.has(name))
    cache.set(name, fs.readFileSync(path.join(__dirname, 'roles', name + '.md'), 'utf8').replace(/<!--[\s\S]*?-->/g, '').trim());
  return cache.get(name);
}
module.exports = { role };
