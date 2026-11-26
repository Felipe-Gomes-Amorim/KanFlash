// KanFlash cost guard: a user-level UserPromptSubmit hook (installed by scripts/setup-global.js).
// It warns the user (never blocks) when the next messages are about to be expensive:
// a large context, or a large context whose prompt cache has probably expired.
// Rules: be fast, never fail loudly (any error = exit 0, no output) and never write inside a project.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HARD_CTX = 150_000; // warn above this size         (KANFLASH_GUARD_CTX)
const IDLE_CTX = 100_000; // ... or above this one if idle (KANFLASH_GUARD_IDLE_CTX)
const IDLE_MIN = 5; //       cache lifetime if unknown     (KANFLASH_GUARD_IDLE_MIN, promptCacheTtl)
const TAIL_BYTES = [256 * 1024, 1024 * 1024, 4 * 1024 * 1024];
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

const configDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const positive = (v) => (Number(v) > 0 ? Number(v) : null);

/** The last `size` bytes of a file as complete lines, and whether that was the whole file. */
function tail(file, size) {
  const fd = fs.openSync(file, 'r');
  try {
    const total = fs.fstatSync(fd).size;
    const length = Math.min(size, total);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, total - length);
    const lines = buffer.toString('utf8').split('\n');
    if (length < total) lines.shift(); // the first line is cut in the middle
    return { lines, whole: length === total };
  } finally {
    fs.closeSync(fd);
  }
}

const parse = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

/** Minutes of the cache a response wrote (5 or 60), or null if it wrote none. */
function writtenTtl(usage) {
  const written = usage.cache_creation || {};
  if (written.ephemeral_1h_input_tokens > 0) return 60;
  return written.ephemeral_5m_input_tokens > 0 ? 5 : null;
}

/**
 * { tokens, time, ttl } of the last model response in the transcript, or null if there is none to trust
 * (including right after a compaction, when the old numbers no longer describe the context).
 * `ttl` comes from the latest response that wrote to the cache, and is null if none is found nearby.
 * The transcript format is not documented by Anthropic: anything unexpected simply yields null.
 */
function lastResponse(file) {
  for (const size of TAIL_BYTES) {
    const { lines, whole } = tail(file, size);
    let found = null;
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (line.includes('"compact_boundary"') && parse(line)?.subtype === 'compact_boundary') return found;
      if (!line.includes('"usage"')) continue;
      const entry = parse(line);
      if (entry?.type !== 'assistant' || entry.isSidechain) continue; // subagents have their own context
      const u = entry.message?.usage || {};
      const tokens = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
      if (!(tokens > 0)) continue;
      found ||= { tokens, time: Date.parse(entry.timestamp), ttl: null };
      found.ttl = writtenTtl(u);
      if (found.ttl) return found;
    }
    if (found || whole) return found;
  }
  return null;
}

/** Minutes the prompt cache lives: the environment, Claude Code's settings, what the transcript shows, then 5. */
function idleMinutes(project, observed) {
  const own = positive(process.env.KANFLASH_GUARD_IDLE_MIN);
  if (own) return own;
  const minutes = { '5m': 5, '1h': 60 };
  if (minutes[process.env.CLAUDE_CODE_PROMPT_CACHE_TTL]) return minutes[process.env.CLAUDE_CODE_PROMPT_CACHE_TTL];
  const files = [
    ...(project ? [path.join(project, '.claude', 'settings.local.json'), path.join(project, '.claude', 'settings.json')] : []),
    path.join(configDir(), 'settings.json'),
  ];
  for (const file of files) {
    try {
      const ttl = JSON.parse(fs.readFileSync(file, 'utf8')).promptCacheTtl;
      if (minutes[ttl]) return minutes[ttl];
    } catch {}
  }
  return observed || IDLE_MIN;
}

const k = (n) => `${Math.round(n / 1000)}k`;

function main() {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const id = input.session_id;
  if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)) return;
  const last = lastResponse(input.transcript_path);
  if (!last) return;

  const idle = (Date.now() - last.time) / 60000;
  const ttl = idleMinutes(process.env.CLAUDE_PROJECT_DIR || input.cwd, last.ttl);
  const applies = {
    size: last.tokens > (positive(process.env.KANFLASH_GUARD_CTX) || HARD_CTX),
    idle: idle > ttl && last.tokens > (positive(process.env.KANFLASH_GUARD_IDLE_CTX) || IDLE_CTX),
  };
  if (!applies.size && !applies.idle) return;

  // once per session and per reason
  const dir = path.join(configDir(), 'kanflash-guard');
  const file = path.join(dir, `${id}.json`);
  let warned = {};
  try {
    warned = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') return; // unreadable memory: better quiet than repeating
  }
  const fresh = Object.keys(applies).filter((reason) => applies[reason] && !warned[reason]);
  if (!fresh.length) return;

  // remembered before speaking: if it cannot be saved, stay quiet
  fs.mkdirSync(dir, { recursive: true });
  const isNew = !fs.existsSync(file);
  for (const reason of fresh) warned[reason] = true;
  fs.writeFileSync(file, JSON.stringify(warned));
  if (isNew) {
    for (const name of fs.readdirSync(dir)) {
      try {
        if (Date.now() - fs.statSync(path.join(dir, name)).mtimeMs > KEEP_MS) fs.rmSync(path.join(dir, name));
      } catch {}
    }
  }

  const why = fresh.map((reason) =>
    reason === 'size'
      ? `the context is about ${k(last.tokens)} tokens, and every message re-reads it`
      : `${Math.round(idle)} min have passed (the prompt cache lasts ${ttl} min), so about ${k(last.tokens)} tokens are re-read without it`);
  console.log(JSON.stringify({
    systemMessage: `Cost guard: ${why.join('; ')}. Consider /compact, or /clear to start fresh.`,
  }));
}

try {
  main();
} catch {}
