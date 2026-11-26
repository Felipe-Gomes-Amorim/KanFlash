// setup.js and `kanflash hooks` against a copy of KanFlash installed in a temporary project.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempDir } from './helpers.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OLD = 'node .kanflash/bin/kanflash.js';
const command = (kind) => `node "\${CLAUDE_PROJECT_DIR}/.kanflash/bin/kanflash.js" hook ${kind} --kanflash`;
const ALL = { SessionStart: [command('start')], UserPromptSubmit: [command('prompt')], PostToolUse: [command('tool')], Stop: [command('stop')] };

const projects = [];
afterEach(() => projects.splice(0).forEach((p) => fs.rmSync(p, { recursive: true, force: true })));

function project() {
  const dir = tempDir();
  projects.push(dir);
  const copy = path.join(dir, '.kanflash');
  for (const part of ['bin', 'core', 'scripts', 'templates', 'package.json']) {
    fs.cpSync(path.join(REPO, part), path.join(copy, part), { recursive: true });
  }
  fs.mkdirSync(path.join(dir, '.git'));

  const file = (name) => path.join(dir, name);
  const read = (name) => (fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8') : null);
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), typeof text === 'string' ? text : JSON.stringify(text));
  };
  const node = (script, args) => spawnSync(process.execPath, [path.join(copy, script), ...args], { encoding: 'utf8' });
  const ok = (r) => {
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  return {
    read,
    write,
    node,
    setup: (...flags) => ok(node('scripts/setup.js', ['--no-build', ...flags])),
    cli: (...args) => ok(node('bin/kanflash.js', args)),
    settings: () => JSON.parse(read('.claude/settings.local.json')),
    /** { event: [commands] } */
    hooks() {
      const { hooks = {} } = this.settings();
      return Object.fromEntries(Object.entries(hooks).map(([e, groups]) => [e, groups.flatMap((g) => g.hooks.map((h) => h.command))]));
    },
  };
}

/** Settings as an earlier version wrote them. */
const legacy = (...events) => ({ hooks: Object.fromEntries(events.map(([event, args]) => [event, [{ hooks: [{ type: 'command', command: `${OLD} ${args}` }] }]])) });
const block = '<!-- kanflash:start -->\nold\n<!-- kanflash:end -->\n';

test('installs each hook once, marked, with a matcher only on PostToolUse', () => {
  const p = project();
  p.setup();
  p.setup();
  assert.deepEqual(p.hooks(), ALL);
  const { hooks } = p.settings();
  assert.equal(hooks.PostToolUse[0].matcher, 'Bash|PowerShell');
  for (const event of ['SessionStart', 'UserPromptSubmit', 'Stop']) assert.equal('matcher' in hooks[event][0], false);
  assert.deepEqual(p.read('.git/info/exclude').trim().split('\n'), ['# KanFlash (local)', '.kanflash/', 'CLAUDE.local.md', '.claude/settings.local.json', '.claude/agents/varredor.md']);
});

test('updates its own hooks in place and leaves everything else alone', () => {
  const p = project();
  const mine = { type: 'command', command: 'echo mine' };
  const similar = { type: 'command', command: `${OLD} list --col Done` };
  p.write('.claude/settings.local.json', {
    model: 'keep',
    hooks: {
      SessionStart: [{ hooks: [mine, { type: 'command', command: `${OLD} list` }] }, { hooks: [similar] }],
      Stop: [{ hooks: [{ type: 'command', command: 'node old/path.js hook stop --kanflash', timeout: 9 }] }],
      PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'x hook tool --kanflash' }] }],
      PreToolUse: [{ matcher: 'Write', hooks: [mine] }],
    },
  });
  p.setup();
  const { model, hooks } = p.settings();
  assert.equal(model, 'keep');
  assert.deepEqual(p.hooks().SessionStart, ['echo mine', command('start'), similar.command]);
  assert.deepEqual(hooks.Stop, [{ hooks: [{ type: 'command', command: command('stop'), timeout: 9 }] }]);
  assert.deepEqual(hooks.PostToolUse, [{ matcher: 'Bash|PowerShell', hooks: [{ type: 'command', command: command('tool') }] }]);
  assert.deepEqual(hooks.PreToolUse, [{ matcher: 'Write', hooks: [mine] }]);
});

test('never overwrites a damaged settings file', () => {
  const p = project();
  p.write('.claude/settings.local.json', '{ broken');
  const r = p.node('scripts/setup.js', ['--no-build']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not valid JSON/);
  assert.equal(p.read('.claude/settings.local.json'), '{ broken');
  assert.equal(p.read('CLAUDE.local.md'), null);
});

// `kanflash update` runs setup.js without flags
for (const [flag, events] of [['--no-stop', ['SessionStart', 'UserPromptSubmit']], ['--no-hook', []]]) {
  test(`a later run without flags respects ${flag}`, () => {
    const p = project();
    p.setup(flag);
    p.setup();
    if (!events.length) return assert.equal(p.read('.claude/settings.local.json'), null);
    assert.deepEqual(Object.keys(p.hooks()), events);
  });
}

for (const [flags, file] of [[['--file', 'AGENTS.md'], 'AGENTS.md'], [['--shared'], 'AGENTS.md']]) {
  test(`a later run without flags respects ${flags[0]}`, () => {
    const p = project();
    p.setup(...flags);
    p.setup();
    assert.match(p.read(file), /kanflash:start/);
    assert.equal(p.read('CLAUDE.local.md'), null);
  });
}

test('an old install without hooks keeps none', () => {
  const p = project();
  p.write('CLAUDE.local.md', block);
  p.setup();
  assert.equal(p.read('.claude/settings.local.json'), null);
});

test('an old install made with --no-stop keeps the nudge off', () => {
  const p = project();
  p.write('CLAUDE.local.md', block);
  p.write('.claude/settings.local.json', legacy(['SessionStart', 'list'], ['UserPromptSubmit', 'hook prompt']));
  p.setup();
  assert.deepEqual(Object.keys(p.hooks()), ['SessionStart', 'UserPromptSubmit']);
  assert.deepEqual(p.hooks().SessionStart, [command('start')]);
});

test('the oldest install (only "list") gets every hook', () => {
  const p = project();
  p.write('CLAUDE.local.md', block);
  p.write('.claude/settings.local.json', legacy(['SessionStart', 'list']));
  p.setup();
  assert.deepEqual(p.hooks(), ALL);
});

for (const [name, exclude] of [['--shared', ''], ['--file', '# KanFlash (local)\n.kanflash/\nRULES.md\n']]) {
  test(`an old install made with ${name} keeps its instructions file`, () => {
    const p = project();
    const file = name === '--file' ? 'RULES.md' : 'AGENTS.md';
    p.write('.git/info/exclude', exclude);
    p.write(file, block);
    p.setup();
    assert.doesNotMatch(p.read(file), /\nold\n/);
    assert.equal(p.read('CLAUDE.local.md'), null);
  });
}

test('hooks status, off and on', () => {
  const p = project();
  p.setup();
  assert.match(p.cli('hooks'), /start +on .*\nprompt +on .*\nstop +on /);

  assert.match(p.cli('hooks', 'off', 'stop'), /stop +off /);
  assert.deepEqual(Object.keys(p.hooks()), ['SessionStart', 'UserPromptSubmit']);
  p.setup();
  assert.deepEqual(Object.keys(p.hooks()), ['SessionStart', 'UserPromptSubmit'], 'setup keeps the choice');

  p.cli('hooks', 'on', 'stop');
  assert.deepEqual(Object.keys(p.hooks()).sort(), Object.keys(ALL).sort());

  p.cli('hooks', 'off');
  assert.deepEqual(p.hooks(), {});
  p.setup();
  assert.deepEqual(p.hooks(), {});
  p.cli('hooks', 'on');
  assert.deepEqual(p.hooks(), ALL);
});

test('hooks status reports old and partial installs without changing them', () => {
  const p = project();
  p.write('.claude/settings.local.json', legacy(['Stop', 'hook stop']));
  const before = p.read('.claude/settings.local.json');
  const out = p.cli('hooks', 'status');
  assert.match(out, /stop +partial /);
  assert.match(out, /older version/);
  assert.equal(p.read('.claude/settings.local.json'), before);
});

test('hooks rejects unknown names', () => {
  const p = project();
  const r = p.node('bin/kanflash.js', ['hooks', 'off', 'nope']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Usage/);
});

const AGENT = '.claude/agents/varredor.md';

test('installs the read-only subagent on the cheap model', () => {
  const p = project();
  p.setup();
  const [, header] = p.read(AGENT).split('---');
  assert.match(header, /^name: varredor$/m);
  assert.match(header, /^tools: Read, Grep, Glob$/m);
  assert.match(header, /^model: haiku$/m);
});

test('updates a managed subagent but keeps one the user owns', () => {
  const p = project();
  p.setup();
  const original = p.read(AGENT);
  p.write(AGENT, original + 'stale');
  p.setup();
  assert.equal(p.read(AGENT), original);

  p.write(AGENT, 'my own agent');
  assert.match(p.setup(), /Kept your own file/);
  p.setup('--no-agents');
  assert.equal(p.read(AGENT), 'my own agent');
});

test('--no-agents removes the subagent, is remembered, and --agents brings it back', () => {
  const p = project();
  p.setup();
  p.setup('--no-agents');
  assert.equal(p.read(AGENT), null);
  p.cli('hooks', 'off', 'stop');
  p.setup();
  assert.equal(p.read(AGENT), null);
  p.setup('--agents');
  assert.notEqual(p.read(AGENT), null);
});

test('a user file with the same name is not hidden from git', () => {
  const p = project();
  p.write(AGENT, 'my own agent');
  p.setup();
  assert.doesNotMatch(p.read('.git/info/exclude'), /varredor/);
});
