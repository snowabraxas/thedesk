# Lead PM brief: S5, the Product Feed agent (with Snow)

From the lead PM, 28 Nov 2026. Spec: `docs/sprints/sprint-1.md` (S5). Snow is at the keyboard for this one. Start it with: "Read docs/lead-pm-brief-s5.md and do it."

This session doesn't change The Desk's code, so it can run while the News and Games sessions work. If you do need a repo change, make it on a branch called `s5-product-feed-agent`.

## Before anything runs

1. **Bring the brief up to date.** Update `agents/product-feed/AGENTS.md` for the stricter link rules from Sprint 2: no user info, plain ASCII site names, no IP addresses (see "Worth knowing (for S5)" in `docs/notes/sprint-2-build.md`). Show Snow the change in one line.
2. **Snow's choices (decided 28 Nov, before the session):**
   - **Sources:** `agents/product-feed/sources.yaml` now holds her 14 feeds and blogs plus the 7 starter sites (21 in all). Copy it to `~/agent-house/desks/product-feed/sources.yaml`; the agent reads that live copy, which Snow will edit from The Desk later (story P2). Check every URL once and tell Snow which ones don't answer. For a `site` without a feed, find its RSS feed if there is one.
   - **Picks a day:** the edition carries everything new from the feeds (skip repeats from the last 14 days), and the agent marks the 2 to 3 it most recommends as today's top picks. Until story P1 adds a field for that, put the top picks first in `articles` and name them in `note`.
   - **Run time:** 6:00 Toronto time. Games runs at 5:00 and News at 5:30, so log each run's start and end time and how long it took (in `~/agent-house/logs/`), so Snow can see whether runs compete for the Mac.
   - **Model:** Claude through the capped API key, falling back to a local Ollama model when Claude fails (an outage or the monthly cap). Gather with plain code where the source is a feed (no model needed to read RSS). With the local model, summarise only what was fetched, never add facts, and say so in `note` ("Written by the backup model today"). If even that fails, write nothing and let The Desk keep yesterday's edition.

## Set it up (ask Snow before each step that changes OpenClaw)

3. Create the OpenClaw agent `product-feed` with its own workspace, using `agents/product-feed/AGENTS.md` as its instructions and `sources.yaml` as its reading list. It needs to read and write `~/agent-house/desks/product-feed/` and run `npm run validate-feed` in `~/the-desk-live`.
4. Run it once now while Snow watches. Check that `feed.json` passes `npm run validate-feed`, a copy is in `editions/`, and The Desk on 4321 shows the edition (no "sample" line). Snow opens three links at random to check they're the articles described.
5. Schedule it daily at the agreed time.

## After

6. Update the Sprint 1 board: S5 In progress, with "3 mornings to go". Snow checks The Desk on the next three mornings; S5 is Done when each morning has a fresh, valid edition and the links are right.
7. Write anything N9 (News) and G-8 (Games) should reuse (how the agent was created, scheduled and permitted) in `docs/notes/agent-setup.md`.
8. Update `docs/status.md` (an "S5:" line) and push.
