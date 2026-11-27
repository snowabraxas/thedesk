# Sprint 2: build decisions (lead dev)

Technical notes for the team. Snow doesn't need to read this.

## N1. Live copy separate from work in progress

### The problem

Through Sprint 1 the always-on service ran `node server/index.js` from the main checkout in `~/Documents/Projects/the-desk`. Checking out a story branch there changed Snow's live Desk: `app/` on the next reload, `server/` on the next restart. Story work had to live in separate worktrees to stay safe.

### Layout

```
~/Documents/Projects/the-desk/   the main checkout: where you work, merge and run npm run deploy
~/Documents/Projects/the-desk-*  story worktrees (n1-live-copy, n2-news-contract, ...)
~/the-desk-live/                 the live copy: a git worktree of the same repo, detached HEAD at
                                 a commit of main, plus node_modules (prod only) and .deployed.json
~/the-desk-live.staging/         only while a deploy installs packages: npm ci runs here, never in
                                 the live copy; removed when the deploy ends
~/agent-house/                   Snow's data and the service log (unchanged)
~/Library/LaunchAgents/local.thedesk.server.plist
                                 WorkingDirectory and server/index.js now point into ~/the-desk-live
```

- **Why `~/the-desk-live`.** Outside `~/Documents`, so macOS privacy never has a say over the code the service runs. Outside `~/agent-house`, so the desk agents (which write there) can't touch the code. The sprint doc's example was `~/agent-house/the-desk-live`; the lead dev chose `~/the-desk-live` for that second reason.
- **Why a worktree.** It shares the repo's objects and refs, so deploying is a `git checkout`, with no clone, no fetch and no network. Being detached, it never holds a branch, so `main` stays free to be checked out in the main checkout.
- **Where the path lives.** `resolveLiveDir()` in `server/config.js`. `DESK_LIVE_DIR` overrides it (tests and dry runs only).
- **`.deployed.json`** (in the live copy, gitignored): `{ sha, shortSha, subject, ref, deployedAt }`. Written by deploy, read by the server at start and by `service:status` (`server/deployed.js` checks the sha and strips control characters before anything prints it).

### How `npm run deploy` works (`scripts/deploy.js`)

Run it from your work folder (any checkout of the repo except the live copy). It always takes the local `refs/heads/main`, resolved once to a sha at the start, never the working tree. Pushing to GitHub doesn't matter to it. Every check comes before any change.

1. **Checks.**
   - Run from the live copy itself, it says "Run npm run deploy from your work folder (…), not from the live copy." It refuses a live path that is the work folder or sits inside it.
   - A staging folder left by an interrupted run is removed, but only if it holds nothing beyond `package.json`, `package-lock.json`, `node_modules` and `node_modules.old`. Otherwise it refuses and leaves the folder alone. A `node_modules.old` in it always goes back into the live copy first, replacing whatever `node_modules` is there: it only exists between a deploy's swap and that deploy's end, so it holds the packages of the last finished deploy.
   - **The rollback target is the last finished deploy** (N1c): the commit in `.deployed.json`, not whatever HEAD is. A deploy cut off after its checkout (Ctrl+C during the load check, a crash, a rollback whose checkout failed) leaves HEAD on a commit that never went live; deploy says so ("An earlier deploy was cut off: the live copy holds …, but the last deploy that finished is …") and every rollback goes to the recorded commit. In that state the packages are reinstalled unless they were just restored from `node_modules.old`, and the code is load-checked before it can go live, even when nothing else changed.
   - It reads main's sha and subject. It notes, without stopping, when the folder you ran it from is on another branch or has uncommitted changes. Neither is deployed.
   - If the live copy exists, it must be a worktree of this repo (same `--git-common-dir`, top level is the folder itself), and `git status --porcelain -- . ':!/.deployed.json*'` must be empty. `.deployed.json` and its temp file are deploy's own, and an older commit's `.gitignore` may not list them, so a hand checkout to a pre-N1 commit doesn't block the repair. A dirty copy is refused: it lists up to 10 lines and suggests `git -C <live> stash --include-untracked`.
   - Leftover `<live>/.deployed.json.tmp-*` files from an interrupted run are removed. If tidying up after an interrupted run fails, deploy stops with a plain message and changes nothing.
2. **Packages first, outside the live copy.** This step runs only when one of these holds:
   - it's a new copy;
   - `node_modules` is missing;
   - `node_modules` is incomplete (a name in the live `package.json` "dependencies" has no `node_modules/<name>/package.json`, the same test the install guard uses);
   - no deploy is recorded;
   - `git diff --quiet <last deployed> <new> -- package-lock.json` says the lockfile changed. The base is the sha in `.deployed.json`: the last deploy that went all the way through, whose packages are the ones in the live copy;
   - or the live copy's server doesn't load (`loadCheck()`, the same check as the install guard): every file is there but, say, ajv can't find `fast-deep-equal`.

   When it runs:
   - `git show <sha>:package.json` and `<sha>:package-lock.json` are written into `<live>.staging`, and `npm ci --omit=dev` runs there. It uses the npm next to Homebrew node, gets the same cleaned environment as git, and has a hard 10-minute limit (see `runCommand`). On failure deploy shows npm's `npm error code` line, the cause lines after it and the log path, not the usage text.
   - npm 11 empties `node_modules` before it installs, so it never runs in the live copy. If it fails, or the commit has no lockfile, deploy removes the staging folder and stops. The live copy's code, packages and `.deployed.json` are exactly as they were, so a launchd restart, a login or a reboot still runs the old, working version.
3. **Move the live copy.** No live copy yet: `git -C <repo> worktree add --detach <live> <sha>`. Otherwise `git -C <live> checkout --quiet --detach <sha>`, or nothing if it's already there. git can fail after it has moved HEAD (a post-checkout hook that exits 1), so on failure deploy asks where HEAD is:
   - at the target: it carries on with the swap and shows git's message as a warning;
   - anywhere else: it rolls back (see below);
   - then it removes the staging folder and stops, showing git's `fatal:` line.
4. **Swap the packages in.** Two renames on the same disk: `<live>/node_modules` to `<live>.staging/node_modules.old`, then `<live>.staging/node_modules` to `<live>/node_modules`. The old packages stay in the staging folder until the new code has passed step 5; then the folder is removed.
   - Whether there is an old `node_modules` is checked with `lstat`, so a symlink (dangling or not) is moved aside too. `.gitignore` says `node_modules` without the trailing slash, so such a link doesn't make the live copy look dirty.
   - The old copy goes into the staging folder, not the live copy, so an interrupted swap never leaves untracked files in the live copy.
   - If the second rename fails, deploy rolls back. No restart, no new `.deployed.json`.
   - If the staging folder can't be removed after a good swap, deploy warns, then still records and restarts. The next run tidies the folder away.
5. **Check that the new code loads** (N1b). Whenever the commit or the packages changed, `loadCheck` runs on the live copy, the same check as the install guard, with the service's own environment.
   - If the new code doesn't load (a broken import, a package missing from the committed lockfile), deploy rolls back, records nothing, skips the restart and exits 1: "The new code doesn't load, so it wasn't put live: <error>".
   - **Rolling back** (`rollBack()`, used by all three failures above):
     - the packages this run moved aside go back from the staging folder;
     - the last finished deploy's commit is checked out (judged by HEAD afterwards, not by git's exit code);
     - then the restored state is load-checked.
   - The message names the commit the copy actually holds: "The live copy is back on 1a2b3c4 (the last deploy that finished) with its packages, and it loads." If it doesn't load, it says so plainly: "The live copy holds …, but it doesn't load (…). The Desk keeps running in memory, but it can't start again (after a crash, a login or a reboot) until a deploy works."
   - The running Desk keeps the last good version, and a later launchd start runs that version too.
6. **Record it.** `.deployed.json` is written (temp file and rename) only now, so it only ever names a commit whose packages are in and whose code loads. A deploy that changed nothing (same commit, no install) leaves it as it was, deploy time included.
7. **Restart.** It reads the installed plist's `WorkingDirectory`. Not installed, or not the live copy: it stops (exit 1) and says to run `npm run service:install` once. With a fake HOME (see "The real launchd service is shared" below) it stops before the restart with that reason; the live copy is ready but nothing touches launchd. Otherwise it calls `restart()` from `scripts/service.js` (`launchctl kickstart -k`, or bootstrap if it was stopped), uses the same health check (`/api/feed` within 15 s, log tail on failure), and ends with one line: `The Desk is live at http://localhost:4321 on main @ 1a2b3c4 "Subject"`.

git always runs with `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_COMMON_DIR`, `GIT_OBJECT_DIRECTORY`, `GIT_ALTERNATE_OBJECT_DIRECTORIES`, `GIT_CONFIG_PARAMETERS` (and `GIT_CONFIG_COUNT/KEY_n/VALUE_n`, `GIT_NAMESPACE`, `GIT_PREFIX`) removed (`gitEnv()`). If deploy is ever started from a git hook, `git -C <live>` still means the live copy.

`--dry-run` runs only read-only git (`log`, `rev-parse`, `status --no-optional-locks`, `diff`, `worktree list`) and prints each step in the order above, with its exact command. It changes nothing, and it stops where the real run would refuse.

Packages are installed from `package.json` and the lockfile alone, so a lifecycle script in our own `package.json` (`prepare`, `postinstall`) would run without the source next to it. There are none today. Add one only with that in mind.

Between the checkout and the restart (a few seconds) the running server already serves the new `app/` files from disk. Harmless for now. If a story ever needs both halves to change at once, deploy into a fresh folder and swap the folder instead.

**After deploying, reload any open Desk pages** (the Claude app's pane and any browser tab): a page keeps running the code it loaded. Since N4 the server merges every save, so a page from before a deploy can't lose data, but it only gets new behaviour once reloaded.

**To undo a bad deploy:** `git revert` the commit on main, then `npm run deploy`. Avoid checking out an old commit in the live copy by hand: `.deployed.json` would no longer match it.

**What no code can cover: `kill -9` of deploy itself** (or a power cut) part way through. Nothing runs to roll back. The live copy may be left on a commit that never went live, with the old packages in `<live>.staging/node_modules.old`, while the running Desk carries on in memory. The next `npm run deploy` recovers: it puts those packages back, notices HEAD isn't the recorded commit, and rolls back to it if the new attempt fails. Until then, a launchd restart would run the unverified code. A Ctrl+C or SIGTERM to deploy is handled differently: the signal reaches the command it is running, and deploy then stops without its own rollback, which the next deploy does the same way. (Trapping signals during steps 2 to 4 to roll back on the spot is possible, but not done.)

### `service:install` and `service:status`

- `serviceConfig()` takes `runDir` (default: the live copy) instead of the old `repoRoot`. The plist is otherwise unchanged: same label, RunAtLoad, KeepAlive, ThrottleInterval 10, PATH, `DESK_HOME=~/agent-house`, `PORT=4321`, `DESK_LOG`, `DESK_SERVICE=1`, same log path.
- `install` refuses, changing nothing and calling no launchctl (so the running service is left alone), unless the live copy is fully deployed (`liveCopyState()`):
  - no `<live>/server/index.js`: "The live copy isn't there yet … run npm run deploy first".
  - Otherwise, any of these: no `node_modules`; a package from the live `package.json` "dependencies" missing (`node_modules is incomplete (no ajv)`); no readable `package.json` or `.deployed.json`; `git -C <live> rev-parse HEAD` (with `gitEnv`) not equal to the sha in `.deployed.json` ("it holds 1a2b3c4, but the last deploy that finished was main @ 9f8e7d6 …"); changes of its own (the same `git status` as deploy, e.g. `D server/feed.js`).
  - When all of that holds, the load check must pass. A child `node --input-type=module -e …`, run in the live copy, imports `server/index.js` and exits. It uses the service's node and its environment from the plist (`cfg.env` plus `HOME`), not the caller's, so a `NODE_PATH` or `NODE_OPTIONS` in the shell can't make it pass when the service would crash. Importing it doesn't start the server: it only listens when it is the program node was started with, and `test/server.test.js` holds it to that. This catches a missing package of a package (ajv without `fast-deep-equal`) or a module that throws: "its server doesn't load: Error: Cannot find module 'fast-deep-equal'".
  - The message is "The live copy isn't fully deployed yet (<dir>: <problems>), so nothing was changed. Run npm run deploy until it finishes (it repairs this, or says what to do)". Deploy reinstalls on the same package and load checks, so it repairs whatever the guard refuses, except changes of its own, which deploy refuses with the stash hint.

  The dry run says which at the top. It runs only read-only commands: `git rev-parse`, `git status` and the load check.
- `runCommand` (spawn-based) takes `cwd`, `timeoutMs`, `graceMs` and `env`.
  - The command runs in its own process group (`detached: true`). Every stop goes to the whole group (`process.kill(-pid, …)`), so nothing it started survives a timeout.
  - Because the group no longer gets the terminal's Ctrl+C, one shared process-level handler (installed while any command runs, with a set of the running groups, so no MaxListenersExceededWarning) handles SIGINT, SIGTERM, SIGHUP and SIGQUIT:
    - it passes the signal that arrived on to every group: SIGINT stays SIGINT, which npm obeys;
    - it waits up to `SIGNAL_WAIT_MS` (2 s) for them to exit, SIGKILLs whatever is left of each group, then re-raises the signal so the script stops the usual way;
    - from the first signal on, the process is *stopping* (N1c). `runCommand` starts nothing new and settles nothing, and the handler is never put back, so the caller can't carry on and swallow the re-raise;
    - the time limits keep running meanwhile. A second signal during the wait SIGKILLs the groups at once and re-raises.
  - The limit is hard: SIGTERM at `timeoutMs`, then SIGKILL `graceMs` (10 s) later, because npm ignores SIGTERM on a hung registry connection. It counts as timed out only if the command was still running at the deadline ("(stopped after N s: it took too long)").
  - Once the command exits, its output gets a drain of at most `min(graceMs, 2 s)`. If something it left running still holds the pipes open after that, the group is SIGKILLed (nothing else would ever stop it); the command's real exit code stands.
  - Output keeps its first and last 1 MB (`outputKeeper`), so npm's error lines at the end survive.
- `gitEnv()` and `GIT` now live in `scripts/service.js` (deploy re-exports them), so the guard and deploy share them.
- `status` shows `Runs from:` (the installed plist's WorkingDirectory) and `Deployed:` (that folder's `.deployed.json`). When the plist still points elsewhere, it says to run `service:install` (or `deploy` first, if there is no live copy).
- `service:restart` now says "Restarted with the code in ~/the-desk-live."
- The macOS-privacy hints stay, keyed on the folder the service runs from. With the live copy outside Documents they no longer appear.

### The real launchd service is shared

launchd's label `local.thedesk.server` in `gui/<uid>` is the same whatever HOME says. A run with a fake HOME that reaches the real `/bin/launchctl` acts on Snow's live service: on 27 Nov a review run restarted it (runs = 2). So:
- `launchdRefusal()` names a reason when any of these holds:
  - this is a test run (`NODE_TEST_CONTEXT` is set: `node --test` sets it, and every child inherits it);
  - the program isn't `scripts/service.js` or `scripts/deploy.js` (`process.argv[1]`, symlinks resolved; N1c). This is a belt for test runs without `NODE_TEST_CONTEXT` (`--test-isolation=none`, a test file run directly) and for any other program that imports the module;
  - HOME isn't the account's real home (`os.userInfo().homedir`);
  - no config is bound to the runner;
  - the config's home isn't the real home;
  - `DESK_LIVE_DIR` or the live copy sits outside the real home.
- `realDeps(cfg)` binds the config the run works on (`main()` in service.js passes its config, deploy passes `cfg.service`), and its runner is wrapped in `guardLaunchctl()` (N1b: an allow-list, no longer a deny-list):
  - launchctl is matched by its name, in any case. Only reading verbs (`print`, `print-disabled`, `list`, `blame`, `version`, `help`) go through when there is a reason.
  - Every other verb (`bootstrap`, `bootout`, `kickstart`, `enable`, `asuser`, `bsexec`, `submit`, `setenv`, `start`, `stop`, …) is refused with the reason, for example "HOME (…) is not your real home folder (…), so I won't touch the real launchd service (its name is shared). Use --dry-run or the test hooks."
  - A `bootstrap` is also refused unless its plist is `servicePlistPath(realHome)`.
- `service.js` `main()` refuses `install` (not `--dry-run`), `uninstall`, `start`, `stop` and `restart` up front for the same reasons. `deploy` stops before its restart.
- **Rule for tests and fake-HOME runs: inject the runner** (`deps.run`) and the rest of `deps`. Never hand `realDeps()` to code that may reach launchctl. The tests do this throughout. The tests that touch the real runner always point it at a `launchctl` path that doesn't exist, so even a broken guard could only fail with ENOENT. One of them removes `NODE_TEST_CONTEXT` for a moment to check the entry-script belt. The one test that lets a state change through the guard (with the entry standing in for `scripts/service.js`) needs the real HOME, and skips itself when HOME isn't the real home.

### Server log

- Every line starts with the local time and offset: `2026-11-28T09:14:03-05:00 The Desk is running at ...`. `createLogger()` in `server/log-file.js` stamps each line of a multi-line message (validator reasons, stack traces). Node's own crash output (an uncaught exception) is still unstamped. launchd's next start line dates it.
- At start, in the live copy: `The Desk: this is main @ 1a2b3c4 "Subject", deployed <time>`.
- SIGTERM (launchd stop, logout, shutdown) or SIGINT (Ctrl+C): `The Desk is stopping (SIGTERM)`, close, exit 0. A second signal while stopping ends it at once. A reboot now reads as a "stopping" line followed by a "running at" line after login.

### Preview button (port 3000)

`.claude/launch.json` ran `npm run dev` from the main checkout, against Snow's real `~/agent-house`. It now runs `npm run preview`, which is `PORT=3000 DESK_HOME=.desk-preview node --watch server/index.js`. That folder is gitignored and starts empty (sample edition, no reads), so a preview tab can't overwrite Snow's saves. The configuration keeps the name `dev`, so the desktop app's button still finds it.

### Tests

- `test/deploy.test.js`: real git on small temp repos. Their git runs with every inherited `GIT_*` variable removed, plus `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1`, so no hooks, no signing, and no hook-exported `GIT_DIR` pointing at the real repo.
  - npm, launchctl, lsof and the health check are fakes. The fake npm empties `node_modules` first, as npm 11 does.
  - Covers: the first deploy (service not moved, not installed, already moved; npm failing leaves no live copy); the happy path; lockfile changed (npm in staging before the checkout, old `node_modules` swapped out) or not; `node_modules` missing; no deploy recorded; already on main; uncommitted work and story branches never going live.
  - Refusals: a dirty live copy (nothing staged), a foreign folder or repo at the live path, running from the live copy, a live path in the work folder, no main, a commit with no lockfile.
  - Failures and leftovers: npm failing (live copy's commit, packages and record untouched, no restart) and the retry after it; a leftover staging folder removed, a foreign one left alone; the restart failing.
  - Also: git and npm getting the cleaned environment, and dry runs that only read.
  - Round three: `node_modules` incomplete (repaired); a symlinked `node_modules` (dangling or not) moved aside; the second rename failing (old packages and commit put back); a leftover `node_modules.old` restored before cleanup (and the dry run judging those packages); npm's code and cause lines shown, not usage; git's `fatal:` line shown when `worktree add` fails on a hand-deleted live copy; an unchanged deploy keeping `.deployed.json` byte for byte; the repo's `.gitignore` rules.
  - One test drives a stand-in `npm` shell script through the real `runCommand`: it must run in `<live>.staging`, never the work folder.
- Closing round: `runCommand` with a background grandchild (done in 0.5 s, exit 0), the hard stop reaching the whole group (an orphan `sleep` that ignores SIGTERM is gone), Ctrl+C on the script stopping its command, long output keeping start and end. Plus `launchdRefusal` and `guardLaunchctl` cases, the guarded real runner under a fake HOME, `main()` refusing state-changing commands, the guard on a dirty copy and a server that doesn't load, `loadCheck` for real (a missing `fast-deep-equal`, and this repo), and deploy on:
  - a post-checkout hook that fails after the move;
  - a checkout that lands elsewhere, or doesn't move;
  - a server that doesn't load (repaired);
  - a pre-N1 `.gitignore`;
  - leftover temp files;
  - staging cleanup failing after a swap, or at the start;
  - a fake HOME at restart.
- `test/service.test.js`: the plist points at the live copy; install refuses without it, without `node_modules` or without a readable `.deployed.json` (no launchctl at all); an old plist from the work folder gets moved; status shows the folder and deployed commit. `runCommand` is tested for real: it runs in the given `cwd`, a `timeoutMs` stops a long child, a child that ignores SIGTERM is SIGKILLed after the grace period (and is gone afterwards), and `env` is passed. The guard is tested on every half-deployed state: no or incomplete `node_modules`, no `package.json`, no or broken `.deployed.json`, a stale `.deployed.json` (HEAD differs) and an unreadable HEAD. Assertions check the actual work-folder path, not the word "Documents", so a `TMPDIR` containing "Documents" passes.
- `test/server.test.js` and `test/log-file.test.js`: timestamps (winter, summer, the local day, offsets east and on the half hour), every line stamped, the stopping line on SIGTERM and SIGINT with exit 0, the deployed line at start. `test/deployed.test.js`: reading and cleaning `.deployed.json`. `test/preview.test.js`: the preview script and `launch.json`.
- N1c tests:
  - deploys after one was cut off: after its swap, with main still broken (the old packages come back, rollback to the record); after its checkout, then a good commit (reinstall, goes live); in a packages-only deploy (old packages back, no reinstall);
  - a rollback whose checkout fails (said plainly: the copy can't start again), with the next deploy still going back to the record, not to HEAD;
  - after a signal the caller can't carry on (two commands, one finishing during the wait), a second signal stops everything at once, and the group still holding the pipes is killed when the drain ends;
  - the entry-script belt.

  Mutation checks: rolling back to HEAD fails 2 deploy tests; settling while stopping fails the carry-on test; without the belt, 2 guard tests fail.
- N1b: deploy putting the old commit (and the old packages, from staging) back when the new code doesn't load. That covers a broken import in a fake world, and for real an import of a package nobody installed, plus a first deploy that records nothing. The load check runs between the checkout and the restart, with the service's environment (a real `NODE_OPTIONS` preload doesn't count). The guard's allow-list, any-case matching, test-run and no-config refusals, the bootstrap plist rule and `realDeps(cfg)`. Signal forwarding: SIGINT, SIGHUP and SIGQUIT reach the command as themselves; a command that ignores SIGINT is SIGKILLed after about 2 s with no orphan; 15 commands at once share one handler per signal. Mutation checks: without the load check after the swap 5 deploy tests fail; with the old deny-list 2 guard tests fail.
- Scratch servers in this story used ports 4399–4404 with `DESK_HOME` under `.tmp-*/` (gitignored). Dry runs used a fake `HOME` outside the repo: deploy refuses a live path inside the checkout.

### One-time cutover (lead dev, with Snow's OK)

Done on 27 Nov 2026 at 13:42: the service runs from `/Users/snow/the-desk-live`, the done-when check gave 404, and the next two deploys (Board: N1 done, then N3) each restarted in about a second. The steps stay here for reference and for the rollback.

Snow's OK is needed because this reinstalls the always-on service. Expect about two seconds when 4321 doesn't answer. Her data in `~/agent-house` is untouched.

1. **Record the rollback point, then merge.** In `~/Documents/Projects/the-desk`, with `git status` clean and on `main`:
   ```
   # main before N1, kept outside the repo for a rollback; only while N1 isn't merged yet
   git merge-base --is-ancestor n1-live-copy main || git rev-parse main > ~/the-desk-pre-n1.sha
   git merge --no-ff --no-edit n1-live-copy && npm test
   ```
   Until step 5 the service still runs from this folder, now on N1's code (`app/` is unchanged by N1, so 4321 looks the same).
2. **Look first:** `npm run deploy -- --dry-run`. It should plan `npm ci --omit=dev` in `/Users/snow/the-desk-live.staging`, then `git worktree add --detach /Users/snow/the-desk-live <sha>`, the swap, and `.deployed.json`. Then it stops because the service "still runs from /Users/snow/Documents/Projects/the-desk".
3. **Make the live copy:** `npm run deploy`. It installs the packages beside the live copy, makes `~/the-desk-live`, swaps them in and records the commit. Then it stops (exit 1 is expected here) with "Run npm run service:install once to move the service to the live copy." If npm fails, nothing is made. Fix it and run it again.
4. **Look first:** `npm run service:install -- --dry-run`. Check that the line "The service will run The Desk from the live copy: …" names `/Users/snow/the-desk-live, main @ <sha>`, and that the plist's `WorkingDirectory` and `server/index.js` are inside `/Users/snow/the-desk-live`.
5. **Move the service:** `npm run service:install`. It writes the new plist, boots out the old service, starts the new one, and waits for `OK: The Desk is running at http://localhost:4321`.
6. **Check:**
   - `npm run service:status`: `Runs from: /Users/snow/the-desk-live`, `Deployed: main @ <sha> ...`, `Answers: yes`, and no "still runs from" warning.
   - `grep -E 'running at|this is main' ~/agent-house/logs/the-desk.log | tail -n 2`: timestamped `running at` and `this is main @ <sha>` lines.
   - **The story's "done when", part 1: work in the work folder no longer reaches 4321.** Under Sprint 1 this check gives 200, because the service served `app/` straight from this folder. After N1 it must give 404. The file is never committed; delete it straight away:
     ```
     cd ~/Documents/Projects/the-desk
     echo 'N1 check' > app/n1-check.txt
     curl -s -o /dev/null -w '%{http_code}\n' http://localhost:4321/n1-check.txt   # must be 404 (Sprint 1: 200)
     rm app/n1-check.txt && git status --short                                     # nothing left over
     npm run service:status                         # Runs from: /Users/snow/the-desk-live, Deployed: main @ <sha>
     PID=$(lsof -nP -iTCP:4321 -sTCP:LISTEN -t)
     lsof -a -p "$PID" -d cwd -Fn | grep '^n'       # n/Users/snow/the-desk-live
     ```
   - **Part 2: `npm run deploy` brings it up to date.** Commit the board update ("Board: N1 done") on `main` as usual, then `npm run deploy`. It should say "Moving the live copy from <old> to <new>…", restart, and end with `The Desk is live at http://localhost:4321 on main @ <new sha> "Board: N1 done"`. `service:status` then shows that sha. The log shows `The Desk is stopping (SIGTERM)` followed by a new `running at` and `this is main @ <new sha>`.
7. Nothing else to commit (`.deployed.json` lives only in the live copy). Update `docs/status.md` as usual, then `npm run deploy` again if you like (a deploy that changes nothing keeps `.deployed.json` as it is). Keep `~/the-desk-pre-n1.sha` until N1 has run a few days, then delete it.

**Afterwards:** merge to main, then `npm run deploy`. That's the whole release. Don't delete `~/the-desk-live` by hand. If it ever has to go, run `npm run service:uninstall`, then `git worktree remove ~/the-desk-live`. If it was deleted anyway, `git worktree prune` before the next deploy.

**Rollback** (only if the cutover fails, with Snow's OK). Neither way switches branches in the main checkout.

- **The rollback point** is main before the N1 merge, in `~/the-desk-pre-n1.sha` (step 1). If that file is gone, use the merge's first parent: `git rev-parse "$(git log --merges --first-parent --grep='n1-live-copy' -1 --format=%H main)^1" > ~/the-desk-pre-n1.sha`. Don't use a later sha: anything after the merge contains N1, and its install would just put the service back on the live copy.
- **Quick: run the pre-N1 code from its own folder.** Sprint 1's `service:install` points the service at whatever folder it runs from, so give it a detached worktree of that commit, outside `~/Documents` (not `/tmp`, which macOS empties on restart). One chained block, so any failed check stops it:
  ```
  cd ~/Documents/Projects/the-desk && PRE=$(cat ~/the-desk-pre-n1.sha) && git worktree add --detach ~/the-desk-rollback "$PRE" && test -f ~/the-desk-rollback/server/index.js && test ! -e ~/the-desk-rollback/scripts/deploy.js && cd ~/the-desk-rollback && npm ci --omit=dev && npm run service:install
  ```
  (`test ! -e …/scripts/deploy.js` proves it is pre-N1 code: deploy.js only exists with N1.) Check:
  - `npm run service:status` says it runs and answers. It must NOT show `Runs from: /Users/snow/the-desk-live`: Sprint 1's status has no "Runs from" line at all.
  - `plutil -extract WorkingDirectory raw ~/Library/LaunchAgents/local.thedesk.server.plist` prints `/Users/snow/the-desk-rollback`.
  - `lsof -a -p "$(lsof -nP -iTCP:4321 -sTCP:LISTEN -t)" -d cwd -Fn` shows `n/Users/snow/the-desk-rollback`.

  `main` keeps N1. To return to the live copy after a fix: merge it, then redo the cutover from step 2 (keeping `~/the-desk-pre-n1.sha`), and finally `git worktree remove ~/the-desk-rollback`.
- **Withdraw N1 from main:** on `main` in the work folder, `git revert --no-edit -m 1 <merge sha>`, then `npm run service:install` (the Sprint 1 version runs the service from the work folder again, with the old branch-switching problem). The same checks apply, with the work folder in place of `~/the-desk-rollback`. To bring N1 back later, `git revert --no-edit <that revert's sha>`, then redo the cutover from step 2, keeping `~/the-desk-pre-n1.sha`.
- In both cases `~/the-desk-live` stays but is unused. Remove it with `git worktree remove ~/the-desk-live` once it's no longer needed.

## N2. News contract: schemas and validator

**Files.** `data/schema/news.schema.json` (the morning edition) and `data/schema/breaking.schema.json` (one breaking story), JSON Schema 2020-12. `server/news-schema.js` is the validator, shared by `npm run validate-news` now and by the server from N3. `server/schema-common.js` holds what Product Feed and News share (ajv setup, error wording, file reading, date and link checks); `server/feed-schema.js` now uses it, with Product Feed's messages unchanged except for the stricter link rules from the review (below). Fixtures for tests and N3: `test/fixtures/news/news.json` (3 stories, 2 on the shelf, every region and kind) and `test/fixtures/news/breaking.json`. Paths: `newsDir`, `newsPath`, `breakingPath` in `server/config.js`.

**The schemas.**
- Edition: `desk` is `"news"`, `edition` is `YYYY-MM-DD`, `stories` 0 to 3, `more` 0 to 7. `desk`, `edition` and `stories` are required; `note` (max 300) and `more` are optional and mean `""` and `[]` when absent, the same way Product Feed treats `note`.
- Story (`$defs/story`): `id` (`^[A-Za-z0-9_-]{1,40}$`, safe as a state key or DOM id), `rank` (integer from 1), `headline` 160, `summary` 700, `why` 300, `skeptic` 500 (each must have a non-space character, pattern `\S`), `date` (`""` or `YYYY-MM-DD`), `region` and `kind` enums, `sources` 2 to 8 of `{ name (max 80, not blank), url (^https://) }`. Every field is required, `rank` included, so a breaking story really is "the same shape".
- Breaking: `"$ref": "news.schema.json#/$defs/story"` plus a required `at`. The validator registers the edition schema with ajv first so the reference resolves. `at` is ISO 8601 with a timezone (`Z` or `±HH:MM`); seconds and fractions are optional. ajv-formats isn't installed (strict mode refuses `format` without it), so `at` uses a pattern, and `schema-common.js` exports the same regex (`DATE_TIME_PARTS`); a test keeps them identical.
- `additionalProperties: true`, as in `feed.schema.json`: an agent that adds a field (a tag, an author on a source) shouldn't take the desk down for the day, and the page only ever renders the fields it knows, as escaped text. It's written out on the edition, story, source and breaking objects so the agent reading the schema sees it.

**Rules on top of the schema** (in `news-schema.js`, checked only on values that passed their pattern, so each value gets one line):
- fewer than 3 `stories` needs a `note` that isn't blank: `note: must say why there are fewer than 3 stories (stories has 2)`. 0 stories with a note is allowed.
- ids are unique across `stories` and `more`, ranks unique across the whole edition: `more[1].id: duplicate id "s2" (also used by stories[1])`.
- `edition` and story `date` are real calendar days; `at` is a real moment (hours 0-23, minutes and seconds 0-59, offset at most 14:59).
- links are whole `https://` links (they parse, name a site, no spaces, backslashes or hidden characters) that open the site they show, with no user name or password before the site name, and a story never lists the same page twice (see the review fixes below). `https://user@host/`, `https://:pw@host/` and even an empty `https://@host/` are refused; an `@` later in the link (`/@snow`, `?by=a@b`) is fine. The message shows the link as `https://***@host/...`, so a password never reaches the terminal or `the-desk.log`.
- Error wording comes from `schema-common.js`: lists say what they hold (`stories[1].sources: needs at least 2 sources (has 1)`, `stories: can have at most 3 stories (has 4); the top 3 go in stories, up to 7 more in more`), enums list the allowed values, and untrusted values are quoted with controls and invisible characters escaped and cut at 60 characters. At most 100 problems are listed per file.

**Product Feed follow-up from Sprint 1.** The same user-name/password rule now applies to Product Feed article links (`isHttpsLink` refuses them too). Tests in `test/feed-schema.test.js`. The front end's own `safeUrl` in `app/lib.js` still allows user info; the server never serves such a link now, but N4 could tighten `safeUrl` to match for defence in depth.

**`sample`.** Same as Product Feed: only The Desk may mark an edition as a sample. The schema doesn't fail a file because of a `sample` key (extra keys are allowed); `checkNewsFile`, `checkBreakingFile` and `checkNewsDeskFile` return a valid file with `sample` removed (`withoutSample` in `schema-common.js`). N3's loader should use those results, then add `sample: true` only to its own fallback (N7's sample edition).

**CLI.** `npm run validate-news [file ...]`, in the style of `validate-feed`. `breaking.json` is checked against the breaking schema, and its failure header says `(checked as a breaking story)`; `news.json`, or any file in an `editions/` folder, is an edition; any other file is a breaking story unless it has a `stories` key. With no file it checks `$DESK_HOME/desks/news/news.json`, and `breaking.json` there when it exists. One file: prints `valid` (exit 0) or `invalid: <path>` and each reason (exit 1). Several files: `valid: <path>` per good file, and exit 1 if any failed. Relative paths are taken from where the command was typed, even through `npm run` (INIT_CWD). Up to 20 reasons per file are shown, then "…and N more" ("at least N" when the validator stopped at 100). An unknown option prints the usage and exits 1. It sets `process.exitCode` rather than calling `process.exit()`, so a long report always finishes writing to a pipe. `npm run validate-feed` is unchanged.

**Review fixes, round 1 (after the tester passed N2).** Each has tests. Items 4, 6 and 7 were refined in round 2 below.
1. File kind: the name decides first. `breaking.json` is a breaking story; `news.json`, or any file whose folder is `editions/`, is an edition; any other file is a breaking story unless it has a `stories` key. `at` no longer decides, so the CLI and `checkNewsFile` (what the server uses) agree on an edition with an extra `at`, and a breaking draft missing `at` is told `breaking: missing required field "at"`.
2. Repeated links: a story may not list the same page twice, compared as `new URL(u).href` without the `#fragment` (so capitals in the site, `:443` or a bare `/` don't make a new page): `stories[0].sources[1].url: same link as sources[0]; a story needs 2 different sources`. Only links that passed the link checks are compared, so a bad link gets one line.
3. Sources cap: `maxItems` stays 8; the brief (step 7) and the schema description now both say at least 2, at most 8, keep the 8 strongest, and the too-many message ends "keep the 8 strongest". A test reads both files.
4. Passwords: user info is checked before anything else about a link. `hideUserInfo` reads a link the way the WHATWG parser does (drops tabs and newlines, skips any run of `/` and `\` after the scheme, any scheme or none), in linear time, and every quoted link goes through it, including the schema's `^https://` message (any field named `url`). Empty user info like `https:///@host` is refused.
5. Runaway files: `schemaErrors` de-duplicates with a Set and stops at 100 lines, and both validators return at most 100 (`MAX_ERRORS`). Before ajv runs, any list over 50 items (`GUARD_ITEMS`: stories, more, a story's sources, breaking sources, Product Feed articles and themes) is refused with one line, and nothing else is checked. `more` with 100,000 `{}` now takes under a millisecond (3,000 took 845 ms before). So the guard matches the contract, `feed.schema.json` now caps `themes` at 50 (the sample has 6). A single article's `themes` list isn't guarded: checking it is linear (250,000 entries take about 50 ms) and the output is capped.
6. Lookalike sites: the site as written must be plain ASCII letters, digits, dots and dashes (`xn--` punycode is fine), equal (ignoring case) to `new URL(u).hostname`, and not an IP address (v4 or v6). That refuses slash lookalikes (U+2215, U+2044), fullwidth and mixed-script names, percent-encoding, and numeric forms like `0x7f.1` or `2130706433`, with the message `must name its site in plain letters, digits, dots and dashes (xn-- for other alphabets), not as an IP address`. This tightens Product Feed too: `https://bücher.de/` is now refused (write `https://xn--bcher-kva.de/`). A backslash anywhere in a link is refused (browsers read it as `/`).
7. Hidden characters: `show()` and `plain()` escape C1 controls, DEL and the invisible or direction-changing characters (U+061C, U+200B to U+200F, U+2028 to U+202E, U+2060 to U+2069, U+FEFF), and links containing any of them are refused.
8. `withoutSample` lives only in `schema-common.js`; `server/feed.js` imports it.

**Review fixes, round 2 (after the re-check).** Each has tests.
1. Hiding passwords anywhere: `show()` now hides user info in every quoted value, anywhere in it. The value is split at `/`, `?` and `#` (never at `\`, which can be part of a user name, as in `ssh://git:hunt\er2@host`), and in each piece everything before its last `@` becomes `***`. That covers a link after invisible characters, `Source: https://u:p@x.com`, a second link, and any field. I split on fewer characters than the review suggested (not on spaces, quotes or brackets), because the URL parser keeps those inside user info (`https://user:p w@host`), so splitting there could print part of a password. Over-hiding inside an error message is fine (`?by=a@b` shows as `?***@b`). `hasUserInfo` still uses the exact URL-parser reading to decide whether a link is refused. V8's quoted snippet is dropped from "not valid JSON (...)" messages (`not valid JSON (Unexpected token 'h')`).
2. Article themes: `feed.schema.json` caps `articles[].themes` at 10 with `uniqueItems`, and the guard refuses an over-50 list before ajv runs (250,000 themes: instant). A repeated theme reads `articles[1].themes: lists "evals" twice (items 0 and 2)`.
3. Invisible characters by Unicode property: escaping, the link check and the blank-text check use `[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]` (tag characters, soft hyphen, invisible operators, variation selectors, Hangul fillers). Escapes go by code point (`\u00ad`, `\u{e0041}`). `cut()` counts code points, so no lone surrogates. Both CLIs print paths through `plain()`.
4. `linkKey` keeps route fragments (`#/...`, `#!...`), and drops `utm_*` parameters, an empty `?`, and a trailing dot on the site. Other parameters keep their order.
5. `localhost`, `*.localhost` and one-word site names (no dot) are refused with the site message, which now reads `must name a public site like example.com in plain letters, digits, dots, dashes or underscores (xn-- for other alphabets), not localhost or an IP address`.
6. Underscores in site names (`my_bucket.s3.amazonaws.com`) and an empty port (`example.com:/x`) are accepted; the written name must still equal `url.hostname`, and the IP check still runs.
7. A backslash or hidden character in a link gets its own message: `must not contain a backslash or hidden characters`. Spaces keep the "whole link ... no spaces" message.
8. The 51+ cutoff lines carry the same hint as the normal messages: `(keep the 8 strongest)` for sources, `(leave the weakest out)` for more, `(the top 3 go in stories, up to 7 more in more)` for stories.
9. A News text field (headline, summary, why, skeptic, source name) made only of invisible characters counts as empty: the schema pattern is now `VISIBLE_CHAR_PATTERN` from `schema-common.js`, and a test keeps them identical. A note made only of invisible characters doesn't explain fewer than 3 stories.
10. Brief step 7 says what `id`, `rank` (1 to 10) and `note` hold; the schema now caps `rank` at 10 to match.

**Review fixes, round 3 (closing check).** Each has tests.
1. A password with a raw `/`, `?` or `#` is hidden too: `hideUserInfo` now hides everything from just after the first `//` (or from the start, when no `//` comes before it) to the last `@` in the value. So `https://AKIA...:wJal.../K7MD.../bPx...@bucket.example.com/report` prints as `https://***@bucket.example.com/report`, and `admin:p/w@corp` as `***@corp`. That replaces round 2's split-into-pieces rule. It over-hides more (`https://example.com/@snow` shows as `https://***@snow`), which is fine in a message, and it's linear. Detection is unchanged: to the URL parser such a link isn't user info (a raw `/` ends the site part), so it fails as a broken link, still with the password hidden.
2. Blank-looking text counts as empty: `VISIBLE_CHAR_PATTERN` (identical in the schema and the code) also excludes `\p{M}` (combining marks alone, U+16FE4), `\p{Co}` (private use), U+2800 braille blank, U+1D159 null notehead and the Hangul fillers U+3164, U+FFA0, U+115F, U+1160.
3. `state-store.js` builds its "not valid JSON" message with `jsonErrorText` (shared with `readJsonFile`: no quoted snippet, user info hidden, escaped), so a corrupt `state.json` can't put control bytes or a password in `the-desk.log`. The raw BOM in its regex is now an escape.
4. `validate-news` prints an unknown option through `plain()`.
5. The hidden-character link message ends `(percent-encode them, e.g. %E2%80%8C)`.
6. `validateFeed` on a file whose `desk` is `"news"` starts with `this looks like a News file: run npm run validate-news`, and, the other way round, `validateNews` on a `"product-feed"` file starts with `this looks like a Product Feed file: run npm run validate-feed`.

**Worth knowing (for S5).** These review rounds tightened the Product Feed contract too, so the Product Feed agent's brief should say:
- Article links: no user name or password; the site written in plain ASCII (other alphabets as `xn--` punycode); no IP addresses, `localhost` or one-word sites; no backslashes, spaces or hidden characters (percent-encode them).
- `themes` at most 50; each article's `themes` at most 10, each listed once.
- The sample feed (`prototype/feed.json`) passes all of these.

**For N3 and later.**
- Story ids repeat every day (`s1` each morning), so N3's read state should key stories by edition and id (for example `2026-12-07/s1`), and a breaking story by its `at`.
- N3 decides "breaking is from today" from `at`; every accepted form parses with `Date.parse`.
- `agents/news/AGENTS.md` step 9 and the breaking section now give the real command. N9 should pin the folder the agent runs it from (likely N1's main-only live copy).

## N3. News server routes

**Routes** (all JSON, `Cache-Control: no-store`, refused with 403 unless the Host is `localhost:<port>` or `127.0.0.1:<port>`, like every route):

| Route | Answer |
| --- | --- |
| `GET /api/news` | The morning edition. `X-Desk-News-Source`: `live`, `last-good`, `edition:<YYYY-MM-DD.json>` or `sample`. HEAD too; other methods 405. |
| `GET /api/breaking` | `{"breaking": <story with at>}` when `desks/news/breaking.json` is valid and its `at` falls on today in Toronto, else `{"breaking": null}`. Never 404 or 500 for a missing or broken file. |
| `GET` / `PUT /api/news/state` | Snow's News state in `desks/news/state.json`. |
| `GET /api/feed`, `GET` / `PUT /api/state` | Product Feed, unchanged (`X-Desk-Feed-Source` keeps its values). |

**Fallback order, both desks** (`server/edition-loader.js`, used by `feed.js` and `news.js`):
1. `live`: the agent's `news.json` / `feed.json`, when it passes the contract (`checkNewsFile` / `checkFeedFile`).
2. `last-good`: the last valid live file this server served. In memory, and on disk as `last-good.json` next to the live file. After a restart it's read from disk and checked against the contract again; a damaged one is logged once per change and skipped.
3. `edition:<file>`: the newest valid `editions/YYYY-MM-DD.json`, by the date in the name. Other names (`latest.json`, `.bak`, a folder) are ignored; invalid files are logged once per change and skipped. Only the newest 60 dated names are looked at (`MAX_EDITION_FILES`, two months of mornings), with one info line while there are more. **It wins over last-good when its `edition` date is later** (the `edition` inside, compared with last-good's), so an old `last-good.json` never hides a newer edition the agent archived; on the same date, last-good (what Snow was shown) stays.
4. `sample`: News `data/samples/news.sample.json`, Product Feed `prototype/feed.json`, with `"sample": true` added by the server. Every agent file (live, last-good, editions, breaking) comes back without a `sample` key.

As in Sprint 1, a file is re-read only when its stat changes, and each change is logged once (an invalid live file names what is shown instead). Log lines quote agent values only through the `schema-common.js` helpers. While the live file is broken, each request also lists `editions/` (one readdir plus at most 60 stats), since a newer archived edition can now replace last-good.

**Files The Desk writes into `desks/news/`** (and the same two into `desks/product-feed/`):
- `last-good.json`: a byte-for-byte copy of the live file as it was read and checked (`readJsonFile` now returns the bytes; `checkNewsFile` and `checkFeedFile` pass them through on a valid file). So it's exactly as big as a file that passed the 1 MB limit, and keeps the agent's formatting (BOM, tabs, CRLF). Any `sample` key in it is dropped again when it's read back. Written whenever a valid live file is served and `last-good.json` doesn't already hold those exact bytes. That covers a new edition and also a `last-good.json` deleted or damaged while the live file stayed the same; a request costs one extra stat. Atomic (temp file `.last-good.json.<random>.tmp` in the same folder, fsync, rename, folder fsync: `server/atomic-file.js`, shared with the state store), one write at a time, mode 0600. A failed write is logged once per change (`couldn't keep a copy of the <date> edition in .../last-good.json (ENOSPC)`) and the live edition is still served. The sample is never written there.
- `state.json`: on `PUT /api/news/state`.
- Never `news.json`, `breaking.json` or `editions/`: those are the agent's. N9's brief could say "leave `last-good.json` and `state.json` alone".

This closes the Sprint 1 follow-up: a restart with a bad `feed.json` and no `editions/` now shows the last good edition, not the sample.

**Breaking: "today in Toronto".** `Date.parse(at)` (every form the contract accepts parses), then the calendar day of that moment in `America/Toronto` (`Intl.DateTimeFormat`, so the machine's `TZ` doesn't matter; a test runs it under UTC, Asia/Tokyo, Pacific/Kiritimati and Pacific/Pago_Pago), compared with today's Toronto day. So `2026-12-08T01:30:00+09:00` is today on 7 Dec in Toronto, `2026-12-07T02:00:00Z` is yesterday evening there, and anything dated tomorrow or later is not shown. Missing, old or future files are silent; an invalid one is logged once per change. Yesterday's story stops showing at Toronto midnight without the file changing. `createServer({ now })` sets the clock for tests.

**State** (`server/state-store.js`). `createStateStore(deskHome, desk)` now takes the desk name and saves to `desks/<desk>/state.json`; Product Feed and News share the same code (1 MB cap, 415 unless `application/json`, 400 for a non-object or a known key with the wrong shape, unknown keys kept, atomic queued writes, and `GET` answers 500 and leaves the file alone when it's not a JSON object, so the page knows not to save over it). `/api/state` is unchanged. The rules per desk are in `STATE_RULES`; `checkState(value, desk = 'product-feed')`.

News keys:
- `read`: `{ "<edition>/<story id>": time }`, for example `{ "2026-12-07/s1": "2026-12-07T13:05:00.000Z" }`. Keys must be a real date, `/`, and a story id (`[A-Za-z0-9_-]{1,40}`), because ids repeat every morning.
- `dismissed`: `{ "<breaking at>": time }`, keyed by the breaking story's `at` exactly as served.
- `shelfOpen`: `true` or `false`.
- A time is an ISO date-time with a timezone (what `toISOString()` gives) or a number (`Date.now()`).
- Error answers name the problem: `read keys must be "<edition>/<story id>", like "2026-12-07/s1" (got "s1")`, `read["2026-12-07/s1"] must be an ISO time or a number`, `shelfOpen must be true or false`.
- XP and the streak stay in Product Feed's state: N4 awards them with `PUT /api/state`.

**Sample edition** (`data/samples/news.sample.json`, for N4's screenshots and N7). Edition `2026-12-07`, empty note, 3 stories and 7 on the shelf, ranks 1 to 10, every region and kind. The top 3 and five shelf headlines are the approved design's; every headline starts with `[Sample]`, actors are generic, and every source is a section or home page from `agents/news/sources.yaml` (no invented article links, no person's blog). `data/samples/breaking.sample.json` is a valid `[Sample]` breaking story (`at` 2026-12-07 12:04 Toronto) for screenshots and tests only: the server never reads it. To show the banner on a test Desk, copy it to `$DESK_HOME/desks/news/breaking.json` with `at` set to today. Tests check both pass the contract and the rules above.

**Review fixes (after the tester passed N3).** Each has tests.
1. A newer valid file in `editions/` wins over an older `last-good.json` (by `edition` date), for News and Product Feed, after a restart and in memory alike.
2. `last-good.json` is the live file's exact bytes, not `JSON.stringify(value, null, 2)`: pretty-printing a valid file near the 1 MB cap could push it over, so it would fail to save or be refused after a restart. `readJsonFile` also refuses a file that grew past the cap between its stat and its read.
3. `editions/`: only the newest 60 dated names are looked at, and the cache is pruned with a Set (was `names.includes()` in a loop).
4. Two regexes held a raw U+FEFF; they're escapes now, and a test scans `server/`, `scripts/`, `app/` and `test/` for raw control or invisible characters.

**Tests.** `test/news.test.js` (loader fallbacks, last-good writes and restarts, editions by name, the sample, once-per-change logging, Toronto dates, breaking, News state rules, the sample's content) and new blocks in `test/api.test.js` (each route over HTTP, restarts, 1 MB cap, corrupt state on disk, the Host check on every new route, security headers) and `test/feed.test.js` (Product Feed's last-good on disk).

## N4. The News desk page (logic; the designer styles it next)

**Files.** `app/news-lib.js` (pure logic: the view model, story keys, labels, Wila's line, the greeting and edition date, the breaking rule, the XP-once rule, `tvSignals` for N5), `app/news-html.js` (the markup, as pure functions of the view model, so tests can feed it hostile editions), `app/news.js` (fetches, keeps the News state, wires the buttons). `app/app.js` only gained the route, the TV hotspot and one `createNewsPage(...)` call. The `#news` section is in `app/index.html`; a short plain CSS block (`.n*` classes, reusing the feed's `fwrap`, `rail`, `capsule`, `mentor`, `card`) is at the end of the desk styles in `app/style.css`. Tests: `test/news-lib.test.js`, new checks in `test/app.test.js` and `test/lib.test.js`.

**Routing.** `#news` is routed like `#feed` (`DESK_VIEWS` in `app.js`); the back link is `href="#"`. OBJECTS entries now open a desk with `go: 'feed'` / `go: 'news'` (was `open: true`), through `openDesk(desk)`: same 750 ms zoom, and `#frame[data-zoom=news]` moves the zoom's `transform-origin` to the TV. The backdrop gets `data-view="news"`: the same plates, cropped to the TV corner, with the feed's extra veil in morning and golden light. Entering `#news` again later fetches the edition and breaking story again (a failed fetch keeps what was showing), so an always-open Desk picks up the 5:30 edition.

**Loading.** `app.js` waits for both states and both editions (`Promise.all([loadState(), loadFeed(), news.load()])`) before drawing anything that depends on state; before that the News page shows only the greeting. `createStateClient` (in `lib.js`) now takes `normalize` and `empty` as well as `url`, so News uses `/api/news/state` with `normalizeNewsState` / `blankNewsState`; its contract is unchanged (no save until the first GET worked, debounced single PUT, gentle toast and 15 s retries on failure, keepalive flush on `pagehide`). Product Feed still uses `/api/state` with the defaults.

**The view model** (`buildNewsView(news, state)`): `top` (at most 3) and `more` (at most 7) in rank order (a story without a usable rank goes last); each card's number is its position (1, 2, 3), not its `rank`, so an edition ranked 1, 2, 4 still reads 1, 2, 3. Region labels: us United States, china China, eu European Union, global Global, other Elsewhere (unknown means other); kinds capitalised. Reading time: words in headline, summary, why and skeptic at 200 a minute, rounded up, at least 1; Wila's total is the sum of the cards' minutes so the numbers agree. Glance: stories is top plus shelf; **sources counts different source names** (ignoring case), not source entries, so TechCrunch cited five times counts once (the sample has 10 stories and 9 sources); regions in a fixed order with a `share` of the largest for the bar; kinds by count. Text is collapsed to one line; only strings and numbers count as text.

**Wila's line.** "Three stories today, about 3 minutes." → "Two left, about 2 minutes." → "All three read. You're up to date." ("No top stories in this edition." when there are none). The agent's `note`, when not blank, shows under the capsule as "Note from the News desk: …". Greeting by Toronto hour: morning 5 to 11, afternoon 12 to 16, evening 17 to 23, "Hello, Snow" overnight. The date line is "Monday 7 December · Morning edition", plus "Sample stories" when the server sent `sample: true`.

**State and XP.**
- `read`: `"<edition>/<id>"` → `Date.now()` (`"<edition>/sample-<id>"` for The Desk's sample edition: see review fix 2). `storyKey` returns null for a key the server would refuse (and the card then has no Mark read button), because one refused key would make every later PUT fail with a 400. For the same reason `normalizeNewsState` drops `read`, `dismissed` and `awarded` entries the server would refuse, and keeps unknown keys.
- `awarded`: `"<edition>/<id>"` → time, the stories already paid. `toggleRead` pays `READ_XP` (10) only the first time a key is read; un-marking and re-marking never pays twice, and neither does a reload. The pay goes through `app.js`'s `award(10, 'story read')`, so XP, level, the streak's day and the toast are exactly the feed's, saved in Product Feed's state. It pays only when both states can be saved (`canAward: store.canSave && feedStore.canSave`); otherwise the story is marked read but neither paid nor recorded.
- `shelfOpen`: saved on every toggle; closed by default. Which shelf items are opened is not saved.
- `dismissed`: `dismissed[at] = Date.now()`, keyed by `at` exactly as served. `isBreakingVisible` also needs a real `at` and a headline.

**Safe links and markup.** `safeUrl` in `lib.js` now follows the server's N2 rules (https only, no user info even empty, plain ASCII site equal to `URL.hostname`, no IP, localhost or one-word site, no spaces, backslashes or hidden characters); a test runs both on the same list of links, and every link in the Product Feed sample still passes. A source whose link fails shows its name as plain text; a missing name shows "Source N", never the link. Every agent value in `news-html.js` goes through `esc()`; attributes only hold our own values (positions like `t0` and `m3`, ids built from them, region keys from the fixed list, numbers, escaped safe links). Links carry `target="_blank" rel="noopener noreferrer"` and a visually hidden "(opens in a new tab)". A test parses every tag the hostile edition produces and allows only our tags and attributes; `news.js` sets `innerHTML` only from `news-html.js` (a test checks each assignment).

**Accessibility now.** One `h1` (visually the greeting, read as "News: Good afternoon, Snow"), `h2` for Breaking, the top stories, More stories (the shelf's button sits inside its `h2`, with `aria-expanded` and `aria-controls`) and each glance tile, `h3` for headlines. Mark read is a toggle button (`aria-pressed`, `aria-describedby` its headline). Shelf items are disclosure buttons. Dismissing the banner moves focus to the top stories heading; redraws put focus back on the button that was pressed.

**For N5.** `news.signals()` (from `createNewsPage`) returns `tvSignals(edition, breaking, state)`: `{ unread, total, breaking, sample }`, where `unread` counts top stories only. `renderRoom` doesn't use it yet; the TV's tag just says "News".

**For the designer.** The markup is plain and complete; restyle freely. Hooks: `.region-<us|china|eu|global|other>` on region tags and region bars, `.nstory.read` / `.nitem.read`, `.ab.nread.on`, `#newsRail .rb[aria-current]` (rosy brown already). Not built from version C: the rail's Past editions, Sources and Lenses icons (not in Phase 1), and the "paywalls" number (we don't know it). Copy you may want to change: the greeting hours, Wila's lines, "Note from the News desk", "No top stories yet".

**Follow-up.** `read` and `awarded` each gain up to 10 entries a day (about 30 bytes each), so reading every story fills roughly 220 KB a year of the 1 MB state cap. Pruning entries older than a few months would be safe (those editions don't come back); not done yet.

**Review fixes (after Snow's OK and the tester's pass).** Each has tests.
1. **Two tabs: nothing lost, nothing paid twice.** Snow keeps The Desk open in the Claude app's pane and in a browser; each tab loads both states and every save sends the whole state, so a tab that loaded earlier used to write back old values. (A first fix merged on the client, with a GET before each PUT; the final check showed it still lost data on page close and in races, so it was replaced by the design below.)
   - **The server merges every save** (`server/state-store.js`). Inside the queued write it reads `state.json` as it is now and folds the incoming state into it (`mergeIncoming`), so no other save can land between the read and the write, and it covers every client: the page-close flush, a GET/PUT race, and old tabs still running main's code. `awarded` (both desks) and `dismissed` (News) are unions; `badges` a union keeping the earliest time; `days` a union, sorted, the last 120. `xp` is a counter: the page sends `_sync: { xp: <the XP it last synced> }` (checked, never saved), and the server stores `current + max(0, sent - base)`, so a stale tab adds only its own XP and XP never goes down through a save; a page that sends no base gets `max(current, sent)`. A file that can't be read answers 500 and is left alone (it isn't saved over); a merged state over 1 MB answers 413. Validation is unchanged, plus `_sync` and News `awarded` (story keys).
   - **Folders, saved items, notes, reads and the shelf stay last-save-wins between tabs.** A stale tab saving them writes its own copy. The reloads below make that rare; a read undone this way is never paid again.
   - **The client** (`createStateClient` in `lib.js`): no GET before a PUT, and nothing is awaited between taking the state and sending it, so there's no moment when a change is neither waiting nor on its way. `counters: ['xp']` (Product Feed) adds `_sync` and moves the base to what was sent once the PUT lands (never backwards, as two replies can arrive in either order; a page-close flush while a PUT is out counts from that PUT). `reload(apply)` hands over the fresh state only when nothing is waiting to be saved and no PUT is out, checked in the same instant it applies, so a change made while the GET was out is never replaced. `flushOnExit` sends nothing after a failed read and keeps the change waiting. `peek()` reads without changing anything. A client whose first GET failed still never reads, reloads or saves.
   - **Stale tabs catch up before they act.** A tab can't be clicked before it is shown or focused, so `visibilitychange` (to visible), window `focus`, and opening `#feed` or `#news` reload both states when idle and redraw if something changed (not while a folder is being renamed or the notes drawer is open). Before paying, `readStory` / `readArticle` still check the server's `awarded` with `peek()` and reload Product Feed's state alongside, so the 10 XP lands on the latest total. Mark read clicks made while a check is out are queued, not dropped.
   - **Before and after** (`.tmp-n4/scenarios.mjs`, the same scenarios against the code at b235b65 and now, each building its tabs the way its pages do): a stale tab saving a note after the other tab reached 40 XP: 15 before, 40 after. Closing a stale page: `awarded` erased on both desks and the two items paid twice (4 payments for 2) before; kept, 2 payments, after. The refresh race (Snow opens the shelf while a reload is out): lost before, kept after. A page running main's code saving after another tab paid for two articles: `awarded` gone and XP back to 15 before; both kept and 35 after. Five seeded 120-step sessions: XP short by 10 to 40 in four of five and one double payment before; exact XP and no double payment after.
   - **Tests.** `test/two-tabs.test.js` (two tabs on the real server: the stale note save, a stale tab's own XP on top, an old page lowering nothing, the page-close flush, the stale pay check, old states with no `awarded` or `dismissed`, un-marking, the refresh race, and three seeded sessions checking that XP is exactly 10 per payment, every payment is recorded and nothing is paid twice; switching the server merge off fails 9 of the 11), `test/state-merge.test.js` (the merge rules, `_sync`, 20 queued writes, 500 on a corrupt file, 413 once merged), `test/lib.test.js` (counters, reload's race, exit rules, nothing awaited before a PUT), `test/helpers/tabs.js` (tabs built as the pages build them).
2. **Sample reads have their own keys.** The sample's edition is a real day (2026-12-07) with ids s1 to s3 and m1 to m7, so reading it used to mark the agent's real stories of that day read and pay for them. A story in a `sample: true` edition is now keyed `<edition>/sample-<id>` (the server's key rule still holds; an id over 33 characters gets no key, so no Mark read, rather than a refused one), and reading it pays no XP: the toast says "Sample story: marked read, no XP." Real editions keep `<edition>/<id>`.
3. **Warm-up glow at night.** The glow's first two stops are now `.3` and `.06` (were `.36` and `.16`); the 80% stop and the keyframes are unchanged. Measured at the real viewport (a copy of `.tmp-design/audit.mjs` that doesn't stretch the page to its full height), night, glow frozen: Wila's line is 5.00 at 1440x900 (300 and 360 ms) and 4.67 / 4.61 at 1280x800 (was 4.62 to 4.64 and 4.32 to 4.33 with the old stops on the same setup). That left the darkest pixel behind "Today's top 3" at 4.45 (1440x900, night, 250 to 300 ms; 4.61 with no glow). The house rule is a strict 4.5:1 with no large-text exception, so the heading's feathered shade (`.nh2::before`) is now a touch deeper: `.46` / `.37` (was `.42` / `.34`). Softening the glow's first stop didn't help (`.25` to `.3` all gave 4.45): the heading sits at the far left of the glow, where only the `.06` second stop reaches it, and lowering that to `.04` barely passed (4.53) while changing the motion. With the deeper shade, the darkest pixel behind every text run, measured on two test Desks (a real edition with no banner, and the sample with today's breaking banner) at 1440x900 and 1280x800, glow frozen at 250, 300 and 360 ms: night 4.54 or better (the heading 4.59 to 4.60, Wila's line 4.54 to 4.75), golden 4.81 or better, morning 4.80 or better. A test keeps the shade at least that deep.
4. **Nits.** `#newsTopTitle` has `scroll-margin-top: 24px`, so the rail's "Today's edition" jump keeps its focus ring on screen. The "US and China weighted highest" hint (`#newsRegionsHint`) hides when the edition has no stories.
5. **Product Feed pays once per article** (the Sprint 1 follow-up). Its state has `awarded` too (`{ "<article id>": time }`); `toggleArticleRead` in `lib.js` pays only the first time, so un-marking and re-marking no longer pays again. A state saved before `awarded` existed counts every article already read as paid (`normalizeState` seeds `awarded` from `read` when it is missing or broken), so nothing is paid twice after the upgrade. The server's Product Feed rules now know `awarded` (must be an object; 400 otherwise); it was kept before as an unknown key. Badges are unchanged. Across tabs see fix 1: the read button goes through `readArticle`, which checks the server's `awarded` with `peek()` and reloads the state when idle before paying. Read or unread is decided at the click, so a reload landing during the check can't un-mark (the same in News's `readStory`, via `markStoryRead`). While saving is paused, an article is marked read without paying (it can't be checked).

## N4 (look). The News desk in Lotus glass (designer)

**What changed.** `app/style.css` (the News block, rewritten from version C, plus the News crop and motion next to the backdrop), `app/index.html` (the dashed Lenses circle on the rail: a `span role="img"`, not a control), `app/news-html.js` (a third glance number, regions; the no-stories copy), `app/news.js` (two copy strings). No change to what is saved, how XP works, or escaping: every agent value still goes through `esc()`, links through `safeUrl`. Product Feed and the room are pixel-identical to before (18 of 18 shots).

**Tokens.** All Lotus tokens from `tokens.json`. New one-job tints in `:root`: `--breaking-tint` (rosy-brown at .94), `--breaking-edge`, `--breaking-shadow`, `--region-us` `#CFE3E6`, `--region-china` `#F1D6D0`, `--region-global` `#ECE6DC` (EU uses `--moss-chip`, Elsewhere `--chip`), `--bar-us` `#9FD0DA` (China's bar is rosy-brown, EU's `--moss-light`, Global's beige), `--tv-glow` (rosy-light as r,g,b). No amber or yellow.

**Desk identity.** Corner: `.backdrop[data-view=news] .bd` at `max(220%,200vh)`, `95% 62%` (TV, cabinet, record player, bookshelf; the window and laptop are out of frame), `84% 66%` on a phone (TV mid-screen). Accent: rosy-brown only on the current rail circle, the progress fill, the breaking banner and China's bar; measured on the UI alone (plate swapped for a flat colour) it covers 5.4% of the 1440 first screen and 8.9 to 9.0% of the 390 first screen with a banner up, 2 to 3.5% of the whole page. Signature: the ranked edition under the rosy breaking pill. Voice: "From the News desk: …" (was "Note from the News desk"), "Today's edition hasn't landed yet. I'll tell you when it does.", no stories: "No top stories in this edition. The News desk sent it without any." / "Today's edition is still being written. Wila will let you know when it lands." (version C's late copy). Greeting hours and Wila's lines were already calm and factual; unchanged.

**The motion.** `.backdrop[data-view=news]::after`, `tvwarm` 0.9 s, once each time the desk opens (the pseudo-element is created when `data-view` becomes `news`, so a direct load of `#news` plays it too). A rosy-light radial glow opens from a thin line to the full picture behind the glass, then fades. Opacity 0 at rest, so under reduced motion (the global rule removes the animation) it never shows. Peak strength was tuned so text on glass keeps 4.5:1 even on the brightest frame (measured with the animation frozen at 360 ms). Stills: `docs/screens/news/app-news-warmup-1440-{90,360,650}ms.png`. A test checks it is under 1 s, not infinite, and invisible at rest.

**Contrast** (measured on the real pixels behind every text run: text made transparent, the page shot, the text colour composited over each background pixel, the worst pixel kept). All 86 runs (116 in the reading state) pass in morning, golden and night at 1440 and 390. Riskiest pairs, worst case:
- Rosy-ink label on a read card's skeptic box, night: 4.84 (was 4.61 before `.read .nskeptic` got a lighter tint).
- Moss-ink label on a read card's moss box, night: 4.73.
- Dark-green headline on the breaking banner, night: 5.16; "Read" 5.24.
- "Today's top 3" (beige straight on the plate), golden: 4.87 at rest, 4.23 at the warm-up peak. A feathered shade behind it (`.nh2::before`, no edge) now keeps it over 4.5 on every frame.
- "Sample stories" (rosy-light on glass), golden: 4.42 at first; now a small dark marker pill, no longer in the bottom ten.
- Rosy-light tile headings and pills on glass at the warm-up peak: 4.71 (5.0+ at rest).

**Tap targets and focus.** Every link and button in `#news` is at least 44 px (source pills went from 32 to 44, the banner's Read from 43 to 44); 15 targets on the page, 25 with the shelf open. Focus rings are `outline` 3 px + `outline-offset` 3 px with `box-shadow:none`: beige on glass, midnight on frost, dark green on the banner. Tests cover both. The house-wide `:focus-visible` (with its box-shadow) still applies on the room and Product Feed; switching those to outline-only belongs to N6.

**Phone (≤760).** The rail is the Product Feed's bottom bar (Back, Today's edition, Lenses). One column: capsule, banner, top stories, shelf, glance tiles. The banner puts its label, Read and dismiss on one row and the headline under it (only the headline moves visually; focus order is unchanged). Between 761 and 1199 the glance tiles sit two by two under the stories.

**Screenshots.** `node scripts/screens-home.js <dir>` makes a test Desk (the sample edition, plus today's breaking story at 08:30 Toronto; refuses ~/agent-house), then `DESK_HOME=<dir> PORT=4423 node server/index.js` and `node scripts/screens.js http://127.0.0.1:4423 docs/screens/news app`. The script now shoots the room, the Product Feed and the News desk in all three lights at 1440 and 390 (first screen and full page), plus News with story 1 read and the shelf open. Golden and night are shot at 16:00 and 20:30 so Wila's greeting fits the light. It answers every save itself (PUT `/api/state`, `/api/news/state`), so it never changes the Desk it looks at, and it never un-reads a story or closes a shelf that was saved open. The developer's plain-styled shots are in `docs/screens/news/before/`.

**For the developer (not done here).** Version C's "paywalls" number and "Sample numbers" caption are left out (we don't know paywalls; the capsule already says "Sample stories"). The day's edition stamp (read all 3) is a new mechanic, so it waits for a later sprint.

## N7. Sample edition and friendly states

**The sample edition** is N3's `data/samples/news.sample.json` (marked `sample: true` by the server only). N7 adds what the page says around it, and around a late, thin or unreachable edition. No new screens: one calm line inside the Lotus page, never a blank page or error text.

**Files.** `app/news-lib.js` (`editionState`, `torontoDate`, `daysBetween`, `newsSource`, `looksLikeEdition`; `newsLine(view, { today })`; the view's `thin`), `app/news-html.js` (`statusHtml`, `deskNoteHtml`, `noStoriesHtml({ note, more, shelfOpen })`, `topStoriesHtml`), `app/news.js` (reads `X-Desk-News-Source`, tracks a failed fetch, draws the states), `app/index.html` (`#newsStatus`, an id on the top stories section), `app/style.css` (the friendly-states block after the banner, and two phone lines). `scripts/screens-home.js` and `scripts/screens.js` seed and shoot each state. After the review (below): `server/news-schema.js`, `server/news.js`, `server/edition-loader.js`, `server/index.js` and `scripts/validate-news.js` for the "at most a day ahead" rule. Not touched: `app/lib.js`, `server/state-store.js`, `app/app.js`, the room styles.

**The rule** (`editionState({ news, fetchFailed, now })`, pure; every date and hour is Toronto time from the injected `now`, whatever the machine's timezone):

| State | When | On the page |
| --- | --- | --- |
| `fresh` | the edition is today's (one dated a day ahead counts as today: a clock a little ahead) | nothing extra |
| `early` | yesterday's edition, before 6:00 | Wila adds "This morning's edition lands around 5:30." (from 5:30: "This morning's edition is on its way.") |
| `late` | yesterday's edition, from 6:00 | the status panel: "**Today's edition is still being written.** Wila will let you know when it lands. Yesterday's top 3 are below in the meantime." |
| `stale` | older than yesterday, at any hour | the panel: "**No new edition since Tuesday.** Wila will let you know when one lands." The heading names the edition: "Tuesday's top 3" (2 to 6 days old), "The 19 November edition" (7 days or more; "The 24 November 2025 edition" in another year, since "Friday's" a week later would mean today). An edition dated more than a day ahead (a mistake the server now refuses) is stale too, named by its date, with the late panel. |
| `sample` | the body's `sample: true` (only that: the header decides nothing) | the "Sample stories" marker stays, and the panel: "**These are sample stories, so you can see how the desk works.** Your News agent's first edition will replace them." Reads still pay no XP. |
| `unreachable` | the last `GET /api/news` failed (network, an error status, or junk: anything but an object with a `stories` list), or there's no edition at all | the panel: "**I can't reach the News desk right now.** I'll try again when you come back." The edition that was showing stays, under its own heading. |

It also returns the heading for the top stories (`label`): "Today's top 3", "Today's top 2", "Today's top story", "Today's edition" (no top stories), and the same with "Yesterday's", a weekday, or "The 19 November edition". The panel's verb agrees ("top 3 are", "top story is", "edition is"). `today` says whether "today" wording fits, so Wila says "Three stories, about 3 minutes." over yesterday's edition (not "today"), the shelf says "· 7 more" (not "more today"), and the glance tile is "At a glance". The sample keeps "Today's top 3" and Wila's usual line: it shows how a normal morning reads.

**Thin editions.** 1 or 2 top stories (the contract then needs a `note`): the note moves from the line under the capsule into its own small frost panel above the cards, "**From the News desk:** …". 0 top stories: one frost panel with the note and, when the shelf has stories, "There are 4 more stories on the shelf." and a button, "Open More stories" ("Go to More stories" once it's open), which opens the shelf and puts focus on its button. No empty cards. An empty shelf stays hidden. A full edition's note stays where N4 put it. Breaking: the server hides yesterday's, and since the review the page hides it too once midnight passes (a tab left open).

**Fetching.** `loadEdition` reads the header through `newsSource` (only `live`, `last-good`, `edition:YYYY-MM-DD.json` or `sample`; anything else is `''`); it's shown as `#news[data-source]`, nothing more. A failure keeps `news` and `source` and sets `fetchFailed`; the error is never shown. The next ask retries (opening `#news`, coming back to the tab, the timer: see the review fixes), and the next good answer clears it. No edition at all (the first fetch failed) hides the top stories section, so no empty heading shows; "Top stories" on the rail and dismissing the banner then focus the status panel. `#news[data-state]` carries the state (our own word) for tests and screenshots.

**Accessibility.** `#newsStatus` is `role="status"` (polite, not an alert) and always in the page: empty, it's `position:absolute` with no size, so it adds no gap but stays in the accessibility tree, and a screen reader hears it fill. The icons are `aria-hidden`. Frost text (dark green, ink-muted, midnight green) is at least 4.5:1 even with the frost over black (a test computes it from the tokens). The shelf invitation is an `.ab` button, 44 px. A browser check on the seeded Desks found no link or button under 44 px at 1440 or 390, and no page errors.

**Seeing each state on purpose.** `node scripts/screens-home.js <dir> --state=<sample|fresh|late|stale|stale-week|thin-2|thin-0|unreachable> [--day=YYYY-MM-DD] [--no-breaking]` writes an edition that passes the contract (it checks), dated from `--day` (default today in Toronto), and clears an earlier run's `news.json` and `last-good.json` so states don't shadow each other (restart the server after switching). It prints the start and shoot commands. Then `DESK_HOME=<dir> PORT=<port> node server/index.js` and `node scripts/screens.js http://127.0.0.1:<port> docs/screens/n7 <label> --news-only --now=<day>T10:00:00-05:00`. `--news-only` shoots News in morning light only (first screen and full page). `--news=drops` lets the first `GET /api/news` through and answers 503 after (the edition stays); `--news=down` refuses every one (no edition). The script makes those failures itself, so they don't fail the run. The early state is the late Desk shot with `--now=<day>T05:00:00-05:00`. Shots of all ten (late, early, stale, stale-week, sample, thin-2, thin-0, unreachable, unreachable-none, fresh) at 1440 and 390 are in `docs/screens/n7/` (PNGs stay out of git).

**Tests.** `test/news-lib.test.js`: every state; midnight, 5:29/5:30, 5:59:59/6:00; both DST changes in 2026 (8 March: 6:00 is 10:00 UTC once clocks are on EDT; 1 November: 11:00 UTC, and the repeated 1:00 hour is early both times); weekday and date names, other years, thin labels and verbs; the sample at any date; unreachable with and without a kept edition; junk; the same answers under four machine timezones; Toronto's date equal to the server's; the source header and junk checks; the panels' markup (hostile notes stay text, no error words or status codes). `test/app.test.js`: the live region's place and CSS, the fetch's failure handling, frost contrast. `test/screens-home.test.js`: each `--state` loaded the way the server loads it lands in its state under the page's own `editionState`.

**Copy Snow may want to change.** The panel lines above (the late one is version C's, unchanged; the stale one is from the review); Wila's "No stories to show just now." when there's no edition; "This morning's edition is on its way."; "There are N more stories on the shelf." and "Open / Go to More stories".

**Left as is.** With no edition at all, the glance tiles still show zeros and "No stories yet" (true, and the page isn't blank). The sample's date line still reads "Monday 7 December" (its made-up date), as in the approved screens.

### N7 review fixes (after the tester passed every state)

Each has tests. `test/news-page.test.js` is new: it runs `app/news.js` itself in Node (`test/helpers/news-page.js`: a small fake DOM, a fake server, and node:test's mock clock for `Date` and `setTimeout`). Breaking the code on purpose (11 changes, one at a time: no ask in `sync`, no timer, no single flight on either side, no answer order, the sample replacing a real edition, rewriting the status on every render, no hold, no breaking-day check, no focus return) fails at least one test each.

1. **No false "late" in the morning (was the blocker).** A tab left open overnight used to turn "late" on focus without asking the server, even when the 5:30 edition had landed.
   - `sync()` asks the server for the edition (and breaking) before it says anything new, whenever `shouldAskServer` is true: the state would change, the edition isn't today's, the last fetch failed, or it's the sample or unreachable. It always reloads breaking.
   - `render()` also never claims a state the clock alone moved it to. If today's edition became yesterday's at midnight, or early became late at 6:00, since the server last answered, the page keeps the last answered state until the server is asked (`shownStateNow`). This matters because `route()` calls `render()` before `refresh()`: opening the desk at 7:00 with last night's data used to flash, and read out, "late" for a moment.
   - **A timer while `#news` is on screen.** `nextCheckAt(now)` gives the next of midnight and 5:30, 5:35 … 6:30 (Toronto; `CHECK_TIMES`). It is computed from the wall clock, so redraws don't push it back, and it is right on both DST days. The timer wakes at least every 10 minutes to read the wall clock (a sleeping Mac holds timers back), refreshes only once a check time has passed, and stops when Snow leaves the desk; opening it again starts it over.
   - **One request at a time.** `refresh` and the edition-plus-breaking request (`askServer`) are each `singleFlight`: a second call while one is out gets the same one. Answers carry a number (`answerOrder`), and an answer older than one already used is dropped (`isNewest`).
2. **"I'll try again when you come back" is now true.** Coming back to the tab (`sync`) retries after a 500, a network failure or junk, and recovers when the desk answers again. Tests cover all three, plus the error text never reaching the page.
3. **Editions dated in the future.** On the page, only one day ahead counts as today. Further ahead is stale and named by its date ("The 29 November edition").
   - `validateNews(news, { today })` refuses an `edition` more than `MAX_DAYS_AHEAD` (1) day after today in Toronto: `edition: must be the date of the morning it's for, at most a day after today in Toronto (got "2026-12-09"; today is 2026-12-07)`. Without `today` the rule is skipped, so the validator stays a pure function. `checkNewsFile` and `checkNewsDeskFile` pass `today` through.
   - The server always gives it. `createNewsLoader(home, { now })` gets the clock from `createServer` and uses it for live, last-good and `editions/`, so a typo is never served and never becomes last-good.
   - `watchedFile` and `createEditionLoader` take a `checkKey` (News: today's date), so a refused file is checked again the next day without a restart.
   - `npm run validate-news` uses the real Toronto date (`DESK_TODAY=YYYY-MM-DD` overrides it, for tests). The API and CLI tests run on the fixtures' clock (7 December 2026).
   - The sample isn't checked (it never was; only agent files are).
4. **The status region is written only when its words change**, so clicks don't read it out again (a browser check counted 0 rewrites over two shelf clicks). It's in the accessibility tree before its first words: when the page has just come on screen (a `MutationObserver` on `#news[hidden]` notices when it leaves), the panel is filled but held with `.nstatus.nhold .nstate{visibility:hidden}` for 150 ms (`STATUS_REVEAL_MS`), then shown. Its place is kept, so nothing jumps. In Chrome the accessibility tree reads `status` (empty) while held, then `status > paragraph` with the words: an addition inside a live region, which is announced. Each opening of the desk reads it once; clicks never do. `scripts/screens.js` waits for the hold to end before shooting.
5. **Contrast of the heading** ("Yesterday's top 3" beside its final "3", night, 1440, over the banner): 3.62 at rest and 3.45 with the glow frozen at 300 ms. The worst pixel was the top right of the "3", past the shade's .37 hold. `.nh2::before` now reaches 56 px past the words (was 44) and holds `.42` out to 78% (was `.37` to 62%), with `.5` at the centre (was `.46`). Measured on real pixels (a copy of N4's audit: text made transparent, the text colour composited over every background pixel, the worst kept; real viewport so the glow is sized right):
   - Late Desk (banner up): night 4.94 at rest and 4.77 to 4.78 with the glow frozen at 250, 300 and 360 ms (1440); golden 5.93 and up; morning 7.37 and up; at 390, 7.58 and up.
   - "The 19 November edition": 6.03 and up. "Today's top 3": 6.02 and up.
   - Side by side at night, the deeper shade still reads as shadow, not a panel.
6. **Nits.**
   - A sample answer after a real edition keeps the real one (`keepEdition`), so the page goes late or stale and never says "first edition" once a real one was seen.
   - "Sample" is the body's `sample: true` only; `editionState` no longer takes `source`.
   - Breaking is reloaded on every `sync()`, and `isBreakingToday` hides a story whose `at` isn't today in Toronto (banner and `signals()` for the TV).
   - Stale wording: "**No new edition since Thursday.** Wila will let you know when one lands." ("since 19 November", "since 24 November 2025").
   - Focus returns to "Open More stories" after a redraw (`sameControl`).
   - The status panel's focus ring has its radius (24 px, `--radius-md` on a phone).
   - The rail's button is "Top stories".
   - Hover tints: the banner's Read link now lightens on hover (`rgba(255,255,255,.32)`; dark text on a darker tint was 4.47 to 4.49, now 7.36 to 7.42). The shelf pill now darkens (`rgba(10,51,35,.3)`; beige on the lighter `.24` white was 3.98 to 4.93, five of twelve readings under 4.5; now 8.74 to 10.70). Both were measured on the late and thin-0 Desks in all three lights at 1440 and 390.

**Worth knowing for N9.** The agent brief could say that `edition` is the date of the morning the edition is for, in Toronto; the validator now refuses one more than a day ahead.
