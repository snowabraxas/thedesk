# News: code brings the stories, the agent brings the thinking

**Proposal from the lead dev, 1 Dec 2026, at Snow's request.** For the lead PM to accept, change or reject. Nothing is built yet. Three independent reviewers checked this draft against the code, the project rules and the numbers; their fixes are folded in.

- **Source review:** `docs/notes/news-sources-review.md`
- **Draft source list:** `docs/proposals/news-sources.draft.yaml` (a starting list; the review is the spec for each source)

## Snow's ask

News should come in every morning without depending on the News agent. Code should collect from reputable AI and tech sources, filter, check and select. The agent is there for insight: analysis, the skeptic's view, answering her questions.

A dashboard comes later. News grows into a macro-level research and analysis tool, using TheFrameshift-Intelligence's collections as the reference (main AI + XR, VC, China, signal detector) but not its content funnel. The Desk does no content automation.

## How it works today

The News page fills only when the News agent (N9, not built) writes `news.json`; until then it shows sample stories. The contract requires a summary, a "why it matters", a skeptic's view, a region and a kind on every story, so today only a writer can produce an edition.

## The proposal: three layers

1. **Collector (plain code).**
   - **Reads:** the approved source list. Each source has a bucket, an outlet, a tier, a role, a free status and a freshness window. The window is 36 hours by default; critics, weekly writers and policy newsletters get 8 to 16 days.
   - **Fetches:** https only, on every redirect hop. Today's Product Feed fetcher misses an https-to-http hop, and arXiv does exactly that, so this gets fixed for both desks.
   - **Keeps:** the first sighting of every item in a dated archive (`~/agent-house/desks/news/items/YYYY-MM-DD.jsonl`), so the Phase 3 dashboard has history from day one. That's about 0.2 to 0.6 GB a year, three quarters of it arXiv and SEC entries. It stores titles, links, dates and short excerpts, not full articles.
   - **Daytime runs:** a few short runs during the day only add to the archive and flag breaking candidates. They never rewrite the morning edition, so Snow's reads, XP and the analysis stay attached to the right stories.
2. **Editor (plain code, finished by 5:30 so the N7 states stay true).**
   - **Groups** items about the same story. We test this first on 2 or 3 hand-sorted days from the archive, with a pass mark: no wrong merges in the top 3, and most real pairs found.
   - **Two showable sources:** each story needs at least 2 free links from 2 independent outlets. Outlets with one owner count once; for example, KrASIA and 36Kr English (sister sites), or CNBC's two feeds. Rewrites of one press release count once. Metered and paywalled outlets can raise a story's rank but are never shown and never count toward the 2.
   - **Ranks** by tier × freshness × independent outlets × region weight (US and China highest). A company's own post is the original claim, not a boost. A Chinese lab's own release (its model page on Hugging Face, free and showable) plus one outlet qualifies, so China isn't starved by having fewer outlets.
   - **Drops repeats:** stories already shown in the last 7 days don't come back unless something new happened, such as a new primary source or a deal or rule after a launch.
   - **Sets region and kind** from the story's words, using the source's region hint where it has one.
   - **Writes** `news.json`, the copy in `editions/`, and Wila's line in `brief.txt`. On a quiet day it writes a plain note itself, for example "only 2 stories had two independent free sources today". The validator gates the edition as today.

   So an edition arrives every morning with no Claude involved.
3. **News agent (OpenClaw, Claude).**
   - **Writes:** a separate `analysis.json` with a summary in its own words, why it matters and the skeptic's view. Later: the deep cut, the lenses, hypotheses tested against what would disprove them, and answers to Snow's questions. It is checked like `news.json` and tied to that morning's edition; story ids come from each story's lead link, so yesterday's analysis can never land on today's story.
   - **On the page:** analysis shows when it's there and is left out when it isn't.
   - **The login:** CLAUDE.md requires a capped API key, but OpenClaw holds Snow's subscription token today (her 1 Dec decision, an open question for the lead PM). Layers 1 and 2 don't need Claude at all, so they can ship either way.

**What code can and can't check.**
- **It can check:** for most sources, who published (approved list only), when, that the link opens, and how many independent outlets carry the story.
- **Free or not:** that's known per source. A free source only needs its link to open; a mostly-free one needs a per-post check with its own rule (Substack's paid flag, The Decoder's paywall label); a metered or paywalled one is never shown.
- **Unknowns:** a link code can't check is never shown, and a date it can't confirm is left empty.
- **It can't check:** whether a claim is true, or why it matters. That stays with the agent and Snow.

## The sources

**What was reviewed:** 86 entries from Snow's new list, Frameshift's four configs and the Desk's starter list. Six reviewers opened real articles, a skeptic tried to save every drop, and a critic looked for gaps.

**Results:**
- **63 work today:** 30 as they are, 33 with a fixed URL or a filter. The Guardian blocks our honest feed reader and works only after decision 6.
- **11 on watch:** low value, rarely updated, or waiting on something.
- **11 dropped:** dead, duplicated, off topic, or behind a bot wall. The skeptic found working alternatives for 3.
- **Of the 75 kept:** 53 are free and 13 mostly free. Four are metered (MIT Technology Review, The Verge, Wired, SCMP), four paywalled (Bloomberg, The Information, SemiAnalysis, Exponential View), and The Guardian is unknown because it blocks us.

**Weak spots:**
- **China primary sources:** no Chinese lab has a feed. The fix for lab releases is each lab's model list on Hugging Face (Qwen, DeepSeek, Moonshot, Zhipu, MiniMax). Chinese regulators are still uncovered: no feed was found.
- **Policy:** US, EU, UK and Canada.
- **Measured critics.**
- **Data-center power and buildout.**
- **Markets.**

**Additions:** the critic proposed 10, each working on 1 Dec. Among them: US export-control rules (Federal Register, BIS), Canada's ISED news, CSET, Transformer, AI as Normal Technology and DatacenterDynamics.

**Phase 1 coverage:** China sources feed the edition from day one. Only the deal tables (VC) and trend counts (signal) wait for the Phase 3 dashboard; what shows is decided by each story's region and kind, not by which bucket its source sits in.

## What this changes in the plan

- **PRD §4, Phase 1:** "written each morning by the News agent" becomes "assembled each morning by code; the News agent adds the analysis when it runs".
- **PRD §6:** the job splits. Collector and editor are code; analysis, breaking confirmation and Q&A are the agent's. The edition needs no Claude.
- **PRD §7:**
  - `news.json` keeps headline, region, kind and sources.
  - `summary`, `why` and `skeptic` become optional there and live in `analysis.json` (new schema, validator kind and server route).
  - The breaking file keeps its own shape.
  - The `items/` archive is new.
- **Sources:** the PRD says the lead PM picks the sources. Snow has now supplied a list, and the draft above is the reviewed version.
- **Sprint:** N9 becomes three stories:
  - **N9a:** shared fetch upgrades, the news sources file, per-source adapters and filters, and the archive.
  - **N9b:** the editor, the contract change, the page showing analysis only when present, and the updated sample and late wording. That wording still says the agent writes the edition.
  - **N9c:** the News agent's analysis.

  Cards without analysis are a visual change, so the designer shows Snow screenshots before it lands.
- **Approvals Snow gives before anything runs on its own:**
  - the collector and editor jobs: when and where they run;
  - the new OpenClaw agent and its allowlist;
  - the path for Wila's breaking message (Hermes);
  - pulling any new local model.

## Decisions for Snow (or the lead PM)

1. **Summary when the agent hasn't run.**
   - (a) None: headline, outlets and links only, the safest.
   - (b) Product Feed's local model, labelled and checked so it can't copy long phrases or add names and numbers that aren't in the source. That model has invented endings before.
   - (c) At most 15 quoted words of the source's own text.

   Raw feed text as the summary is off the table: it copies publishers' prose. I'd start with (a).
2. **The skeptic's view when the agent hasn't run.** Today every story must carry one. Without the agent there's none, unless code attaches a related piece from the critics sources or keeps one shelf slot for the best critic piece. I'd do both.
3. **Breaking when the agent hasn't run.**
   - (a) Code shows the banner on its own for a very strong signal (for example, 5 or more independent free outlets within 3 hours); only Wila's message waits for the agent.
   - (b) Breaking always waits for the agent.

   I'd pick (a).
4. **Paywalled and metered outlets as rank-only signals, never shown:** yes or no?
5. **The archive:** keep it forever?
6. **Two blocked or gated sources:**
   - **The Guardian** blocks our honest feed reader. Options: Snow registers its free API key herself (kept in `.env`, never in git, and its non-commercial terms checked), or skip it. New Scientist blocks us too and is already dropped.
   - **SEC filings** need a contact email in our User-Agent. It stays disabled until Snow picks an address.
