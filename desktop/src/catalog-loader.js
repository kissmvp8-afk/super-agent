'use strict';
// One immutable snapshot per launch. A catalog can change model selection and estimates,
// never provider commands, API endpoints, keys or whether a provider is metered.
const fs = require('node:fs');
const path = require('node:path');
const bundled = require('./data/models-catalog.json');

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
const PREFIX = { deepseek: 'deepseek/', glm: 'zhipuai/' };
const LEVELS = ['light', 'normal', 'hard'];

function check(ok) {
  if (!ok) throw new Error('模型目录格式不正确');
}
function sameKeys(value, template) {
  check(value && typeof value === 'object' && !Array.isArray(value));
  check(Object.keys(value).length === Object.keys(template).length &&
    Object.keys(template).every(k => Object.hasOwn(value, k)));
}
function freeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
function validId(id, model) {
  if (typeof model !== 'string' || !MODEL.test(model) || model === 'null' || Object.hasOwn(Object.prototype, model)) return false;
  const prefix = PREFIX[id];
  return !prefix || (model.startsWith(prefix) && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(model.slice(prefix.length)));
}

function validateCatalog(data) {
  sameKeys(data, bundled);
  check(data.version === 1);
  for (const key of ['models', 'prices', 'ranking']) sameKeys(data[key], bundled[key]);
  for (const [id, table] of Object.entries(data.prices)) {
    check(table && typeof table === 'object' && Object.hasOwn(table, 'null'));
    for (const [model, price] of Object.entries(table)) {
      check(model === 'null' || validId(id, model));
      sameKeys(price, { tier: 0, rate: 0 });
      check([1, 2, 3].includes(price.tier) && Number.isFinite(price.rate) && price.rate > 0);
    }
  }
  for (const [id, preset] of Object.entries(data.models)) {
    sameKeys(preset, bundled.models[id]);
    check(Array.isArray(preset.options) && preset.options.length > 0);
    const listed = new Set();
    for (const item of preset.options) {
      check(Array.isArray(item) && item.length === 2);
      const [model, label] = item;
      check(validId(id, model) && Object.hasOwn(data.prices[id], model) && !listed.has(model));
      check(typeof label === 'string' && label.trim() && label.length <= 100 && !/[<>\x00-\x1f]/.test(label));
      listed.add(model);
    }
    for (const level of LEVELS) {
      const model = preset[level];
      check(validId(id, model) && Object.hasOwn(data.prices[id], model));
      if (id === 'deepseek') check(listed.has(model));
    }
  }
  check(data.handoff && typeof data.handoff === 'object' && !Array.isArray(data.handoff));
  for (const [from, to] of Object.entries(data.handoff)) {
    check(typeof to === 'string' && from !== to && Object.hasOwn(data.prices, from) && Object.hasOwn(data.prices, to));
  }
  for (const order of Object.values(data.ranking)) {
    check(Array.isArray(order) && order.length === Object.keys(data.prices).length &&
      new Set(order).size === order.length && order.every(id => typeof id === 'string' && Object.hasOwn(data.prices, id)));
  }
  return freeze(data);
}

const defaults = validateCatalog(bundled);
function loadCatalog(file, warn = console.warn) {
  if (!file) return defaults;
  try {
    check(path.isAbsolute(file));
    const stat = fs.statSync(file);
    check(stat.isFile() && stat.size <= 256 * 1024);
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    // Keep user-edited v1 catalogs created before direct API support.
    if (data.version === 1 && !Object.hasOwn(data.prices, 'openai-compat')) {
      data.prices['openai-compat'] = defaults.prices['openai-compat'];
      for (const order of Object.values(data.ranking)) order.push('openai-compat');
    }
    return validateCatalog(data);
  } catch {
    warn('无法读取自定义模型目录或内容无效，已使用随应用提供的目录。');
    return defaults;
  }
}

module.exports = { loadCatalog, catalog: loadCatalog(process.env.SUPER_AGENT_MODELS_CATALOG) };
