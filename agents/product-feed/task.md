Today is {{date}} (Toronto). You are the main writer.

Make today's Product Feed edition by following AGENTS.md:

1. Read {{deskDir}}/work/candidates.json.
2. Open and read each candidate with web_fetch.
3. Write {{deskDir}}/feed.json with "edition": "{{date}}", the top picks first and named in note, and save an identical copy as {{deskDir}}/editions/{{date}}.json.
4. In {{liveDir}}, run: node scripts/validate-feed.js {{deskDir}}/feed.json. Fix and re-run until it prints valid.
5. Write one sentence for Wila to {{deskDir}}/brief.txt.

End with one line: what you wrote and whether the validator printed valid.
