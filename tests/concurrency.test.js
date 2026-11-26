// Several processes writing to the same board must not lose each other's changes.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sandbox } from './helpers.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'kanflash.js');

let box;
beforeEach(() => (box = sandbox()));
afterEach(() => box.cleanup());

const board = () => JSON.parse(fs.readFileSync(box.board, 'utf8'));
const cards = () => board().columns.flatMap((c) => c.cards);

/** Runs many CLI commands at the same time. */
function together(commands) {
  return Promise.all(commands.map((args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, KANFLASH_BOARD: box.board } });
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (status) => resolve({ args, status, stderr }));
  })));
}

const assertAllOk = (results) => assert.deepEqual(results.filter((r) => r.status !== 0), []);
const range = (n) => Array.from({ length: n }, (_, i) => i + 1);

test('parallel "add" commands keep every card, with unique ids', async () => {
  box.run('list'); // creates the board
  assertAllOk(await together(range(20).map((n) => ['add', `Card ${n}`])));
  assert.deepEqual(cards().map((c) => c.title).sort(), range(20).map((n) => `Card ${n}`).sort());
  assert.deepEqual(cards().map((c) => c.id).sort((a, b) => a - b), range(20));
  assert.equal(board().rev, 20);
});

test('parallel changes to the same card are all applied', async () => {
  box.run('add', 'Card', ...range(12).flatMap((n) => ['--check', `step ${n}`]));
  assertAllOk(await together(range(12).map((n) => ['check', '1', String(n)])));
  assert.equal(cards()[0].checklist.filter((i) => i.done).length, 12);
});

test('parallel commands on a brand new board do not overwrite each other', async () => {
  assertAllOk(await together(range(10).map((n) => ['add', `Card ${n}`])));
  assert.equal(cards().length, 10);
});

test('a work-in-progress limit holds when cards are started at the same time', async () => {
  for (const n of range(6)) box.run('add', `Card ${n}`);
  box.run('col-limit', 'In progress', '2');
  const results = await together(range(6).map((n) => ['start', String(n)]));
  assert.equal(results.filter((r) => r.status === 0).length, 2);
  assert.equal(board().columns[1].cards.length, 2);
  for (const r of results.filter((x) => x.status !== 0)) assert.match(r.stderr, /is full/);
});

test('a lock left behind by a dead process does not block the board', () => {
  box.run('add', 'first');
  const lock = box.board + '.lock';
  fs.writeFileSync(lock, '999999');
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, old, old);
  box.run('add', 'second');
  assert.equal(cards().length, 2);
  assert.equal(fs.existsSync(lock), false);
});

test('a failed command leaves no lock and no change', () => {
  box.run('add', 'first');
  const before = fs.readFileSync(box.board, 'utf8');
  assert.notEqual(box.cli(['rm', '99']).status, 0);
  assert.equal(fs.readFileSync(box.board, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(box.dir), ['board.json']);
});
