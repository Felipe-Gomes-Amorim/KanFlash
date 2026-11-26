// Shared test setup: every test works on a temporary board (KANFLASH_BOARD), never on data/.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'kanflash.js');

export function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'kanflash-test-'));
}

/** A fresh project sandbox: its own board file plus fake Claude Code sessions. */
export function sandbox() {
  const dir = tempDir();
  const board = path.join(dir, 'board.json');

  const cli = (args, stdin = '') =>
    spawnSync(process.execPath, [CLI, ...args], {
      input: stdin,
      encoding: 'utf8',
      env: { ...process.env, KANFLASH_BOARD: board },
    });

  /** Runs a CLI command that must succeed and returns its trimmed stdout. */
  const run = (...args) => {
    const r = cli(args);
    if (r.status !== 0) throw new Error(`kanflash ${args.join(' ')} failed: ${r.stderr}`);
    return r.stdout.trim();
  };

  /** A session as the hooks see it: an id plus the JSON Claude Code sends on stdin. */
  const session = (id) => {
    const hook = (kind, event, extra) =>
      cli(['hook', kind], JSON.stringify({ session_id: id, cwd: dir, hook_event_name: event, ...extra }));
    /** The PostToolUse hook for a shell command this session ran successfully. */
    const shell = (command, toolName = 'Bash') => hook('tool', 'PostToolUse', { tool_name: toolName, tool_input: { command } });
    return {
      prompt: () => hook('prompt', 'UserPromptSubmit', { prompt: 'hi' }),
      stop: (extra = {}) => hook('stop', 'Stop', { stop_hook_active: false, ...extra }),
      shell,
      /** Runs a CLI command "from this session": the command itself, then the hook that sees it. */
      tool(...args) {
        const out = run(...args);
        shell(`node .kanflash/bin/kanflash.js ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`);
        return out;
      },
    };
  };

  return { dir, board, cli, run, session, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
