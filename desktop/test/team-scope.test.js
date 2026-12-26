'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path'), fs = require('node:fs'), os = require('node:os');
const { TeamScope } = require('../src/team-scope');
const { Settings } = require('../src/settings');
const { Experts } = require('../src/experts');
const { collectGuildContext } = require('../src/neighborhood-guild');
function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-team-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'settings.json'), settings = new Settings(file);
  const team = new TeamScope(root, folder => settings.teamFor(folder));
  for (const folder of ['/a', '/b', '/c']) {
    settings.setProject(folder);
    settings.setCollaboration(folder, folder === '/c' ? '实验室2' : '实验室1', 'ou_owner');
  }
  return { team, settings, file, root };
}
test('private entries can only be appended, reselected by matching projects and explicitly disconnected', t => {
  const { team, settings, file } = setup(t);
  assert.equal(new Settings(file).teamFor('/a'), '实验室1');
  assert.equal(new Settings(file).feishuOwner, 'ou_owner');
  const item = { kind: 'lesson', text: '比较训练指标和训练样本 /Users/secret/log.json', raw: 'do not share' };
  const id = team.append('/a', item);
  assert.equal(team.append('/b', item), id);
  assert.equal(team.list('/b').length, 1);
  assert.doesNotMatch(JSON.stringify(team.list('/b')), /secret|do not share/);
  assert.deepEqual(team.list('/c'), []);
  const query = '训练指标', context = currentFolder => collectGuildContext({ currentFolder, query, team });
  assert.match(context('/b'), /团队私有资料/);
  assert.equal(context('/c'), '');
  settings.setCollaboration('/b', '', '');
  assert.equal(context('/b'), '');
  assert.throws(() => team.append('/b', item));
  assert.equal(team.list('/a').length, 1);
  assert.throws(() => settings.setCollaboration('/a', '../bad', ''));
  assert.throws(() => settings.setCollaboration('/a', 'ok', 'not an ID'));
  assert.throws(() => team.append('/a', { kind: 'lesson', text: 'sk-' + 'a'.repeat(30) }));
});
test('expert snapshots exclude private taste, executable rules and history, and never overwrite damage', t => {
  const { team, root } = setup(t);
  const expert = new Experts(path.join(root, 'experts.json')).teamProfiles()[0];
  const id = team.append('/a', { ...expert, source: 'secret' });
  assert.deepEqual(Object.keys(team.list('/b')[0]).sort(), ['checks','id','kind','name']);
  const file = path.join(team.folder('/a'), id + '.json');
  fs.writeFileSync(file, '{}');
  assert.deepEqual(team.list('/a'), []);
  assert.throws(() => team.append('/a', expert));
  assert.equal(fs.readFileSync(file, 'utf8'), '{}');
});
