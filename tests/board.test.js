import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from './helpers.js';

// BOARD_FILE is resolved when the module loads, so the variable has to be set before the import
const dir = tempDir();
process.env.KANFLASH_BOARD = path.join(dir, 'board.json');
const { BOARD_FILE, normalize, loadBoard, saveBoard } = await import('../core/board.js');

beforeEach(() => fs.rmSync(BOARD_FILE, { force: true }));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const onDisk = () => JSON.parse(fs.readFileSync(BOARD_FILE, 'utf8'));

test('KANFLASH_BOARD points to the temporary board', () => {
  assert.equal(BOARD_FILE, path.join(dir, 'board.json'));
});

test('normalize turns garbage into an empty valid board', () => {
  for (const raw of [undefined, null, 'x', 42, {}]) {
    assert.deepEqual(normalize(raw), { version: 1, name: 'KanFlash', rev: 0, nextId: 1, background: null, columns: [] });
  }
});

test('normalize repairs columns and cards', () => {
  const b = normalize({
    nextId: 2,
    columns: [
      { id: 'a', title: 'A', wip: -1, cards: [{ id: 7, priority: 'urgent', checklist: [{ text: 'x', done: 1 }], extra: true }, { id: 'nope' }] },
      { id: 'a', cards: 'not a list' },
    ],
  });
  const [a, copy] = b.columns;
  assert.equal(a.wip, null);
  assert.equal(a.cards.length, 1, 'a card without a valid id is dropped');
  assert.equal(a.cards[0].title, 'Untitled');
  assert.equal(a.cards[0].priority, null);
  assert.deepEqual(a.cards[0].checklist, [{ id: 1, text: 'x', done: true }]);
  assert.equal('extra' in a.cards[0], false, 'unknown fields are dropped');
  assert.notEqual(copy.id, 'a', 'duplicate column ids are replaced');
  assert.equal(copy.title, 'Untitled');
  assert.deepEqual(copy.cards, []);
  assert.equal(b.nextId, 8, 'nextId never collides with an existing card');
});

test('loadBoard creates the default board when the file is missing', () => {
  const b = loadBoard();
  assert.deepEqual(b.columns.map((c) => c.title), ['To do', 'In progress', 'Done']);
  assert.equal(fs.existsSync(BOARD_FILE), true);
});

test('loadBoard reports an unreadable file instead of overwriting it', () => {
  fs.writeFileSync(BOARD_FILE, '{ broken');
  assert.throws(() => loadBoard(), /Could not read/);
  assert.equal(fs.readFileSync(BOARD_FILE, 'utf8'), '{ broken');
});

test('saveBoard bumps the revision, normalizes and leaves no temporary file', () => {
  const b = loadBoard();
  b.name = 'Project';
  b.junk = 1;
  const saved = saveBoard(b);
  assert.equal(saved.rev, 1);
  assert.equal(saveBoard(saved).rev, 2);
  assert.equal(onDisk().name, 'Project');
  assert.equal('junk' in onDisk(), false);
  assert.equal(fs.existsSync(BOARD_FILE + '.tmp'), false);
});

test('saveBoard refuses a stale expected revision', () => {
  const first = saveBoard(loadBoard(), 0);
  saveBoard({ ...first, name: 'newer' }, 1);
  assert.throws(() => saveBoard({ ...first, name: 'stale' }, 1), { code: 'CONFLICT' });
  assert.equal(onDisk().name, 'newer');
  assert.equal(onDisk().rev, 2);
});
