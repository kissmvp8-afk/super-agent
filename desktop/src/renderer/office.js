// The team as a small pixel office (docs/desktop-roles.md, "像素办公室"): a room for each job (做规划, 写代码, 检查代码, and
// 写完后补充 / 再查一遍 once a role is there). In the planning room the user's expert roles sit on both sides of a meeting table and
// the planning AI walks round them asking questions, but only while it is planning. In the other rooms each desk is one who does
// that job: the AI's own figure (mascots.js) with the role's name tag. The office is still unless something happens: whoever is
// working types at the keyboard, one waiting for the user has a "!" over the head, a checker who sent a module back holds up a
// red card, and a paper plane flies from one room to the next when a module is handed on. A click on a figure says what it is for,
// which AI does it and what it did last. A room has one lead per AI doing its job, walking; AIs asked only for their opinion sit on
// the room's 点评席 and raise a hand while they speak. With "reduce motion" nothing moves. Everything is built from constant markup and text.
(() => {
  const SVG = 'http://www.w3.org/2000/svg';
  const WALK = 16000;   // one round of the meeting table
  const PACE = 12000;   // once along the desks and back
  const calm = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

  // A seated person (an expert role): 12×14 pixels, hair and shirt coloured from the name, so the same role looks the same everywhere.
  const SHIRTS = ['#c0674a', '#4f7a5a', 'var(--art-blue, #3f7fd0)', 'var(--art-violet, #8a64c0)', '#c49a4a', '#3d9a7a', '#b5583a', 'var(--art-blue-2, #6d87a6)'];
  const HAIR = ['#3b2f26', '#6b4a2f', '#1f1d1a', '#8a6a4a', '#4a453f'];
  function hash(text) { let h = 7; for (const c of String(text)) h = (h * 31 + c.codePointAt(0)) >>> 0; return h; }
  function person(name) {
    const h = hash(name);
    const shirt = SHIRTS[h % SHIRTS.length], hair = HAIR[(h >>> 4) % HAIR.length];
    const rows = [
      ['....HHHH....', '...HHHHHH...', '...HSSSSH...', '...SSSSSS...', '...SESSES...', '...SSSSSS...', '....SSSS....',
        '..CCCCCCCC..', '.CCCCCCCCCC.', '.CCCCCCCCCC.', '.SCCCCCCCCS.', '.SCCCCCCCCS.', '..CCCCCCCC..', '..CCCCCCCC..'],
    ][0];
    const fill = { H: hair, S: '#f1c9a5', E: '#1f1d1a', C: shirt };
    const paths = {};
    rows.forEach((row, y) => [...row].forEach((c, x) => { if (fill[c]) (paths[c] = paths[c] || []).push('M' + x + ' ' + y + 'h1v1h-1z'); }));
    const pic = document.createElementNS(SVG, 'svg');
    pic.setAttribute('viewBox', '0 0 12 14');
    pic.setAttribute('class', 'office-person');
    pic.setAttribute('shape-rendering', 'crispEdges');
    pic.setAttribute('aria-hidden', 'true');
    for (const [c, d] of Object.entries(paths)) {
      const p = document.createElementNS(SVG, 'path');
      p.setAttribute('d', d.join(''));
      p.setAttribute('fill', fill[c]);
      pic.append(p);
    }
    return pic;
  }

  // A little notepad with a pen that writes, shown while the planning AI stops beside an expert.
  function notes() {
    const pic = document.createElementNS(SVG, 'svg');
    pic.setAttribute('viewBox', '0 0 10 10');
    pic.setAttribute('class', 'office-notes');
    pic.setAttribute('shape-rendering', 'crispEdges');
    pic.setAttribute('aria-hidden', 'true');
    pic.innerHTML = '<path class="note-paper" d="M0 1h7v9h-7z"/><path class="note-line" d="M1 3h5v1h-5zM1 5h4v1h-4zM1 7h5v1h-5z"/>'
      + '<g class="note-pen"><path class="note-pen-body" d="M7 2h1v1h-1zM8 1h1v1h-1zM9 0h1v1h-1z"/><path class="note-pen-tip" d="M6 3h1v1h-1z"/></g>';
    return pic;
  }

  function plane() {
    const pic = document.createElementNS(SVG, 'svg');
    pic.setAttribute('viewBox', '0 0 10 8');
    pic.setAttribute('class', 'office-plane');
    pic.setAttribute('shape-rendering', 'crispEdges');
    pic.setAttribute('aria-hidden', 'true');
    pic.innerHTML = '<path class="plane-w" d="M0 3h1v1h-1zM1 3h1v1h-1zM2 2h1v2h-1zM3 2h1v2h-1zM4 1h1v3h-1zM5 1h1v3h-1zM6 0h1v4h-1zM7 0h1v3h-1zM8 0h1v2h-1zM9 0h1v1h-1z"/>'
      + '<path class="plane-d" d="M3 4h1v1h-1zM4 4h1v2h-1zM5 4h1v3h-1zM6 4h1v2h-1z"/>';
    return pic;
  }

  // A figure: {key, kind: 'ai' | 'person', provider, name (the name tag), state: null | 'working' | 'alert' | 'red', colour}
  function figure(f, picture, onPick) {
    const b = el('button', 'office-fig' + (f.state ? ' is-' + f.state : ''));
    b.type = 'button';
    b.dataset.key = f.key;
    b.setAttribute('aria-label', f.name + (f.state === 'working' ? '，正在做' : f.state === 'alert' ? '，等你处理' : f.state === 'red' ? '，检查没过' : ''));
    const body = el('span', 'bird office-body' + (f.state === 'working' ? ' active' : ''));
    if (f.colour) body.style.setProperty('--bird', f.colour);
    if (f.kind === 'person') body.append(person(f.name));
    else body.append(picture(f.provider) || person(f.name));
    if (f.state === 'alert') body.append(el('span', 'office-alert', '!'));
    if (f.seat === 'critic' && f.state === 'working') body.append(el('span', 'office-hand'));   // a reviewer speaking up raises a hand
    if (f.state === 'red') body.append(el('span', 'office-red'));
    b.append(body, el('span', 'office-tag', f.name));
    b.addEventListener('click', () => onPick(f.key));
    return b;
  }

  // rooms: [{step, name, job, extra, figures: the experts, ais: the room's AIs (not the planning room), planner: figure | null, walking,
//          critics: the 点评席 (figures with seat 'critic'), or undefined for a room without one}]; picked: the key of the open figure;
  // picture(provider): the AI's own figure; onPick(key): a figure was clicked (the same key again closes it).
  function render({ rooms, picked, picture, onPick }) {
    const office = el('div', 'office');
    office.style.setProperty('--rooms', String(rooms.length));
    for (const room of rooms) {
      const box = el('div', 'office-room' + (room.extra ? ' extra' : '') + ' room-' + room.step);
      box.dataset.step = room.step;
      const title = el('div', 'office-room-name');
      title.append(el('b', null, room.name), el('span', 'office-room-job', room.job || ''));
      box.append(title);
      const floor = el('div', 'office-floor');
      if (room.step === 'plan') {
        const top = el('div', 'office-seats top'), bottom = el('div', 'office-seats bottom');
        room.figures.forEach((f, i) => (i % 2 ? bottom : top).append(figure(f, picture, onPick)));
        if (!room.figures.length) { top.append(el('span', 'office-chair'), el('span', 'office-chair')); bottom.append(el('span', 'office-chair'), el('span', 'office-chair')); }
        floor.append(top, el('div', 'office-table'), bottom);
        if (room.planner) {
          const walker = el('div', 'office-walker' + (room.walking && !calm() ? ' walking' : ''));
          if (room.walking && !calm()) walker.style.animationDelay = -(Date.now() % WALK) + 'ms';   // the same place after a redraw
          walker.append(figure(room.planner, picture, onPick));
          if (room.walking && !calm()) walker.append(notes());   // at each expert it stops and takes notes
          floor.append(walker);
        }
      } else {
        // the experts at their desks; the room's AI (one figure for each AI, however many experts it works for) in the aisle in
        // front, walking from desk to desk and taking notes only while it is working
        floor.classList.add('workroom');
        for (const f of room.figures) {
          const desk = el('div', 'office-desk');
          desk.append(figure(f, picture, onPick), el('span', 'office-desk-top'));
          floor.append(desk);
        }
        if (!room.figures.length) {
          const desk = el('div', 'office-desk empty');
          desk.append(el('span', 'office-desk-top'), el('span', 'office-tag', '内置要求'));
          floor.append(desk);
        }
        const aisle = el('div', 'office-aisle');
        (room.ais || []).forEach((f, i) => {
          const moving = i === 0 && f.state === 'working' && room.figures.length > 1 && !calm();
          const walker = el('div', 'office-pacer' + (moving ? ' walking' : ''));
          if (moving) walker.style.animationDelay = -(Date.now() % PACE) + 'ms';
          walker.append(figure(f, picture, onPick));
          if (moving) walker.append(notes());
          aisle.append(walker);
        });
        floor.append(aisle);
      }
      box.append(floor);
      // the 点评席: AIs that look at what the room's lead made and say what they would change; seated, a hand up while they speak
      if (room.critics) {
        const bench = el('div', 'office-bench' + (room.critics.length ? '' : ' empty'));
        bench.append(el('span', 'office-bench-name', '点评席'));
        if (room.critics.length) room.critics.forEach(f => bench.append(figure(f, picture, onPick)));
        else bench.append(el('span', 'office-chair'), el('span', 'office-chair'), el('span', 'office-bench-hint', '空着'));
        box.append(bench);
      }
      office.append(box);
    }
    if (picked) for (const b of office.querySelectorAll('.office-fig')) b.classList.toggle('picked', b.dataset.key === picked);
    return office;
  }

  // A paper plane from one room to another (a module handed on), over the office; nothing with "reduce motion".
  function fly(office, from, to) {
    if (calm() || !office.isConnected) return;
    const a = office.querySelector('.office-room[data-step="' + from + '"]'), b = office.querySelector('.office-room[data-step="' + to + '"]');
    if (!a || !b) return;
    const o = office.getBoundingClientRect(), ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
    const x0 = ra.left - o.left + ra.width / 2, y0 = ra.top - o.top + 22, x1 = rb.left - o.left + rb.width / 2, y1 = rb.top - o.top + 22;
    const p = plane();
    office.append(p);
    const lift = Math.min(28, Math.abs(x1 - x0) / 4 + 10);
    const flip = x1 < x0 ? ' scaleX(-1)' : '';
    p.animate([
      { transform: `translate(${x0}px, ${y0}px)${flip}`, opacity: 0 },
      { transform: `translate(${(x0 + x1) / 2}px, ${Math.min(y0, y1) - lift}px)${flip}`, opacity: 1, offset: 0.5 },
      { transform: `translate(${x1}px, ${y1}px)${flip}`, opacity: 0 },
    ], { duration: 1100, easing: 'cubic-bezier(.45, .05, .25, 1)' }).finished.then(() => p.remove(), () => p.remove());
  }

  window.Office = Object.freeze({ render, fly, person, plane });   // plane: also carries messages between modules (app.js)
})();
