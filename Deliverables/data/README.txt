DATA SETS - Grant Compliance Assistant (Group 32)
Allison Cerna, December 1, 2026

This folder has every data set our project uses. All files are copies of the
ones in our GitHub repo (paths listed below), so the app and tests use the
same data. None of it has personal information: the grant listings are
public, and the sample organizations are made up.


1. demo-opportunities.json
   What:   11 real federal grant listings used in the demo.
   Source: Grants.gov public API (search2 + fetchOpportunity), fetched Oct 10, 2026.
           Picked by prepare_demo_opportunities.py: open listings that state, county
           or city governments can apply for, across 10 topics.
   Shape:  one entry per grant, in the same format as GOST's ingest messages
           (id, title, description, agency, dates, award range, eligibility codes...).
   Repo:   packages/server/seeds/demo/opportunities.json

2. matching-fixtures.json
   What:   the answer key for grant matching. 5 sample organizations, 3 scenarios
           and 77 hand-reviewed cases saying whether each organization should be
           blocked from or matched to each grant.
   Source: built from the 11 demo listings. Every case reviewed by hand (task A-11).
   Repo:   packages/server/evaluation/matching-fixtures.json

3. faithfulness-fixtures.json
   What:   the answer key for the AI grant summaries. 12 test notices with the
           correct answer for each field (purpose, who can apply, award range,
           cost share, close date).
   Source: 11 built from the demo listings, plus 1 real HUD notice (see file 4).
           Used in task A-16.
   Repo:   packages/server/evaluation/faithfulness-fixtures.json

4. hud-sample-notice.pdf
   What:   a real HUD grant notice PDF. Used to test PDF reading and as the 12th
           A-16 test notice (its first 2 pages).
   Source: public HUD notice of funding opportunity.
   Repo:   packages/server/__tests__/fixtures/an08-sample.pdf

5. a14-integrated-2026-12-01.json
   What:   results of our full matching evaluation: eligibility blocking, ranking
           quality and match explanations, scored against file 2. All 8 quality
           gates pass.
   Source: output of `yarn eval:snapshot` (task A-14).
   Repo:   packages/server/evaluation/snapshots/

6. a16-faithfulness-selfCheck-2026-12-01.json
   What:   results of the A-16 summary scoring self-check, where a fake "perfect AI"
           answers from file 3. Scores 54 of 54 facts, proving the scoring works.
   Source: output of `yarn eval:faithfulness --self-check` (task A-16).
   Repo:   packages/server/evaluation/snapshots/

7. headline-numbers.json
   What:   the main numbers we show on the poster, demo and video, all in one place.
   Source: output of `yarn verify:prototype` (task A-15), which reads files 5, 6 and 8.
   Repo:   packages/server/evaluation/headline-numbers.json


8. a16-faithfulness-live-2026-12-01.json
   What:   results of the real AI run (CoECS) on file 3, Dec 1, 2026. Brief: 181 of
           185 facts backed by a real quote (97.8%), 0 invented facts, recall 98.1%.
           Checklist: 59 items, 0 problems. Meets every A-16 target.
   Source: live CoECS run, then `yarn eval:faithfulness --replay ... --checklist ...`
           (task A-16). The AI's raw replies are saved in the repo so it can be
           rescored for free.
   Repo:   packages/server/evaluation/snapshots/
           (raw replies: packages/server/evaluation/faithfulness-runs/)

HOW TO REBUILD OR USE THIS DATA

- Load the demo grants into the app's database (safe to rerun):
      docker exec gost-app sh -lc 'cd /app/packages/server && yarn demo:load'
- Fetch newer Grants.gov listings:   python prepare_demo_opportunities.py
- Rebuild the summary test notices:  node src/scripts/buildFaithfulnessFixtures.js
- Rebuild the results (files 5-7):   yarn eval:snapshot, yarn eval:faithfulness --self-check,
                                     yarn verify:prototype

More detail is in our repo docs:
- docs/g32-doc03-grants-gov-source-and-refresh.md  (where the grant data comes from)
- docs/g32-a18-data-and-tests-readme.md            (all data and every test command)
- ../test.txt                                       (how to test the project)
