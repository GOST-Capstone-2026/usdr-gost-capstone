# AN-19: Verify final checklist workflow for presentation

Anthony Karoussos, December 5, 2026

## What this is

AN-18 (Nov 21) was the first real end-to-end evidence that the Grant Analysis and Compliance Checklist subsystem (F1, section 6.3) works live, not just in automated tests. Since then, Connor's QA on pull request #57 (the AN-17 follow-up) went through seven rounds of real bug reports against the duplicate-detection logic, each one tightening the rule for when a retry's checklist item counts as "the same obligation" as an existing one. Pull request #57 merged into `develop`, and Connor redeployed OwlCloud with it included. AN-19 re-verifies the whole workflow live on that updated deployment, with particular attention to the retry/duplicate-detection behavior all those rounds were about, ahead of the final project presentation.

## How to verify it

```sh
docker exec gost-app sh -lc 'cd /app/packages/server && yarn test:lib'
docker exec gost-app sh -lc 'cd /app/packages/server && yarn test:apis'
```

Result: **622 passing** on `test:lib` (schema, storage, citation validation, checklist/brief generation, duplicate detection), **316 passing, 1 pending** on `test:apis` (the edit/verify/reject/export API).

## Real end-to-end evidence (not just automated tests)

Run live on OwlCloud (`https://gost.student.hpc.fau.edu/`, real AI key, real FAU login), after Connor's deploy of pull request #57:

1. Logged in with a real FAU account via the magic-link flow, confirmed the saved organization profile (Group 32 Demo County, FL, focus areas "public safety and reducing recidivism") was still there from before, and ran the real AI grant-matching against it. Top match: grant 355417, "Occupational Safety and Health Education and Research Centers (T42)."
2. Uploaded a realistic, full-length sample grant notice (107 pages) to that grant and ran analysis. The grant brief populated for real, with key dates, purpose, and source citations. Confirmed separately, with a short one-page test notice on the same grant, that the full pipeline (brief + checklist) completes quickly on an ordinary document; the 107-page run simply took longer because it is doing many more real, non-mocked AI calls, not because anything was broken.
3. The checklist generated from the short document: 11 items, correctly categorized (eligibility, cost share, application material, deadline, submission, reporting, record retention), each with a source citation quoting the exact page text it came from.
4. Ran **Start Analysis a second time on the same document** to exercise the retry/duplicate-detection behavior directly. All 11 items came back with no duplicates added, including two separately-worded "Reporting" items (a quarterly performance report and a separate final financial report) that a less careful match could have collapsed into one. This is the live confirmation that the fixes from pull request #57's seven rounds hold up outside the test suite.
5. Edited an item (appended text to the cost-share item's description); it correctly picked up an "Edited" tag. Verified a different item; it showed a green "Verified" badge, the verifier's name, and a timestamp, and its Reject button correctly disappeared. Rejected a third item; it showed a red "Rejected" badge, with Verify still available to flip it back.
6. Exported the checklist to CSV. The downloaded file (`checklist-document-8.csv`) had the edited description, the correct verification status/verifier/timestamp for both the verified and rejected rows, the parsed due date for the deadline item, and the real source citation text for every row.

## Still open

- AN-20 (audit final checklist documentation), due Dec 15, is not yet started.
- The 107-page document's analysis run took well over ten minutes of real processing time before finishing. Nothing about it failed; it is simply slow for a document that size against real (non-mocked, non-parallelized) AI calls. Worth a future look at whether chunk processing could run with more concurrency, but it did not block this verification since the short document exercised the identical code path end to end.
