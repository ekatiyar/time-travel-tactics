(() => {
  const board = document.querySelector('#board');
  const chart = document.querySelector('#timeline');
  const timeline = document.createElement('div');
  timeline.className = 'turns';
  const commit = document.querySelector('#commit');
  const {me, bodies, roster, actions} = FIX;
  const moves = {W:'North', A:'West', S:'South', D:'East'};
  let action = '';
  let committed = false;

  const labels = document.createElement('div');
  labels.className = 'players';
  for (const color of roster) {
    const name = document.createElement('span');
    name.textContent = FIX.names[color];
    labels.append(name);
  }
  chart.append(labels, timeline);

  const log = document.querySelector('#log-items');
  if (log) {
    const verbs = {moved:'moved', held:'held', inverted:'turned around', grab:'picked up a key'};
    for (const event of FIX.events.slice(-12).reverse()) {
      const item = document.createElement('li');
      const time = document.createElement('small');
      time.className = 'time';
      time.textContent = 't' + event.t;
      item.append(time, FIX.names[event.color] + ' ' + verbs[event.kind]);
      log.append(item);
    }
  }

  function syncChoice() {
    document.querySelectorAll('[data-action]').forEach(control => {
      control.setAttribute('aria-pressed', control.dataset.action === action);
      if (control instanceof HTMLButtonElement) control.disabled = committed;
    });
    commit.disabled = !action;
    commit.textContent = committed ? 'Change action' : action ? 'Commit ' + action.toLowerCase() : 'Choose action';
  }

  function announce() {
    syncChoice();
    document.dispatchEvent(new CustomEvent('choice', {detail:{action, committed}}));
  }

  function choose(next) {
    if (committed) return;
    action = next;
    if (timeline.querySelector('[aria-current=true]').value !== String(me.t)) showTurn(me.t);
    announce();
  }

  document.querySelectorAll('button[data-action]').forEach(button => {
    button.onclick = () => choose(button.dataset.action);
  });
  commit.onclick = () => {
    committed = !committed;
    announce();
  };

  document.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || document.querySelector('dialog[open]')) return;
    if (event.target.closest('button, summary, a, [role=button]')) return;
    const key = event.key.toUpperCase();
    const move = moves[key] || {ArrowUp:'North', ArrowLeft:'West', ArrowDown:'South', ArrowRight:'East'}[event.key];
    if (move) choose(move);
    else if (key === 'ENTER' || key === ' ') {
      if (!event.repeat) commit.click();
    } else return;
    event.preventDefault();
  });

  function showTurn(t) {
    const {layers, el, cx, cy, s} = MK.board(board, {focusT:t, forwardFilled:true});
    document.querySelectorAll('[data-time]').forEach(label => label.textContent = 't' + t);
    for (const column of timeline.children) column.setAttribute('aria-current', Number(column.value) === t);
    if (t !== me.t) return;
    for (const move of actions.filter(a => a.move && !a.reason)) {
      const name = moves[move.action];
      const target = el('g', {class:'legal', role:'button', tabindex:0, 'aria-label':'Move ' + name,
        'data-action':name, transform:'translate(' + cx(move.x) + ' ' + cy(move.y) + ')'}, [
        el('rect', {x:2-s/2, y:2-s/2, width:s-4, height:s-4, rx:4}),
        el('text', {'text-anchor':'middle', y:6, text:{W:'↑', A:'←', S:'↓', D:'→'}[move.action]})
      ]);
      target.onclick = () => choose(name);
      target.onkeydown = event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          choose(name);
        }
      };
      layers.top.append(target);
    }
    syncChoice();
  }

  for (let t = 0; t <= me.horizon; t++) {
    const column = document.createElement('button');
    column.value = t;
    column.textContent = t;
    column.setAttribute('aria-label', 'World turn ' + t);
    for (const color of roster) {
      const row = document.createElement('span');
      row.style.color = COLORS[color].hex;
      for (const body of bodies.filter(b => b.t === t && b.color === color)) {
        const dot = document.createElement('i');
        dot.classList.toggle('forward', body.dir === 1);
        dot.title = FIX.names[color] + ' · p' + body.p;
        row.append(dot);
      }
      column.append(row);
    }
    column.onclick = () => showTurn(t);
    timeline.append(column);
  }
  timeline.onpointermove = event => {
    if (event.buttons !== 1) return;
    const rect = timeline.getBoundingClientRect();
    const index = Math.floor((event.clientX - rect.left) / rect.width * timeline.children.length);
    const column = timeline.children[index];
    if (column?.getAttribute('aria-current') === 'false') showTurn(index);
  };
  window.showTurn = showTurn;
  showTurn(me.t);
})();
