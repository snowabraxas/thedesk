# News: the code-made edition (N9a/N9b), setup and limits

Lead dev, 1 Dec 2026. Plain code makes the News desk's morning edition: no Claude, no local model. Design: `docs/proposals/news-code-first.md`. Sources: `agents/news/sources.json` (checked by `agents/news/sources.js`; the review behind it is `docs/notes/news-sources-review.md`).

## What one run does

`agents/news/run.js` (`npm run news:run`):

1. **Collects** every `kind: feed` source that isn't disabled: a few sites at a time, one request at a time per site, https on every redirect hop, the honest User-Agent. It keeps items inside each source's window and writes the first sighting of each link to `desks/news/items/YYYY-MM-DD.jsonl`.
2. **Edits:**
   - groups the headlines into stories;
   - keeps stories with 2 or more independent free outlets (a `count_only` source like Pandaily adds to the score but never counts or shows);
   - scores them and drops repeats of the last 7 days;
   - picks the top 3 and up to 7 more.
3. **Checks every link it would show** (at most 40, 6 at a time), drops failures and picks again. A link it couldn't check is never shown.
4. **Writes** `editions/YYYY-MM-DD.json`, then `brief.txt`, then `news.json` (the file The Desk shows) last. It writes only when the edition passes the News contract.

## Run it by hand

```bash
cd ~/the-desk-live
node agents/news/run.js                      # the real thing, into ~/agent-house (DESK_HOME moves it)
node agents/news/run.js --dry-run            # prints the edition and each story's sources; writes nothing to the house
node agents/news/run.js --desk-home /tmp/x   # another house, for a try-out
```

It takes 10 to 30 seconds (one slow site can take its 20 s timeout).

## The 5:30 job (created 7 Dec 2026 with Snow's OK)

- **Job id:** `3c37c03c-34b9-47e5-88ca-7c290153c33b` (name "News edition"), enabled, `cron 30 5 * * * @ America/Toronto (exact)`, command payload, delivery none. Same shape as Product Feed's 6:00 job.
- **First run:** `openclaw cron run` at 12:07 on 7 Dec: status ok, 7 s, 5 stories (3 top) from 77 of 77 sources; The Desk serves it as `live`. First scheduled run: 8 Dec 5:30.
- **Created with:**

```bash
openclaw cron add --name "News edition" \
  --cron '30 5 * * *' --tz America/Toronto --exact \
  --command-argv '["/opt/homebrew/bin/node","/Users/snow/the-desk-live/agents/news/run.js"]' \
  --command-cwd /Users/snow/the-desk-live \
  --timeout-seconds 900 --no-deliver \
  --description "Makes the News desk's morning edition in plain code: collect, group, check links, write. Logs in ~/agent-house/logs/."
openclaw cron list
```

- It runs as a command job inside the Gateway, like Product Feed's. It needs no agent, no model and no exec allowlist.
- `--exact` means 5:30 is 5:30. The News page expects the edition around 5:30 and says "late" from 6:00.
- Debug run: `openclaw cron run 3c37c03c-34b9-47e5-88ca-7c290153c33b`. History: `openclaw cron runs 3c37c03c-34b9-47e5-88ca-7c290153c33b`.
- To pause it: `openclaw cron disable 3c37c03c-34b9-47e5-88ca-7c290153c33b` (The Desk then keeps the last edition and says it's late from 6:00).

## Exit codes

| Code | Meaning | The Desk |
| --- | --- | --- |
| 0 | Written: the last line says how many stories and which files | today's edition |
| 0 | A quiet day: nothing had two independent free sources, and the last line says so | keeps the last edition (no `news.json` written) |
| 1 | Failed: the source list is bad, no source answered, or a write failed. A write failure names the files already written; `news.json` is always last, so The Desk keeps the last good edition | keeps the last edition |
| 3 | Another run holds the lock (`desks/news/work/run.lock`) | unchanged |

A quiet day exits 0 on purpose, as Product Feed does, so the scheduler's history doesn't show quiet days as errors.

## Where to look

| Question | Where |
| --- | --- |
| Did it run, how long, how many stories? | `~/agent-house/logs/agent-runs.log` (one line at the start, one at the end) |
| What happened inside? | `~/agent-house/logs/news.log`: each source, the link check, each picked story with its score |
| Why these stories, and which groups were close? | `~/agent-house/desks/news/work/last-edit.json`: every group with 2 or more outlets, its rank (or null), lead link, match scores and link checks |
| Which sources failed? | `~/agent-house/desks/news/sources-status.json` |
| What came in? | `~/agent-house/desks/news/items/YYYY-MM-DD.jsonl` (first sightings only; `work/seen.json` is the index, pruned after 60 days) |

## Known limits

- **Grouping misses paraphrases.**
  - Stories are matched on their headlines only.
  - Coverage worded very differently stays apart; for example, on 1 Dec the Anthropic encryption story was covered by Nature, The Decoder twice and a16z, and only two of those pieces grouped.
  - A wrong merge is rarer but possible: two stories about the same company, country and product word.
  - **Seen on 7 Dec, in the top 3:** TechCrunch's "Vibe-coding startup Anything shuts down its AI app builder a year after reaching $100M valuation" grouped with Tech.eu's "Polish AI startup Viktor raises $100M at $2BN valuation" (match 0.39; the threshold is 0.33, and that day's real pairs scored 0.40 to 0.75). They share only "AI startup", "$100M" and "valuation", no name. The region came out as EU from Tech.eu's hint. A threshold change alone can't separate 0.39 from 0.40; the likely fix is to require a shared name (a company, person or product) before two headlines group.
- **The thresholds were tuned on one day** (1 Dec 2026, about 27 hand-labelled pairs). They need checking against 2 or 3 more hand-sorted days.
- **No category filters for Stratechery yet.** Its paid Daily Updates (and Where's Your Ed At's "Premium:" posts) can only be caught by the link check: the page saying it isn't free, paid wording, or under 1,500 characters of paragraph text. `exclude_category` exists now, so Stratechery's "Articles" rule can be added to the source list.
- **The DNS-to-LAN gap.**
  - Links are refused by how they're written: https, a public-looking name, no IP address or localhost.
  - The fetcher doesn't check what a name resolves to, so a feed or a redirect could name a public-looking host that resolves to a LAN address, and the run would request it from the Mac mini.
  - Low risk with an approved source list. The fix is a resolved-address check in `fetchText`.
- **The other runners use the old lock pattern.** News takes its lock with an exclusive create (`flag: 'wx'`). Product Feed's and Games' runners still check whether the lock exists, then write it, so two runs starting in the same instant could both go ahead. Worth the same fix when either is next touched.
- **Score is mostly outlet count, freshness and region.** It doesn't know how important a story is, and companies it doesn't know get region `global`.
