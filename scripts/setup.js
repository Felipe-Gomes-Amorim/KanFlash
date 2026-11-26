#!/usr/bin/env node
// Sets KanFlash up inside a project (this folder must live at <project>/.kanflash).
//
//   node .kanflash/scripts/setup.js [--file <name>] [--shared] [--no-hook] [--no-stop] [--agents|--no-agents] [--build]
//
// The options are remembered in data/install.json, so running it again (or `kanflash update`) respects them.
// Turn hooks back on or off with `kanflash hooks on|off`.
//
// - uses the prebuilt site in dist/ (builds it only when dist/ is missing, e.g. in a development clone)
// - hides .kanflash/ (and generated files) from the project's git via .git/info/exclude
//   (a local-only rule: nothing is pushed to the project's remote)
// - writes the AI instructions to CLAUDE.local.md (or --file, or --shared for the tracked AGENTS.md/CLAUDE.md)
// - adds Claude Code hooks: SessionStart (prints the board), UserPromptSubmit (one-line reminder),
//   PostToolUse (records which cards each session works on) and Stop (nudges that session if it left one stale)
// - copies the read-only "varredor" subagent to .claude/agents/ (never over a file of yours)
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from '../core/board.js';
import {
  PROJECT, FOLDER, SETTINGS, BLOCK_START, BLOCK_END, DEFAULT_FILE,
  readSettings, writeSettings, applyHooks, syncAgents, loadOptions, saveOptions, ensureExcluded,
} from '../core/install.js';

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const val = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined);

const cli = `node ${FOLDER}/bin/kanflash.js`;
const log = (m) => console.log('• ' + m);

if (path.basename(ROOT) === 'KanFlash' && !has('--force')) {
  console.log('This copy sits in a folder named "KanFlash" (it looks like the KanFlash repository itself).');
  console.log('Run setup from the copy installed inside a project (e.g. my-project/.kanflash). Use --force to ignore this check.');
  process.exit(1);
}

// 1. build
if (!has('--no-build') && (has('--build') || !fs.existsSync(path.join(ROOT, 'dist', 'index.html')))) {
  // one command string + shell: works on Windows (npm.cmd) without Node's args-with-shell warning
  const run = (a) => spawnSync(`npm ${a.join(' ')}`, { cwd: ROOT, stdio: 'inherit', shell: true });
  log('Installing dependencies…');
  if (run(['install', '--no-audit', '--no-fund']).status !== 0) process.exit(1);
  log('Building the site…');
  if (run(['run', 'build']).status !== 0) process.exit(1);
}

// 2. options: what was chosen before, overridden by the flags given now
// (the settings are read first: if they are damaged, nothing is changed)
const settings = readSettings();
const options = loadOptions(settings);
if (has('--no-hook')) options.hooks = { start: false, prompt: false, stop: false };
if (has('--no-stop')) options.hooks.stop = false;
if (has('--agents')) options.agents = true;
if (has('--no-agents')) options.agents = false;
if (has('--shared')) options.shared = true;
if (val('--file')) Object.assign(options, { file: val('--file'), shared: false });

// 3. AI instructions
const template = fs.readFileSync(path.join(ROOT, 'templates', 'instructions.md'), 'utf8').replaceAll('{{CLI}}', cli);
const block = `${BLOCK_START}\n${template.trim()}\n${BLOCK_END}\n`;
const excludes = [FOLDER + '/'];

function writeBlock(file) {
  const p = path.join(PROJECT, file);
  let text = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  const re = new RegExp(`${BLOCK_START}[\\s\\S]*?${BLOCK_END}\\n?`);
  text = re.test(text) ? text.replace(re, () => block) : (text && !text.endsWith('\n') ? text + '\n' : text) + (text ? '\n' : '') + block;
  fs.writeFileSync(p, text);
  log(`Instructions written to ${file}`);
}

if (options.shared) {
  const existing = ['AGENTS.md', 'CLAUDE.md'].filter((f) => fs.existsSync(path.join(PROJECT, f)));
  for (const f of existing.length ? existing : ['AGENTS.md']) writeBlock(f);
  log('Heads up: AGENTS.md/CLAUDE.md are usually tracked, so the KanFlash section will be committed to the project.');
} else {
  const file = options.file || DEFAULT_FILE;
  writeBlock(file);
  excludes.push(file);
}

// 4. Claude Code hooks (local file, not tracked)
if (applyHooks(settings, options.hooks)) {
  writeSettings(settings);
  log(`Claude Code hooks updated in ${SETTINGS}.`);
}
const on = Object.keys(options.hooks).filter((k) => options.hooks[k]);
log(`Hooks: ${on.join(', ') || 'none'} (change with "${cli} hooks on|off").`);
if (on.length) excludes.push(SETTINGS);

// 5. subagents (local files, not tracked)
const agents = syncAgents(options.agents);
if (agents.changed.length) log(`Subagents ${options.agents ? 'written' : 'removed'}: ${agents.changed.join(', ')}`);
if (agents.skipped.length) log(`Kept your own file(s), not overwritten: ${agents.skipped.join(', ')}`);
excludes.push(...agents.managed);
saveOptions(options);

// 6. hide from the project's git
const added = ensureExcluded(excludes);
if (added === null) {
  log(`No .git folder in ${PROJECT}. If you create the repository later, run setup again or add ${excludes.join(' ')} to .git/info/exclude.`);
} else if (added.length) {
  log(`Hidden from git: ${added.join(', ')} (via .git/info/exclude)`);
}

console.log(`\nDone! Open the board with:  ${cli} serve --open`);
