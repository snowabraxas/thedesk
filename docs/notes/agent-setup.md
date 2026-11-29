# Setting up a desk agent in OpenClaw

How the Product Feed agent (S5) was created, permitted and scheduled on the Mac mini, written so the News agent (N9) and the Games agent (G-8) can copy it. Technical; Snow doesn't need to read it.

## The shape

- **The brief lives in the repo** (`agents/<desk>/AGENTS.md`). The runner copies it into the OpenClaw workspace at the start of every run, so a change to the brief goes live with `npm run deploy`, like any other code.
- **Plain code does the fetching and the checking.** `agents/product-feed/gather.js` reads the live reading list, pulls the feeds and writes `work/candidates.json`; `agents/product-feed/run.js` logs the run, calls the model to write the edition, and checks the result against the contract. The model only reads pages and writes the edition.
- **OpenClaw runs a command job, not an agent job.** The job runs `run.js` at 6:00; `run.js` calls `openclaw agent --agent product-feed --model …` for the writing step, Claude first and the local Ollama model as the backup. That gives an exact fallback (a fresh run with the backup instructions, never a mid-run model swap), start and end times in our own log, and a validator check before anything is called done.
- **One shared log for timing.** Every desk's runner appends `started` and `finished` lines to `~/agent-house/logs/agent-runs.log`, so overlapping runs (Games 5:00, News 5:30, Product Feed 6:00) are visible in one place. Details go to `~/agent-house/logs/<desk>.log`.

## 0. Credentials (once, Snow does this herself)

OpenClaw must use an Anthropic **API key with a monthly cap**, never a Claude subscription login (Anthropic doesn't allow subscription logins in third-party tools; see CLAUDE.md). On 28 Nov `openclaw models status` showed the Anthropic profile as `token:sk-ant-o…` (1 token, 0 api-key): the shape of a subscription token (`sk-ant-oat…`), not an API key (`sk-ant-api…`).

Snow pastes the key herself (the lead dev never types keys):

```bash
openclaw models auth paste-api-key --provider anthropic
```

It writes the `anthropic:manual` profile, replacing the token. Check with `openclaw models status`: the anthropic line should say `1 api-key`. The same rule applies to Hermes (Wila).

## 1. Create the agent (with Snow's OK)

The workspace gets the brief and a two-line identity before `agents add`, so OpenClaw keeps them ("existing workspace files are preserved") and skips its first-run identity ceremony:

```bash
mkdir -p ~/.openclaw/workspace-product-feed
cp ~/the-desk-live/agents/product-feed/AGENTS.md ~/.openclaw/workspace-product-feed/AGENTS.md
printf '# IDENTITY.md\n\n- Name: Product Feed\n- Creature: the reading desk in Snow'"'"'s study\n- Vibe: warm, plain, no hype\n- Emoji: 📚\n' > ~/.openclaw/workspace-product-feed/IDENTITY.md
printf '# SOUL.md\n\nYou are the Product Feed desk. Follow AGENTS.md. Plain, warm language; never invent anything.\n' > ~/.openclaw/workspace-product-feed/SOUL.md
openclaw agents add product-feed --workspace ~/.openclaw/workspace-product-feed --model anthropic/claude-sonnet-5-5 --non-interactive --json
rm -f ~/.openclaw/workspace-product-feed/BOOTSTRAP.md
openclaw agents list
```

Why Sonnet 5.5: a morning edition reads up to 12 pages and writes 12 summaries; Sonnet does that well at a fraction of Opus's price. `PRODUCT_FEED_MODEL` on the job changes it without touching the agent.

## 2. Permissions (with Snow's OK)

The agent needs to read and write `~/agent-house/desks/product-feed/`, fetch pages, and run `npm run validate-feed` in `~/the-desk-live`. Nothing else. The global tool profile is `full` with exec `full`; this agent gets the `coding` profile (files, exec, web, sessions, memory; no messaging) and exec in `allowlist` mode with two binaries:

```bash
openclaw config patch --stdin <<'JSON'
{ agents: { entries: { "product-feed": { tools: { profile: "coding", exec: { mode: "allowlist" } } } } } }
JSON
openclaw approvals allowlist add --agent product-feed "/opt/homebrew/bin/npm"
openclaw approvals allowlist add --agent product-feed "/opt/homebrew/bin/node"
openclaw exec-policy show
```

Shell chains need every segment allowlisted, and `cd` is a shell builtin, so the brief tells the agent to run the validator *in* `~/the-desk-live` (the exec tool's `workdir`) rather than `cd … && npm …`. If allowlist mode turns out to block the validator in the first run, the fallback is `exec: { mode: "full" }` for this agent only, written down here.

File tools are not fenced to the workspace (`tools.fs.workspaceOnly` stays off) because the desk's data lives in `~/agent-house`. The brief says which files it may write.

## 3. First run, by hand (Snow watching)

```bash
cd ~/the-desk-live
node agents/product-feed/run.js --dry-run     # gathers, prints the openclaw commands, changes nothing else
node agents/product-feed/run.js               # the real thing; 5 to 15 minutes
tail -f ~/agent-house/logs/product-feed.log   # in another terminal
```

Check afterwards:

```bash
npm run validate-feed                                   # valid
ls ~/agent-house/desks/product-feed/editions/           # today's copy
curl -sI http://localhost:4321/api/feed | grep X-Desk-Feed-Source   # live
cat ~/agent-house/desks/product-feed/brief.txt
```

Then Snow opens The Desk, sees no "sample" line, and opens three links at random.

To try the backup path: `node agents/product-feed/run.js --backup-only` (writes today's edition with the local model; the note starts "Written by the backup model today").

## 4. Schedule (with Snow's OK)

```bash
openclaw cron add --name "Product Feed edition" \
  --cron "0 6 * * *" --tz America/Toronto --exact \
  --command-argv '["/opt/homebrew/bin/node","/Users/snow/the-desk-live/agents/product-feed/run.js"]' \
  --command-cwd /Users/snow/the-desk-live \
  --timeout-seconds 3600 --no-deliver \
  --description "Runs the Product Feed desk: gather, write with Claude (Ollama as backup), validate. Logs in ~/agent-house/logs/."
openclaw cron list
```

- `--exact` turns off OpenClaw's random stagger, so 6:00 means 6:00.
- A command job runs inside the Gateway process as the operator, so the agent's exec allowlist doesn't apply to `run.js` itself; it applies to what the model runs.
- The Gateway's PATH has `/opt/homebrew/bin` (node) and HOME is set; `run.js` finds `openclaw` at `~/.openclaw/bin/openclaw` (`OPENCLAW_BIN` overrides).
- Debug run now: `openclaw cron run <job id>`. History: `openclaw cron runs <job id>` (exit 0 is `ok`, anything else `error`).
- Changing the schedule: `openclaw cron edit <job id> --cron "0 6 * * *"`. Pause: `openclaw cron disable <job id>`.

## 5. Where to look when something's off

| Question | Where |
| --- | --- |
| Did it run, when, how long? | `~/agent-house/logs/agent-runs.log` (every desk) and `openclaw cron runs <id>` |
| What happened inside the run? | `~/agent-house/logs/product-feed.log` |
| What did the model say? | `~/agent-house/desks/product-feed/work/last-main.json` (or `last-backup.json`) |
| Which sources failed? | `~/agent-house/desks/product-feed/sources-status.json` (story P2 will show it in The Desk) |
| What did it have to choose from? | `~/agent-house/desks/product-feed/work/candidates.json` |
| Why isn't The Desk showing today's edition? | `npm run validate-feed` in `~/the-desk-live`, then `~/agent-house/logs/the-desk.log` |

A run that fails leaves `feed.json` as it was, so The Desk keeps yesterday's edition. Two runs can't overlap (`work/run.lock`).

## For N9 (News) and G-8 (Games)

Same recipe with the desk's name: a workspace `~/.openclaw/workspace-<desk>`, `agents add <desk>`, the `coding` profile with an exec allowlist, a command job that runs the desk's `run.js` from `~/the-desk-live`, and the shared `agent-runs.log`. News adds three more jobs for the breaking checks (12:00, 17:00, 21:00) with a different task message. What's worth copying from `agents/product-feed/run.js`: the lock, the snapshot-and-restore of the live file, the "good run" check against the validator, and the backup run.
