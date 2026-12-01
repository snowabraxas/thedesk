# Sprint 3: Games, Phase 1 (runs in parallel with Sprint 2)

**Dates:** Sat 28 Nov to Fri 11 Dec 2026, alongside Sprint 2 (News). Review with Sprint 2 on Fri 11 Dec.
**Goal:** the chessboard opens the Games desk, and Snow can play a checked puzzle every day: mini grid, nonogram or IQ patterns, with the timer, hints, the quest path and her contestant rank.
**Milestone:** M4 (Games, Phase 1). Spec: live plan > Project PRDs > Games (G1 to G12). Design: `docs/design/games/` (approved). Lotus rules: `docs/design/lotus/`.

## Working in parallel with Sprint 2

A second Claude Code session builds Games while the first finishes News (N6, N7, N9).

- **Own worktree.** Work in `~/Documents/Projects/the-desk-games`, one branch per story (`g1-engine` and so on). Never check out Games branches in the News session's folders.
- **Stay in your lane until N6 and N7 merge.** New files only: `app/desks/games/`, `server/games*.js`, `data/schema/games*`, `scripts/games*`, `test/games*`, `agents/games/`. Wiring into shared files (the server's route list, the room, `app/style.css`) is a few lines, done last in each story, after rebasing on `main`.
- **Merging.** Rebase on the latest `main`, run the full `npm test`, then merge. Merge one story at a time, and run `npm run deploy` straight after. If the other session is mid-merge or mid-deploy, wait.
- **Shared files.** `docs/status.md`: pull first, then add or replace only your own line (prefix it "Games:"). This sprint has its own Board below, so the two sessions never edit the same board.

## Board

Update a row the moment its state changes (Not started, In progress, In review, Done, Blocked), then commit and push that change on its own ("Board: G2 in review"). Owner = who moves it next.

| Story | Owner | Status | Note |
| --- | --- | --- | --- |
| G-1 Puzzle engine: make and check puzzles in code | Developer, tester | Done | Tester passed 600/600 puzzles; merged and live 28 Nov |
| G-2 Games contract: schemas and validator | Developer, tester | Done | Tester passed; merged and live 28 Nov |
| G-3 Games server routes and the puzzle bank | Developer, tester | Done | Tester passed all 10 checks; today route, spare bank and progress live 28 Nov |
| G-4 The three game windows | Designer, developer | Done | Snow approved 30 Nov (mini grid A, white); tester passed; merged and live |
| G-5 The world page and the quest path | Designer, developer | Done | Snow approved 30 Nov; tester showed every stop state; merged and live |
| G-6 Progress, rank and play modes | Designer, developer | Done | Snow approved both looks 1 Dec; live on 4321 with the look switch |
| G-7 The chessboard in the room | Designer, developer | In review | Tester passed both states in all three lights at 1440 and 390 (g7-board, cba4be4); screenshots with Snow |
| G-8 The Games agent | Snow and lead dev | In review | Code side tester-passed, merged and live 1 Dec (`npm run games:run`, `agents/games/`, recipe in `docs/notes/games-agent-setup.md`); the OpenClaw agent, its allowlist and its two jobs wait for Snow |

---

## G-1. Puzzle engine (developer, tester)

The heart of the desk, and pure logic, so it can start at once.

- A generator and a solver for each starter format: `mini-grid` (Sudoku-style, 4x4 and 6x6), `nonogram` (5x5 to 10x10) and `iq-patterns` (number and shape sequences, 3x3 matrices with one missing piece and multiple-choice answers).
- The solver counts solutions up to 2. A puzzle is kept only when the count is exactly 1. For IQ patterns, exactly one answer choice fits the rule, and the rule is stored so it can be explained.
- Difficulty 1 to 10 per format, from the measures each format has (givens, grid size, line ambiguity, rule depth). Medium is 5.
- Hints come from the solver's steps (the next forced cell, or the rule's first part), never the whole answer.
- Seeded, so the same seed makes the same puzzle.
- `npm run games:make -- --format nonogram --difficulty 5 --date 2026-12-02` writes a day's file in the contract shape (G-2). `npm run games:bank` fills a bank of at least 7 checked puzzles across the formats.

**Done when:** the tester generates 200 puzzles per format across all difficulties, and every one has exactly one solution and at least one hint.

Lead PM's note: because the code makes and checks the puzzles, the Games agent (G-8) doesn't need a model to invent them. It runs the engine, picks the format and difficulty, and writes Wila's lines. That's cheaper and more reliable than the PRD's first draft.

## G-2. Games contract (developer, tester)

- `data/schema/games.schema.json`, one board schema per format, and `progress.schema.json`, from the PRD's section 7.
- `npm run validate-games`. The validator re-runs the engine's solver on every puzzle and rejects any whose solution count isn't 1. It doesn't trust `solutions_found`. It also checks `https://`-only links, unique ids, and that `time_limit_s` and `difficulty` are in range.

**Done when:** the tester shows a valid day accepted, and a puzzle with two solutions, a wrong solution and a broken board each rejected.

## G-3. Games server routes and the puzzle bank (developer, tester)

- `GET /api/games/today`: today's `~/agent-house/desks/games/today.json` (Toronto date), and `today-long.json` on Saturday and Sunday. If today's is missing, late or invalid, serve a checked puzzle from the bank (G12) and mark it as a spare. Never a blank page.
- `GET` and `PUT /api/games/progress`: `progress.json`, saved item by item like News (N4c), so two tabs never lose each other's rounds.
- The server works out rank and XP, the level per kind, the streak, the best time per kind and badges from the history lines, so the rules live in one tested place. A clean solve (first try, no hints, within the timer) earns more than an assisted one. Only the first round of a day counts toward rank; replays are practice (G6).
- Difficulty for tomorrow (G9): the first week at 5, then one notch up after a win and one down after a miss or give-up; Friday one notch higher. Exposed so the engine and the agent can read it.

**Done when:** API tests cover the spare fallback, the weekend pair, the XP and rank rules, and state surviving a restart.

## G-4. The three game windows (designer, developer)

- Mini grid, nonogram and IQ patterns as windows, from `Puzzle.dc.html`, `Nonogram.dc.html` and `IQPatterns.dc.html`.
- Each has the visible timer (G5), hints on request with each hint recorded (G6), give up, see the answer, try again, and replay.
- Keyboard and mouse at the Mac mini; tap targets at least 44 px.

**Done when:** Snow plays each window on bank puzzles and approves the screenshots.

## G-5. The world page and the quest path (designer, developer)

- G1, G2 and G4 from the PRD, following `Chosen.dc.html` and `Quest.dc.html`: Lotus glass over the Games world plate, which follows morning, golden hour and night like the study.
- Entering shows the map: one stop per weekday, with solved stops green, today's glowing and later ones waiting. Friday is the Tower; Saturday and Sunday sit on the weekend island. Opening today's stop lays the game window and the progress panel over the scene; "See the map" brings the map back.
- Friday's long game: a run of 3 puzzles, about 25 minutes. The weekend offers a smaller game and a long game, and both count.

**Done when:** Snow approves screenshots at 1440 px in all three lights, and the tester shows every stop state.

## G-6. Progress, rank and play modes (designer, developer)

- G8: a progress panel with contestant rank and XP to the next rank, a skill level per kind, the streak, best time per kind, milestones and badges. The designer proposes the progress and milestones page first (not designed yet), and Snow approves it.
- G7: at the start of each game Snow picks Solo, With Wila (teammate tips from `wila.teammate_tips`, never the answer) or Race Wila (Wila's progress bar, paced by `wila.race_pace_s`).

**Done when:** Snow approves the design, then plays a round in each mode.

## G-7. The chessboard in the room (designer, developer, after N6 and N7 merge)

- G11: the chessboard hotspot opens Games, and shows whether today's game is waiting or done, in every light and at 390 px, using N6's phone layout.

**Done when:** the tester shows both states in morning, golden hour and night.

## G-8. The Games agent (Snow and the lead dev, after S5)

- Write `agents/games/AGENTS.md` from the PRD's section 6, updated for G-1: the agent runs `npm run games:make` with the format and difficulty it picks (no repeat of yesterday's kind), keeps the bank at 7 or more, runs `npm run validate-games` until it says valid, and writes Wila's nudge, teammate tips and race pace.
- Create the OpenClaw `games` agent and schedule it daily at 5:00 Toronto time; on Thursday night it also builds Friday's long game.
- G10: Wila sends the morning nudge on Discord. Reuse whatever S5 and N9 settle for agent-to-Wila messages.

**Done when:** three mornings in a row, a fresh checked game is waiting and Wila's nudge arrives.
