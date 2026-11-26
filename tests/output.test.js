// Size caps of what the CLI and the hooks print.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { sandbox } from './helpers.js';

const LONG_TITLE = 'Title ' + 'x'.repeat(120);
const LONG_DESC = 'Description ' + 'y'.repeat(900) + ' END';

let box;
beforeEach(() => {
  box = sandbox();
  const card = (id, title = `Card ${id}`) => ({ id, title, description: id === 1 ? LONG_DESC : '', checklist: [] });
  const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => card(from + i));
  fs.writeFileSync(box.board, JSON.stringify({
    name: 'Caps',
    columns: [
      { id: 'todo', title: 'To do', cards: [card(1, LONG_TITLE), ...range(2, 14)] },
      { id: 'doing', title: 'In progress', cards: range(15, 27) },
      { id: 'done', title: 'Done', cards: range(28, 33) },
    ],
  }));
});
afterEach(() => box.cleanup());

const ids = (text) => [...text.matchAll(/^ {2}#(\d+)/gm)].map((m) => Number(m[1]));
const upTo = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('list', () => {
  test('caps each column and counts what was left out', () => {
    const out = box.run('list');
    assert.deepEqual(ids(out), [...upTo(1, 10), ...upTo(15, 24), 31, 32, 33]);
    assert.match(out, /## To do \(14\)/);
    assert.match(out, /\(\+4 cards, use --all\)\n\n## In progress/);
    assert.match(out, /\(\+3 cards, use --all\)$/);
  });

  test('shortens long titles to 80 characters, unless --full', () => {
    const line = box.run('list').split('\n').find((l) => l.startsWith('  #1 '));
    assert.equal(line, `  #1 ${LONG_TITLE.slice(0, 79)}…  …`);
    assert.match(box.run('list', '--full'), new RegExp(LONG_TITLE));
  });

  test('--all shows every card and --limit sets the cap', () => {
    assert.deepEqual(ids(box.run('list', '--all')), upTo(1, 33));
    assert.deepEqual(ids(box.run('list', '--limit', '2')), [1, 2, 15, 16, 32, 33]);
    assert.deepEqual(ids(box.run('list', '--col', 'Done', '--all')), upTo(28, 33));
    assert.equal(box.run('list', '--limit'), box.run('list'), 'a --limit without a number is ignored');
  });

  test('--json is compact and capped; --full is the whole board', () => {
    const small = JSON.parse(box.run('list', '--json'));
    assert.deepEqual(Object.keys(small.columns[0].cards[0]), ['id', 'title']);
    assert.equal(small.columns[0].cards.length, 10);
    assert.equal(small.columns[0].more, 4);
    const full = JSON.parse(box.run('list', '--json', '--full'));
    assert.equal(full.columns[0].cards.length, 14);
    assert.equal(full.columns[0].cards[0].description, LONG_DESC);
  });

  test('does not change the board', () => {
    const before = fs.readFileSync(box.board, 'utf8');
    box.run('list');
    box.run('show', '1');
    assert.equal(fs.readFileSync(box.board, 'utf8'), before);
  });
});

describe('show and next', () => {
  for (const args of [['show', '1'], ['next']]) {
    test(`${args[0]} shortens the description unless --full`, () => {
      const short = box.run(...args);
      assert.match(short, /\(\+\d+ characters, use --full\)/);
      assert.doesNotMatch(short, / END/);
      assert.ok(short.includes(LONG_TITLE), 'a single card keeps its full title');
      assert.match(box.run(...args, '--full'), / END$/m);
    });
  }

  test('--full works before the card id', () => {
    assert.match(box.run('show', '--full', '1'), / END$/m);
  });

  test('show --json marks a shortened description', () => {
    const card = JSON.parse(box.run('show', '1', '--json'));
    assert.equal(card.description.length, 500);
    assert.equal(card.description.length + card.descriptionHidden - 1, LONG_DESC.length);
    assert.equal(JSON.parse(box.run('show', '1', '--json', '--full')).description, LONG_DESC);
  });
});

describe('hooks', () => {
  const start = (source) => box.cli(['hook', 'start'], JSON.stringify({ session_id: 's', source }));

  for (const source of ['startup', 'clear', 'compact']) {
    test(`SessionStart (${source}) prints the capped board`, () => {
      assert.equal(start(source).stdout.trim(), box.run('list'));
    });
  }

  for (const source of ['resume', 'fork']) {
    test(`SessionStart (${source}) prints one line of counts`, () => {
      assert.match(start(source).stdout, /^\[KanFlash\] To do 14 \| In progress 13 \| Done 6\. Run "node .+kanflash\.js list" to see the cards\.\n$/);
    });
  }

  test('SessionStart creates the default board on a new install', () => {
    fs.rmSync(box.board);
    assert.match(start('startup').stdout, /## To do \(0\)/);
    assert.equal(fs.existsSync(box.board), true);
  });

  test('SessionStart leaves a damaged board alone', () => {
    fs.writeFileSync(box.board, '{ broken');
    const r = start('startup');
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
    assert.equal(fs.readFileSync(box.board, 'utf8'), '{ broken');
  });

  test('the reminder caps the cards in progress', () => {
    const out = box.session('a').prompt().stdout;
    assert.match(out, /#24 Card 24; \+3 cards \| Next: #1 /);
    assert.doesNotMatch(out, /#25 /);
    assert.ok(!out.includes(LONG_TITLE));
  });
});
