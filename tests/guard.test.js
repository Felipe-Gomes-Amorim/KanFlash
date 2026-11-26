// The optional user-level cost guard and its installer, always against a temporary config directory.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempDir } from './helpers.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const GUARD = path.join(REPO, 'global', 'guard.js');
const SETUP = path.join(REPO, 'scripts', 'setup-global.js');

let root, config, project;
beforeEach(() => {
  root = tempDir();
  config = path.join(root, 'config dir');
  project = path.join(root, 'project');
  fs.mkdirSync(project, { recursive: true });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** The environment without any guard or cache setting of the machine running the tests. */
function cleanEnv(extra) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(KANFLASH_|CLAUDE_)/.test(key)));
  return { ...env, CLAUDE_CONFIG_DIR: config, ...extra };
}

const response = (tokens, minutesAgo = 0, extra = {}) => ({
  type: 'assistant',
  timestamp: new Date(Date.now() - minutesAgo * 60000).toISOString(),
  message: { usage: { input_tokens: 10, cache_read_input_tokens: tokens - 30, cache_creation_input_tokens: 20, output_tokens: 999999 } },
  ...extra,
});
const userEntry = () => ({ type: 'user', timestamp: new Date().toISOString(), message: { content: 'next question' } });

function guard(entries, { id = 'session-1', env, input } = {}) {
  const transcript = path.join(root, `${id}.jsonl`);
  fs.writeFileSync(transcript, entries.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('\n') + '\n');
  const r = spawnSync(process.execPath, [GUARD], {
    input: input ?? JSON.stringify({ session_id: id, transcript_path: transcript, cwd: project, hook_event_name: 'UserPromptSubmit' }),
    encoding: 'utf8',
    env: cleanEnv(env),
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  if (!r.stdout) return null;
  const out = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(out), ['systemMessage'], 'it only warns: no decision, no model context');
  return out.systemMessage;
}

describe('guard', () => {
  test('is quiet for a small or a recent medium context', () => {
    assert.equal(guard([response(99_000, 500)]), null);
    assert.equal(guard([response(140_000, 1)], { id: 'b' }), null);
  });

  test('warns about a large context', () => {
    const message = guard([response(163_000, 1)]);
    assert.match(message, /about 163k tokens/);
    assert.match(message, /\/compact.*\/clear/);
    assert.doesNotMatch(message, /min have passed/);
  });

  test('warns about an idle session above 100k', () => {
    assert.match(guard([response(120_000, 12), userEntry()]), /12 min have passed \(the prompt cache lasts 5 min\)/);
  });

  test('warns once per session and per reason', () => {
    assert.match(guard([response(163_000, 1)]), /163k/);
    assert.equal(guard([response(170_000, 1)]), null);
    const idle = guard([response(170_000, 30)]);
    assert.match(idle, /min have passed/);
    assert.doesNotMatch(idle, /every message/);
    assert.equal(guard([response(170_000, 30)]), null);
    assert.match(guard([response(170_000, 1)], { id: 'other' }), /170k/);
  });

  test('mentions both reasons in a single warning', () => {
    const message = guard([response(180_000, 30)]);
    assert.match(message, /every message/);
    assert.match(message, /min have passed/);
  });

  test('takes the thresholds from the environment', () => {
    const env = { KANFLASH_GUARD_CTX: '50000', KANFLASH_GUARD_IDLE_CTX: '10000', KANFLASH_GUARD_IDLE_MIN: '90' };
    assert.match(guard([response(60_000, 1)], { env }), /60k/);
    assert.equal(guard([response(20_000, 60)], { id: 'b', env }), null);
    assert.match(guard([response(20_000, 100)], { id: 'c', env }), /lasts 90 min/);
  });

  test('uses promptCacheTtl from the Claude Code settings', () => {
    fs.mkdirSync(config, { recursive: true });
    fs.writeFileSync(path.join(config, 'settings.json'), JSON.stringify({ promptCacheTtl: '1h' }));
    assert.equal(guard([response(120_000, 30)]), null);
    assert.match(guard([response(120_000, 70)]), /lasts 60 min/);

    // the project's own setting wins over the user's
    fs.mkdirSync(path.join(project, '.claude'));
    fs.writeFileSync(path.join(project, '.claude', 'settings.local.json'), JSON.stringify({ promptCacheTtl: '5m' }));
    assert.match(guard([response(120_000, 30)], { id: 'b' }), /lasts 5 min/);
  });

  /** A response whose usage says which cache lifetime it wrote. */
  const writing = (key, minutesAgo) => {
    const entry = response(120_000, minutesAgo);
    entry.message.usage.cache_creation = { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0, [key]: 20 };
    return entry;
  };

  test('learns the cache lifetime from the transcript', () => {
    assert.equal(guard([writing('ephemeral_1h_input_tokens', 30)]), null);
    assert.match(guard([writing('ephemeral_1h_input_tokens', 70)]), /lasts 60 min/);
    assert.match(guard([writing('ephemeral_5m_input_tokens', 12)], { id: 'b' }), /lasts 5 min/);
  });

  test('looks further back when the last response wrote nothing to the cache', () => {
    assert.equal(guard([writing('ephemeral_1h_input_tokens', 45), response(120_000, 30)]), null);
    assert.match(guard([writing('ephemeral_1h_input_tokens', 90), response(120_000, 70)]), /70 min have passed \(the prompt cache lasts 60 min\)/);
  });

  test('prefers the setting over what the transcript shows', () => {
    const env = { CLAUDE_CODE_PROMPT_CACHE_TTL: '5m' };
    assert.match(guard([writing('ephemeral_1h_input_tokens', 30)], { env }), /lasts 5 min/);
  });

  test('ignores subagent and empty entries', () => {
    assert.equal(guard([response(20_000), response(190_000, 0, { isSidechain: true }), response(30, 0, { message: { usage: {} } })]), null);
  });

  test('is quiet right after a compaction', () => {
    assert.equal(guard([response(190_000, 30), { type: 'system', subtype: 'compact_boundary' }, userEntry()]), null);
  });

  test('finds the last response before a very large entry, reading only the end of the file', () => {
    const huge = JSON.stringify({ type: 'user', message: { content: 'x'.repeat(700_000) } });
    assert.match(guard([response(20_000), response(163_000), huge]), /163k/);
  });

  for (const input of ['', 'junk', 'null', '{}', '{"session_id":"../x"}', '{"session_id":"a","transcript_path":"/nope"}']) {
    test(`stays silent on stdin ${JSON.stringify(input)}`, () => assert.equal(guard([response(190_000)], { input }), null));
  }

  test('stays silent on a damaged transcript or memory', () => {
    assert.equal(guard(['{ broken "usage"', 'junk']), null);
    fs.mkdirSync(path.join(config, 'kanflash-guard'), { recursive: true });
    fs.writeFileSync(path.join(config, 'kanflash-guard', 'session-1.json'), '{ broken');
    assert.equal(guard([response(190_000)]), null);
  });

  test('never writes inside the project', () => {
    guard([response(190_000, 30)]);
    assert.deepEqual(fs.readdirSync(project), []);
    assert.deepEqual(fs.readdirSync(path.join(config, 'kanflash-guard')), ['session-1.json']);
  });
});

describe('setup-global', () => {
  const file = () => path.join(config, 'settings.json');
  const write = (value) => {
    fs.mkdirSync(config, { recursive: true });
    fs.writeFileSync(file(), typeof value === 'string' ? value : JSON.stringify(value));
  };
  const settings = () => JSON.parse(fs.readFileSync(file(), 'utf8'));
  const backups = () => (fs.existsSync(config) ? fs.readdirSync(config).filter((n) => n.includes('backup')) : []);
  const setup = (...flags) => spawnSync(process.execPath, [SETUP, ...flags], { encoding: 'utf8', env: cleanEnv() });
  const installed = () => path.join(config, 'kanflash', 'guard.mjs');

  const mine = {
    model: 'keep',
    statusLine: { type: 'command', command: 'my-status' },
    hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'mine' }] }], Stop: [{ hooks: [{ type: 'command', command: 'stop' }] }] },
  };

  test('adds one hook, keeps everything else, backs up once and is idempotent', () => {
    write(mine);
    assert.equal(setup().status, 0);
    const first = fs.readFileSync(file(), 'utf8');
    assert.match(setup().stdout, /already installed/);
    assert.equal(fs.readFileSync(file(), 'utf8'), first);
    assert.equal(backups().length, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(config, backups()[0]), 'utf8')), mine);

    const { model, statusLine, hooks } = settings();
    assert.deepEqual([model, statusLine, hooks.Stop], [mine.model, mine.statusLine, mine.hooks.Stop]);
    assert.equal(hooks.UserPromptSubmit.length, 2);
    assert.deepEqual(hooks.UserPromptSubmit[0], mine.hooks.UserPromptSubmit[0]);
    assert.match(hooks.UserPromptSubmit[1].hooks[0].command, /^node ".+\/kanflash\/guard\.mjs" --kanflash-guard$/);
  });

  test('the installed command runs through a shell', () => {
    setup();
    const { command } = settings().hooks.UserPromptSubmit[0].hooks[0];
    const transcript = path.join(root, 't.jsonl');
    fs.writeFileSync(transcript, JSON.stringify(response(190_000)) + '\n');
    const r = spawnSync(command, { shell: true, encoding: 'utf8', env: cleanEnv(), input: JSON.stringify({ session_id: 's', transcript_path: transcript }) });
    assert.match(r.stdout, /190k/, r.stderr);
  });

  test('--dry-run writes nothing', () => {
    write(mine);
    const r = setup('--dry-run');
    assert.match(r.stdout, /would add the guard hook/);
    assert.deepEqual(settings(), mine);
    assert.deepEqual(fs.readdirSync(config), ['settings.json']);
  });

  test('--uninstall removes only what it added', () => {
    write(mine);
    setup();
    assert.match(setup('--uninstall', '--dry-run').stdout, /would remove/);
    assert.equal(fs.existsSync(installed()), true);
    assert.equal(setup('--uninstall').status, 0);
    assert.deepEqual(settings(), mine);
    assert.equal(fs.existsSync(path.join(config, 'kanflash')), false);
    assert.match(setup('--uninstall').stdout, /Nothing to remove/);
  });

  test('works without a settings file and leaves it clean afterwards', () => {
    assert.equal(setup().status, 0);
    assert.equal(backups().length, 0);
    setup('--uninstall');
    assert.deepEqual(settings(), {});
  });

  for (const bad of ['{ broken', '[]', '{"hooks":{"UserPromptSubmit":{}}}']) {
    test(`changes nothing when settings are ${bad}`, () => {
      write(bad);
      assert.notEqual(setup().status, 0);
      assert.equal(fs.readFileSync(file(), 'utf8'), bad);
      assert.deepEqual(fs.readdirSync(config), ['settings.json']);
    });
  }

  test('rejects unknown options', () => {
    assert.notEqual(setup('--dryrun').status, 0);
    assert.equal(fs.existsSync(config), false);
  });
});
