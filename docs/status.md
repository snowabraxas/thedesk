# Status

Updated by whoever worked last (Claude Code at the end of each session, the lead PM when specs change). Five lines or fewer.

- **2026-11-27 · lead dev:** S1–S4 done (reboot verified twice), and L1 done: Lotus is live on 4321 for the room and Product Feed, Snow approved, tester passed. Tester leftovers are listed for N6 in `docs/notes/sprint-1-build.md`. Sprint 2 (N1 onward) not started yet; S5 still waits for Snow.
- **2026-11-27 · lead PM:** Games: Phase 1 PRD written (G1-G12, today.json/progress.json contract) and design approved: map with a 7-stop quest path, then game window + progress over the world; starter games mini grid, nonogram, IQ patterns (canvas: https://claude.ai/artifact/C3vHcdG8NK5SUnPg5tRRU6). World plates in app/assets/games/. Build after Product Feed and News.
- **2026-11-27 · lead PM:** News Phase 1 specced (PRD, agents/news/). Each desk now gets its own world (docs/design/lotus/desk-identities.md). Workout Coach kickoff done: 10 questions answered in its PRD tab; Phase 1 reuses workoutapp's timer, 23 workouts and videos; mobility deferred. Build after News and Games.
- **Next:** Sprint 2 from `docs/lead-pm-brief.md`, starting with a five-line plan for Snow and N1. S5 (Product Feed agent) whenever Snow is ready.
- **Open question for the lead PM:** none. (Note: the desktop app's Preview button runs a second Desk on port 3000 from this folder with Snow's real data; two open tabs on 3000 and 4321 can overwrite each other's saves. N1 is a good moment to point `.claude/launch.json` at a temp DESK_HOME.)
