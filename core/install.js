// What KanFlash writes into the host project: its Claude Code hooks and subagents, and the install options.
// Used by scripts/setup.js and by `kanflash hooks`.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './board.js';

export const PROJECT = path.dirname(ROOT);
export const FOLDER = path.basename(ROOT);
export const SETTINGS = '.claude/settings.local.json';
export const BLOCK_START = '<!-- kanflash:start -->';
export const BLOCK_END = '<!-- kanflash:end -->';
export const DEFAULT_FILE = 'CLAUDE.local.md';

const OPTIONS_FILE = path.join(ROOT, 'data', 'install.json');
const SETTINGS_FILE = path.join(PROJECT, SETTINGS);
const EXCLUDE_FILE = path.join(PROJECT, '.git', 'info', 'exclude');

// Every hook KanFlash installs ends with this flag: that is how it recognizes its own entries later.
const MARKER = '--kanflash';
// hooks written by earlier versions, before the marker existed
const LEGACY = /^node \S*bin\/kanflash\.js (?:(list)|hook (start|prompt|tool|stop))$/;

/** The switches the user sees. "stop" needs two hooks: one records the session's cards, one nudges. */
export const SWITCHES = {
  start: 'SessionStart: shows the board when a session opens',
  prompt: 'UserPromptSubmit: one-line reminder',
  stop: 'PostToolUse + Stop: asks a session to update a card it left stale',
};

const HOOKS = [
  { name: 'start', kind: 'start', event: 'SessionStart' },
  { name: 'prompt', kind: 'prompt', event: 'UserPromptSubmit' },
  { name: 'stop', kind: 'tool', event: 'PostToolUse', matcher: 'Bash|PowerShell' },
  { name: 'stop', kind: 'stop', event: 'Stop' },
];

// Claude Code replaces ${CLAUDE_PROJECT_DIR} itself, so this works in both Git Bash and PowerShell
const hookCommand = (kind) => `node "\${CLAUDE_PROJECT_DIR}/${FOLDER}/bin/kanflash.js" hook ${kind} ${MARKER}`;

/** The kind of a KanFlash hook entry, or null if the entry is not ours. */
function kindOf(hook) {
  const command = typeof hook?.command === 'string' ? hook.command : '';
  if (command.split(/\s+/).includes(MARKER)) return /\shook\s+(\w+)/.exec(command)?.[1] || '';
  const old = LEGACY.exec(command);
  return old ? (old[1] ? 'start' : old[2]) : null;
}

/** Every KanFlash hook found in the settings. */
function ownHooks(settings) {
  return Object.entries(settings.hooks || {}).flatMap(([event, groups]) =>
    (Array.isArray(groups) ? groups : []).flatMap((group) =>
      (group?.hooks || []).filter((h) => kindOf(h) !== null).map((h) => ({ event, kind: kindOf(h), command: h.command }))));
}

/**
 * Makes the settings contain exactly the enabled KanFlash hooks, each with its current command and matcher.
 * Existing entries are updated in place; hooks that are not ours are never touched. Returns true if anything changed.
 */
export function applyHooks(settings, enabled) {
  const before = JSON.stringify(settings);
  const hooks = settings.hooks || {};
  const wanted = HOOKS.filter((h) => enabled[h.name]);
  const placed = new Set();

  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    let mine = false;
    hooks[event] = groups.flatMap((group) => {
      if (!group?.hooks?.some((h) => kindOf(h) !== null)) return [group];
      mine = true;
      // the group's matcher is only ours to change when nobody else shares the group
      const alone = group.hooks.every((h) => kindOf(h) !== null);
      let matcher = group.matcher;
      const kept = group.hooks.flatMap((hook) => {
        const kind = kindOf(hook);
        if (kind === null) return [hook];
        const spec = wanted.find((w) => w.event === event && w.kind === kind);
        if (!spec || placed.has(spec) || !(alone || (group.matcher || '') === (spec.matcher || ''))) return [];
        placed.add(spec);
        if (alone) matcher = spec.matcher;
        return [{ ...hook, type: 'command', command: hookCommand(kind) }];
      });
      if (!kept.length) return [];
      const next = { ...group, matcher, hooks: kept };
      if (!matcher) delete next.matcher;
      return [next];
    });
    if (mine && !hooks[event].length) delete hooks[event];
  }

  for (const spec of wanted.filter((w) => !placed.has(w))) {
    (hooks[spec.event] ||= []).push({
      ...(spec.matcher && { matcher: spec.matcher }),
      hooks: [{ type: 'command', command: hookCommand(spec.kind) }],
    });
  }
  if (settings.hooks || Object.keys(hooks).length) settings.hooks = hooks;
  return JSON.stringify(settings) !== before;
}

/** The project's local settings. Throws on invalid JSON, so a damaged file is never overwritten. */
export function readSettings() {
  let text;
  try {
    text = fs.readFileSync(SETTINGS_FILE, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
  try {
    const settings = JSON.parse(text.replace(/^\uFEFF/, '') || '{}');
    if (settings && typeof settings === 'object' && !Array.isArray(settings)) return settings;
  } catch {}
  throw new Error(`${SETTINGS_FILE} is not valid JSON. Fix it and try again (nothing was changed).`);
}

export function writeSettings(settings) {
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2) + '\n');
}

const read = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

/** Adds paths to .git/info/exclude (local only). Returns the ones added, or null if the project has no .git folder. */
export function ensureExcluded(entries) {
  const git = path.join(PROJECT, '.git');
  if (!fs.existsSync(git) || !fs.statSync(git).isDirectory()) return null;
  const text = read(EXCLUDE_FILE);
  const missing = entries.filter((e) => !text.split(/\r?\n/).includes(e));
  if (missing.length) {
    fs.mkdirSync(path.dirname(EXCLUDE_FILE), { recursive: true });
    fs.writeFileSync(EXCLUDE_FILE, text + (text && !text.endsWith('\n') ? '\n' : '') + '# KanFlash (local)\n' + missing.join('\n') + '\n');
  }
  return missing;
}

/** Which switches are on in the settings: true, false or 'partial'. */
function switchState(settings) {
  const found = ownHooks(settings);
  return Object.fromEntries(Object.keys(SWITCHES).map((name) => {
    const specs = HOOKS.filter((h) => h.name === name);
    const present = specs.filter((s) => found.some((f) => f.event === s.event && f.kind === s.kind)).length;
    return [name, present === specs.length ? true : present ? 'partial' : false];
  }));
}

/** Options of an install made before data/install.json existed, guessed from what is in the project. */
function inferOptions(settings) {
  const hasBlock = (file) => read(path.join(PROJECT, file)).includes(BLOCK_START);
  const local = [DEFAULT_FILE, ...read(EXCLUDE_FILE).split(/\r?\n/).filter((l) => l && !l.startsWith('#') && !l.endsWith('/'))];
  const file = local.find(hasBlock);
  const shared = !file && ['AGENTS.md', 'CLAUDE.md'].some(hasBlock);

  const found = ownHooks(settings);
  const has = (kind) => found.some((f) => f.kind === kind);
  let hooks = { start: true, prompt: true, stop: true };
  // the oldest versions only had "list": they get the newer hooks
  const oldest = found.length > 0 && found.every((f) => /kanflash\.js list$/.test(f.command));
  if (found.length && !oldest) hooks = { start: has('start'), prompt: has('prompt'), stop: has('stop') };
  // instructions but no hook at all: it was installed with --no-hook
  else if (!found.length && (file || shared)) hooks = { start: false, prompt: false, stop: false };

  return { hooks, file: file || DEFAULT_FILE, shared, agents: true };
}

/** The stored install options, or the inferred ones. */
export function loadOptions(settings) {
  try {
    const saved = JSON.parse(fs.readFileSync(OPTIONS_FILE, 'utf8'));
    return {
      hooks: { start: true, prompt: true, stop: true, ...saved.hooks },
      file: saved.file || DEFAULT_FILE,
      shared: !!saved.shared,
      agents: saved.agents !== false,
    };
  } catch {
    return inferOptions(settings);
  }
}

export function saveOptions(options) {
  fs.mkdirSync(path.dirname(OPTIONS_FILE), { recursive: true });
  fs.writeFileSync(OPTIONS_FILE, JSON.stringify(options, null, 2) + '\n');
}

// a subagent file carrying this line is ours to update or remove; without it, it belongs to the user
const AGENT_MARK = 'managed-by: kanflash';
const AGENT_TEMPLATES = path.join(ROOT, 'templates', 'claude', 'agents');

/**
 * Copies the subagents to .claude/agents/ (or removes our copies when disabled). Files of the user are left alone.
 * Returns { managed, changed, skipped }: paths relative to the project.
 */
export function syncAgents(enabled) {
  const result = { managed: [], changed: [], skipped: [] };
  for (const name of fs.readdirSync(AGENT_TEMPLATES)) {
    const relative = `.claude/agents/${name}`;
    const target = path.join(PROJECT, relative);
    const exists = fs.existsSync(target);
    const current = exists ? read(target) : '';
    if (exists && !current.includes(AGENT_MARK)) {
      if (enabled) result.skipped.push(relative);
    } else if (enabled) {
      const template = fs.readFileSync(path.join(AGENT_TEMPLATES, name), 'utf8');
      if (current !== template) {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, template);
        result.changed.push(relative);
      }
      result.managed.push(relative);
    } else if (exists) {
      fs.rmSync(target);
      result.changed.push(relative);
    }
  }
  return result;
}

/** True in the KanFlash repository itself, where there is no host project to change. */
export const isRepository = () => fs.existsSync(path.join(ROOT, '.git')) || FOLDER === 'KanFlash';

/** `kanflash hooks status|on|off [start|prompt|stop]`: returns the text to print. */
export function hooksCommand(action = 'status', name) {
  const names = Object.keys(SWITCHES);
  if (!['status', 'on', 'off'].includes(action) || (name && !names.includes(name))) {
    throw new Error(`Usage: kanflash hooks status|on|off [${names.join('|')}]`);
  }
  if (isRepository()) throw new Error('This is the KanFlash repository itself: "hooks" is for copies installed inside a project.');

  const settings = readSettings();
  if (action !== 'status') {
    const current = switchState(settings);
    const options = loadOptions(settings);
    // what is in the settings now, with the requested change on top
    options.hooks = Object.fromEntries(names.map((n) => [n, !name || n === name ? action === 'on' : !!current[n]]));
    saveOptions(options);
    if (applyHooks(settings, options.hooks)) writeSettings(settings);
    if (action === 'on') ensureExcluded([SETTINGS]);
  }
  const state = switchState(settings);
  const label = { true: 'on', false: 'off', partial: 'partial' };
  const lines = names.map((n) => `${n.padEnd(7)} ${label[state[n]].padEnd(8)} ${SWITCHES[n]}`);
  if (ownHooks(settings).some((h) => h.command !== hookCommand(h.kind))) {
    lines.push('Some hooks come from an older version: run setup.js to update them.');
  }
  if (action !== 'status') lines.push('Restart your Claude Code session to apply the change.');
  return lines.join('\n');
}
