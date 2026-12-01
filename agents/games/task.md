Today is {{date}} (Toronto). The puzzles are made and checked; you write Wila's lines.

Follow AGENTS.md:

1. Read each of today's files:
{{files}}
2. In each file, rewrite only the three fields of `wila` (`nudge`, `teammate_tips`, `race_pace_s`) in Wila's voice, from that file's own title, kind, difficulty, time limit, rules and hints. Never give the answer. Change nothing else in the file: every other field must stay exactly as it is.
3. Snow's progress (read only) is {{deskDir}}/progress.json, if you want to mention her streak or rank in the nudge.
4. In {{liveDir}}, run: node scripts/validate-games.js <file> for each file above (call node directly: npm run is not allowed for you). Fix and re-run until it prints valid.

End with one line: which files you wrote and whether the validator printed valid.
