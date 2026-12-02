// Coinquest server: serves the page and runs the game. No npm dependencies.
// Server -> browsers: Server-Sent Events (/events). Browsers -> server: POST /api/action.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const Rules = require('./shared/rules');

const PORT = Number(process.env.PORT) || 3000;

const STATIC = {
  '/': ['public/index.html', 'text/html; charset=utf-8'],
  '/client.js': ['public/client.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['public/style.css', 'text/css; charset=utf-8'],
  '/rules.js': ['shared/rules.js', 'text/javascript; charset=utf-8'],
  '/fonts/PatrickHand-latin.woff2': ['public/fonts/PatrickHand-latin.woff2', 'font/woff2'],
  '/fonts/PatrickHand-latin-ext.woff2': ['public/fonts/PatrickHand-latin-ext.woff2', 'font/woff2'],
};

// ---------- game state ----------
const game = {
  phase: 'lobby',               // lobby | playing | ended
  settings: { w: 40, h: 30, n: 5 },
  w: 0, h: 0, grid: null,       // grid: Uint8Array, 0 = neutral, 1..6 = slot
  players: [],                  // { token, slot, name, color, alive }
  order: [], turn: null,        // turn order (slots) and whose turn it is
  lastBet: null, betId: 0,
  log: [], standings: null,
  chat: [], chatId: 0,          // chat: { id, slot, name, color, text }; kept across games
};
const clients = new Set();      // open SSE connections: { res, token, isHost }

const byToken = (t) => game.players.find((p) => p.token === t);
const bySlot = (s) => game.players.find((p) => p.slot === s);
const isOnline = (p) => [...clients].some((c) => c.token === p.token);
const nameOf = (slot) => (bySlot(slot) || { name: '?' }).name;

// Only serve on localhost and on this PC's addresses in the private 10.0.2.x network.
const LAN_PREFIX = '10.0.2.';
function lanAddresses() {
  return Object.values(os.networkInterfaces()).flat()
    .filter((a) => a && a.family === 'IPv4' && a.address.startsWith(LAN_PREFIX))
    .map((a) => a.address);
}

// Addresses other devices on the network can use to reach this PC.
function lanLinks() {
  return lanAddresses().map((ip) => `http://${ip}:${PORT}`);
}

function addLog(text) {
  game.log.push(text);
  if (game.log.length > 200) game.log.shift();
}

function publicState() {
  return {
    phase: game.phase, settings: game.settings, w: game.w, h: game.h,
    grid: game.grid ? Array.from(game.grid).join('') : null,
    players: game.players.map((p) => ({
      slot: p.slot, name: p.name, color: p.color, alive: p.alive,
      online: isOnline(p), land: game.grid ? Rules.countLand(game.grid, p.slot) : 0,
    })),
    turn: game.turn, lastBet: game.lastBet, log: game.log.slice(-60), standings: game.standings,
    links: lanLinks(), chat: game.chat.slice(-50),
  };
}

function send(client, state) {
  const me = byToken(client.token);
  const msg = { ...state, you: { slot: me ? me.slot : null, isHost: client.isHost } };
  client.res.write(`data: ${JSON.stringify(msg)}\n\n`);
}
function broadcast() {
  const state = publicState();
  for (const c of clients) send(c, state);
}

// Next alive player in turn order; offline players are skipped.
function advanceTurn() {
  const alive = game.order.filter((s) => bySlot(s) && bySlot(s).alive);
  if (alive.length === 0) { game.turn = null; return; }
  let i = game.order.indexOf(game.turn);
  for (let tries = 0; tries < game.order.length; tries++) {
    i = (i + 1) % game.order.length;
    const p = bySlot(game.order[i]);
    if (!p || !p.alive) continue;
    if (!isOnline(p) && alive.some((s) => isOnline(bySlot(s)))) {
      addLog(`${p.name} is offline — turn skipped`);
      continue;
    }
    game.turn = p.slot;
    return;
  }
  game.turn = alive[0];
}

function endGame(reason) {
  game.phase = 'ended';
  game.turn = null;
  game.standings = game.players
    .map((p) => ({ slot: p.slot, name: p.name, color: p.color, land: Rules.countLand(game.grid, p.slot) }))
    .sort((a, b) => b.land - a.land);
  const top = game.standings[0].land;
  const winners = game.standings.filter((s) => s.land === top).map((s) => s.name);
  addLog(`${reason} — ${winners.join(' & ')} win${winners.length > 1 ? '' : 's'} with ${top} cells`);
}

// ---------- actions ----------
class GameError extends Error {}
function need(cond, msg) { if (!cond) throw new GameError(msg); }

const actions = {
  join(me, body, ctx) {
    const name = String(body.name || '').trim().slice(0, 16);
    need(name, 'Enter a name');
    if (me) { me.name = name; return; }
    need(game.phase === 'lobby', 'The game has already started — you can watch');
    need(game.players.length < Rules.MAX_PLAYERS, 'Game is full (6 players)');
    const slot = [1, 2, 3, 4, 5, 6].find((s) => !game.players.some((p) => p.slot === s));
    const color = Rules.COLORS.find((c) => !game.players.some((p) => p.color === c));
    game.players.push({ token: ctx.token, slot, name, color, alive: true });
  },
  color(me, body) {
    need(me && game.phase === 'lobby', 'Colors can only be changed in the lobby');
    need(Rules.COLORS.includes(body.color), 'Unknown color');
    need(!game.players.some((p) => p !== me && p.color === body.color), 'Color already taken');
    me.color = body.color;
  },
  leave(me) {
    need(me && game.phase === 'lobby', 'You can only leave in the lobby');
    game.players = game.players.filter((p) => p !== me);
  },
  kick(me, body, ctx) {
    need(ctx.isHost && game.phase === 'lobby', 'Only the host can remove players in the lobby');
    game.players = game.players.filter((p) => p.slot !== body.slot);
  },
  settings(me, body, ctx) {
    need(ctx.isHost && game.phase === 'lobby', 'Only the host can change settings');
    const s = { w: Number(body.w), h: Number(body.h), n: Number(body.n) };
    const err = Rules.checkSettings(s.w, s.h, s.n, game.players.length);
    need(!err, err);
    game.settings = s;
  },
  start(me, body, ctx) {
    need(ctx.isHost && game.phase === 'lobby', 'Only the host can start');
    need(game.players.length >= 2, 'Need at least 2 players');
    const { w, h, n } = game.settings;
    const err = Rules.checkSettings(w, h, n, game.players.length);
    need(!err, err);
    Object.assign(game, { w, h, grid: new Uint8Array(w * h), lastBet: null, log: [], standings: null });
    // Random seats on the board and random turn order.
    const slots = game.players.map((p) => p.slot);
    shuffle(slots);
    Rules.placeStarts(w, h, n, slots.length).forEach((pos, k) => {
      for (let y = pos.y; y < pos.y + n; y++) for (let x = pos.x; x < pos.x + n; x++) game.grid[y * w + x] = slots[k];
    });
    for (const p of game.players) p.alive = true;
    game.order = shuffle(slots.slice());
    game.turn = game.order[game.order.length - 1];
    game.phase = 'playing';
    addLog(`Game started on a ${w}×${h} board`);
    advanceTurn();
  },
  bet(me, body) {
    need(game.phase === 'playing', 'The game is not running');
    need(me && me.slot === game.turn, "It's not your turn");
    const rect = { x: body.x, y: body.y, a: body.a, b: body.b };
    const info = Rules.analyzeBet(game.grid, game.w, game.h, me.slot, rect);
    need(info.ok, info.reason);
    const won = crypto.randomInt(2) === 1;
    const result = Rules.resolveBet(game.grid, game.w, game.h, me.slot, rect, won);
    game.grid = result.grid;
    game.lastBet = { id: ++game.betId, slot: me.slot, rect, won, stake: info.stake, neutral: info.neutral, byPlayer: info.byPlayer };

    const size = `${rect.a}×${rect.b}`;
    if (won) {
      const taken = Object.entries(info.byPlayer).map(([s, q]) => `${q} from ${nameOf(Number(s))}`);
      addLog(`${me.name} bet ${info.stake} on ${size} — WON +${info.stake}${taken.length ? ` (${taken.join(', ')})` : ''}`);
    } else {
      const given = Object.entries(result.gained).map(([s, q]) => `${q} to ${nameOf(Number(s))}`);
      const toNobody = info.stake - Object.values(result.gained).reduce((a, b) => a + b, 0);
      if (toNobody) given.push(`${toNobody} to nobody`);
      addLog(`${me.name} bet ${info.stake} on ${size} — LOST −${info.stake} (${given.join(', ')})`);
    }
    for (const p of game.players) {
      if (p.alive && Rules.countLand(game.grid, p.slot) === 0) { p.alive = false; addLog(`${p.name} is eliminated`); }
    }
    if (game.players.filter((p) => p.alive).length <= 1) endGame('Last one standing');
    else advanceTurn();
  },
  chat(me, body) {
    need(me, 'Join the game to chat');
    const text = String(body.text || '').trim().slice(0, 200);
    need(text, 'Type a message');
    need(Date.now() - (me.lastChat || 0) >= 1000, 'Slow down a little');
    me.lastChat = Date.now();
    game.chat.push({ id: ++game.chatId, slot: me.slot, name: me.name, color: me.color, text });
    if (game.chat.length > 100) game.chat.shift();
  },
  skip(me, body, ctx) {
    need(ctx.isHost && game.phase === 'playing', 'Only the host can skip turns');
    addLog(`Host skipped ${nameOf(game.turn)}'s turn`);
    advanceTurn();
  },
  stop(me, body, ctx) {
    need(ctx.isHost && game.phase === 'playing', 'Only the host can stop the game');
    endGame('Host stopped the game');
  },
  lobby(me, body, ctx) {
    need(ctx.isHost && game.phase === 'ended', 'Only the host can start a new game');
    Object.assign(game, { phase: 'lobby', grid: null, w: 0, h: 0, turn: null, order: [], lastBet: null, log: [], standings: null });
    for (const p of game.players) p.alive = true;
  },
};

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ---------- http ----------
function isLoopback(req) {
  const a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 10000) { reject(new GameError('Request too large')); req.destroy(); }
    });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { reject(new GameError('Bad JSON')); } });
  });
}

function reply(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

const handler = async (req, res) => {
  const url = new URL(req.url, 'http://x');

  if (req.method === 'GET' && STATIC[url.pathname]) {
    const [file, type] = STATIC[url.pathname];
    fs.readFile(path.join(__dirname, file), (err, buf) => {
      if (err) { res.writeHead(500); res.end('read error'); return; }
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
      res.end(buf);
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/events') {
    const token = url.searchParams.get('token') || '';
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write('retry: 1000\n\n');
    const client = { res, token, isHost: isLoopback(req) };
    clients.add(client);
    req.on('close', () => { clients.delete(client); broadcast(); });
    broadcast();
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/action') {
    try {
      const body = await readJson(req);
      const token = String(body.token || '');
      const fn = Object.hasOwn(actions, body.type) && actions[body.type];
      need(fn && token, 'Unknown action');
      fn(byToken(token), body, { token, isHost: isLoopback(req) });
      reply(res, 200, { ok: true });
      broadcast();
    } catch (e) {
      if (!(e instanceof GameError)) console.error(e);
      reply(res, 400, { ok: false, error: e instanceof GameError ? e.message : 'Server error' });
    }
    return;
  }

  res.writeHead(404);
  res.end('Not found');
};

// Keep SSE connections alive through proxies / idle timeouts.
setInterval(() => { for (const c of clients) c.res.write(': ping\n\n'); }, 20000);

const hosts = ['127.0.0.1', ...lanAddresses()];
let listening = 0;
for (const host of hosts) {
  const server = http.createServer(handler);
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use. Start with another port: PORT=4000 ./setup.sh`);
    else console.error(e);
    process.exit(1);
  });
  server.listen(PORT, host, () => { if (++listening === hosts.length) printLinks(); });
}

function printLinks() {
  const lan = lanLinks();
  console.log('\n  Coinquest is running\n');
  console.log(`  Host (this PC):   http://localhost:${PORT}`);
  console.log(`  Players (LAN):    ${lan.length ? lan.join('\n                    ') : '(no network address found)'}`);
  console.log('\n  Open the localhost link on this PC to get host controls. Ctrl+C to stop.\n');
}
