# A-19: Final archive audit (data, tests, secrets)

Allison Cerna, December 1, 2026 (final run)

## What this is

One command that checks the final project is safe and complete to hand off: no secrets committed, no personal data, and every data file and test our docs mention is actually there.

## How to run it

In Git Bash (not the container, because it needs git), from `packages/server`:

```sh
node src/scripts/auditArchive.js
```

It only reads. It **never prints a secret**, only where one was found. It takes about 1.5 minutes, because it searches the whole git history.

## What it checks

**Secrets**
- No `.env` files are committed, and `.gitignore` keeps them out.
- `.env.example` leaves the AI keys blank.
- No real-looking API keys, tokens or private keys anywhere in the committed files.
- **The real keys in your local `.env` (like the CoECS key) were never committed**, on any branch, in the whole history. Values that match the shared dev defaults in `.env.example` are skipped, since those are public on purpose.
- The AI audit table stores hashes, never the prompt or the AI's reply.

**Data**
- No personal email addresses in the evaluation or demo data.
- The demo grants come from the public Grants.gov API.
- The evaluation inputs and an A-14 snapshot are committed. It also checks for a live A-16 report.
- No huge files committed by accident (over 5 MB).

**Tests**
- Every test and evaluation command in our docs exists, and the files it runs are there.
- No leftover `.only` in a test file (that would quietly skip every other test).

## Final run (Dec 1)

Ran on the latest `develop`. **No failures.**

- **Secrets:** all pass. My CoECS key has never been in git, on any branch. I also checked that the saved live AI replies don't contain the key.
- **Data:** all pass. No personal info, the demo grants come from Grants.gov, and every data file is committed.
- **Tests:** all pass. Every command in our docs exists and no test is skipped by a leftover `.only`.
- **A-16 live report:** the first audit run warned that it was missing. I then did the live run (see the A-16 doc), so that warning clears once the report is committed.

I also ran every test suite in the A-18 README on the same code. All passed, with 0 failing.

**Fixed during the audit:** the secrets check only looked at names ending in KEY, SECRET, TOKEN or PASSWORD, so it skipped names like `NODEMAILER_EMAIL_PW` and `AWS_ACCESS_KEY_ID`. It now checks those too, and they still pass.

## Before the class ends

1. If anything is merged after Dec 1, pull it and run the audit again (about 2 minutes). It should still show no FAIL.
2. Make sure everyone's CoECS and Gemini keys are only in their own `.env`, including the one on the OwlCloud server.
3. Once the class is over, rotate or delete the keys.
