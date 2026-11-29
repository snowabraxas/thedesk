Today is {{date}} (Toronto). You are the backup model: Claude wasn't available this morning.

Make today's Product Feed edition by following the "backup model" section of AGENTS.md:

1. Read {{deskDir}}/work/candidates.json. Do not open any web page.
2. Use only candidates that have an excerpt, and write only from those excerpts. Never add a fact, a name, a number or a date that isn't there.
3. Write {{deskDir}}/feed.json with "edition": "{{date}}". The note must start with: Written by the backup model today. Then name the top picks. Save an identical copy as {{deskDir}}/editions/{{date}}.json.
4. In {{liveDir}}, run: npm run validate-feed -- {{deskDir}}/feed.json. Fix and re-run until it prints valid.
5. Write one sentence for Wila to {{deskDir}}/brief.txt.

End with one line: what you wrote and whether the validator printed valid.
