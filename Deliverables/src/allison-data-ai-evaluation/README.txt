SOURCE CODE - Allison Cerna (data, outside services, evaluation, security)
Grant Compliance Assistant (Group 32), December 2026

These are copies of the files I wrote, kept at the same paths they have in our
GitHub repo (GOST-Capstone-2026/usdr-gost-capstone). They only run as part of
the full app, so build and test from the repo (see ../../build.txt and
../../test.txt). Paths below start at packages/server/ unless they say otherwise.


1. GRANTS.GOV DATA (ingest work + A-09)
   prepare_demo_opportunities.py (repo root)
       pulls real grant listings from the Grants.gov public API and saves the
       11 demo grants
   src/scripts/loadDemoOpportunities.js
       loads the demo grants into the database (yarn demo:load), safe to rerun
   src/lib/grants-ingest.js  (shared file, I changed it)
       my changes clean the eligibility and category codes before they're saved
       and make sure the same grant sent twice never makes a duplicate
   migrations/20260925120000_create_grant_code_tables.js
       tables for the cleaned codes
   verify_opportunity_ingest.py, test_grant.py (repo root)
       send test grants through the local queue to check the ingest end to end

2. AI ADAPTER AND AUDIT LOG (A-07, A-08, A-10)
   src/lib/ai-provider.js
       one place the app talks to AI: FAU's CoECS gateway, a backup provider,
       and a free mock mode for tests
   src/lib/ai-audit.js + migrations/20261010..., 20261011...
       logs every AI call (prompt version, tokens, whether the reply was valid)
   src/scripts/aiProviderCheck.js, aiAuditCheck.js
       quick checks that the adapter and the log work

3. EVALUATION (A-11, A-12, A-14, A-15, A-16)
   review_matching_fixtures.py (repo root)
       helper I used to hand-review the 77 matching test cases
   src/lib/evaluation-metrics.js, src/scripts/evaluateMatching.js
       scores eligibility and ranking against the answer key
   src/lib/explanation-checks.js
       the 11 honesty checks for match explanations
   src/scripts/evaluationSnapshot.js
       the full evaluation with 8 pass/fail gates (yarn eval:snapshot)
   src/lib/faithfulness-checks.js, src/scripts/evaluateFaithfulness.js,
   src/scripts/buildFaithfulnessFixtures.js, src/scripts/generateFaithfulnessChecklist.js
       checks that AI grant summaries and checklists only state facts backed by
       a real quote (yarn eval:faithfulness)
   evaluation/faithfulness-runs/
       the AI's raw replies from our live run on Dec 1, 2026, so the results can
       be rescored for free
   src/scripts/verifyPrototype.js
       one command that checks the demo data, test data and results files
       (yarn verify:prototype)

4. SECURITY AND FAILURE TESTS (A-13, A-17, A-19)
   __tests__/api/organizationIsolation.test.js
       21 tests: one organization can never see or change another's data
   __tests__/lib/failureHandling.test.js
       45 tests: AI down, bad AI replies, file storage failing, bad grant data
   src/scripts/auditArchive.js
       final check of the repo: no secrets, all results files present

5. OTHER TESTS
   __tests__/lib/ai-provider.test.js, ai-audit.test.js, evaluation-metrics.test.js,
   explanation-checks.test.js, faithfulness-checks.test.js, matching-fixtures.test.js,
   grants-ingest.test.js (shared file, I added the code and duplicate tests)

Small changes I also made in shared files (not copied here): package.json
(the yarn commands above), src/index.js (load demo grants on startup when
LOAD_DEMO_OPPORTUNITIES=true), .env.example (AI settings).
