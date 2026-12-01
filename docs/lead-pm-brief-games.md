# Lead PM brief: Games build (second session)

From the lead PM, 28 Nov 2026. This session builds Games while the other session finishes News. Start it with: "Read docs/lead-pm-brief-games.md and do it."

1. **Commit the lead PM's uncommitted work on `main` first.** In `~/Documents/Projects/the-desk`, pull, then commit and push everything the lead PM left uncommitted: changes under `docs/` (Games design, Sprint 3, discovery board, Lotus and status edits, this brief), `agents/workout/`, `docs/design/worlds/` and `app/assets/workout-*.webp`. Leave the `Claude outputs/` folder out and add it to `.gitignore`. If the News session has uncommitted work in that folder, don't touch it.
   Then set up your own worktree: `git worktree add ../the-desk-games main` (or reuse it if it exists), and work there.
2. **Read** CLAUDE.md, `docs/sprints/sprint-3-games.md` (especially "Working in parallel with Sprint 2"), `docs/design/games/README.md` and `docs/design/lotus/`.
3. **Give Snow a five-line plan,** then build G-1 to G-6 in order with the designer, developer and tester. G-1 to G-3 need no design decisions, so start there.
4. **Keep the Sprint 3 board current** the moment a story changes state, and push that change on its own.
5. **Get Snow's OK** before any visual change lands and before the progress page design is built. Show her the game windows after G-4 and the world page after G-5.
6. **Wait** for N6 and N7 to merge before G-7, and for S5 before G-8.
7. **End every session** by updating your "Games:" line in `docs/status.md`, then push.
