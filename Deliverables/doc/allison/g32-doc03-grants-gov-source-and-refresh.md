# DOC-03: Grants.gov source and refresh process

Allison Cerna, November 21, 2026

Where our grant listings come from, how they get into the database, and how to refresh them safely.

## Where the data comes from

All grant listings come from **Grants.gov**, the federal site where agencies post funding opportunities. There are two ways they reach our database:

| Path | Used for | How it works |
| --- | --- | --- |
| **Grants.gov public API** | the 11 demo grants | `prepare_demo_opportunities.py` calls `search2` (find open listings) and `fetchOpportunity` (full details). No API key needed. |
| **GOST's ingest queue** | ongoing updates (original GOST design) | USDR's separate grants-ingest service sends one message per new or changed listing to an SQS queue. `consumeGrantModifications.js` reads the queue and saves each one. |

Both paths use the **same mapping and save code** (`src/lib/grants-ingest.js`), so a demo grant looks exactly like one that came through the queue.

## How a listing gets saved

1. **Map it.** `mapSourceDataToGrant` turns the Grants.gov fields into a row for the `grants` table: title, description, agency, dates, award range, cost share and so on.
2. **Pull out the lists.** `mapSourceDataToCodes` saves the list fields into their own tables, so they can be searched exactly: `grants_cfda_numbers`, `grants_eligibility_codes`, `grants_funding_instrument_codes`, `grants_funding_activity_category_codes`.
3. **Save it in one step.** `upsertGrant` saves the grant and its codes together in one transaction, so they can't get out of sync.

## Why refreshing is safe (idempotent)

Every listing has a **revision id**. When a listing comes in:

- **New grant:** it gets added.
- **Newer revision:** it replaces the old one, codes included.
- **Same revision again:** nothing changes. A message delivered twice is harmless.
- **Older revision showing up late:** it's ignored, so old data never overwrites new data.

This means the loader and the queue consumer can both be rerun any time without making duplicates.

Other cases:

- A message that isn't valid JSON, or is missing fields, is skipped and left on the queue to retry.
- A listing with no close date is saved as open-ended (2100-01-01).
- A "delete" message is logged but the grant is not removed.

## The demo set

`prepare_demo_opportunities.py` picks a small mix of real listings that state and local governments can apply for. It keeps a listing only if it:

- is posted (open), and state, county or city governments are eligible
- falls in one of 10 topics (transportation, public safety, housing, workforce, community development, environment, disaster relief, health, energy, education), 2 per topic at most
- has a real description (300+ characters), an assistance listing (CFDA) number, and an agency
- closes at least 30 days after the fetch date
- is a real funding opportunity, not a "request for information"

Result: **11 listings fetched Oct 10, 2026**, saved in `packages/server/seeds/demo/opportunities.json` with revision id `demo-20261010`.

## How to load and refresh

```sh
# load the demo grants into the database (safe to rerun)
docker exec gost-app sh -lc 'cd /app/packages/server && yarn demo:load'
```

On a deployed server (like OwlCloud), set `LOAD_DEMO_OPPORTUNITIES=true` and the demo grants load when the app starts.

To **refresh the demo set** with newer listings:

```sh
python prepare_demo_opportunities.py           # fetch new listings, writes opportunities.json
python prepare_demo_opportunities.py --check   # check every listing still meets the rules
docker exec gost-app sh -lc 'cd /app/packages/server && yarn demo:load'
```

The new file gets a newer revision id (`demo-<date>`), so the loader replaces the old versions. Changing the demo set also means:

- rebuilding the A-16 test notices: `node src/scripts/buildFaithfulnessFixtures.js`
- a person reviewing the A-11 matching cases again
- rerunning `yarn eval:snapshot` and `yarn verify:prototype`

## How to check it works

| Check | Command | Expected |
| --- | --- | --- |
| Unit tests for the mapping and save code | `AI_PROVIDER=mock yarn test:lib` (includes `grants-ingest.test.js`) | all passing |
| Full queue check: codes saved, duplicates ignored, newer revision wins, older revision ignored | `python verify_opportunity_ingest.py` (needs the consumer running in another terminal) | 4 of 4 pass |
| Demo data file | `python prepare_demo_opportunities.py --check` | lists the 11 grants. Run today, it flags the ones closing within 30 days as "closes too soon" (7 of 11 as of Nov 21). That's expected for an October snapshot. Refresh the set if you need them all open. |
| Demo grants in the database | `yarn verify:prototype --demo-date <date> --db` | no failures |

## Limits

- **The demo set is a snapshot from Oct 10.** 5 of the 11 grants close before the Dec 4 demo, so the team uses a fixed "as of" date for the demo.
- **The saved status can go out of date.** Status (posted, closed and so on) is set when a grant is loaded. The main grant search works it out from the close date, so it stays right there.
- **Delete messages don't remove grants.** Same as the original GOST code.
