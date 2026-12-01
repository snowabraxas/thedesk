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

**Snow's decision, 1 Dec:** the subscription token stays in OpenClaw for now, and the morning job runs the full path with it: Claude first, and when that call fails the runner writes the edition itself with the local model (section 3 says how the first such run went). The lead dev flagged that this is against the rule above and Anthropic's terms for third-party tools; the rule in CLAUDE.md is the lead PM's to change. Pasting the key later needs no other change: the job already runs the full path.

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

## 2. Permissions (with Snow's OK; done 28 Nov 21:13; allowlist fixed 1 Dec, see below)

The agent needs to read and write `~/agent-house/desks/product-feed/`, fetch pages, and run the validator (`node scripts/validate-feed.js …`) in `~/the-desk-live`. Nothing else. The global tool profile is `full` with exec `full`; this agent gets the `coding` profile (files, exec, web, sessions, memory; no messaging) and exec in `allowlist` mode with two binaries:

```bash
openclaw config patch --stdin <<'JSON'
{ agents: { entries: { "product-feed": { tools: { profile: "coding", exec: { mode: "allowlist" } } } } } }
JSON
openclaw approvals allowlist add --agent product-feed "/opt/homebrew/bin/npm"
openclaw approvals allowlist add --agent product-feed "/opt/homebrew/bin/node"
openclaw exec-policy show
```

**What the first Claude run showed (1 Dec):** both patterns above never match. OpenClaw matches a path pattern against the binary's *real* path (`matchAllowlist` in its runtime compares `resolvedRealPath`), and Homebrew's `/opt/homebrew/bin/node` and `npm` are symlinks into `/opt/homebrew/Cellar/node/<version>/bin/`. A test turn tried `npm run validate-feed -- …`, `node scripts/validate-feed.js …` and `/opt/homebrew/bin/node scripts/validate-feed.js …`: all three came back `exec denied: allowlist miss`. Also, `npm run <script>` can't be allowlisted at all (OpenClaw won't bind a package script to one file), so the brief now tells the agent to call `node scripts/validate-feed.js <file>` directly. The fix (Snow approved it on 1 Dec and the lead dev ran it; the allowlist is now this one pattern):

```bash
openclaw approvals allowlist add --agent product-feed "/opt/homebrew/Cellar/node/*/bin/node"
openclaw approvals allowlist remove --agent product-feed "/opt/homebrew/bin/npm"
openclaw approvals allowlist remove --agent product-feed "/opt/homebrew/bin/node"
openclaw approvals get
```

The `*` keeps the pattern valid across Homebrew's node upgrades. Checked right after: a test turn got `valid` from `node scripts/validate-feed.js …` and from `/opt/homebrew/bin/node scripts/validate-feed.js …`, while `npm run validate-feed -- …` stays denied, as expected. Whatever the agent does, `run.js` validates `feed.json` itself after the agent finishes and only keeps a valid edition. Shell chains need every segment allowlisted, and `cd` is a shell builtin, so the brief tells the agent to run the validator *in* `~/the-desk-live` (the exec tool's `workdir`) rather than `cd … && node …`. The fallback if the pattern still misses is `exec: { mode: "full" }` for this agent only, written down here.

File tools are not fenced to the workspace (`tools.fs.workspaceOnly` stays off) because the desk's data lives in `~/agent-house`. The brief says which files it may write.

## 3. First run, by hand (dry run 28 Nov 21:14; backup-only run 30 Nov 18:12, 12 articles in 56 s; **first Claude run 1 Dec 8:12**, 3 articles in 34 s)

```bash
cd ~/the-desk-live
node agents/product-feed/run.js --dry-run     # gathers, prints the openclaw commands, changes nothing else
node agents/product-feed/run.js               # the real thing; 5 to 15 minutes
tail -f ~/agent-house/logs/product-feed.log   # in another terminal
```

The 1 Dec run went through the subscription token (Snow's decision, section 0): Sonnet 5.5 opened the four new candidates, left out Lenny's paywalled post and said so in `note`, wrote `feed.json`, the identical `editions/2026-12-01.json` and `brief.txt`, and named two top picks. Its validator call was denied (section 2), so `run.js` did the check: `valid`, and The Desk served the edition as `live` right away. Cost shown by OpenClaw: about 13 cents.

Check afterwards:

```bash
npm run validate-feed                                   # valid
ls ~/agent-house/desks/product-feed/editions/           # today's copy
curl -sI http://localhost:4321/api/feed | grep X-Desk-Feed-Source   # live
cat ~/agent-house/desks/product-feed/brief.txt
```

Then Snow opens The Desk, sees no "sample" line, and opens three links at random.

To try the backup path: `node agents/product-feed/run.js --backup-only` (writes today's edition from the feed excerpts with the local model through Ollama's API; the note starts "Written by the backup model today"). On a scratch house first: `DESK_HOME=/tmp/feed-house npm run feed:gather`, then `DESK_HOME=/tmp/feed-house npm run feed:run -- --backup-only`.

## 4. Schedule (with Snow's OK; created 28 Nov 21:14, enabled 1 Dec, **on the full path** since 1 Dec 8:10)

```bash
openclaw cron add --name "Product Feed edition" \
  --cron "0 6 * * *" --tz America/Toronto --exact \
  --command-argv '["/opt/homebrew/bin/node","/Users/snow/the-desk-live/agents/product-feed/run.js"]' \
  --command-cwd /Users/snow/the-desk-live \
  --timeout-seconds 3600 --no-deliver \
  --description "Runs the Product Feed desk: gather, write with Claude (Ollama as backup), validate. Logs in ~/agent-house/logs/."
openclaw cron list
```

- The job's id is `3b519709-6c9c-4244-aea0-06d675925b55`. It was created with `--disabled` while the key question was open. On 1 Dec Snow enabled it, first in backup-only mode (`run.js --backup-only`: the local model through Ollama, no Claude call), then an hour later on the full path with the subscription token left in place (section 0). The argv is now just `node run.js`: Claude first, the local model when the Claude call fails. First scheduled run 2 Dec 6:00. Ollama is a login item on the Mac mini, so it is up whenever The Desk is.
- To go back to backup-only mornings (no Claude call at all):

  ```bash
  openclaw cron edit 3b519709-6c9c-4244-aea0-06d675925b55 --command-argv '["/opt/homebrew/bin/node","/Users/snow/the-desk-live/agents/product-feed/run.js","--backup-only"]'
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
