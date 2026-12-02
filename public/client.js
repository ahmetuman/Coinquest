'use strict';
/* global Rules */
const $ = (id) => document.getElementById(id);
const canvas = $('board');
const ctx = canvas.getContext('2d');

// Board look: cream paper, blue engineering grid, highlighter fills, ink outlines.
const PAPER = '#fbf8ef';
const GRID = 'rgba(70, 130, 200, .22)';
const GRID_5 = 'rgba(70, 130, 200, .45)';
const INK = '#2b2b2b';
const FILL_ALPHA = 0.62;

// Per-tab identity; survives refresh so a player gets their seat back.
let token = null;
try { token = sessionStorage.getItem('coinquestToken'); } catch { /* storage blocked */ }
if (!token) {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  token = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  try { sessionStorage.setItem('coinquestToken', token); } catch { /* storage blocked */ }
}

let latest = null;    // newest state from the server
let shown = null;     // state currently on screen
let grid = null;      // shown.grid as Uint8Array
let seenBet = null;   // last bet id we animated
let animating = false;
let sel = null;       // { x0, y0, x1, y1 } in cells
let dragging = false;
let cell = 10;
let fadeRun = 0;      // id of the running "cells change" animation
let chatShown = -1;   // id of the newest chat message on screen

// ---------- helpers ----------
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  for (const c of children) if (c != null) node.append(c);
  return node;
}
const dot = (color) => el('span', { className: 'dot', style: `background:${color}` });
const player = (s, slot) => s.players.find((p) => p.slot === slot);
const me = (s) => (s.you.slot != null ? player(s, s.you.slot) : null);
const initial = (name) => (name || '?').trim().charAt(0).toUpperCase();

// Mixes a #rrggbb color toward black (f < 0) or white (f > 0).
function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  const target = f < 0 ? 0 : 255, p = Math.abs(f);
  const mix = (c) => Math.round((target - c) * p + c);
  return `rgb(${mix(n >> 16)}, ${mix((n >> 8) & 255)}, ${mix(n & 255)})`;
}

let toastTimer;
function toast(msg) {
  $('toast').textContent = msg;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3000);
}

async function act(type, extra = {}) {
  try {
    const res = await fetch('/api/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, type, ...extra }),
    });
    const json = await res.json();
    if (!json.ok) toast(json.error);
    return json.ok;
  } catch {
    toast('Connection problem — try again');
    return false;
  }
}

// ---------- server updates ----------
const events = new EventSource('/events?token=' + encodeURIComponent(token));
events.onopen = () => { $('conn').textContent = 'connected'; $('conn').classList.add('on'); };
events.onerror = () => { $('conn').textContent = 'reconnecting…'; $('conn').classList.remove('on'); };
events.onmessage = (e) => {
  latest = JSON.parse(e.data);
  renderChat(latest); // chat updates right away, even during a coin flip
  if (!animating) processLatest();
};

function processLatest() {
  const s = latest;
  const bet = s.lastBet;
  if (seenBet === null) seenBet = bet ? bet.id : 0; // don't replay old flips on page load
  if (bet && bet.id !== seenBet && shown && shown.grid) {
    seenBet = bet.id;
    playCoin(bet, s);
    return;
  }
  if (bet) seenBet = bet.id;
  render(s);
}

// Tosses the coin over the old board, then switches to the new state.
// Heads (front) = the attacker, tails (back) = the main defender or empty land.
function playCoin(bet, next) {
  animating = true;
  const who = player(shown, bet.slot) || { name: '?', color: '#999999' };
  const top = Object.entries(bet.byPlayer || {}).sort((a, b) => b[1] - a[1])[0];
  const foe = top ? player(shown, Number(top[0])) : null;

  const coinBox = $('coin');
  const coin = coinBox.querySelector('.coin3d');
  const front = coinBox.querySelector('.face.front');
  const back = coinBox.querySelector('.face.back');
  const text = coinBox.querySelector('.coin-text');
  front.style.background = who.color;
  front.textContent = initial(who.name);
  back.style.background = foe ? foe.color : PAPER;
  back.textContent = foe ? initial(foe.name) : '✕';
  text.className = 'coin-text';
  text.textContent = `${who.name} bets ${bet.stake}…`;

  // Restart the CSS animations.
  coin.classList.remove('win', 'lose');
  coinBox.classList.remove('flipping');
  coinBox.hidden = false;
  void coin.offsetWidth;
  coinBox.classList.add('flipping');
  coin.classList.add(bet.won ? 'win' : 'lose');

  $('betBtn').disabled = true;
  draw({ flipRect: bet.rect });

  setTimeout(() => {
    text.textContent = bet.won ? `WON +${bet.stake}` : `LOST −${bet.stake}`;
    text.classList.add(bet.won ? 'stamp-win' : 'stamp-lose');
    setTimeout(() => {
      coinBox.hidden = true;
      animating = false;
      const before = grid;
      render(next);
      if (before && grid && before.length === grid.length) fadeChanges(before);
      showDelta(bet);
      if (latest !== next) processLatest();
    }, 1000);
  }, 1250);
}

// Cross-fades the cells that changed owner over ~0.6s.
function fadeChanges(before) {
  const changed = [];
  for (let i = 0; i < grid.length; i++) if (before[i] !== grid[i]) changed.push(i);
  if (!changed.length) return;
  const run = ++fadeRun;
  const start = performance.now();
  const step = (now) => {
    if (run !== fadeRun || !shown || shown.phase === 'lobby') return;
    const t = Math.min(1, (now - start) / 600);
    draw({ fade: { cells: changed, before, t } });
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// Floating "+32" / "−32" over the box that was bet on.
function showDelta(bet) {
  const d = $('delta');
  const r = bet.rect;
  d.textContent = bet.won ? `+${bet.stake}` : `−${bet.stake}`;
  d.style.color = bet.won ? 'var(--ok)' : 'var(--danger)';
  d.style.left = `${canvas.offsetLeft + (r.x + r.a / 2) * cell}px`;
  d.style.top = `${canvas.offsetTop + (r.y + r.b / 2) * cell}px`;
  d.classList.remove('float');
  d.hidden = false;
  void d.offsetWidth;
  d.classList.add('float');
}
$('delta').addEventListener('animationend', () => { $('delta').hidden = true; });

// ---------- rendering ----------
function render(s) {
  shown = s;
  grid = s.grid ? Uint8Array.from(s.grid, Number) : null;
  if (s.phase !== 'playing') { sel = null; dragging = false; }
  $('lobby').hidden = s.phase !== 'lobby';
  $('game').hidden = s.phase === 'lobby';
  // One chat card, moved into whichever screen is showing (only when it changes, so typing isn't interrupted).
  const chatBefore = s.phase === 'lobby' ? $('waitMsg') : $('logCard');
  if ($('chatCard').nextElementSibling !== chatBefore) chatBefore.before($('chatCard'));
  if (s.phase === 'lobby') renderLobby(s);
  else renderGame(s);
}

function renderLobby(s) {
  const mine = me(s);
  $('joinCard').hidden = !!mine;
  $('playerCount').textContent = `${s.players.length}/6`;

  $('lobbyPlayers').replaceChildren(...s.players.map((p) => el('li', {},
    dot(p.color),
    el('span', { className: 'grow', textContent: p.name + (mine && p.slot === mine.slot ? ' (you)' : '') }),
    p.online ? null : el('span', { className: 'tag', textContent: 'offline' }),
    s.you.isHost ? el('button', { className: 'ghost', textContent: '✕', title: 'Remove', onclick: () => act('kick', { slot: p.slot }) }) : null,
  )));
  if (!s.players.length) $('lobbyPlayers').append(el('li', { className: 'hint', textContent: 'Nobody yet' }));

  $('myColor').hidden = !mine;
  if (mine) {
    $('colorPicker').replaceChildren(...Rules.COLORS.map((c) => {
      const taken = s.players.some((p) => p.color === c && p.slot !== mine.slot);
      return el('button', {
        className: c === mine.color ? 'mine' : '', style: `background:${c}`, disabled: taken,
        title: taken ? 'Taken' : 'Pick', onclick: () => act('color', { color: c }),
      });
    }));
  }

  $('hostCard').hidden = !s.you.isHost;
  if (s.you.isHost && !$('settingsForm').contains(document.activeElement)) {
    $('setW').value = s.settings.w;
    $('setH').value = s.settings.h;
    $('setN').value = s.settings.n;
  }
  $('startBtn').disabled = s.players.length < 2;

  let wait = '';
  if (s.you.isHost) {
    wait = s.links.length ? `Players join at ${s.links.join(' or ')}` : '';
    if (s.players.length < 2) wait = 'Need at least 2 players. ' + wait;
  } else if (mine) wait = 'Waiting for the host to start…';
  $('waitMsg').textContent = wait;
}

function renderGame(s) {
  const mine = me(s);
  const turnP = player(s, s.turn);
  const playing = s.phase === 'playing';

  let turnText;
  if (!playing) {
    const top = s.standings ? s.standings.filter((r) => r.land === s.standings[0].land).map((r) => r.name) : [];
    turnText = top.length ? `Game over — ${top.join(' & ')} win${top.length > 1 ? '' : 's'}!` : 'Game over';
  } else if (mine && !mine.alive) turnText = `You're out — ${turnP ? turnP.name : ''}'s turn`;
  else if (mine && s.turn === mine.slot) turnText = 'Your turn! Drag a box touching your land';
  else turnText = `${turnP ? turnP.name : '?'}'s turn${mine ? '' : ' (watching)'}`;
  $('turnText').replaceChildren(...(turnP && playing ? [dot(turnP.color)] : []), el('span', { textContent: turnText }));
  $('betRow').hidden = !(playing && mine && mine.alive);

  renderShareBar(s);

  // Scoreboard: final standings when ended, live land otherwise.
  const total = s.w * s.h;
  const rows = s.standings || [...s.players].sort((a, b) => b.land - a.land);
  $('scoresTitle').textContent = s.standings ? 'Final standings' : 'Land';
  $('scores').replaceChildren(...rows.map((r, i) => {
    const p = player(s, r.slot) || r;
    const name = `${s.standings ? `${i + 1}. ` : ''}${p.name}${mine && p.slot === mine.slot ? ' (you)' : ''}`;
    const li = el('li', {},
      dot(p.color),
      el('span', { className: 'grow' }, el('span', { textContent: name })),
      p.online === false ? el('span', { className: 'tag', textContent: 'offline' }) : null,
      el('span', { className: 'num', textContent: `${r.land} · ${Math.round((100 * r.land) / total)}%` }),
    );
    if (playing && p.slot === s.turn) li.classList.add('turn');
    if (!s.standings && !p.alive) li.classList.add('out');
    return li;
  }));

  $('hostGameCard').hidden = !s.you.isHost;
  $('skipBtn').hidden = !playing;
  $('stopBtn').hidden = !playing;
  $('newBtn').hidden = playing;

  $('log').replaceChildren(...[...s.log].reverse().map((line) => el('li', { textContent: line })));

  sizeCanvas();
  updateSelection();
}

function renderChat(s) {
  const mine = me(s);
  $('chatForm').hidden = !mine;
  $('chatHint').hidden = !!mine;
  const last = s.chat.length ? s.chat[s.chat.length - 1].id : 0;
  if (last === chatShown) return;
  chatShown = last;
  const list = $('chat');
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 30;
  list.replaceChildren(...s.chat.map((m) => el('li', {},
    dot(m.color),
    el('span', {}, el('b', { textContent: `${m.name}: ` }), m.text),
  )));
  if (!s.chat.length) list.append(el('li', { className: 'hint', textContent: 'No messages yet' }));
  if (atBottom) list.scrollTop = list.scrollHeight;
}

// One segment per player, kept between renders so widths animate.
function renderShareBar(s) {
  const bar = $('shareBar');
  const total = s.w * s.h;
  const slots = s.players.map((p) => String(p.slot));
  for (const seg of [...bar.children]) if (!slots.includes(seg.dataset.slot)) seg.remove();
  for (const p of s.players) {
    let seg = bar.querySelector(`[data-slot="${p.slot}"]`);
    if (!seg) {
      seg = el('div', { className: 'seg' });
      seg.dataset.slot = p.slot;
      bar.append(seg);
    }
    const pct = (100 * p.land) / total;
    seg.style.width = `${pct}%`;
    seg.style.background = p.color;
    seg.title = `${p.name}: ${p.land} cells (${Math.round(pct)}%)`;
  }
}

function sizeCanvas() {
  const s = shown;
  const maxW = $('boardWrap').clientWidth || 600;
  const maxH = Math.max(240, window.innerHeight - 140);
  cell = Math.max(2, Math.floor(Math.min(maxW / s.w, maxH / s.h)));
  const dpr = window.devicePixelRatio || 1;
  canvas.style.width = `${cell * s.w}px`;
  canvas.style.height = `${cell * s.h}px`;
  canvas.width = Math.round(cell * s.w * dpr);
  canvas.height = Math.round(cell * s.h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function selRect() {
  if (!sel) return null;
  return {
    x: Math.min(sel.x0, sel.x1), y: Math.min(sel.y0, sel.y1),
    a: Math.abs(sel.x1 - sel.x0) + 1, b: Math.abs(sel.y1 - sel.y0) + 1,
  };
}

// opts.flipRect: box being flipped right now; opts.fade: { cells, before, t } cross-fade.
function draw(opts = {}) {
  const s = shown;
  if (!s || !grid) return;
  const { w, h } = s;
  const colors = {};
  for (const p of s.players) colors[p.slot] = p.color;
  const W = w * cell, H = h * cell;

  // Paper + highlighter fills.
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, W, H);
  ctx.globalAlpha = FILL_ALPHA;
  for (let i = 0; i < grid.length; i++) {
    if (!grid[i]) continue;
    ctx.fillStyle = colors[grid[i]] || '#999999';
    ctx.fillRect((i % w) * cell, ((i / w) | 0) * cell, cell, cell);
  }
  ctx.globalAlpha = 1;

  // Changed cells: fade the old owner out, the new one in.
  if (opts.fade) {
    const { cells, before, t } = opts.fade;
    for (const i of cells) {
      const x = (i % w) * cell, y = ((i / w) | 0) * cell;
      ctx.globalAlpha = 1 - t;
      ctx.fillStyle = PAPER;
      ctx.fillRect(x, y, cell, cell);
      if (before[i]) {
        ctx.globalAlpha = FILL_ALPHA * (1 - t);
        ctx.fillStyle = colors[before[i]] || '#999999';
        ctx.fillRect(x, y, cell, cell);
      }
    }
    ctx.globalAlpha = 1;
  }

  // Grid lines on top so the paper shows through the highlighter; every 5th line darker.
  ctx.lineWidth = 1;
  const lines = (step, color) => {
    ctx.strokeStyle = color;
    ctx.beginPath();
    for (let x = step; x < w; x += step) { ctx.moveTo(x * cell + 0.5, 0); ctx.lineTo(x * cell + 0.5, H); }
    for (let y = step; y < h; y += step) { ctx.moveTo(0, y * cell + 0.5); ctx.lineTo(W, y * cell + 0.5); }
    ctx.stroke();
  };
  if (cell >= 5) lines(1, GRID);
  if (cell * 5 >= 10) lines(5, GRID_5);

  drawBorders(s, colors);

  const box = (r, stroke, width, dash, fill) => {
    ctx.save();
    if (fill) { ctx.fillStyle = fill; ctx.fillRect(r.x * cell, r.y * cell, r.a * cell, r.b * cell); }
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    ctx.strokeRect(r.x * cell + width / 2, r.y * cell + width / 2, r.a * cell - width, r.b * cell - width);
    ctx.restore();
  };

  if (opts.flipRect) { box(opts.flipRect, INK, 2.5, [], 'rgba(255, 228, 92, .5)'); return; }
  if (s.lastBet) box(s.lastBet.rect, 'rgba(43, 43, 43, .5)', 1.5, [2, 4]);
  const r = selRect();
  if (r) {
    const info = selectionInfo();
    if (info && info.ok) box(r, INK, 2, [6, 4], 'rgba(255, 228, 92, .4)');
    else box(r, '#d64545', 2, [6, 4], 'rgba(214, 69, 69, .15)');
  }
}

// Ink outline wherever a player's land meets a different owner; the player
// whose turn it is also gets a soft glow.
function drawBorders(s, colors) {
  const { w, h } = s;
  const paths = {};
  const owner = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? -1 : grid[y * w + x]);
  for (let i = 0; i < grid.length; i++) {
    const o = grid[i];
    if (!o) continue;
    const x = i % w, y = (i / w) | 0, X = x * cell, Y = y * cell;
    const p = paths[o] || (paths[o] = new Path2D());
    if (owner(x, y - 1) !== o) { p.moveTo(X, Y); p.lineTo(X + cell, Y); }
    if (owner(x, y + 1) !== o) { p.moveTo(X, Y + cell); p.lineTo(X + cell, Y + cell); }
    if (owner(x - 1, y) !== o) { p.moveTo(X, Y); p.lineTo(X, Y + cell); }
    if (owner(x + 1, y) !== o) { p.moveTo(X + cell, Y); p.lineTo(X + cell, Y + cell); }
  }
  const width = Math.max(1.5, Math.min(3, cell / 5));
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [slot, path] of Object.entries(paths)) {
    const color = colors[slot] || '#999999';
    if (s.phase === 'playing' && Number(slot) === s.turn) {
      ctx.globalAlpha = 0.35;
      ctx.strokeStyle = color;
      ctx.lineWidth = width * 4;
      ctx.stroke(path);
      ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = shade(color, -0.45);
    ctx.lineWidth = width;
    ctx.stroke(path);
  }
  ctx.restore();
}

function selectionInfo() {
  const mine = me(shown);
  const r = selRect();
  if (!mine || !r || !grid) return null;
  return Rules.analyzeBet(grid, shown.w, shown.h, mine.slot, r);
}

function updateSelection() {
  const s = shown;
  const mine = me(s);
  const myTurn = s.phase === 'playing' && mine && mine.alive && s.turn === mine.slot;
  const info = selectionInfo();
  const out = $('selInfo');

  if (!info) {
    out.textContent = mine && mine.alive && s.phase === 'playing' ? 'Drag on the board to pick a box.' : '';
  } else {
    const r = selRect();
    const parts = [];
    if (info.neutral) parts.push(`${info.neutral} empty`);
    for (const [slot, q] of Object.entries(info.byPlayer || {})) {
      const p = player(s, Number(slot));
      parts.push(`${q} from ${p ? p.name : '?'}`);
    }
    out.replaceChildren(
      el('div', { textContent: `${r.a}×${r.b} box — stake ${info.stake ?? 0}${parts.length ? ` (${parts.join(', ')})` : ''}` }),
      info.ok
        ? el('div', { textContent: `Win: +${info.stake} · Lose: −${info.stake}${info.stake === info.land ? ' · ALL IN' : ''}` })
        : el('div', {
          className: 'bad',
          textContent: info.splits
            ? `This box would cut ${info.splits.map((sl) => (player(s, sl) || { name: '?' }).name).join(' & ')}'s land in two`
            : info.reason,
        }),
    );
  }
  $('betBtn').disabled = !(myTurn && info && info.ok && !animating);
  draw();
}

// ---------- input ----------
function cellAt(e) {
  const b = canvas.getBoundingClientRect();
  const x = Math.floor(((e.clientX - b.left) / b.width) * shown.w);
  const y = Math.floor(((e.clientY - b.top) / b.height) * shown.h);
  return { x: Math.max(0, Math.min(shown.w - 1, x)), y: Math.max(0, Math.min(shown.h - 1, y)) };
}

canvas.addEventListener('pointerdown', (e) => {
  const mine = shown && me(shown);
  if (animating || !mine || !mine.alive || shown.phase !== 'playing') return;
  const c = cellAt(e);
  sel = { x0: c.x, y0: c.y, x1: c.x, y1: c.y };
  dragging = true;
  canvas.setPointerCapture(e.pointerId);
  updateSelection();
});
canvas.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const c = cellAt(e);
  if (c.x === sel.x1 && c.y === sel.y1) return;
  sel.x1 = c.x;
  sel.y1 = c.y;
  updateSelection();
});
canvas.addEventListener('pointerup', () => { dragging = false; });
canvas.addEventListener('pointercancel', () => { dragging = false; });

$('betBtn').onclick = async () => {
  const r = selRect();
  if (!r) return;
  $('betBtn').disabled = true;
  if (await act('bet', r)) sel = null;
  else updateSelection();
};
$('clearBtn').onclick = () => { sel = null; updateSelection(); };

$('joinForm').onsubmit = (e) => { e.preventDefault(); act('join', { name: $('nameInput').value }); };
$('leaveBtn').onclick = () => act('leave');
$('chatForm').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('chatInput').value.trim();
  if (text && await act('chat', { text })) $('chatInput').value = '';
};
const saveSettings = () => act('settings', { w: Number($('setW').value), h: Number($('setH').value), n: Number($('setN').value) });
$('settingsForm').onsubmit = (e) => {
  e.preventDefault();
  document.activeElement.blur();
  saveSettings();
};
$('startBtn').onclick = async () => { if (await saveSettings()) act('start'); };
$('skipBtn').onclick = () => act('skip');
$('stopBtn').onclick = () => { if (confirm('End the game now? Most land wins.')) act('stop'); };
$('newBtn').onclick = () => act('lobby');

window.addEventListener('resize', () => {
  if (shown && shown.phase !== 'lobby' && !animating) { sizeCanvas(); draw(); }
});
