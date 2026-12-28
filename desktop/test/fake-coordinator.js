'use strict';
// The 总管's AI in the window tests: every sentence is read by an AI now (heard-first.js, 2026-12-27), so the stand-in programs need one
// that takes requests down. Reads the prompt on stdin. What a sentence means is said by the test itself, as an object
// of { "the sentence": { action, … } }; a sentence it does not name is a question when it asks something, else one new request.
const fs = require('node:fs');

function answer(prompt, means = {}) {
  const said = /<<<用户输入\n([^]*?)\n用户输入>>>/.exec(prompt)?.[1] || '';
  const known = Object.entries(means).find(([words]) => said.includes(words))?.[1];
  const action = known || (/[？?]/.test(said) ? { action: 'answer' } : { action: 'create_request', request_text: said, mode: 'plan' });
  const reply = action.reply || (action.action === 'answer' ? '看过了，都在账上。' : '好，我记下了。');
  return '<<<REPLY\n' + reply + '\nREPLY>>>\n<<<COORD_JSON\n' + JSON.stringify({ ...action, reply: undefined }) + '\nCOORD_JSON>>>';
}

// a line for a fake program written in shell, after it has read stdin into $input
// means: the object itself, or the path of a file with it when the test changes it while the app runs
function shell(means) {
  const q = s => "'" + String(s).replace(/'/g, "'\\''") + "'";
  return 'case "$input" in *COORD_JSON*) printf \'%s\' "$input" | ' + q(process.execPath) + ' ' + q(__filename) + ' ' + q(typeof means === 'string' ? means : JSON.stringify(means)) + '; exit 0 ;; esac';
}

module.exports = { answer, shell };
if (require.main === module) {
  const given = process.argv[2];
  const means = JSON.parse(given.startsWith('{') ? given : fs.existsSync(given) ? fs.readFileSync(given, 'utf8') : '{}');
  console.log(answer(fs.readFileSync(0, 'utf8'), means));
}
