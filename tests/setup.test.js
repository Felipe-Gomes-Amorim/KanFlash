import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempDir } from './helpers.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Installs a copy of KanFlash into an empty temporary project and returns the hooks it wrote. */
function install(flags = [], settings) {
  const project = tempDir();
  const copy = path.join(project, '.kanflash');
  for (const part of ['core', 'scripts', 'templates', 'package.json']) {
    fs.cpSync(path.join(REPO, part), path.join(copy, part), { recursive: true });
  }
  const setup = () => {
    const r = spawnSync(process.execPath, [path.join(copy, 'scripts', 'setup.js'), '--no-build', ...flags], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  const file = path.join(project, '.claude', 'settings.local.json');
  if (settings) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(settings));
  }
  setup();
  setup(); // running it again must not duplicate anything
  const { hooks } = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.rmSync(project, { recursive: true, force: true });
  return hooks;
}

test('setup installs the hooks once, with a matcher on PostToolUse', () => {
  const hooks = install();
  assert.deepEqual(Object.keys(hooks), ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Stop']);
  for (const groups of Object.values(hooks)) assert.equal(groups.length, 1);
  assert.equal(hooks.PostToolUse[0].matcher, 'Bash|PowerShell');
  assert.match(hooks.PostToolUse[0].hooks[0].command, /kanflash\.js hook tool$/);
  assert.equal('matcher' in hooks.Stop[0], false);
  assert.match(hooks.SessionStart[0].hooks[0].command, /kanflash\.js hook start$/);
});

test('setup --no-stop skips the nudge and the hook that feeds it', () => {
  assert.deepEqual(Object.keys(install(['--no-stop'])), ['SessionStart', 'UserPromptSubmit']);
});

test('setup replaces the old SessionStart "list" hook and keeps other hooks', () => {
  const old = { type: 'command', command: 'node .kanflash/bin/kanflash.js list' };
  const mine = { type: 'command', command: 'echo mine' };
  const hooks = install([], { hooks: { SessionStart: [{ hooks: [old] }, { hooks: [mine] }] } });
  assert.deepEqual(hooks.SessionStart.flatMap((g) => g.hooks.map((h) => h.command)), ['echo mine', 'node .kanflash/bin/kanflash.js hook start']);
});
