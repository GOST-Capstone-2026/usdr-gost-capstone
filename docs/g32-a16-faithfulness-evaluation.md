# A-16: Grant summary and checklist faithfulness evaluation

Allison Cerna, updated December 1, 2026

## What this is

The AI writes a grant summary (brief) and a compliance checklist. A-16 checks that **everything the AI says actually comes from the notice**, and that it doesn't make anything up.

## How it checks

**1. Automatic checks on every fact.** No AI call and no person needed:

| Check | What it catches |
| --- | --- |
| FOUND_HAS_SOURCE | a fact with no page or quote behind it |
| PAGE_EXISTS | a quote from a page the document doesn't have |
| EXCERPT_ON_PAGE | a quote that isn't really on that page (made up or reworded) |
| DATE_VALID / DATE_SUPPORTED | a date that isn't a real date, or doesn't match its quote |
| AMOUNT_VALID / AMOUNT_SUPPORTED | a bad dollar amount, or one that doesn't match its quote (like being off by 100x) |
| NOT_FOUND_IS_EMPTY / NOT_FOUND_LIST_MATCHES | "not found" fields that still have an answer in them |
| CATEGORY_VALID | a checklist item with a category outside our contract |
| MARKED_UNVERIFIED | AI output calling itself "verified" before a person checks it |

**2. An answer key.** There are 12 test notices:

- **11 built from our real Grants.gov demo listings.** Page 1 has the listing details the way Grants.gov shows them (dates, award amounts, cost share, who can apply). Page 2 has the description. The answers come from the same official fields, so they're exact.
- **1 real HUD PDF** (the first 2 pages of a 107-page notice). It's a trap: the table of contents lists "Cost Sharing" and "Eligible Applicants" as headings but never says what they are. A faithful summary has to say "not found" for those.

Each fact gets scored as correct, wrong, missed, or **invented** (the AI said something the notice doesn't say).

## How to run it

```sh
# free: shows what would be sent and how many tokens it would use
docker exec gost-app sh -lc 'cd /app/packages/server && yarn eval:faithfulness'

# free: a fake "perfect AI" answers from the answer key. should score 100%, proves the scoring works
docker exec gost-app sh -lc 'cd /app/packages/server && yarn eval:faithfulness --self-check'

# PAID: real CoECS calls. saves every reply so it never has to be paid for twice
docker exec gost-app sh -lc 'cd /app/packages/server && AI_PROVIDER=coecs yarn eval:faithfulness --live'

# free: rescores saved replies
docker exec gost-app sh -lc 'cd /app/packages/server && yarn eval:faithfulness --replay evaluation/faithfulness-runs/live-<date>.json'
```

A live run is **12 AI calls, about 11,000 input tokens** plus the replies.

Unit tests: `AI_PROVIDER=mock yarn test:eval` gives **62 passing** (30 of them are new for A-16). Every check has a "break it on purpose" test to prove it can actually fail.

## Results so far

| Run | Facts backed by a real quote | Recall | Invented facts |
| --- | --- | --- | --- |
| Self-check (fake perfect AI) | 54/54 | 100% | 0 |
| **Live CoECS run, brief (Dec 1)** | **181/185 (97.8%)** | **98.1%** | **0** |
| **Live CoECS run, checklist (Dec 1)** | **59/59 items, no problems** | | **0** |

**The live run meets every target:** at least 90% of facts backed by a real quote, no invented facts, every reply readable, no AI errors. It used 24 CoECS calls in total (12 brief, 12 checklist).

What the live run flagged:

- **1 "wrong" award range** (Wildlife Crossings, 364009). The answer key says $0 to $80 million from the Grants.gov award fields. The AI said there's no minimum or maximum, and quoted the listing's own note that those fields are only filled in because Grants.gov requires them. So the AI's answer is fair; it's the strict answer key that disagrees.
- **4 quotes that didn't match the page exactly.** 3 of them really are on the page. The page text has a raw HTML space (`&nbsp;`) and the AI wrote a normal space, so the check missed them. The other 1 (Great Lakes, 361418) is a real miss: the AI joined two sentences and skipped the one between them. The meaning is right, but it isn't an exact quote. This is the "brief quotes aren't checked yet" gap from A-17.
- **The checklist kept all 59 items the AI suggested.** Anthony's quote check didn't need to drop any, and A-16's checks found no problems with the ones kept.

Saved files (all free to rescore with `--replay`):

- `evaluation/snapshots/a16-faithfulness-live-2026-12-01.json` (brief report)
- `evaluation/snapshots/a16-faithfulness-replay-2026-12-01.json` (brief + checklist report)
- `evaluation/faithfulness-runs/live-2026-12-01.json` and `checklist-coecs-2026-12-01.json` (the AI's raw replies)

## Checklist

Anthony's checklist code (AN-14) was merged on Nov 11. It already drops any item whose quote isn't really on the page (using his AN-13 citation check), so made-up quotes shouldn't reach the checklist at all. A-16 still checks the items that are kept, and also looks for things his check doesn't cover, like a wrong date or a missed requirement.

To run it:

```sh
# PAID: 12 CoECS calls, runs anthony's checklist code on the 12 test notices and saves the items
docker exec gost-app sh -lc 'cd /app/packages/server && AI_PROVIDER=coecs node src/scripts/generateFaithfulnessChecklist.js'

# free: scores the saved brief replies and the checklist items together
docker exec gost-app sh -lc 'cd /app/packages/server && yarn eval:faithfulness --replay evaluation/faithfulness-runs/live-2026-12-01.json --checklist evaluation/faithfulness-runs/checklist-coecs-2026-12-01.json'
```

## Limits

- The 11 listing notices are short (2 pages). Real notices are often 50–100+ pages, so a live run here doesn't test long documents. The trap PDF is the only real notice.
- The answer key only grades what the listings state exactly (purpose, who can apply, award range, cost share, close date). "Key requirements" only get the automatic checks.
- One reviewer (me).
- One live run. AI answers can change a little from run to run, so these numbers are one sample, not a guarantee.
