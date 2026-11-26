#!/usr/bin/env node
// Installs the KanFlash cost guard for every project of this user (optional, separate from setup.js).
//
//   node scripts/setup-global.js [--dry-run] [--uninstall]
//
// - copies global/guard.js to ~/.claude/kanflash/guard.mjs (so it does not depend on any project folder)
// - adds one UserPromptSubmit hook to ~/.claude/settings.json, after backing the file up
// Other hooks, the status line and every other setting are left as they are. Safe to run again.
// CLAUDE_CONFIG_DIR is respected.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MARKER = '--kanflash-guard';
const EVENT = 'UserPromptSubmit';

const args = process.argv.slice(2);
const unknown = args.filter((a) => !['--dry-run', '--uninstall'].includes(a));
const dryRun = args.includes('--dry-run');
const uninstall = args.includes('--uninstall');

const source = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'global', 'guard.js');
const config = path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'));
const settingsFile = path.join(config, 'settings.json');
const installDir = path.join(config, 'kanflash');
const target = path.join(installDir, 'guard.mjs');
const stateDir = path.join(config, 'kanflash-guard');
// forward slashes and quotes: the same command works in Git Bash and PowerShell
const command = `node "${target.replaceAll('\\', '/')}" ${MARKER}`;

const log = (m) => console.log((dryRun ? '• (dry run) would ' : '• ') + m);

function fail(message) {
  console.error(`Error: ${message}`);
  process.exit(1);
}

if (unknown.length) fail(`unknown option ${unknown.join(' ')}. Use --dry-run and/or --uninstall.`);

const read = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    return fail(`could not read ${file}: ${e.message}`);
  }
};

// 1. read the settings first: if they are damaged, nothing is changed
const text = read(settingsFile);
let settings = {};
if (text?.trim()) {
  try {
    settings = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    fail(`${settingsFile} is not valid JSON. Fix it and try again (nothing was changed).`);
  }
}
const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
const groups = settings?.hooks?.[EVENT] ?? [];
if (!isObject(settings) || (settings.hooks && !isObject(settings.hooks)) || !Array.isArray(groups)) {
  fail(`${settingsFile} has an unexpected shape. Nothing was changed.`);
}

// 2. work out the new settings: only our own hook entry is added, updated or removed
const before = JSON.stringify(settings);
const isOurs = (h) => typeof h?.command === 'string' && h.command.split(/\s+/).includes(MARKER);
let found = false;
const next = groups.flatMap((group) => {
  if (!group?.hooks?.some(isOurs)) return [group];
  const hooks = group.hooks.flatMap((h) => {
    if (!isOurs(h)) return [h];
    if (uninstall || found) return [];
    found = true;
    return [{ ...h, type: 'command', command }];
  });
  return hooks.length ? [{ ...group, hooks }] : [];
});
if (!uninstall && !found) next.push({ hooks: [{ type: 'command', command }] });

if (next.length) (settings.hooks ||= {})[EVENT] = next;
else if (groups.length) {
  delete settings.hooks[EVENT];
  if (!Object.keys(settings.hooks).length) delete settings.hooks;
}
const changed = JSON.stringify(settings) !== before;

// 3. the guard script
if (!uninstall) {
  const code = fs.readFileSync(source, 'utf8');
  if (read(target) !== code) {
    log(`write ${target}`);
    if (!dryRun) {
      fs.mkdirSync(installDir, { recursive: true });
      fs.writeFileSync(target, code);
    }
  }
}

// 4. the settings, with a backup
if (changed) {
  if (text !== null) {
    const backup = `${settingsFile}.kanflash-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    log(`back up ${settingsFile} to ${backup}`);
    if (!dryRun) fs.copyFileSync(settingsFile, backup, fs.constants.COPYFILE_EXCL);
  }
  log(`${uninstall ? 'remove the guard hook from' : 'add the guard hook to'} ${settingsFile}`);
  if (!dryRun) {
    fs.mkdirSync(config, { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2) + '\n');
  }
}

// 5. our files, only after the hook that used them is gone
let removed = false;
if (uninstall) {
  for (const item of [target, stateDir]) {
    if (!fs.existsSync(item)) continue;
    removed = true;
    log(`delete ${item}`);
    if (!dryRun) fs.rmSync(item, { recursive: true });
  }
  if (!dryRun && fs.existsSync(installDir) && !fs.readdirSync(installDir).length) fs.rmdirSync(installDir);
}

if (!changed && !removed) console.log(uninstall ? 'Nothing to remove.' : 'The cost guard is already installed.');
else if (!dryRun) console.log('Done. Restart your Claude Code sessions to apply.');
