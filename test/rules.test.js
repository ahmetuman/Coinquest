const test = require('node:test');
const assert = require('node:assert');
const R = require('../shared/rules');

function board(w, h) { return new Uint8Array(w * h); }
function fill(grid, w, slot, x, y, a, b) {
  for (let j = y; j < y + b; j++) for (let i = x; i < x + a; i++) grid[j * w + i] = slot;
}
function pieces(grid, w, h, slot) {
  const seen = new Set(); let count = 0;
  for (let s = 0; s < grid.length; s++) {
    if (grid[s] !== slot || seen.has(s)) continue;
    count++;
    const stack = [s]; seen.add(s);
    while (stack.length) {
      const c = stack.pop(), x = c % w, y = (c / w) | 0;
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        const n = ny * w + nx;
        if (nx >= 0 && ny >= 0 && nx < w && ny < h && grid[n] === slot && !seen.has(n)) { seen.add(n); stack.push(n); }
      }
    }
  }
  return count;
}

// You own 40, box is 32 cells: 20 from player 2, 12 empty.
function exampleBoard() {
  const w = 20, h = 10, g = board(w, h);
  fill(g, w, 1, 0, 0, 4, 10);
  fill(g, w, 2, 4, 0, 5, 4);
  return { w, h, g, rect: { x: 4, y: 0, a: 8, b: 4 } };
}

test('stake breakdown: 32 = 20 from player 2 + 12 empty', () => {
  const { w, h, g, rect } = exampleBoard();
  const info = R.analyzeBet(g, w, h, 1, rect);
  assert.equal(info.ok, true);
  assert.equal(info.stake, 32);
  assert.equal(info.neutral, 12);
  assert.deepEqual(info.byPlayer, { 2: 20 });
});

test('win: whole box becomes yours', () => {
  const { w, h, g, rect } = exampleBoard();
  const { grid } = R.resolveBet(g, w, h, 1, rect, true);
  assert.equal(R.countLand(grid, 1), 72);
  assert.equal(R.countLand(grid, 2), 0);
});

test('lose: you lose 32, player 2 gains 20, 12 go neutral, your land stays in one piece', () => {
  const { w, h, g, rect } = exampleBoard();
  const { grid } = R.resolveBet(g, w, h, 1, rect, false);
  assert.equal(R.countLand(grid, 1), 8);
  assert.equal(R.countLand(grid, 2), 40);
  assert.equal(pieces(grid, w, h, 1), 1);
});

test('cannot bet more land than you own; all-in is allowed', () => {
  const w = 10, h = 10, g = board(w, h);
  fill(g, w, 1, 0, 0, 2, 2); // 4 cells
  assert.equal(R.analyzeBet(g, w, h, 1, { x: 2, y: 0, a: 5, b: 1 }).ok, false);
  assert.equal(R.analyzeBet(g, w, h, 1, { x: 2, y: 0, a: 4, b: 1 }).ok, true);
  const { grid } = R.resolveBet(g, w, h, 1, { x: 2, y: 0, a: 4, b: 1 }, false);
  assert.equal(R.countLand(grid, 1), 0);
});

test('box must touch your land and contain something new', () => {
  const w = 10, h = 10, g = board(w, h);
  fill(g, w, 1, 0, 0, 3, 3);
  assert.match(R.analyzeBet(g, w, h, 1, { x: 5, y: 5, a: 2, b: 2 }).reason, /touch/);
  assert.match(R.analyzeBet(g, w, h, 1, { x: 0, y: 0, a: 2, b: 2 }).reason, /already own/);
  assert.equal(R.analyzeBet(g, w, h, 1, { x: 3, y: 0, a: 1, b: 1 }).ok, true); // edge-adjacent
  assert.equal(R.analyzeBet(g, w, h, 1, { x: 3, y: 3, a: 1, b: 1 }).ok, false); // diagonal only
  assert.equal(R.analyzeBet(g, w, h, 1, { x: 8, y: 0, a: 3, b: 1 }).ok, false); // off board
});

test('cannot bet a box that would cut an enemy in two', () => {
  const w = 12, h = 6, g = board(w, h);
  fill(g, w, 1, 0, 0, 12, 2);  // you: top two rows
  fill(g, w, 2, 0, 2, 9, 1);   // enemy: bar x0..8 on row 2
  // Cutting through the middle of the bar -> refused.
  const cut = R.analyzeBet(g, w, h, 1, { x: 4, y: 2, a: 1, b: 1 });
  assert.equal(cut.ok, false);
  assert.deepEqual(cut.splits, [2]);
  // Taking an end of the bar keeps the rest in one piece -> allowed.
  assert.equal(R.analyzeBet(g, w, h, 1, { x: 0, y: 2, a: 3, b: 1 }).ok, true);
  // Taking all of the bar (elimination) -> allowed.
  assert.equal(R.analyzeBet(g, w, h, 1, { x: 0, y: 2, a: 9, b: 1 }).ok, true);
  // An enemy already in two pieces: taking one whole piece doesn't make more pieces -> allowed.
  g[4 + 2 * w] = 0;
  assert.equal(R.analyzeBet(g, w, h, 1, { x: 0, y: 2, a: 4, b: 1 }).ok, true);
  // ...but cutting one of the pieces again is refused.
  assert.equal(R.analyzeBet(g, w, h, 1, { x: 6, y: 2, a: 1, b: 1 }).ok, false);
});

test('losing never splits connected land (random boards)', () => {
  let seed = 42, checked = 0;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let t = 0; t < 300; t++) {
    const w = 8 + rnd(20), h = 8 + rnd(20), g = board(w, h);
    // Grow player 1 as a random connected blob; sprinkle player 2/3 cells.
    let cells = [rnd(w * h)]; g[cells[0]] = 1;
    for (let k = 0; k < 40 + rnd(80); k++) {
      const c = cells[rnd(cells.length)], x = c % w, y = (c / w) | 0;
      const [nx, ny] = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]][rnd(4)];
      if (nx >= 0 && ny >= 0 && nx < w && ny < h && g[ny * w + nx] === 0) { g[ny * w + nx] = 1; cells.push(ny * w + nx); }
    }
    for (let k = 0; k < (w * h) / 4; k++) { const i = rnd(w * h); if (g[i] === 0) g[i] = 2 + rnd(2); }
    const land = R.countLand(g, 1);
    // Box placed around a random cell of the blob, clipped to the board.
    const c = cells[rnd(cells.length)], a = 1 + rnd(6), b = 1 + rnd(6);
    const rx = Math.max(0, Math.min(w - a, (c % w) - rnd(a + 1)));
    const ry = Math.max(0, Math.min(h - b, ((c / w) | 0) - rnd(b + 1)));
    const rect = { x: rx, y: ry, a, b };
    const info = R.analyzeBet(g, w, h, 1, rect);
    if (!info.ok) continue;
    checked++;
    const { grid, gained } = R.resolveBet(g, w, h, 1, rect, false);
    assert.equal(R.countLand(grid, 1), land - info.stake);
    assert.ok(pieces(grid, w, h, 1) <= 1, `split on trial ${t}`);
    for (const p of [2, 3]) {
      const got = gained[p] || 0;
      assert.ok(got <= (info.byPlayer[p] || 0));
      assert.equal(R.countLand(grid, p), R.countLand(g, p) + got);
      assert.ok(pieces(grid, w, h, p) <= pieces(g, w, h, p), `defender ${p} got an island on trial ${t}`);
    }
  }
  assert.ok(checked > 50, `only ${checked} valid random bets`);
});

test('random full games: everyone stays in one piece, gains match the rule', () => {
  let seed = 7, lostVsEnemy = 0;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let game = 0; game < 150; game++) {
    const w = 12, h = 10, n = 3, P = 4;
    let g = board(w, h);
    R.placeStarts(w, h, n, P).forEach((p, k) => fill(g, w, k + 1, p.x, p.y, n, n));
    for (let turn = 0; turn < 300; turn++) {
      const s = 1 + (turn % P);
      if (!R.countLand(g, s)) continue;
      const own = [];
      for (let i = 0; i < g.length; i++) if (g[i] === s) own.push(i);
      const c = own[rnd(own.length)], a = 1 + rnd(12), b = 1 + rnd(12);
      const rect = {
        x: Math.max(0, Math.min(w - a, (c % w) - rnd(a + 1))),
        y: Math.max(0, Math.min(h - b, ((c / w) | 0) - rnd(b + 1))), a, b,
      };
      const info = R.analyzeBet(g, w, h, s, rect);
      if (!info.ok) continue;
      const before = {};
      for (let p = 1; p <= P; p++) before[p] = R.countLand(g, p);
      const won = rnd(2) === 1;
      const res = R.resolveBet(g, w, h, s, rect, won);
      g = res.grid;
      for (let p = 1; p <= P; p++) assert.ok(pieces(g, w, h, p) <= 1, `player ${p} split (game ${game}, turn ${turn})`);
      if (won) {
        assert.equal(R.countLand(g, s), before[s] + info.stake);
      } else {
        assert.equal(R.countLand(g, s), before[s] - info.stake);
        for (const [p, q] of Object.entries(info.byPlayer)) {
          lostVsEnemy++;
          assert.equal(R.countLand(g, +p), before[p] + q);
        }
      }
    }
  }
  assert.ok(lostVsEnemy > 30, `only ${lostVsEnemy} lost attacks on enemies`);
});

test('starting squares fit and do not overlap for 2..6 players', () => {
  for (let count = 2; count <= 6; count++) {
    const w = 40, h = 30, n = 5;
    assert.equal(R.checkSettings(w, h, n, count), null);
    const g = board(w, h);
    R.placeStarts(w, h, n, count).forEach((p, k) => {
      for (let j = p.y; j < p.y + n; j++) for (let i = p.x; i < p.x + n; i++) {
        assert.ok(i < w && j < h && g[j * w + i] === 0);
        g[j * w + i] = k + 1;
      }
    });
  }
  assert.match(R.checkSettings(10, 10, 5, 6), /too small/);
});

test('starts go in corners (2 players: opposite corners), then top/bottom middles', () => {
  const w = 40, h = 30, n = 5;
  assert.deepEqual(R.placeStarts(w, h, n, 2), [{ x: 0, y: 0 }, { x: 35, y: 25 }]);
  assert.deepEqual(R.placeStarts(w, h, n, 4), [{ x: 0, y: 0 }, { x: 35, y: 25 }, { x: 35, y: 0 }, { x: 0, y: 25 }]);
  assert.deepEqual(R.placeStarts(w, h, n, 6).slice(4), [{ x: 17, y: 0 }, { x: 17, y: 25 }]);
  // Squares must not touch: 4 corners need a gap, top-middle needs room on both sides.
  assert.equal(R.checkSettings(11, 11, 5, 4), null);
  assert.match(R.checkSettings(10, 10, 5, 4), /too small/);
  assert.equal(R.checkSettings(17, 11, 5, 6), null);
  assert.match(R.checkSettings(16, 11, 5, 6), /too small/);
});
