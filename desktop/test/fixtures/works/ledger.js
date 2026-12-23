const rows = JSON.parse(localStorage.getItem('rows') || 'null') || [['午饭', 38], ['地铁', 6], ['咖啡', 22], ['买菜', 64.5]];
function draw() {
  document.getElementById('sum').textContent = '¥' + (2715.5 + rows.reduce((s, r) => s + r[1], 0)).toLocaleString('zh-CN');
  document.getElementById('list').replaceChildren(...rows.map(([name, cost]) => { const li = document.createElement('li'), b = document.createElement('b'); b.textContent = cost.toFixed(2); li.append(name, b); return li; }));
}
document.getElementById('add').addEventListener('click', () => { rows.unshift(['热可可', 26]); localStorage.setItem('rows', JSON.stringify(rows)); draw(); });
draw();
