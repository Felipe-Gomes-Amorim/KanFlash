#!/usr/bin/env node
// KanFlash CLI. Built to be used by people and by the project's AI alike.
import { spawnSync } from 'node:child_process';
import {
  loadBoard, updateBoard, findCard,
  addCard, moveCard, editCard, removeCard,
  addItem, setItemDone, removeItem,
  addColumn, renameColumn, removeColumn, moveColumn, setColumnLimit, nextCard, findDoneColumn,
  BOARD_FILE, ROOT,
} from '../core/board.js';
import { runHook } from '../core/hooks.js';
import { hooksCommand, isRepository } from '../core/install.js';
import { boardText, compactBoard, cardText, cardJson } from '../core/format.js';

const HELP = `KanFlash - a kanban board for you and your AI

Read
  kanflash list [--col <column>] [--json]     show the board: 10 cards per column, 3 newest in Done, short titles
                [--all] [--limit <n>]         every card, or n per column
                [--full]                      full titles (with --json: the complete board)
  kanflash show <id> [--json] [--full]        show one card (--full: the whole description)
  kanflash next [--full]                      the card to pick up next (highest priority in the 1st column)

Cards
  kanflash add "title" [--col <column>] [--desc "text"] [--check "item"]... [--priority <p>]
  kanflash move <id> <column> [--pos <n>] [--force]   (pos starts at 1)
  kanflash start <id> [--force]               move to the 2nd column
  kanflash done <id>                          move to the column named "Done"
  kanflash edit <id> [--title "new"] [--desc "new"] [--priority <p>|none]
  kanflash rm <id>

Checklist
  kanflash check <id> <item#|text>
  kanflash uncheck <id> <item#|text>
  kanflash add-item <id> "text"
  kanflash rm-item <id> <item#|text>

Columns
  kanflash col-add "name" [--limit <n>]
  kanflash col-limit <column> <n|none>        work-in-progress limit (moves into a full column are refused)
  kanflash col-rename <column> "new name"
  kanflash col-rm <column>                    (only if empty)
  kanflash col-move <column> <pos>            (pos starts at 1)

Server
  kanflash serve [--port 4545] [--open]       open the web UI
  kanflash update                             download the latest KanFlash (your board and background are kept)

Claude Code hooks
  kanflash hooks status|on|off [start|prompt|stop]   see or switch the hooks of this project

<id> accepts "3" or "#3". <column> accepts the column name or id.
<p> is a MoSCoW priority: must, should, could or wont. Put flags after the other arguments.
Data file: ${BOARD_FILE}`;

function parse(argv) {
  const pos = [];
  const flags = {};
  const multi = new Set(['check']);
  const bools = new Set(['all', 'full', 'json', 'force', 'open', 'kanflash']); // never take a value
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      const isBool = bools.has(key) || next === undefined || next.startsWith('--');
      const val = isBool ? true : next;
      if (!isBool) i++;
      if (multi.has(key)) (flags[key] ||= []).push(val);
      else flags[key] = val;
    } else pos.push(a);
  }
  return { pos, flags };
}

const need = (v, msg) => {
  if (v === undefined || v === true || v === '') throw new Error(msg);
  return v;
};
const str = (v) => (v === true ? '' : v);

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, flags } = parse(rest);

  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') return console.log(HELP);

  if (cmd === 'update') {
    // only for an installed copy (<project>/.kanflash); a development clone should use git pull
    if (isRepository()) {
      throw new Error('This looks like the KanFlash repository itself. Use "git pull" here; "update" is for copies installed inside a project.');
    }
    const run = (c) => spawnSync(c, { cwd: ROOT, stdio: 'inherit', shell: true });
    console.log('Downloading the latest KanFlash…');
    if (run('npx --yes degit --force Felipe-Gomes-Amorim/KanFlash .').status !== 0) throw new Error('Download failed.');
    if (run('node scripts/setup.js').status !== 0) throw new Error('Setup failed.');
    console.log('\nUpdated. Restart the KanFlash server if it is running.');
    return;
  }

  if (cmd === 'serve') {
    if (flags.port) process.env.PORT = String(flags.port);
    if (flags.open) process.env.KANFLASH_OPEN = '1';
    await import('../server/server.js');
    return;
  }

  if (cmd === 'hooks') return console.log(hooksCommand(pos[0], pos[1]));

  // hooks run before loadBoard: they must never fail nor create files on their own
  if (cmd === 'hook') return runHook(pos[0]);

  // commands that change the board go through updateBoard: the change is re-applied if the board moved meanwhile
  switch (cmd) {
    case 'list':
    case 'ls': {
      const board = loadBoard();
      const opts = { only: str(flags.col) || undefined, all: !!flags.all, full: !!flags.full, limit: flags.limit };
      if (!flags.json) return console.log(boardText(board, opts));
      return console.log(flags.full ? JSON.stringify(board, null, 2) : JSON.stringify(compactBoard(board, opts)));
    }

    case 'show': {
      const { card, col } = findCard(loadBoard(), need(pos[0], 'Usage: kanflash show <id>'));
      const opts = { full: !!flags.full };
      return console.log(flags.json ? JSON.stringify(cardJson(card, col, opts), null, 2) : cardText(card, col, opts));
    }

    case 'next': {
      const board = loadBoard();
      const n = nextCard(board);
      if (!n) return console.log(`Nothing to pick up in "${board.columns[0]?.title}" (empty, or only "won't do" cards).`);
      return console.log(cardText(n.card, n.col, { full: !!flags.full }));
    }

    case 'add': {
      const title = need(pos[0], 'Usage: kanflash add "title" [--col column]');
      const { card, col } = updateBoard((board) => {
        const card = addCard(board, {
          title,
          description: str(flags.desc) || '',
          column: str(flags.col) || undefined,
          checklist: flags.check || [],
          priority: flags.priority,
        });
        return { card, col: findCard(board, card.id).col };
      });
      return console.log(`Created #${card.id} in "${col.title}": ${card.title}`);
    }

    case 'move': {
      const id = need(pos[0], 'Usage: kanflash move <id> <column>');
      const target = need(pos[1], 'Missing column.');
      const position = flags.pos ? Number(flags.pos) - 1 : undefined;
      const r = updateBoard((board) => moveCard(board, id, target, position, { force: !!flags.force }));
      return console.log(`#${r.card.id} moved: "${r.from.title}" → "${r.to.title}"`);
    }

    case 'start':
    case 'done': {
      const r = updateBoard((board) => {
        const target = cmd === 'start' ? board.columns[1] : findDoneColumn(board);
        if (cmd === 'done' && !target) throw new Error('This board has no column named "Done". Use "move <id> <column>" instead.');
        if (!target || (cmd === 'start' && target === findDoneColumn(board))) throw new Error('There is no in-progress column (the 2nd column).');
        return moveCard(board, need(pos[0], `Usage: kanflash ${cmd} <id>`), target.id, undefined, { force: !!flags.force });
      });
      return console.log(`#${r.card.id} moved: "${r.from.title}" → "${r.to.title}"`);
    }

    case 'edit': {
      if (flags.title === undefined && flags.desc === undefined && flags.priority === undefined) throw new Error('Use --title, --desc and/or --priority.');
      const id = need(pos[0], 'Usage: kanflash edit <id> --title/--desc');
      const card = updateBoard((board) => editCard(board, id, {
        title: flags.title === undefined ? undefined : str(flags.title),
        description: flags.desc === undefined ? undefined : str(flags.desc),
        priority: flags.priority === undefined ? undefined : str(flags.priority),
      }));
      return console.log(`Updated #${card.id}`);
    }

    case 'rm':
    case 'delete': {
      const id = need(pos[0], 'Usage: kanflash rm <id>');
      const card = updateBoard((board) => removeCard(board, id));
      return console.log(`Removed #${card.id}: ${card.title}`);
    }

    case 'check':
    case 'uncheck': {
      const id = need(pos[0], `Usage: kanflash ${cmd} <id> <item>`);
      const ref = need(pos[1], 'Missing item.');
      const { card, item } = updateBoard((board) => setItemDone(board, id, ref, cmd === 'check'));
      return console.log(`#${card.id} item ${item.id} ${item.done ? 'checked' : 'reopened'}: ${item.text}`);
    }

    case 'add-item': {
      const id = need(pos[0], 'Usage: kanflash add-item <id> "text"');
      const text = need(pos[1], 'Missing text.');
      const { card, item } = updateBoard((board) => addItem(board, id, text));
      return console.log(`#${card.id} item ${item.id} added: ${item.text}`);
    }

    case 'rm-item': {
      const id = need(pos[0], 'Usage: kanflash rm-item <id> <item>');
      const ref = need(pos[1], 'Missing item.');
      const { card, item } = updateBoard((board) => removeItem(board, id, ref));
      return console.log(`#${card.id} item removed: ${item.text}`);
    }

    case 'col-add': {
      const name = need(pos[0], 'Usage: kanflash col-add "name" [--limit n]');
      const col = updateBoard((board) => addColumn(board, name, flags.limit));
      return console.log(`Column created: ${col.title}`);
    }

    case 'col-limit': {
      const ref = need(pos[0], 'Usage: kanflash col-limit <column> <n|none>');
      const limit = need(pos[1], 'Missing limit (a number or "none").');
      const col = updateBoard((board) => setColumnLimit(board, ref, limit));
      return console.log(col.wip ? `Column "${col.title}" limit set to ${col.wip}.` : `Column "${col.title}" no longer has a limit.`);
    }

    case 'col-rename': {
      const ref = need(pos[0], 'Usage: kanflash col-rename <column> "new"');
      const name = need(pos[1], 'Missing new name.');
      const col = updateBoard((board) => renameColumn(board, ref, name));
      return console.log(`Column renamed to: ${col.title}`);
    }

    case 'col-rm': {
      const ref = need(pos[0], 'Usage: kanflash col-rm <column>');
      const col = updateBoard((board) => removeColumn(board, ref));
      return console.log(`Column removed: ${col.title}`);
    }

    case 'col-move': {
      const ref = need(pos[0], 'Usage: kanflash col-move <column> <pos>');
      const position = Number(need(pos[1], 'Missing position.')) - 1;
      const col = updateBoard((board) => moveColumn(board, ref, position));
      return console.log(`Column "${col.title}" moved.`);
    }

    default:
      console.error(`Unknown command: ${cmd}\n`);
      console.error(HELP);
      process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error('Error: ' + e.message);
  process.exit(1);
});
