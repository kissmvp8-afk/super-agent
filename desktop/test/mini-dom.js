'use strict';
// A page small enough for node --test: elements, classes, clicks that bubble, and the selectors the renderer really asks for (tag, #id, .class, [attr],
// [attr="v"], :scope, :not(…), :is(…), a space, > and commas). Nothing is laid out: every size is 0, so nothing animates either.
//   const { document, window } = page(html?)   -> html: the body of a page, read as written
const vm = require('node:vm');

function split(text, at) {   // at the top level only, not inside ( ) or [ ]
  const out = ['']; let deep = 0;
  for (const c of text) { if ('(['.includes(c)) deep++; if (')]'.includes(c)) deep--; if (!deep && c === at) out.push(''); else out[out.length - 1] += c; }
  return out.map(s => s.trim()).filter(Boolean);
}
const PART = /^(?:#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]|:(not|is)\(((?:[^()]|\([^()]*\))*)\)|:(scope)|([a-z][\w-]*|\*))/;
function one(node, simple, scope) {
  for (let rest = simple; rest;) {
    const m = PART.exec(rest);
    if (!m) throw new Error('mini-dom cannot read ' + simple);
    const [all, id, cls, attr, value, fn, inner, isScope, tag] = m;
    if (id && node.id !== id) return false;
    if (cls && !node.classList.contains(cls)) return false;
    if (attr && (node.getAttribute(attr) === null || (value !== undefined && node.getAttribute(attr) !== value))) return false;
    if (fn && matches(node, inner, scope) !== (fn === 'is')) return false;
    if (isScope && node !== scope) return false;
    if (tag && tag !== '*' && node.tagName !== tag.toUpperCase()) return false;
    rest = rest.slice(all.length);
  }
  return true;
}
function matches(node, selector, scope) {
  return split(selector, ',').some(path => {
    const steps = split(path.replace(/\s*>\s*/g, ' > '), ' ');
    const fit = (n, i) => {
      if (!n || !one(n, steps[i], scope)) return false;
      if (!i) return true;
      if (steps[i - 1] === '>') return fit(n.parentElement, i - 2);
      for (let up = n.parentElement; up; up = up.parentElement) if (fit(up, i - 1)) return true;
      return false;
    };
    return fit(node, steps.length - 1);
  });
}

class Text { constructor(text) { this.data = String(text); } get textContent() { return this.data; } remove() { this.parentElement?.drop(this); } cloneNode() { return new Text(this.data); } }
class Element {
  constructor(tag, document) {
    Object.assign(this, { tagName: tag.toUpperCase(), ownerDocument: document, childNodes: [], parentElement: null, attributes: {}, dataset: {}, heard: {}, hidden: false, offsetWidth: 0, offsetHeight: 0, offsetTop: 0, offsetLeft: 0 });
    this.style = { setProperty() {} };
    const names = () => this.className.split(/\s+/).filter(Boolean), set = list => { this.className = [...new Set(list)].join(' '); };
    this.className = '';
    this.classList = { contains: c => names().includes(c), add: (...c) => set([...names(), ...c]), remove: (...c) => set(names().filter(n => !c.includes(n))),
      toggle: (c, on = !names().includes(c)) => { if (on) set([...names(), c]); else set(names().filter(n => n !== c)); return on; } };
  }
  get id() { return this.attributes.id || ''; }
  set id(v) { this.attributes.id = v; }
  get children() { return this.childNodes.filter(n => n instanceof Element); }
  get isConnected() { return this === this.ownerDocument.body || Boolean(this.parentElement?.isConnected); }
  get textContent() { return this.childNodes.map(n => n.textContent).join(''); }
  set textContent(v) { this.replaceChildren(...(v === '' || v == null ? [] : [String(v)])); }
  setAttribute(k, v) { if (k === 'class') this.className = String(v); else if (k === 'hidden') this.hidden = true; else this.attributes[k] = String(v); }
  getAttribute(k) { return k === 'class' ? this.className : k === 'hidden' ? (this.hidden ? '' : null) : k.startsWith('data-') ? this.dataset[k.slice(5)] ?? null : this.attributes[k] ?? null; }
  removeAttribute(k) { if (k === 'hidden') this.hidden = false; else delete this.attributes[k]; }
  drop(n) { this.childNodes = this.childNodes.filter(c => c !== n); n.parentElement = null; }
  insertBefore(raw, before) {
    const n = typeof raw === 'object' ? raw : new Text(raw);
    n.remove();
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n);
    n.parentElement = this;
    return n;
  }
  append(...all) { for (const n of all) this.insertBefore(n, null); }
  prepend(...all) { const first = this.childNodes[0] || null; for (const n of all) this.insertBefore(n, first); }
  replaceChildren(...all) { for (const n of [...this.childNodes]) n.remove(); this.append(...all); }
  replaceWith(n) { this.parentElement.insertBefore(n, this); this.remove(); }
  remove() { const d = this.ownerDocument; if (d.activeElement && (d.activeElement === this || this.contains(d.activeElement))) d.activeElement = d.body; this.parentElement?.drop(this); }
  contains(n) { for (let at = n; at; at = at.parentElement) if (at === this) return true; return false; }
  cloneNode(deep) {
    const n = new Element(this.tagName, this.ownerDocument);
    Object.assign(n, { className: this.className, hidden: this.hidden, attributes: { ...this.attributes }, dataset: { ...this.dataset } });
    if (deep) n.append(...this.childNodes.map(c => c.cloneNode(true)));
    return n;
  }
  matches(s) { return matches(this, s, this); }
  closest(s) { for (let at = this; at; at = at.parentElement) if (at.matches(s)) return at; return null; }
  querySelectorAll(s) { const out = []; const walk = n => { for (const c of n.children) { if (matches(c, s, this)) out.push(c); walk(c); } }; walk(this); return out; }
  querySelector(s) { return this.querySelectorAll(s)[0] || null; }
  addEventListener(type, fn) { (this.heard[type] ||= []).push(fn); }
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  click(at = {}) {   // at: { clientX, clientY }, for those who look where it was
    let going = true;
    const event = { type: 'click', target: this, ...at, stopPropagation() { going = false; }, stopImmediatePropagation() { going = false; }, preventDefault() {} };
    for (const fn of this.ownerDocument.first.click || []) if (going) fn(event);
    for (let at = this; at && going; at = at.parentElement) { event.currentTarget = at; at.onclick?.(event); for (const fn of at.heard.click || []) fn(event); }
  }
  focus() { this.ownerDocument.activeElement = this; }
  select() { this.selectionStart = 0; this.selectionEnd = String(this.value || '').length; }
}

function page(html = '') {
  const document = { first: {}, addEventListener(type, fn, capture) { if (capture === true) (this.first[type] ||= []).push(fn); }, createElement: tag => new Element(tag, document), createTextNode: text => new Text(text), getElementById: id => document.body.querySelector('#' + id) };
  document.body = document.activeElement = new Element('body', document);
  document.documentElement = document.body;
  let at = document.body;
  for (const [, close, tag, attributes, text] of html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(\/?)([a-z][\w-]*)([^>]*)>|([^<]+)/g)) {
    if (close) at = at.parentElement;
    else if (tag) {
      const n = document.createElement(tag);
      for (const [, k, v] of attributes.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) n.setAttribute(k, v ?? '');
      at.append(n);
      at = n;
    } else if (text.trim()) at.append(text.trim());
  }
  const window = { document, performance, console, navigator: {}, addEventListener() {}, getComputedStyle: () => ({ getPropertyValue: () => '' }), getSelection: () => null,
    setTimeout: (fn, ms) => setTimeout(fn, ms).unref(), clearTimeout };
  window.window = window;
  vm.createContext(window);
  return { document, window, run: source => vm.runInContext(source, window) };
}
// what was started by a click has been carried out
const settled = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };
module.exports = { page, settled };
