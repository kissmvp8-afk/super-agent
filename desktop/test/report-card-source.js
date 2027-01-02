'use strict';
// The chat's round report card as it is shipped: roundReportCard and the small functions above it, cut out of renderer/app.js
// (Windows checks the file out with CRLF). Used by report-figures.test.js and result-views-e2e.js.
const fs = require('node:fs');
const path = require('node:path');

exports.source = () => {
  const lines = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8').split(/\r?\n/);
  const from = lines.indexOf('  var reportsOpen = new Set();'), card = lines.findIndex(l => l.startsWith('  function roundReportCard(')), to = lines.indexOf('  }', card);
  if (from < 0 || card < from || to < card) throw new Error('roundReportCard is not where it was in app.js');
  return lines.slice(from, to + 1).join('\n');
};
