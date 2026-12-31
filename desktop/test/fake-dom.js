'use strict';
// A small stand-in for the page, enough to mount the renderer's own scripts in node: createDom() → { window, document, run(file) }.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const parts = require('../src/renderer/answer-parts');
const read = file => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');

function createDom() {
  class ClassList {
    constructor(el) { this.el = el; }
    _list() { return String(this.el._className || '').split(/\s+/).filter(Boolean); }
    _save(arr) { this.el._className = [...new Set(arr)].join(' '); }
    add(...cls) { this._save([...this._list(), ...cls.filter(Boolean)]); }
    remove(...cls) { const drop = new Set(cls); this._save(this._list().filter(c => !drop.has(c))); }
    contains(c) { return this._list().includes(c); }
    toggle(c, force) { const has = this.contains(c), on = force === undefined ? !has : Boolean(force); if (on) this.add(c); else this.remove(c); return on; }
  }
  class Node {
    constructor(tag, text = '') {
      this.tagName = String(tag || '').toUpperCase();
      this.childNodes = [];
      this.parentNode = null;
      this.attributes = {};
      this.dataset = {};
      this.style = {
        _props: {},
        setProperty(k, v) { this._props[k] = v; },
        getPropertyValue(k) { return this._props[k] || ''; },
      };
      this._className = '';
      this.classList = new ClassList(this);
      this.hidden = false;
      this.listeners = {};
      if (this.tagName === '#TEXT') this._text = String(text);
    }
    get className() { return this._className; }
    set className(v) { this._className = String(v || ''); }
    get children() { return this.childNodes.filter(n => n.tagName !== '#TEXT'); }
    get childElementCount() { return this.children.length; }
    get firstElementChild() { return this.children[0] || null; }
    get nextElementSibling() { const k = this.parentNode?.children || []; return k[k.indexOf(this) + 1] || null; }
    get lastElementChild() { return this.children[this.children.length - 1] || null; }
    get firstChild() { return this.childNodes[0] || null; }
    get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? this.parentNode.childNodes[idx + 1] || null : null;
    }
    get isConnected() {
      let cur = this;
      while (cur) { if (cur === document.body) return true; cur = cur.parentNode; }
      return false;
    }
    get textContent() {
      if (this.tagName === '#TEXT') return this._text;
      return this.childNodes.map(c => c.textContent).join('');
    }
    set innerHTML(v) { const n = new Node(/<(\w+)/.exec(v)?.[1] || 'span'); n.className = /class="([^"]*)"/.exec(v)?.[1] || ''; this.content = { firstChild: n }; }   // <template> only
    set textContent(v) {
      if (this.tagName === '#TEXT') { this._text = String(v ?? ''); return; }
      for (const c of this.childNodes) c.parentNode = null;
      this.childNodes = [];
      const s = String(v ?? '');
      if (s) this.append(new Node('#TEXT', s));
    }
    _asNode(x) { return x instanceof Node ? x : new Node('#TEXT', String(x ?? '')); }
    append(...items) {
      for (const raw of items) {
        if (raw == null) continue;
        const n = this._asNode(raw);
        if (n.parentNode) n.remove();
        n.parentNode = this;
        this.childNodes.push(n);
      }
    }
    prepend(...items) {
      for (const raw of [...items].reverse()) {
        if (raw == null) continue;
        const n = this._asNode(raw);
        if (n.parentNode) n.remove();
        n.parentNode = this;
        this.childNodes.unshift(n);
      }
    }
    insertBefore(node, ref) {
      const n = this._asNode(node);
      if (n.parentNode) n.remove();
      const idx = ref ? this.childNodes.indexOf(ref) : -1;
      n.parentNode = this;
      if (idx < 0) this.childNodes.push(n);
      else this.childNodes.splice(idx, 0, n);
      return n;
    }
    replaceChildren(...items) {
      for (const c of this.childNodes) c.parentNode = null;
      this.childNodes = [];
      this.append(...items);
    }
    remove() {
      if (!this.parentNode) return;
      const i = this.parentNode.childNodes.indexOf(this);
      if (i >= 0) this.parentNode.childNodes.splice(i, 1);
      this.parentNode = null;
    }
    setAttribute(k, v) {
      if (k === 'class') this.className = v;
      else this.attributes[k] = String(v);
    }
    getAttribute(k) { return k === 'class' ? this.className : (this.attributes[k] ?? null); }
    removeAttribute(k) { delete this.attributes[k]; }
    get parentElement() { return this.parentNode && this.parentNode.tagName !== '#TEXT' ? this.parentNode : null; }
    closest(sel) {
      let cur = this;
      while (cur) { if (cur.tagName !== '#TEXT' && cur.matches(sel)) return cur; cur = cur.parentElement; }
      return null;
    }
    getBoundingClientRect() { return { left: 0, top: 0, right: 900, bottom: 600, width: 900, height: 600 }; }
    contains(n) { for (let cur = n; cur; cur = cur.parentNode) if (cur === this) return true; return false; }
    scrollIntoView() { document.scrolledTo = this; }
    focus() { document.activeElement = this; }
    click() {
      const ev = { target: this, stopPropagation() {}, preventDefault() {}, clientX: 0, clientY: 0 };
      for (const fn of this.listeners.click || []) fn(ev);
    }
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
    removeEventListener(ev, fn) { if (this.listeners[ev]) this.listeners[ev] = this.listeners[ev].filter(x => x !== fn); }
    dispatchEvent() { return true; }
    _matchesSimple(s) {
      if (!s) return false;
      const tagMatch = /^([a-z0-9]+)/i.exec(s);
      if (tagMatch && this.tagName !== tagMatch[1].toUpperCase()) return false;
      for (const m of s.matchAll(/#([\w-]+)/g)) if (this.id !== m[1]) return false;
      for (const m of s.matchAll(/\.([\w-]+)/g)) if (!this.classList.contains(m[1])) return false;
      for (const m of s.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
        const val = m[1].startsWith('data-') ? this.dataset[m[1].slice(5)] : this.getAttribute(m[1]);
        if (val == null) return false;
        if (m[2] !== undefined && String(val) !== m[2]) return false;
      }
      return true;
    }
    matches(sel) {
      return sel.split(',').some(part => {
        const chain = part.trim().split(/\s+/).filter(Boolean);
        if (!chain.length || !this._matchesSimple(chain[chain.length - 1])) return false;
        let cur = this.parentNode;
        for (let i = chain.length - 2; i >= 0; i--) {
          while (cur && !cur._matchesSimple(chain[i])) cur = cur.parentNode;
          if (!cur) return false;
          cur = cur.parentNode;
        }
        return true;
      });
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = node => {
        for (const c of node.children) {
          if (c.matches(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  const document = {
    body: new Node('body'),
    documentElement: new Node('html'),
    hidden: false,
    createElement: tag => new Node(tag),
    createElementNS: (_ns, tag) => new Node(tag),
    createTextNode: text => new Node('#TEXT', text),
    addEventListener() {}, removeEventListener() {},
    querySelectorAll: sel => document.body.querySelectorAll(sel),
    querySelector: sel => document.body.querySelector(sel),
  };
  const store = new Map();
  const localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); },
  };
  const getComputedStyle = () => ({ overflowX: 'visible', overflowY: 'visible', borderTopLeftRadius: '14px' });
  const window = {
    document,
    innerWidth: 1280,
    innerHeight: 800,
    localStorage,
    getComputedStyle,
    AnswerParts: parts,
    Motion: { calm: () => true, ms: () => 0, ease: () => 'linear', animate: () => null, leave: () => null },
    AiFace: { fill: el => el, svg: () => null, nameOf: x => x },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    CSS: { escape: s => String(s) },
  };
  const ctx = {
    window, document, globalThis: window,
    localStorage, getComputedStyle, CSS: window.CSS,
    requestAnimationFrame: window.requestAnimationFrame,
    cancelAnimationFrame: window.cancelAnimationFrame,
    ResizeObserver: class { observe() {} disconnect() {} },
    CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
    matchMedia: window.matchMedia,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, performance, Intl,
    Date, JSON, Math, Map, Set, Array, Object, Number, String, Boolean, RegExp, Error, Promise,
  };
  return { window, document, ctx, run: file => vm.runInNewContext(read(file), ctx) };
}

module.exports = { createDom };
