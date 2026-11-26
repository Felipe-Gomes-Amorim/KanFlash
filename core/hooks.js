// Claude Code hooks (installed by scripts/setup.js). All state is per session, in data/sessions/<session_id>.json.
// Golden rule: a hook never breaks the session. Anything unexpected means "print nothing, exit 0".
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, BOARD_FILE, normalize, loadBoard, findColumn, findDoneColumn, nextCard } from './board.js';
import { brief, boardText, boardCounts, maxCards } from './format.js';

const SESSIONS = path.join(path.dirname(BOARD_FILE), 'sessions');
const REMIND_EVERY = 5;
const KEEP_MS = 7 * 24 * 60 * 60 * 1000; // older session states are deleted

// A KanFlash command at the start of a shell statement (so `echo "kanflash start 1"` does not count).
// Captures: verb, card id and the following argument (the target column of `move`).
const CALL = /(?:^|[;&|\n({])\s*(?:[A-Za-z_]\w*=\S*\s+)*(?:&\s*)?(?:node(?:\.exe)?\s+(?:"[^"\n]*kanflash\.js"|'[^'\n]*kanflash\.js'|[^\s"';&|]*kanflash\.js)|(?:npx\s+)?kanflash)\s+(start|done|move|check|uncheck|add-item|rm-item|edit|rm|delete)\s+["']?#?(\d+)["']?(?:[ \t]+("[^"\n]*"|'[^'\n]*'|[^\s;&|<>)]+))?/g;

function readInput() {
  if (process.stdin.isTTY) return {};
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8')) || {};
  } catch {
    return {};
  }
}

/** Reads the board without ever creating or changing it. Throws when it cannot. */
const readBoard = () => normalize(JSON.parse(fs.readFileSync(BOARD_FILE, 'utf8')));

/** "In progress" is the 2nd column, unless that column is Done. */
function doingColumn(board) {
  const col = board.columns[1];
  return col && col !== findDoneColumn(board) ? col : null;
}

// the id becomes a file name, so anything unusual is ignored
const sessionFile = (id) => (typeof id === 'string' && /^[\w-]{1,128}$/.test(id) ? path.join(SESSIONS, `${id}.json`) : null);

const emptyState = () => ({ started: [], touched: [], nudged: [], answering: [], reminder: null });

/** The session's state; a fresh one if there is no file. Throws if the file is unreadable or invalid. */
function loadState(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return emptyState();
    throw e;
  }
  const state = { ...emptyState(), ...JSON.parse(text) };
  for (const key of ['started', 'touched', 'nudged', 'answering']) {
    if (!Array.isArray(state[key])) throw new Error('Invalid session state.');
  }
  return state;
}

/** For the hooks that may safely start over when the state is damaged. */
function loadStateOrReset(file) {
  try {
    return loadState(file);
  } catch {
    return emptyState();
  }
}

function removeOldSessions() {
  for (const name of fs.readdirSync(SESSIONS)) {
    const file = path.join(SESSIONS, name);
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > KEEP_MS) fs.rmSync(file);
    } catch {}
  }
}

function saveState(file, state) {
  fs.mkdirSync(SESSIONS, { recursive: true });
  const isNew = !fs.existsSync(file);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, file);
  if (isNew) removeOldSessions();
}

/** "#1 A; #2 B; +3 cards" */
function briefList(cards) {
  const max = maxCards();
  const shown = cards.slice(0, max).map(brief);
  if (cards.length > max) shown.push(`+${cards.length - max} cards`);
  return shown.join('; ');
}

const add = (list, id) => (list.includes(id) ? list : [...list, id]);
const drop = (list, id) => list.filter((x) => x !== id);

// SessionStart: the board. A resumed or forked session already has it in context, so one line is enough.
function start(input) {
  // a brand new install has no board yet: create it (the only hook that writes the board)
  const board = fs.existsSync(BOARD_FILE) ? readBoard() : loadBoard();
  if (input.source === 'resume' || input.source === 'fork') {
    const list = `node ${path.basename(ROOT)}/bin/kanflash.js list`;
    return console.log(`[KanFlash] ${boardCounts(board)}. Run "${list}" to see the cards.`);
  }
  console.log(boardText(board));
}

// UserPromptSubmit: one line of context, only when it changes or every REMIND_EVERY messages.
function prompt(input) {
  const board = readBoard();
  const doing = doingColumn(board)?.cards || [];
  const nxt = nextCard(board);
  const parts = [];
  if (doing.length) parts.push(`In progress: ${briefList(doing)}`);
  if (nxt) parts.push(`Next: ${brief(nxt.card)}`);
  const line = `[KanFlash] ${parts.join(' | ') || 'board empty'}. Keep the board in sync (start/check/done).`;

  const file = sessionFile(input.session_id);
  if (!file) return console.log(line);
  const state = loadStateOrReset(file);
  const quiet = state.reminder?.line === line && state.reminder.quiet + 1 < REMIND_EVERY;
  state.reminder = { line, quiet: quiet ? state.reminder.quiet + 1 : 0 };
  try {
    saveState(file, state);
  } catch {}
  if (!quiet) console.log(line);
}

// PostToolUse (Bash|PowerShell): remembers which cards this session started and changed. Prints nothing.
function tool(input) {
  const file = sessionFile(input.session_id);
  const command = input.tool_input?.command;
  if (!file || typeof command !== 'string' || !command.includes('kanflash')) return;
  const calls = [...command.matchAll(CALL)];
  if (!calls.length) return;

  const state = loadStateOrReset(file);
  for (const [, verb, rawId, rawArg] of calls) {
    const id = Number(rawId);
    let starts = verb === 'start';
    if (verb === 'move' && rawArg) {
      try {
        const board = readBoard();
        starts = findColumn(board, rawArg.replace(/^["']|["']$/g, '')) === doingColumn(board);
      } catch {}
    }
    if (starts) state.started = add(state.started, id);
    else if (['done', 'move', 'rm', 'delete'].includes(verb)) state.started = drop(state.started, id);
    state.touched = add(state.touched, id);
    state.nudged = drop(state.nudged, id); // the session acted on the card: it may be reminded again later
  }
  saveState(file, state);
}

// Stop: asks, once, to update a card that THIS session started and did not touch during the turn.
function stop(input) {
  const file = sessionFile(input.session_id);
  if (!file || !fs.existsSync(file)) return;
  const state = loadState(file);

  if (input.stop_hook_active) {
    // whatever the session did to answer the reminder must not arm it again
    for (const id of state.answering) state.nudged = add(state.nudged, id);
    saveState(file, { ...state, touched: [], answering: [] });
    return;
  }

  const open = doingColumn(readBoard())?.cards || [];
  const stale = open.filter((c) => state.started.includes(c.id) && !state.touched.includes(c.id) && !state.nudged.includes(c.id));
  const ids = stale.map((c) => c.id);
  // saved before answering: if it cannot be remembered, do not block (it could repeat forever)
  saveState(file, { ...state, touched: [], nudged: [...state.nudged, ...ids], answering: ids });
  if (!stale.length) return;
  console.log(JSON.stringify({
    decision: 'block',
    reason: `KanFlash: you started ${briefList(stale)} and did not update it this turn. If you worked on it, update it now (check items, done, or edit). Otherwise just stop.`,
  }));
}

const HOOKS = { start, prompt, tool, stop };

export function runHook(kind) {
  try {
    HOOKS[kind]?.(readInput());
  } catch {}
}
