# Privacy

> Live at `/privacy` (`app/privacy/page.tsx`); keep the two in step. Not legal advice. See [README.md](README.md).

> This is the text while the presence profile is on (`PRESENCE_PROFILE_ENABLED`, `lib/presence/profile/flag.ts`).
> While it is off, the page leaves out what the last section of this file lists.

> The parts on email sign-in show only while it is on (`EMAIL_SIGNIN_ENABLED`, `lib/signin/flag.ts`; on in production).
> The mail service's times come from the `mailroom` repository (`src/index.ts`, `cleanup`): change them here when they change there.

Last updated: December 24, 2026.

PortfolioRank is a side project run by n8builds.
This page says what the site stores about you, why, who else sees it, and how long it's kept.
Short version: I store as little as I can, I never sell anything, and you can ask me to delete what's yours.

Downloading your data, deleting your account and removing your portfolio are self-serve on the Settings page (see "Your choices").
Questions: nate@n8builds.dev.

## If you just browse

- **No account, no tracking cookies.**
- **Page-view counts** come from Cloudflare Web Analytics, which counts visits without cookies and without building a profile of you.
- **Error reports** go to Sentry when a page breaks.
  They carry the error and the page's path, nothing else: no account, no cookies, no request headers, no query string.
- **Hosting logs.** The site runs on Cloudflare, which sees your IP address and browser details to serve the page, as any host does.
  I don't store your IP address in PortfolioRank's database.
  Where the site limits how often a network can do something, it stores only a one-way hash of the address, never the address itself.
  The nightly clean-up deletes those counters once they're a day old.
- **Usage counts.** To learn whether the site helps people, it counts a few steps: a home page view, which way in you followed, a vote, a site added, a claim, a fix prompt copied, a re-check, a report shared, a first sign-in.
  Each count holds the step, the time, your device type (phone, tablet or computer), how you arrived (search, social, another site, email or direct), how long the step took and whether it worked.
  It never holds an address, an email, your IP address, a page you visited or anything you typed.
  Your account, your browser tab and the portfolio involved are stored only as one-way hashes keyed with a secret the site keeps, so the counts can't be read back to you or to a site without it.
  If your browser sends Global Privacy Control or Do Not Track, the browser sends none of these counts; the steps the server does for you anyway (a vote, a claim, a re-check) are still counted.
  Counts from bots, scripts and my own account are marked and kept apart.

## Cookies and browser storage

There is no cookie banner because nothing here tracks you: every cookie is needed for something you asked for.
The same list is on the site's Settings page, which can also forget your saved preferences.

Cookies:

- **Sign-in session**: keeps you signed in, only after you sign in with GitHub or an email link, plus two short-lived helpers used during sign-in.
- **Browser id**: a random, signed id so a vote, poll answer or quiz counts once, set the first time you vote or play.
- **Print pass**: a one-hour pass to print a portfolio's report.
- **Face-off intro seen**: so the how-to-play card doesn't show again.

Saved only in your browser, never sent to the site: the auto-open setting, whether the face-off shows scores and which audit fixes you ticked as done.
A few notes last only while the tab is open, such as whether the sign-in reminder was shown, and a random id for the tab with how it arrived, so the usage counts above can tell one visit from another; it is gone when you close the tab, and it is not a cookie.

The bot check on some forms (Cloudflare Turnstile) sets no cookies on this site.

## If you vote without signing in

You get a few practice votes before signing in.
The site sets one cookie holding a random id, signed so it can't be forged.
Your practice votes and the pairs you were shown are stored against that id, with the time.
If you sign in afterwards, those votes can move to your account.

## If you sign in with GitHub

GitHub tells PortfolioRank your GitHub id number, username, display name, email, avatar and the date your GitHub account was created.
The site also asks GitHub for your email addresses, and only uses the ones GitHub has confirmed.

- Your **session** lives in a signed, encrypted cookie in your browser, not in my database.
- What I **store** is keyed by your GitHub id number: your votes, your likes, your lists, and counters that limit how many pairs you can draw or audits you can run.
  A profile and its audits are keyed the same way (see "If you make a profile or run an audit").
- Your **lists** can be shared by link; a list marked public can be opened by anyone who has the link.
- I don't store the display name GitHub gives me, or your GitHub email addresses as they are.
  A profile stores your GitHub username and the name you type, and an audit keeps what it read on your public GitHub profile.
- **For email sign-in,** I keep a one-way hash of each address GitHub has confirmed for you, with your id number, username, the date your account was created and the time, so a link emailed to that address signs you in to this account.
  If you sign in that way, the address itself is stored (see "If you sign in with an email link").
- The date your GitHub account was created is used only to tell whether a claim is approved on its own or waits for me to check it, and whether you can manage a portfolio or run an audit, when a minimum account age is set.
  It doesn't affect your votes.

**Votes are kept** for as long as the site runs, because the leaderboard is computed from the full vote log.
That goes for practice votes too: they're tied only to the random id in your cookie.
If the comparison log is ever published, it will show which kind of voter cast each vote (a person or the AI), never who.

## If you sign in with an email link

You type your address, I email you a link, and the button on the page it opens signs you in.

### What I store

- **When you ask for a link:** your address, the page to take you back to, the time and a one-way hash of the link, never the link itself.
  The link works once, for 15 minutes.
  The nightly clean-up deletes this once the link has been used, or a day after it runs out.
  It is not copied into the backups.
- **Your account,** made the first time a link signs you in: your address, a one-way hash of it, a random account id, and when the account was made and last signed in.
  Your votes, likes and lists are stored under that random id.
- **Your session** lives in a signed, encrypted cookie in your browser, with your address in it.
  It runs out after 30 days without a visit.
- **To stop abuse,** I count link requests per network and per address, and the emails sent to an address.
  These counts use keyed one-way hashes, never the network or the address itself.
  The nightly clean-up clears request counts once they're a day old, and email counts after 35 days.
- **Same address as your GitHub account?** If GitHub has confirmed it for that account, the two become one, your GitHub account, and what you did by email moves to it.
  The address stays stored with it.

### Who sends the email

- My own mail service, mailroom, which runs on Cloudflare and sends with Cloudflare Email Service.
  It gets your address and the email with your link.
- It keeps a log of each email, with your address, the kind of email and the time, for 400 days, and records of what happened to it, such as a bounce, for 180 days.
  Neither holds the message or your link.
- If an email to you bounces for good or is marked as spam, your address goes on its do-not-send list and stays there until it's taken off.
  Email me to have it taken off.

### Deleting it

- Use Delete my account on the Settings page and type your email address to confirm, or your GitHub username if the two became one.
  Your account, your address and any waiting links are deleted together.
- Copies can stay in the nightly backups for up to 35 days.
- The mail service's log is not deleted with your account.
  It runs out on the times above.

## If your portfolio is listed

PortfolioRank lists portfolios from the public community list [emmabostian/developer-portfolios](https://github.com/emmabostian/developer-portfolios), plus sites people submit and public portfolios the site finds on its own.
A site it finds is listed when it clearly is a portfolio; anything unclear waits for a person to check it.
For each listed site I store:

- the name and address from the list;
- screenshots of the public page;
- up to 4,000 characters of the page's visible text;
- facts a script measures (links to a resume, GitHub or contact, whether project links load, own domain, footer year, whether it matches a known template);
- speed and accessibility scores from Google PageSpeed Insights;
- an AI grade from Google's Gemini (see below), and the site's rating and votes.

If your site leaves the list, its screenshots and stored page data are deleted 30 days later.
Its past votes stay in the vote log but are no longer shown.
To take it off yourself, see "Your choices"; to stay listed but never be named in posts, see [removal.md](removal.md).

## If you claim your portfolio

- Claiming needs a GitHub sign-in.
  I store your GitHub id number and username with the portfolio's address, how the claim was verified, and a note if you write one.
- To verify, the site fetches your portfolio's public home page (to find a link to your GitHub profile or the verification code) and your public GitHub profile (for your current username).
- Every claim and owner action (such as removing the site or hiding its grade) goes into an audit log with your GitHub id number and the time, so a removal can always be traced to whoever asked for it.
- If you remove your portfolio, it disappears from the site 24 hours later (you can cancel until then, and I'm told about it, so a removal by someone who isn't the owner can be stopped).
  Its address then goes on the public removals list in the site's repository, marked "owner request", without your name; the removed-portfolios page only counts these.
- If you ask for a report link by email, your address is used to send that one email and is not stored; only a one-way hash of it is kept, for 35 days, to count emails.

## If you make a profile or run an audit

The profile is by invitation for now, and it's private until you make it public.
This is what it stores and who sees it.

### What I store

- **What you type:** your name, your one line, your links, your goal and the roles you want.
- **Your photo,** if you upload one.
  Hidden details in the file, such as the camera and the location, are removed first.
- **Your resume:** the PDF, and the text read out of it.
  An audit opens the links in it to check that they work.
- **Your LinkedIn:** if you upload LinkedIn's data export, only the profile parts are kept, such as jobs, education and skills.
  Your messages and connections are never read or stored.
  Phone numbers and email addresses are taken out before anything is stored, though one written in an unusual way can slip through.
  If you upload the PDF of your profile instead, the whole PDF is kept, including any contact details in it.
  The site never opens LinkedIn itself.
- **Your audits:** the results, the scores, the screenshots and a copy of the page taken from your site, with any pictures of a person found on it.
- **Your email address,** only if you ask for an email when your audit is ready.
  It's kept with that audit alone, and erased once the email is sent or the audit ends without one.

### Who can see it

- Your uploads and audit results are private to you.
  They sit in private storage with no public address.
  As the person running the site I can technically open them, and I'd only do that to fix a problem or if you ask.
- If you make your profile public, people see your name, your one line, your photo and your links.
  Your GitHub username and the rank of a site you've claimed on PortfolioRank show too.
  Your score shows only if you turn that on.
  Your resume and LinkedIn never appear.

### What the AI gets

- An audit is written by Claude, an AI made by Anthropic.
  It's sent your name, one line, goal and roles, the text and links in your resume, the text of your LinkedIn, your photos, screenshots and text from your site, and your public GitHub profile and projects.
- Email addresses and phone numbers in that text are swapped for placeholders before it's sent.
  One written in an unusual way can slip through.
  One that shows in a screenshot of your site can still be seen.
- Under its business terms, Anthropic may not train its models on what I send.
  It deletes it within 30 days, unless its safety systems flag something or the law requires it to be kept longer.
  Flagged content can be kept for up to 2 years.
- The AI is told not to identify you, and not to comment on your age, looks, ethnicity, gender or health.
  Your face is never matched against other photos to work out who you are.
- Your uploads are never sent to Google Gemini, never used to rank portfolios and never used in a blog post.

### Deleting it

- You can remove your photo, resume or LinkedIn at any time, and the file is deleted right away.
  Earlier audit results can still quote it.
- Deleting your account deletes your profile, uploads and audits together.
- Copies of the text can stay in the nightly backups for up to 35 days.

## If you vote in a poll

- Each vote is stored with your account id (or the random id from your practice-vote cookie) and a signed browser id, so each person votes once.
- No page or API ever shows who voted for what; results are totals.
- Individual poll votes are deleted 30 days after the poll closes; the totals stay.

## If you report a problem with a profile

- I store the site, the reason you picked, your note if you wrote one, and when.
- So one person keeps one open report per site and can't flood the list, I store with the report a hash, keyed with a secret only the server holds, of your browser id, or of your account when you're signed in.
  That hash is cleared once I've handled the report.
- To stop abuse, I also count reports per person (the same keyed hash) and per network (a hash of your network address, keyed the same way).
  The nightly clean-up deletes those counters once they're a day old.
- Only I see reports.
  A handled report is deleted 180 days later.

## If you play the games

- Your quiz answers are stored with your account id, or the random id from your practice-vote cookie, with the time and the percentiles they were scored against.
- Badges you earn are stored the same way, with what they need: how many times you shared a result, and which portfolios you opened (at most 50).
- "Your eye" (how often you agree with the crowd and the AI) is worked out from your own votes and answers; nobody else sees it.
- If you sign in afterwards, your quizzes and badges move to your account.
  Challenge links share the five portfolios of a quiz, never your answers.

## If you check or add a site

**Checking a site adds it to PortfolioRank; you can ask for removal at any time.**
The checks run right away, and the site gets its own page here.
If it's already on PortfolioRank, nothing runs and you're taken to its page.

Anyone with the link can open a new site's page.
It's on none of the lists here, and search engines are asked not to show it.
The site joins the list and the face-offs only after I've looked at it and said yes.

- I store the site's name and address, the day it was added, its screenshots, up to 4,000 characters of its visible text, the facts a script measures, how its link looks when shared, and its speed and accessibility scores.
- To stop abuse, I count requests per browser or account and per network.
  Both are stored only as one-way hashes, and the nightly clean-up clears them once they're a day old.
- Reports made by the earlier grader, which is retired, are kept until they are cleaned up, and are deleted with your account if you asked for them while signed in.

## If you subscribe to the newsletter

The newsletter is one email for each new blog post, at most two a week.
You join only by typing your address into a sign-up box yourself: voting, signing in or checking a site never adds you.

- Your address goes to Kit (kit.com), the service that keeps the list and sends the emails.
  This site keeps no copy of it.
- Kit sends one confirm email, and nothing else comes until you confirm.
- The address is used for the newsletter alone, never shared or sold.
- Every email has an Unsubscribe link that works in one click.
  Kit counts opens and clicks of the emails.
- To stop abuse, I count sign-ups per network and per address.
  Both are stored only as keyed hashes, and the nightly clean-up deletes them once they're a day old.
- Unsubscribing stops the emails at once.
  To have your address erased from Kit as well, email nate@n8builds.dev.

## Google Gemini and the free tier

For its rankings and posts, PortfolioRank only works with portfolios their owners published for the public to see.
It uses Google's Gemini API to grade them and to help write blog posts from the site's data.

- What goes to Gemini: screenshots and page text of portfolio sites, with email addresses and phone numbers swapped for placeholders first, the measured facts, and aggregate numbers from the site.
- What never goes to Gemini: anything about voters, accounts or the people who check a site.

PortfolioRank uses Gemini's **free tier**.
Under Google's terms for unpaid services, Google may use what is sent to improve its products, and human reviewers may read it.
Only public web pages and aggregate data are sent, so I'm comfortable with that, but you should know.
PortfolioRank never asks for your own Gemini key.

## Who else handles data

| Service | What for |
| --- | --- |
| Cloudflare | Hosting, the bot check, screenshot and backup storage (R2), page-view counts and sending email. Also stores your uploads and audit screenshots, privately |
| Turso | The database (votes, likes, lists, grades, email sign-in accounts). Also stores your profile, the text of your uploads and your audit results |
| GitHub | Sign-in, and the scheduled jobs that update the site. Also runs the browser that takes the screenshots of your site |
| Anthropic | Claude, the AI that writes the audits |
| Google | Gemini (grades, writing) and PageSpeed Insights (speed scores) |
| Sentry | Error reports |
| Kit | The newsletter: keeps the list of addresses and sends the emails |

None of them get your data to sell, and neither do I.

## How long things are kept

| Data | Kept |
| --- | --- |
| Votes, including practice votes | As long as the site runs (the leaderboard is computed from them), or until you delete your account |
| Individual poll votes | 30 days after the poll closes; the totals stay |
| Likes and lists | Until you delete them, or your account |
| Quiz answers and badges | Until you delete your account |
| Your email sign-in account and address | Until you delete your account |
| A sign-in link and the address it was sent to | Works for 15 minutes; deleted by the nightly clean-up once used, or a day after it runs out |
| A hash of each address GitHub has confirmed for you | Until you delete your account |
| The mail service's log of sign-in emails | 400 days, and 180 days for what happened to each email |
| An address on the mail service's do-not-send list | Until it's taken off |
| Your profile and uploads | Until you remove them or delete your account |
| Audit screenshots | For your 2 newest audits |
| Full audit results | For your 20 newest audits |
| Audit scores | Until you delete your account |
| An email address for an audit | Until the email is sent or the audit ends. A one-way hash of it is kept for 35 days, to count emails |
| What each audit cost to run (no name or account) | As long as the site runs |
| Claims and the claims audit log | As long as the site runs; deleting your account removes your name from it |
| Listed site data | While listed, then deleted 30 days after it leaves the list |
| Hashed network counters (rate limits) | Deleted by the nightly clean-up once they're a day old |
| Usage counts (hashed ids, no addresses) | 365 days, or until you delete your account |
| Problem reports about a profile | Until handled, then 180 days |
| Reports from the retired grader and their screenshots | Until they are cleaned up, or until you delete your account |
| An email address for a report | Not stored: used once to send the email. A one-way hash of it is kept for 35 days, to count emails |
| A newsletter address (kept by Kit, not here) | Until you ask me to erase it; unsubscribing stops the emails at once |
| Gemini request log (which job asked, when, tokens used; no visitor data) | 90 days, then only daily totals |
| Nightly database backups | 35 days |

The nightly backup is a copy of the database in private storage.
Anything deleted from the database can stay in a backup until that backup expires, so every deletion on this page is complete within 35 days, apart from what Anthropic keeps (see "What the AI gets").
The mail service's log of sign-in emails and its do-not-send list are not part of that: they run on the times in the table above.
(The bucket's lifecycle rule `expire-backups-35d` enforces this; see docs/ASSUMPTIONS.md section G.)

## Your choices

These are self-serve on the Settings page and take effect at once.

- **Download my data**: signed in, one click gives you a JSON file of everything stored against your account: votes, likes, lists, badges, quiz plays, poll votes, your email sign-in details, claims, the portfolio actions you took, the grades you asked for while signed in and the usage counts recorded while you were signed in.
  With a profile, the file also has your profile, the text read out of your uploads, your audits and your invitation, and the uploads themselves and your audit screenshots download beside it.
- **Delete my account**: signed in, type your GitHub username (or your email address, for an email account) to confirm.
  Your votes, likes, lists, badges, quiz plays, poll votes, email sign-in details, claims, profile, uploads, audits, the grades you asked for while signed in and the usage counts recorded while you were signed in are deleted together in one step, and you are signed out.
  The leaderboard drops your votes at its next recompute.
  Kept, because they name no one: anonymous counts, what each audit cost to run, and a portfolio's own state, so a removal or a hidden grade you made stays in force with your account struck from the record of who made it.
  One more line is kept: your account id and the time you deleted it, so devices still signed in get signed out.
- **Remove my portfolio**: on the claim page, prove the site is yours with a code you put on the page (or a claim I've reviewed), then hide its grade or remove it.
  A removal takes effect a day later and can be cancelled until then.
  For a site that isn't listed yet, including one still waiting for me to look at it, email me (see [removal.md](removal.md)).
- **Forget my preferences**: clears what's saved in your browser.
- Block cookies in your browser: you can still browse, but not vote or sign in.

Anything else, including a request about data that isn't tied to an account: email nate@n8builds.dev.
I answer data requests within 30 days.

PortfolioRank is not meant for anyone under 16.

## Changes

When this page changes, the date at the top changes too, and big changes get a note on the site.
Governing law: California, United States.

## While the profile is off

The page then leaves out the section "If you make a profile or run an audit", the Anthropic row, the "Also..." sentences in "Who else handles data", and the six rows from "Your profile and uploads" to "What each audit cost to run".
These sentences read differently:

| Section | With the profile off |
| --- | --- |
| Cookies and browser storage | Saved only in your browser, never sent to the site: the auto-open setting and whether the face-off shows scores. |
| If you sign in with GitHub | What I store is keyed by your GitHub id number: your votes, your likes, your lists, and counters that limit how many pairs you can draw. |
| If you sign in with GitHub | I don't store the display name GitHub gives me, or your GitHub email addresses as they are. |
| If you sign in with GitHub | The date your GitHub account was created is used only to tell whether a claim is approved on its own or waits for me to check it, and whether you can manage a portfolio, when a minimum account age is set. It doesn't affect your votes. |
| Google Gemini and the free tier | PortfolioRank only works with portfolios their owners published for the public to see. |
| How long things are kept | ...so every deletion on this page is complete within 35 days. |
| Your choices, Download my data | Without the sentence that starts "With a profile". |
| Your choices, Delete my account | Without "profile, uploads, audits" and "what each audit cost to run". |
