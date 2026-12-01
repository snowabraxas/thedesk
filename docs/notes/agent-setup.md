# Setting up a desk agent in OpenClaw

How the Product Feed agent (S5) was created, permitted and scheduled on the Mac mini, written so the News agent (N9) and the Games agent (G-8) can copy it. Technical; Snow doesn't need to read it.

## The shape

- **The brief lives in the repo** (`agents/<desk>/AGENTS.md`). The runner copies it into the OpenClaw workspace at the start of every run, so a change to the brief goes live with `npm run deploy`, like any other code.
- **Plain code does the fetching and the checking.** `agents/product-feed/gather.js` reads the live reading list, pulls the feeds and writes `work/candidates.json`; `agents/product-feed/run.js` logs the run, calls the model to write the edition, and checks the result against the contract. The model only reads pages and writes the edition.
- **OpenClaw runs a command job, not an agent job.** The job runs `run.js` at 6:00; `run.js` calls `openclaw agent --agent product-feed --model …` for the writing step with Claude. That gives start and end times in our own log and a validator check before anything is called done.
- **The backup never uses tools.** When Claude's run isn't good, `run.js` calls Ollama's HTTP API directly (`agents/product-feed/backup-writer.js`) with the candidates' excerpts, the local model only writes a summary and a why per piece from a closed list of themes, and the runner builds, validates and writes the edition itself, with `note` starting "Written by the backup model today." Why: on 28 Nov none of the local models (qwen2.5-coder-64k, mistral-64k, deepseek-r1-64k) made a real tool call through OpenClaw's agent loop; they printed the call as text, and the DeepSeek attempt dropped the Gateway connection. So the OpenClaw agent is only ever the main writer. Expect the backup's summaries to be teaser-level: a 7B model can still invent how a story ended, which is why `note` says who wrote the edition.
- **One shared log for timing.** Every desk's runner appends `started` and `finished` lines to `~/agent-house/logs/agent-runs.log`, so overlapping runs (Games 5:00, News 5:30, Product Feed 6:00) are visible in one place. Details go to `~/agent-house/logs/<desk>.log`.

## 0. Credentials (once, Snow does this herself)

OpenClaw must use an Anthropic **API key with a monthly cap**, never a Claude subscription login (Anthropic doesn't allow subscription logins in third-party tools; see CLAUDE.md). On 28 Nov `openclaw models status` showed the Anthropic profile as `token:sk-ant-o…` (1 token, 0 api-key): the shape of a subscription token (`sk-ant-oat…`), not an API key (`sk-ant-api…`).

Snow pastes the key herself (the lead dev never types keys):

```bash
openclaw models auth paste-api-key --provider anthropic
```

It writes the `anthropic:manual` profile, replacing the token. Check with `openclaw models status`: the anthropic line should say `1 api-key`. The same rule applies to Hermes (Wila).

## 1. Create the agent (with Snow's OK; done 28 Nov 21:13)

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

What happened: `agents add` kept the three files, added its standard `USER.md`, created no `BOOTSTRAP.md`, and `agents list` shows `product-feed` with 📚 and Sonnet 5.5. The brief in the workspace is overwritten from the live copy at every run.

Why Sonnet 5.5: a morning edition reads up to 12 pages and writes 12 summaries; Sonnet does that well at a fraction of Opus's price. `PRODUCT_FEED_MODEL` on the job changes it without touching the agent.

## 2. Permissions (with Snow's OK; done 28 Nov 21:13)

The agent needs to read and write `~/agent-house/desks/product-feed/`, fetch pages, and run `npm run validate-feed` in `~/the-desk-live`. Nothing else. The global tool profile is `full` with exec `full`; this agent gets the `coding` profile (files, exec, web, sessions, memory; no messaging) and exec in `allowlist` mode with two binaries:

```bash
openclaw config patch --stdin <<'JSON'
{ agents: { entries: { "product-feed": { tools: { profile: "coding", exec: { mode: "allowlist" } } } } } }
JSON
openclaw approvals allowlist add --agent product-feed "/opt/homebrew/bin/npm"
openclaw approvals allowlist add --agent product-feed "/opt/homebrew/bin/node"
openclaw exec-policy show
```

`openclaw approvals get` now lists `agent:product-feed security=allowlist ask=off` with the two patterns. Shell chains need every segment allowlisted, and `cd` is a shell builtin, so the brief tells the agent to run the validator *in* `~/the-desk-live` (the exec tool's `workdir`) rather than `cd … && npm …`. The allowlist hasn't been exercised by a real Claude run yet (the local models never reached the tool); if it blocks the validator in the first run, the fallback is `exec: { mode: "full" }` for this agent only, written down here.

File tools are not fenced to the workspace (`tools.fs.workspaceOnly` stays off) because the desk's data lives in `~/agent-house`. The brief says which files it may write.

## 3. First run, by hand (Snow watching; the dry run from the live copy passed 28 Nov 21:14, the real run waits for the key)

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

To try the backup path: `node agents/product-feed/run.js --backup-only` (writes today's edition from the feed excerpts with the local model through Ollama's API; the note starts "Written by the backup model today"). On a scratch house first: `DESK_HOME=/tmp/feed-house npm run feed:gather`, then `DESK_HOME=/tmp/feed-house npm run feed:run -- --backup-only`.

## 4. Schedule (with Snow's OK; created 28 Nov 21:14, **enabled 1 Dec in backup-only mode** until the API key is in)

```bash
openclaw cron add --name "Product Feed edition" \
  --cron "0 6 * * *" --tz America/Toronto --exact \
  --command-argv '["/opt/homebrew/bin/node","/Users/snow/the-desk-live/agents/product-feed/run.js"]' \
  --command-cwd /Users/snow/the-desk-live \
  --timeout-seconds 3600 --no-deliver \
  --description "Runs the Product Feed desk: gather, write with Claude (Ollama as backup), validate. Logs in ~/agent-house/logs/."
openclaw cron list
```

- The job's id is `3b519709-6c9c-4244-aea0-06d675925b55`. It was created with `--disabled` because OpenClaw still holds the subscription token. On 1 Dec Snow chose an edition every morning anyway, so the job now runs `run.js --backup-only` (the local model through Ollama, no Claude call) and is enabled; first scheduled run 2 Dec 6:00. Ollama is a login item on the Mac mini, so it is up whenever The Desk is.
- Once the key is in and the first Claude run by hand passed, put the job back on the full path (Claude first, Ollama as backup):

  ```bash
  openclaw cron edit 3b519709-6c9c-4244-aea0-06d675925b55 --command-argv '["/opt/homebrew/bin/node","/Users/snow/the-desk-live/agents/product-feed/run.js"]' --description "Runs the Product Feed desk: gather, write with Claude (Ollama as backup), validate. Logs in ~/agent-house/logs/."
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
| What did the model say? | `~/agent-house/desks/product-feed/work/last-main.json` for Claude; the backup's answers are the edition itself, and `product-feed.log` has one line per candidate (`backup: 3/12 "Title" ok` or `skipped (why)`) |
| Which sources failed? | `~/agent-house/desks/product-feed/sources-status.json` (story P2 will show it in The Desk) |
| What did it have to choose from? | `~/agent-house/desks/product-feed/work/candidates.json` |
| Why isn't The Desk showing today's edition? | `npm run validate-feed` in `~/the-desk-live`, then `~/agent-house/logs/the-desk.log` |

A run that fails leaves `feed.json` as it was, so The Desk keeps yesterday's edition. Two runs can't overlap (`work/run.lock`).

## For N9 (News) and G-8 (Games)

Same recipe with the desk's name: a workspace `~/.openclaw/workspace-<desk>`, `agents add <desk>`, the `coding` profile with an exec allowlist, a command job that runs the desk's `run.js` from `~/the-desk-live`, and the shared `agent-runs.log`. Don't plan on a local model as an OpenClaw agent: on this Mac they don't make tool calls through OpenClaw, so a backup has to be code plus a direct Ollama call, as in `backup-writer.js`. News adds three more jobs for the breaking checks (12:00, 17:00, 21:00) with a different task message. What's worth copying from `agents/product-feed/run.js`: the lock, the snapshot-and-restore of the live file, the "good run" check against the validator, and the backup run.
