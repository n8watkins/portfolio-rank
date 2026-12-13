# Sharing a copy of the data

A collaborator who works from a fork can get real data without anything tied to a person.
The owner makes the copy from a backup snapshot; the script is `scripts/scrub-snapshot.mjs`.

## Making the file

1. Take a snapshot with the production read key, to a file outside the repository (the snapshot holds everything, so never hand it out):
   `pass-env run -- node scripts/backup-db.mjs --out ~/snapshot.json.gz`
2. Scrub it:
   `node scripts/scrub-snapshot.mjs ~/snapshot.json.gz --out ~/portfolio-rank-data.json.gz --sqlite ~/portfolio-rank-data.sqlite`
   It prints every kept table with its row count, every table left out with the reason, and every blanked column.
   It checks the result before writing and writes nothing if the check fails.
3. Check the file again on its own, as the last step before sending it:
   `node scripts/scrub-snapshot.mjs --check ~/portfolio-rank-data.json.gz`
4. Hand over the `.json.gz` (loaded with `scripts/restore-db.mjs` into an empty database, see `docs/ASSUMPTIONS.md` section G) or the `.sqlite` file.

## What is in it

Only the tables named in `KEEP` in the script pass, and within them only the columns named there:

- the sites (`portfolios`) with their capture facts, page text and AI grade;
- tier ratings and places (`tier_ratings`, `tier_hist`, `tier_meta`) and per-site totals (`ratings`, `vote_totals`, `star_counts`);
- earlier grades (`rubric_history`), capture changes, health and dead-site marks, return-from-archive rows, freshness checks, PageSpeed and refresh attempts, and discovery candidates.

Everything else is left out, and so is any table added later until someone reads it and lists it.
A new column on a kept table is blanked until it is listed.
Left out on purpose: votes, likes, lists, claims, owners, every email or newsletter table, grade jobs and their emails, people requests, polls and poll votes, quizzes, badges, problem reports, sessions, owner alerts, the Gemini request log, the admin review queue, and the retired ranking tables.

Sites their owners removed, asked to remove (a held removal) or hid the grade of (`portfolio_owner`) are removed from every kept table.
Email addresses quoted inside kept text (a portfolio page can show one) are replaced with `[email removed]`.

`--check` fails on anything that looks like an email address, a GitHub or email-account id (`gh:123`), a session token, or a column named like a person's data.
It is a safety net, not a proof: read the printed table before sending.
