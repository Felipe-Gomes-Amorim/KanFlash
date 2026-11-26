import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sandbox } from './helpers.js';

let box;
beforeEach(() => {
  box = sandbox();
  box.run('add', 'Card X', '--check', 'step one');
});
afterEach(() => box.cleanup());

/** The hook ran fine and said nothing. */
function assertSilent(r) {
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
}

function assertBlocked(r, pattern = /#1 Card X/) {
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, 'block');
  assert.match(out.reason, pattern);
}

const stateFile = (id) => path.join(box.dir, 'sessions', `${id}.json`);

/** A session that started card #1 in an earlier turn and is now in a turn where it did not touch it. */
function staleSession(id = 'b') {
  const s = box.session(id);
  s.tool('start', '1');
  assertSilent(s.stop()); // the turn that started the card is fine
  s.prompt();
  return s;
}

describe('hook prompt', () => {
  test('prints one line with the next card and the card in progress', () => {
    box.run('add', 'Card Y');
    box.run('start', '1');
    const r = box.session('a').prompt();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), '[KanFlash] In progress: #1 Card X [0/1] | Next: #2 Card Y. Keep the board in sync (start/check/done).');
  });

  test('stays quiet while nothing changes and repeats every 5th message', () => {
    const a = box.session('a');
    const spoke = Array.from({ length: 11 }, () => a.prompt().stdout.trim() !== '');
    assert.deepEqual(spoke, [true, false, false, false, false, true, false, false, false, false, true]);
  });

  test('speaks again as soon as the line changes', () => {
    const a = box.session('a');
    a.prompt();
    box.run('start', '1');
    assert.match(a.prompt().stdout, /In progress: #1/);
  });

  test('keeps the reminder counter per session', () => {
    box.session('a').prompt();
    assert.match(box.session('b').prompt().stdout, /KanFlash/);
  });
});

describe('hook stop', () => {
  test('lets the session stop when no card is in progress', () => {
    const a = box.session('a');
    a.prompt();
    assertSilent(a.stop());
  });

  test('blocks the session that started a card and left it stale', () => {
    assertBlocked(staleSession().stop());
  });

  test('never blocks a session that started no card, whatever other sessions do', () => {
    const a = box.session('a');
    const b = box.session('b');
    a.prompt();
    b.prompt();
    b.tool('start', '1');
    b.prompt();
    assertSilent(a.stop());
  });

  test('blocks only once until the session touches the card again', () => {
    const b = staleSession();
    assertBlocked(b.stop());
    assertSilent(b.stop());
    b.tool('check', '1', '1');
    assertSilent(b.stop());
    assertBlocked(b.stop());
  });

  test('answering the reminder does not arm it again', () => {
    const b = staleSession();
    assertBlocked(b.stop());
    b.tool('check', '1', '1'); // the model reacts to the block
    assertSilent(b.stop({ stop_hook_active: true }));
    assertSilent(b.stop());
  });

  test('respects stop_hook_active', () => {
    assertSilent(staleSession().stop({ stop_hook_active: true }));
  });

  test('lets the session stop when it updated its card during the turn', () => {
    const b = staleSession();
    b.tool('check', '1', '1');
    assertSilent(b.stop());
  });

  test('a write by another session or by the web UI does not silence the reminder', () => {
    const b = staleSession();
    box.session('a').tool('check', '1', '1');
    box.run('edit', '1', '--desc', 'edited in the UI');
    assertBlocked(b.stop());
  });

  test('a write by another session or by the web UI does not trigger the reminder again', () => {
    const b = staleSession();
    assertBlocked(b.stop());
    box.session('a').tool('check', '1', '1');
    box.run('edit', '1', '--desc', 'edited in the UI');
    assertSilent(b.stop());
  });

  test('forgets a card that someone else moved out of "In progress"', () => {
    const b = staleSession();
    box.run('done', '1');
    assertSilent(b.stop());
  });

  test('releases a card the session finished', () => {
    const b = staleSession();
    b.tool('done', '1');
    assertSilent(b.stop());
    box.run('move', '1', 'In progress'); // somebody else reopens it
    assertSilent(b.stop());
  });

  test('moving a card into the 2nd column counts as starting it', () => {
    const b = box.session('b');
    b.tool('move', '1', 'In progress');
    b.stop();
    assertBlocked(b.stop());
  });
});

describe('hook tool', () => {
  const started = (command, toolName) => {
    assertSilent(box.session('s').shell(command, toolName));
    return fs.existsSync(stateFile('s')) ? JSON.parse(fs.readFileSync(stateFile('s'), 'utf8')).started : [];
  };

  for (const command of [
    'node .kanflash/bin/kanflash.js start 1',
    'cd app && node ".kanflash/bin/kanflash.js" start "#1" --force',
    '& node C:\\p\\.kanflash\\bin\\kanflash.js start 1',
    'KANFLASH_BOARD=b.json node .kanflash/bin/kanflash.js start 1',
    'npx kanflash start 1; git status',
  ]) {
    test(`recognizes: ${command}`, () => assert.deepEqual(started(command), [1]));
  }

  test('sees PowerShell commands too', () => {
    assert.deepEqual(started('node .kanflash/bin/kanflash.js start 1', 'PowerShell'), [1]);
  });

  test('reads several commands in one call', () => {
    assert.deepEqual(started('node .kanflash/bin/kanflash.js start 1\nnode .kanflash/bin/kanflash.js start 2'), [1, 2]);
  });

  for (const command of [
    'echo "node .kanflash/bin/kanflash.js start 1"',
    'grep -r "kanflash start 1" docs',
    'node .kanflash/bin/kanflash.js show 1',
    'npm test',
  ]) {
    test(`ignores: ${command}`, () => assert.deepEqual(started(command), []));
  }
});

describe('hooks never fail', () => {
  const kinds = ['prompt', 'tool', 'stop', 'unknown'];

  for (const stdin of ['', 'not json', 'null', '[]', '{"session_id":42}']) {
    test(`stdin ${JSON.stringify(stdin)}: tool and stop stay silent, nothing exits non-zero`, () => {
      box.run('start', '1');
      assertSilent(box.cli(['hook', 'tool'], stdin));
      assertSilent(box.cli(['hook', 'stop'], stdin));
      for (const kind of kinds) assert.equal(box.cli(['hook', kind], stdin).status, 0);
    });
  }

  test('a damaged session state does not block', () => {
    const b = staleSession();
    for (const junk of ['{ broken', '{"started":"x"}']) {
      fs.writeFileSync(stateFile('b'), junk);
      assertSilent(b.stop());
    }
  });

  test('a damaged board does not block', () => {
    const b = staleSession();
    fs.writeFileSync(box.board, '{ broken');
    assertSilent(b.stop());
    assertSilent(b.prompt());
  });

  test('a missing board does not block and is not created', () => {
    const b = staleSession();
    fs.rmSync(box.board);
    assertSilent(b.stop());
    assertSilent(b.prompt());
    assert.equal(fs.existsSync(box.board), false);
  });

  test('an unsafe session id is never used as a file name', () => {
    const evil = box.session('../evil');
    assertSilent(evil.shell('node .kanflash/bin/kanflash.js start 1'));
    assertSilent(evil.stop());
    assert.equal(fs.existsSync(path.join(box.dir, 'evil.json')), false);
  });

  test('removes session states older than a week', () => {
    staleSession('old');
    const lastMonth = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    fs.utimesSync(stateFile('old'), lastMonth, lastMonth);
    box.session('new').prompt();
    assert.equal(fs.existsSync(stateFile('old')), false);
    assert.equal(fs.existsSync(stateFile('new')), true);
  });
});
