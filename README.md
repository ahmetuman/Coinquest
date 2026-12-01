# Coinquest

Up to 6 players share a checkered board. On your turn, drag a box that touches your land and flip a coin:

- **Win:** the whole box becomes yours.
- **Lose:** you lose as many cells as you bet, taken from near the box, and the rest of your land stays in one piece. Each player you attacked gains as many cells as they had in the box, growing out from their own land toward the box. The rest become empty.
- The stake is the cells in the box you don't already own. You can't bet more land than you have. Going all-in is allowed, and losing it eliminates you.
- You can't place a box that would cut an enemy's land in two. Taking a whole edge of their land, or all of it, is fine. Nobody's land ever breaks into pieces.
- The game ends when one player is left or the host ends it. Most land wins.

## Run it (Linux)

```bash
./setup.sh
```

That's all. The script:

1. uses Node.js 18+ if it's installed, or else downloads Node into `.runtime/` (checksum-verified, no system changes),
2. opens the port in `ufw`/`firewalld` the first time it runs (asks for your sudo password),
3. runs the rules self-test and starts the server.

It prints two links:

- **`http://localhost:3000`**: open this on the host PC. Only this link gets the host controls (board size, start, skip turn, end game).
- **`http://<your-ip>:3000`**: share this one with players on the same network. The host's lobby screen shows it too.

Use another port with `PORT=4000 ./setup.sh`. Stop the server with Ctrl+C.

Each browser tab is one player. Refreshing keeps your seat.

## Development

```bash
node --test test/rules.test.js
```

```bash
node server.js
```

No npm packages are needed. `shared/rules.js` holds all the game rules, and both the server and the browser use it.
