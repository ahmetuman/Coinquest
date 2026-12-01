// Pure game rules, shared by the server (require) and the browser (window.Rules).
// Grid: flat array of length w*h, 0 = neutral, 1..6 = player slot.
(function (root) {
  'use strict';

  // Marker-style colors that read well on cream paper; no red/green pair.
  const COLORS = ['#e4572e', '#2e86ab', '#f2a541', '#8e5bc7', '#17a398', '#e75a9b'];
  const MAX_PLAYERS = 6;
  const NEUTRAL = 0;

  function countLand(grid, slot) {
    let n = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] === slot) n++;
    return n;
  }

  // Validates a bet and breaks the stake down by current owner.
  // stake = cells in the box you don't own yet; it must be 1..(your land).
  function analyzeBet(grid, w, h, slot, rect) {
    const { x, y, a, b } = rect || {};
    if (![x, y, a, b].every(Number.isInteger) || a < 1 || b < 1 ||
        x < 0 || y < 0 || x + a > w || y + b > h) {
      return { ok: false, reason: 'Box is outside the board' };
    }
    let own = 0, neutral = 0, touches = false;
    const byPlayer = {};
    for (let j = y; j < y + b; j++) {
      for (let i = x; i < x + a; i++) {
        const c = grid[j * w + i];
        if (c === slot) { own++; touches = true; }
        else if (c === NEUTRAL) neutral++;
        else byPlayer[c] = (byPlayer[c] || 0) + 1;
      }
    }
    if (!touches) {
      const at = (i, j) => i >= 0 && j >= 0 && i < w && j < h && grid[j * w + i] === slot;
      for (let i = x; i < x + a && !touches; i++) touches = at(i, y - 1) || at(i, y + b);
      for (let j = y; j < y + b && !touches; j++) touches = at(x - 1, j) || at(x + a, j);
    }
    const land = countLand(grid, slot);
    const stake = a * b - own;
    const info = { size: a * b, own, neutral, byPlayer, stake, land };
    if (!touches) return { ok: false, reason: 'Box must touch your land', ...info };
    if (stake === 0) return { ok: false, reason: 'You already own all of it', ...info };
    if (stake > land) return { ok: false, reason: `You can bet at most ${land} cells`, ...info };
    // Winning must not cut any enemy's land into more pieces than it has now.
    const splits = Object.keys(byPlayer).map(Number)
      .filter((p) => countPieces(grid, w, h, p, rect) > countPieces(grid, w, h, p, null));
    if (splits.length) return { ok: false, reason: "This box would cut an enemy's land in two", splits, ...info };
    return { ok: true, ...info };
  }

  // Number of connected pieces of `slot`'s land, ignoring cells inside `skip` (a box) if given.
  function countPieces(grid, w, h, slot, skip) {
    const inSkip = (i) => {
      if (!skip) return false;
      const x = i % w, y = (i / w) | 0;
      return x >= skip.x && x < skip.x + skip.a && y >= skip.y && y < skip.y + skip.b;
    };
    const seen = new Uint8Array(w * h);
    let pieces = 0;
    for (let s = 0; s < grid.length; s++) {
      if (grid[s] !== slot || seen[s] || inSkip(s)) continue;
      pieces++;
      seen[s] = 1;
      const stack = [s];
      while (stack.length) {
        for (const n of neighbors(stack.pop(), w, h)) {
          if (!seen[n] && grid[n] === slot && !inSkip(n)) { seen[n] = 1; stack.push(n); }
        }
      }
    }
    return pieces;
  }

  // Manhattan distance from cell index to the box.
  function rectDistance(i, w, r) {
    const cx = i % w, cy = (i / w) | 0;
    const dx = Math.max(r.x - cx, 0, cx - (r.x + r.a - 1));
    const dy = Math.max(r.y - cy, 0, cy - (r.y + r.b - 1));
    return dx + dy;
  }

  function neighbors(i, w, h) {
    const x = i % w, y = (i / w) | 0, out = [];
    if (x > 0) out.push(i - 1);
    if (x < w - 1) out.push(i + 1);
    if (y > 0) out.push(i - w);
    if (y < h - 1) out.push(i + w);
    return out;
  }

  // BFS depth from `starts` over cells where allowed(i); -1 = unreachable.
  function bfs(w, h, starts, allowed) {
    const dist = new Int32Array(w * h).fill(-1);
    const queue = [];
    for (const s of starts) { dist[s] = 0; queue.push(s); }
    for (let q = 0; q < queue.length; q++) {
      const cur = queue[q];
      for (const n of neighbors(cur, w, h)) {
        if (dist[n] === -1 && allowed(n)) { dist[n] = dist[cur] + 1; queue.push(n); }
      }
    }
    return dist;
  }

  // Picks which `count` cells the loser gives up, keeping the rest in one piece:
  // anchor = the cell of the main territory farthest from the box, then cells are
  // removed farthest-from-anchor first. Every remaining cell still has a path to
  // the anchor, so the land stays connected. Stray islands go first.
  function pickLostCells(grid, w, h, slot, rect, count) {
    const mine = (i) => grid[i] === slot;
    const cells = [];
    for (let i = 0; i < grid.length; i++) if (mine(i)) cells.push(i);

    // Largest connected piece of the loser's land.
    const comp = new Int32Array(w * h).fill(-1);
    let mainComp = -1, mainSize = 0, id = 0;
    for (const c of cells) {
      if (comp[c] !== -1) continue;
      const d = bfs(w, h, [c], mine);
      let size = 0;
      for (const k of cells) if (d[k] !== -1) { comp[k] = id; size++; }
      if (size > mainSize) { mainSize = size; mainComp = id; }
      id++;
    }

    let anchor = -1, best = -1;
    for (const c of cells) {
      const d = rectDistance(c, w, rect);
      if (comp[c] === mainComp && d > best) { best = d; anchor = c; }
    }
    const depth = bfs(w, h, [anchor], mine);
    const key = (i) => (depth[i] === -1 ? 1e9 : depth[i]);
    cells.sort((p, q) => key(q) - key(p) || rectDistance(p, w, rect) - rectDistance(q, w, rect) || p - q);
    return cells.slice(0, count);
  }

  // Applies a resolved coin flip. Returns a new grid (input is not modified).
  function resolveBet(grid, w, h, slot, rect, won) {
    const info = analyzeBet(grid, w, h, slot, rect);
    if (!info.ok) throw new Error(info.reason);
    const next = Uint8Array.from(grid);

    if (won) {
      for (let j = rect.y; j < rect.y + rect.b; j++)
        for (let i = rect.x; i < rect.x + rect.a; i++) next[j * w + i] = slot;
      return { grid: next, info };
    }

    for (const i of pickLostCells(grid, w, h, slot, rect, info.stake)) next[i] = NEUTRAL;

    // Each defender gains as many cells as they had in the box by growing out from
    // their own land into empty cells, nearest the box first. Growing from their
    // border keeps their land in one piece.
    const gained = {};
    const defenders = Object.entries(info.byPlayer)
      .map(([p, q]) => [Number(p), q])
      .sort((A, B) => B[1] - A[1] || A[0] - B[0]);
    for (const [p, quota] of defenders) gained[p] = growInto(next, w, h, p, rect, quota);
    return { grid: next, info, gained };
  }

  // Claims up to `quota` empty cells for `p`, always next to p's land, preferring
  // cells closest to the box. Returns how many were claimed (less only if p is
  // walled in with no empty cells to reach).
  function growInto(grid, w, h, p, rect, quota) {
    const maxD = w + h;
    const buckets = Array.from({ length: maxD + 1 }, () => []);
    const heads = new Int32Array(maxD + 1);
    const queued = new Uint8Array(w * h);
    let d = maxD;
    const push = (i) => {
      if (queued[i] || grid[i] !== NEUTRAL) return;
      queued[i] = 1;
      const k = rectDistance(i, w, rect);
      buckets[k].push(i);
      if (k < d) d = k;
    };
    for (let i = 0; i < grid.length; i++) if (grid[i] === p) for (const n of neighbors(i, w, h)) push(n);
    let got = 0;
    while (got < quota) {
      while (d <= maxD && heads[d] >= buckets[d].length) d++;
      if (d > maxD) break;
      const c = buckets[d][heads[d]++];
      grid[c] = p;
      got++;
      for (const n of neighbors(c, w, h)) push(n);
    }
    return got;
  }

  // Top-left cell of each player's n×n start. Corners first (opposite corners
  // for 2 players), then the middle of the top side, then the middle of the bottom.
  function placeStarts(w, h, n, count) {
    const mid = Math.floor((w - n) / 2);
    const spots = [
      { x: 0, y: 0 },             // top-left
      { x: w - n, y: h - n },     // bottom-right (opposite corner)
      { x: w - n, y: 0 },         // top-right
      { x: 0, y: h - n },         // bottom-left
      { x: mid, y: 0 },           // top middle
      { x: mid, y: h - n },       // bottom middle
    ];
    return spots.slice(0, count);
  }

  // Returns an error string, or null if the settings work for `count` players.
  // Starting squares must have at least one empty cell between them.
  function checkSettings(w, h, n, count) {
    if (![w, h, n].every(Number.isInteger)) return 'Width, height and start size must be whole numbers';
    if (w < 5 || h < 5 || w > 200 || h > 200) return 'Board must be between 5 and 200 cells per side';
    if (n < 1) return 'Start size must be at least 1';
    const k = Math.max(count, 2);
    const spots = placeStarts(w, h, n, k);
    const apart = (a, b) => a.x + n < b.x || b.x + n < a.x || a.y + n < b.y || b.y + n < a.y;
    for (let i = 0; i < spots.length; i++) {
      for (let j = i + 1; j < spots.length; j++) {
        if (!apart(spots[i], spots[j])) return `Board too small for ${k} starting ${n}×${n} squares`;
      }
    }
    return null;
  }

  const Rules = { COLORS, MAX_PLAYERS, NEUTRAL, countLand, analyzeBet, resolveBet, checkSettings, placeStarts, pickLostCells };
  if (typeof module !== 'undefined' && module.exports) module.exports = Rules;
  else root.Rules = Rules;
})(this);
