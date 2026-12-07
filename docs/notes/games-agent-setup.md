# Setting up the Games agent in OpenClaw (G-8)

The recipe for the part Snow and the lead dev do together, with her OK, once the code side of G-8 is on `main` and deployed. It is a copy of `agent-setup.md` (the Product Feed agent, S5) with the Games desk's names, plus the design of the runner and the decisions made while building it. Technical; Snow doesn't need to read it.

**None of the `openclaw` commands below were run by the developer.** The repo holds the runner, the brief, the task message and the tests; the agent, its permissions and its two cron jobs are created by hand, by Snow and the lead dev, from this note.

## The shape

- **The code does everything mechanical; Claude only writes Wila's lines.** The engine (`server/games-engine.js`) makes and checks the puzzles, so the Games agent never has to invent one. `agents/games/run.js` picks the format and the difficulty, makes the day with the engine, checks it against the full contract (`server/games-schema.js`, the solver re-run included), writes it, tops up the bank of spares, and only then asks the OpenClaw agent to rewrite the `wila` block (`nudge`, `teammate_tips`, `race_pace_s`) in Wila's voice. Afterwards it checks the file again and that nothing but `wila` changed; otherwise the engine's own lines come back. **The day is never late because of the model.**
- **The brief lives in the repo** (`agents/games/AGENTS.md`). The runner copies it into the OpenClaw workspace at the start of every run that asks Claude, so a change to the brief goes live with `npm run deploy`.
- **OpenClaw runs command jobs, not agent jobs.** The 5:00 job runs `run.js`; `run.js` calls `openclaw agent --agent games --model …` for the writing step. The Thursday 21:00 job runs `run.js --prepare-friday`, which never calls the model.
- **The backup is the code path itself.** There is no Ollama step here: when Claude's run isn't good (an outage, the monthly cap, a bad file, a timeout), the engine's plain lines stand ("Today's game is ready: logic, about 8 minutes.") and the log says why. That is also why a run with the engine's lines still exits 0: the game Snow plays is the same either way.
- **One shared log for timing.** `started` and `finished` lines go to `~/agent-house/logs/agent-runs.log` next to News (5:30) and Product Feed (6:00); details to `~/agent-house/logs/games.log`.

## What the runner does (`npm run games:run -- [--dry-run] [--code-only] [--date YYYY-MM-DD] [--prepare-friday]`)

1. **The lock** (`~/agent-house/desks/games/work/run.lock`): a second run while one is going exits 3; a lock older than 3 hours, or whose process is gone, is removed.
2. **The plan**, from the date's Toronto weekday (`agents/games/plan.js`, `planFor`): Monday to Thursday one small game in `today.json`; Friday the long game (three puzzles, 25 minutes) in `today.json`; Saturday and Sunday a small game in `today.json` and a long one in `today-long.json`. Each file gets a dated copy in `days/` (`<date>.json`, `<date>-long.json`).
3. **Difficulty** is `summary.next.difficulty` from `progress.json` for a small game and `summary.next.long_difficulty` for a long one, 5 when there is no progress yet (the same rule as `games:make`).
4. **The format** is code, not the model: the kinds map to formats (logic → mini-grid, spatial → nonogram, patterns and numbers → iq-patterns); the format that yesterday's kind maps to is dropped when another remains (`summary.next.avoid_kind`; when that is null because no round is on record, the `kind` of `days/<yesterday>.json` when it is a valid day file, else nothing is avoided); the pick among the rest is `hash32("<date>/<slot>")` modulo the pool, so a rerun on the same day makes the same choice and tomorrow a different one. The long game may use any format, but on a weekend not the small game's. The seed is `games:make`'s default (date, format, difficulty), so a day can be made again by hand. If the engine's day fails its own check (it shouldn't), the next format in the order is tried.
5. **A valid file already there for today is kept** (same date, same `long`): a rerun by hand after Snow has played doesn't replace her game, and a rerun only retries Claude's lines. A file for another day, or a broken one, is replaced.
6. **Thursday night** (`--prepare-friday`): the next Friday's long game is made into `work/friday-long.json`, dated Friday, checked, and the run stops there. `today.json` is never touched, so Thursday's game stays up until midnight. **Friday 5:00** promotes a valid `work/friday-long.json` dated today to `today.json` (and `days/`) instead of making a new one; missing, for another day, not long, or invalid, it makes Friday's game then and says why in the log. The prepared file is left in `work/` afterwards (dated, so next week's can't be mistaken for it).
7. **The bank**: the valid files in `bank/` are counted (small, `long: false`, and long); with fewer than 7 small or fewer than 2 long, it is filled the way `games:bank` does (the same code: `countBank` and `fillBank` in `scripts/games-bank.js`, the same names and seeds, so files already there are kept), to 9 small and 2 long. An invalid file in the bank is logged and left alone. The Thursday prep skips the bank.
8. **Claude's part** (skipped with `--code-only`, on the Thursday prep, and when the workspace is missing): a snapshot of each day file is taken, `work/task-main.md` is written from `agents/games/task.md` (`{{date}}`, `{{deskDir}}`, `{{liveDir}}`, `{{files}}`), and `openclaw agent --agent games --model <GAMES_MODEL> --message-file <task> --session-key agent:games:day-<date> --timeout <GAMES_TIMEOUT> --json` runs with a hard limit of the timeout plus 60 s; its stdout is kept in `work/last-main.json`. Then each file is judged on its own: unchanged (the engine's lines stand), fails the contract, says anything different outside `wila` (compared key-sorted against the snapshot, so a reordered file is fine but an added `spare: true` or a touched hint is not), a blank nudge or tip, or hidden and control characters in a line: the snapshot is written back and the log says why. A non-zero exit after a good rewrite still counts, with a warning. On a weekend the two files are judged separately, so one can be Claude's and the other the engine's.
9. **brief.txt**: one sentence for Wila from the final file(s): a single game's own `wila.nudge` (Claude's when it was kept, else the engine's); on a weekend one sentence over both games built from each file's kind and time limit ("Two games today: a small logic one, about 8 minutes, and a long spatial run, about 25."). The copies in `days/` are written from the final files too, so they carry the lines Snow saw.
10. **The last line** is the summary OpenClaw keeps: `finished ok in 0m 4s (mon 2026-12-07: logic d5 mini-grid, 8 min; Claude's lines)` or `…; engine's lines: claude: exit 1)`. Exit codes: 0 ok, 1 no game could be made, 2 something to set up first (bad options or settings), 3 a run is already going.

`--dry-run` prints the plan, the format and difficulty it would make, the bank count, the exact openclaw command and the brief line. It makes no day or bank file, no task, no brief.txt and no lock, and leaves the workspace brief alone (it logs what it would do). Like Product Feed's dry run it still logs every step, so it creates the `logs/` and `work/` folders and appends its `started` and `finished` lines to both logs.

Settings come from the environment, each with a default: `GAMES_MODEL` (anthropic/claude-sonnet-5-5), `GAMES_TIMEOUT` (600 s), `OPENCLAW_BIN` (`~/.openclaw/bin/openclaw` when it exists, else `openclaw` on PATH), `OPENCLAW_WORKSPACE` (`~/.openclaw/workspace-games`), `DESK_HOME` (`~/agent-house`).

## 0. Credentials (once, Snow does this herself)

The same rule as every desk agent: OpenClaw must use an Anthropic **API key with a monthly cap**, never a Claude subscription login. See `agent-setup.md`, section 0. Until the key is in, the Games job can run with `--code-only` (the engine's lines every day), and nothing about the day's game changes when it is switched to the full path later.

## 1. Create the agent (with Snow's OK; done 7 Dec 12:10)

```bash
mkdir -p ~/.openclaw/workspace-games
cp ~/the-desk-live/agents/games/AGENTS.md ~/.openclaw/workspace-games/AGENTS.md
printf '# IDENTITY.md\n\n- Name: Games\n- Creature: the chessboard in Snow'"'"'s study\n- Vibe: warm, playful, never gives the answer\n- Emoji: ♟️\n' > ~/.openclaw/workspace-games/IDENTITY.md
printf '# SOUL.md\n\nYou are the Games desk. Follow AGENTS.md. Plain, warm language; write only the wila lines; never the answer.\n' > ~/.openclaw/workspace-games/SOUL.md
openclaw agents add games --workspace ~/.openclaw/workspace-games --model anthropic/claude-sonnet-5-5 --non-interactive --json
rm -f ~/.openclaw/workspace-games/BOOTSTRAP.md
openclaw agents list
```

Why Sonnet 5.5: the job is two or three short lines per file, read from a file the code already checked. `GAMES_MODEL` on the job changes it without touching the agent.

## 2. Permissions (with Snow's OK; done 7 Dec 12:11: `coding` profile, exec allowlist, the one Cellar pattern; `openclaw approvals get` lists it for `games`)

The agent reads and writes `~/agent-house/desks/games/today.json` and `today-long.json`, reads `progress.json`, and runs the validator (`node scripts/validate-games.js …`) in `~/the-desk-live`. Nothing else, and no web. The `coding` profile with exec in `allowlist` mode and one pattern, the one Product Feed ended up with:

```bash
openclaw config patch --stdin <<'JSON'
{ agents: { entries: { "games": { tools: { profile: "coding", exec: { mode: "allowlist" } } } } } }
JSON
openclaw approvals allowlist add --agent games "/opt/homebrew/Cellar/node/*/bin/node"
openclaw approvals get
```

Why that pattern and not `/opt/homebrew/bin/node` and `npm`: Product Feed's first Claude run (1 Dec, `agent-setup.md` section 2) showed that OpenClaw matches an allowlist pattern against the binary's *real* path, and Homebrew's `/opt/homebrew/bin/node` and `npm` are symlinks into `/opt/homebrew/Cellar/node/<version>/bin/`, so those two patterns never match (`exec denied: allowlist miss`); and `npm run <script>` can't be allowlisted at all. The `*` keeps the pattern valid across Homebrew's node upgrades. So the brief and the task message tell the agent to call `node scripts/validate-games.js <file>` directly, *in* `~/the-desk-live` as the exec tool's `workdir` (not `cd … && node …`, since every segment of a shell chain must be allowlisted). Whatever the agent does, `run.js` checks the files itself afterwards and only keeps a valid wila-only rewrite. If the pattern still misses in the first run, the fallback is `exec: { mode: "full" }` for this agent only, written down here.

## 3. First run, by hand (dry run and `--code-only` run done 7 Dec 12:12 on Snow's data: a d5 nonogram for Monday, 11 bank files, `valid`, `X-Desk-Games-Source: live`; the Claude run waits for the API key, section 0)

From the live copy, on Snow's real data, in this order:

```bash
cd ~/the-desk-live
node agents/games/run.js --dry-run      # the plan, the bank count, the exact openclaw command; writes nothing
node agents/games/run.js --code-only    # makes today's game(s) with the engine's lines; no model call
node agents/games/run.js                # the real thing: the game(s) are kept, Claude rewrites Wila's lines
tail -f ~/agent-house/logs/games.log    # in another terminal
```

The second command already puts a checked game live. The third keeps it (a valid file for today is kept) and only asks Claude for the lines; if that run isn't good, the log says why and the engine's lines stand.

Check afterwards:

```bash
npm run validate-games                                                   # valid (today.json; today-long.json too on a weekend)
ls ~/agent-house/desks/games/days/                                       # today's copy
curl -sI http://localhost:4321/api/games/today | grep X-Desk-Games-Source   # live
cat ~/agent-house/desks/games/brief.txt
tail -3 ~/agent-house/logs/agent-runs.log
```

Then Snow opens the chessboard, sees today's stop without the "spare" mark, and plays a round With Wila to hear the tips.

To try the Thursday path any day: `node agents/games/run.js --prepare-friday --dry-run`, then without `--dry-run`; it writes `work/friday-long.json` for the next Friday and nothing else.

## 4. Schedule (with Snow's OK; created 7 Dec 12:13: "Games day" `aac524f9-2e94-4f9a-b4dc-1ce746d84e3a` with `--code-only` until the key is in, first run 8 Dec 5:00; "Games Friday prep" `3d286613-cc18-48ad-aef6-6defaecf4d0b`, first run Thursday 10 Dec 21:00)

Two command jobs, both exact (no random stagger), both running `run.js` from the live copy with a 20-minute limit:

```bash
openclaw cron add --name "Games day" \
  --cron "0 5 * * *" --tz America/Toronto --exact \
  --command-argv '["/opt/homebrew/bin/node","/Users/snow/the-desk-live/agents/games/run.js"]' \
  --command-cwd /Users/snow/the-desk-live \
  --timeout-seconds 1200 --no-deliver \
  --description "Runs the Games desk: makes and checks today's game(s) with the engine, tops up the bank, Claude writes Wila's lines, validates. Logs in ~/agent-house/logs/."
openclaw cron add --name "Games Friday prep" \
  --cron "0 21 * * 4" --tz America/Toronto --exact \
  --command-argv '["/opt/homebrew/bin/node","/Users/snow/the-desk-live/agents/games/run.js","--prepare-friday"]' \
  --command-cwd /Users/snow/the-desk-live \
  --timeout-seconds 1200 --no-deliver \
  --description "Thursday night: makes and checks Friday's long game into work/friday-long.json so the 5:00 run only promotes it. No model call."
openclaw cron list
```

- Until the API key is in (section 0), add `,"--code-only"` to the first job's `--command-argv` so every morning still gets a checked game with the engine's lines, and remove it once the first Claude run by hand passed: `openclaw cron edit <job id> --command-argv '["/opt/homebrew/bin/node","/Users/snow/the-desk-live/agents/games/run.js"]'`.
- 5:00 is before News (5:30) and Product Feed (6:00), as the PRD asks, so the three runs show in order in `agent-runs.log`.
- A command job runs inside the Gateway as the operator, so the agent's exec allowlist applies to what the model runs, not to `run.js`.
- Debug run now: `openclaw cron run <job id>`. History: `openclaw cron runs <job id>` (exit 0 is `ok`). Pause: `openclaw cron disable <job id>`.
- G10 (Wila's morning nudge on Discord) reads `~/agent-house/desks/games/brief.txt`, the same way as Product Feed's, so nothing else is needed on this side.

## 5. Where to look when something's off

| Question | Where |
| --- | --- |
| Did it run, when, how long, whose lines? | `~/agent-house/logs/agent-runs.log` (every desk) and `openclaw cron runs <id>` |
| What happened inside the run? | `~/agent-house/logs/games.log` |
| What did the model say? | `~/agent-house/desks/games/work/last-main.json`; the task it got is `work/task-main.md` |
| Why are the lines the engine's today? | `games.log`: the `claude:` lines say `unchanged`, `exit N`, `timed out`, or what was wrong with the file (`something other than wila changed`, a validator line) and `restored the engine's lines` |
| Is Friday's game ready on Thursday night? | `~/agent-house/desks/games/work/friday-long.json` (dated Friday) and the `Friday prep` line in `agent-runs.log` |
| Why is The Desk showing a spare? | `npm run validate-games` in `~/the-desk-live`, then `~/agent-house/logs/the-desk.log` |
| Is the bank healthy? | the `bank:` lines in `games.log` (`9 small and 2 long valid spares, enough`) |

A run that fails leaves the files as they were. Two runs can't overlap (`work/run.lock`).

## The test of the whole code path

On a scratch house (never `~/agent-house`), from the repo:

```bash
DESK_HOME=.tmp-g8/home node agents/games/run.js --code-only            # today's game(s), the bank, brief.txt
DESK_HOME=.tmp-g8/home npm run validate-games                          # valid
DESK_HOME=.tmp-g8/home node agents/games/run.js --prepare-friday       # work/friday-long.json for the next Friday
DESK_HOME=.tmp-g8/home node agents/games/run.js --dry-run              # what the real run would do
```

`.tmp-*/` folders are gitignored. The unit tests (`test/games-agent-plan.test.js`, `test/games-agent-run.test.js`) run the same code with a fake openclaw: the plan for every day of a week, the format pick, the Friday prep and promotion, the bank thresholds, each way Claude's file can be refused, the lock, the dry run, the settings.

## Decisions made during the build (1 Dec)

- **`scripts/games-bank.js` became importable.** Its filling code is now `countBank` and `fillBank` (exported), with the command line behind a `runDirectly()` guard like `run.js`. The CLI's output is unchanged (its tests still pass). `games-make.js` was left alone: the runner's own make step is a few lines over `makeDay` and `validateDay`, with the same default seed.
- **The format pick lives in `agents/games/plan.js`** with the plan, the next-difficulty reader and the "nothing but wila changed" check, as pure functions, so the tests cover every weekday without a run.
- **A missing OpenClaw workspace isn't fatal.** Product Feed stops with exit 2 because nothing could be written without the agent; here the engine writes the day anyway and the summary line names what to set up. The first run by hand is where that line is read.
- **A kept file is still offered to Claude.** When today's valid file is already there (a rerun), the runner doesn't remake it but still asks Claude for the lines (unless `--code-only`), so a rerun is the way to retry the model after an outage.
- **Weekend brief is built, not written by Claude.** One sentence over both games, from the files' kind and time limit, so Wila's Discord line is always one line. On a single-game day the nudge itself is the brief, so Claude's voice reaches Discord.
- **The bank fills to 9 when it fills at all.** The threshold is the PRD's 7 small and 2 long; the fill target is `games:bank`'s default, so a top-up isn't needed every morning.
- **Yesterday's kind without a round on record.** `summary.next.avoid_kind` is null until Snow plays (and when progress.json doesn't exist), so the tester saw a Wednesday and a Thursday both `patterns`. Now, when it is null, the runner reads `days/<yesterday>.json` and avoids that file's `kind` the same way; a missing or invalid file means no avoidance. Only the small game is concerned (the long game may use any format).
- **A stale weekend `today-long.json` is left alone** on weekdays: the plan only names the files the day has, and the server reads `today-long.json` on Saturday and Sunday only, so the old file does no harm and the next weekend replaces it.
- **The agent calls `node` directly.** `npm run` can't be allowlisted in OpenClaw and Homebrew's `node` and `npm` are symlinks (see section 2), so the brief says `node scripts/validate-games.js <file>` in `~/the-desk-live`; the runner's own in-process check is what decides anyway.
- **Extra checks on Claude's lines beyond the validator:** a blank nudge or tip, or one with hidden or control characters, is refused (the schema allows an empty nudge, but Wila can't say one). Whether a tip gives the answer away is the brief's rule, not something the code checks.
