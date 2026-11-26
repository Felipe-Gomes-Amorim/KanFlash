// Text and JSON output of the board for the CLI and the hooks, with size caps to keep AI context small.
// The caps only shorten what is printed: the board itself is never changed.
import { PRIORITY_LABEL, findColumn, findDoneColumn } from './board.js';

export const MAX_CARDS = 10; // cards shown per column (override with KANFLASH_MAX_CARDS or `list --limit`)
export const DONE_SHOWN = 3; // the Done column shows only its newest cards
export const TITLE_MAX = 80;
export const DESC_MAX = 500;

// `true` (a flag with no value) is not a number here, although Number(true) is 1
const positive = (v) => (v !== true && Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
export const maxCards = (limit) => positive(limit) || positive(process.env.KANFLASH_MAX_CARDS) || MAX_CARDS;

/** Cuts a text to `max` characters (without splitting emoji), ending in "…". */
function clip(text, max) {
  const chars = [...text];
  return chars.length <= max ? text : chars.slice(0, max - 1).join('').trimEnd() + '…';
}

export const title = (text, full = false) => (full ? text : clip(text.replace(/\s+/g, ' '), TITLE_MAX));

/** { text, hidden }: the description as printed and how many characters were left out. */
function description(text, full) {
  const short = full ? text : clip(text, DESC_MAX);
  return { text: short, hidden: short === text ? 0 : [...text].length - [...short].length + 1 };
}

const progress = (c) => `${c.checklist.filter((i) => i.done).length}/${c.checklist.length}`;

export const brief = (c) => `#${c.id} ${title(c.title)}${c.checklist.length ? ` [${progress(c)}]` : ''}`;

/** The cards of a column that fit the cap, and how many were left out. */
function visible(board, col, { all, limit }) {
  if (all) return { cards: col.cards, hidden: 0 };
  const done = col === findDoneColumn(board);
  const max = done && !positive(limit) ? Math.min(DONE_SHOWN, maxCards()) : maxCards(limit);
  // in Done the newest cards are at the end; elsewhere the top of the column matters most
  const cards = done ? col.cards.slice(-max) : col.cards.slice(0, max);
  return { cards, hidden: col.cards.length - cards.length };
}

const columns = (board, only) => (only ? [findColumn(board, only)] : board.columns);

function cardLine(c, full) {
  const prio = c.priority ? ` (${PRIORITY_LABEL[c.priority]})` : '';
  const check = c.checklist.length ? `  [${progress(c)}]` : '';
  return `#${c.id}${prio} ${title(c.title, full)}${check}${c.description ? '  …' : ''}`;
}

export function boardText(board, { only, all = false, full = false, limit } = {}) {
  const out = [`# ${board.name}`];
  for (const col of columns(board, only)) {
    const wip = col.wip ? `/${col.wip}${col.cards.length > col.wip ? ', over the limit' : ''}` : '';
    out.push(`\n## ${col.title} (${col.cards.length}${wip})`);
    if (!col.cards.length) out.push('  (empty)');
    const { cards, hidden } = visible(board, col, { all, limit });
    for (const c of cards) out.push('  ' + cardLine(c, full));
    if (hidden) out.push(`  (+${hidden} cards, use --all)`);
  }
  return out.join('\n');
}

/** One line with the number of cards per column. */
export const boardCounts = (board) => board.columns.map((c) => `${title(c.title)} ${c.cards.length}`).join(' | ') || 'no columns';

/** The small version of `list --json`: no descriptions, checklists or dates. */
export function compactBoard(board, { only, all = false, limit } = {}) {
  return {
    name: board.name,
    columns: columns(board, only).map((col) => {
      const { cards, hidden } = visible(board, col, { all, limit });
      return {
        id: col.id,
        title: col.title,
        ...(col.wip && { wip: col.wip }),
        cards: cards.map((c) => ({
          id: c.id,
          title: title(c.title),
          ...(c.priority && { priority: c.priority }),
          ...(c.checklist.length && { checklist: progress(c) }),
        })),
        ...(hidden && { more: hidden }),
      };
    }),
  };
}

export function cardText(card, col, { full = false } = {}) {
  const desc = description(card.description, full);
  const out = [
    `#${card.id} ${card.title}`,
    `Column: ${col.title}`,
    `Priority: ${card.priority ? PRIORITY_LABEL[card.priority] : '(none)'}`,
    `Description: ${desc.text || '(none)'}${desc.hidden ? ` (+${desc.hidden} characters, use --full)` : ''}`,
  ];
  if (card.checklist.length) {
    out.push('Checklist:');
    for (const i of card.checklist) out.push(`  ${i.id}. [${i.done ? 'x' : ' '}] ${i.text}`);
  }
  return out.join('\n');
}

export function cardJson(card, col, { full = false } = {}) {
  const desc = description(card.description, full);
  return { column: col.title, ...card, description: desc.text, ...(desc.hidden && { descriptionHidden: desc.hidden }) };
}
