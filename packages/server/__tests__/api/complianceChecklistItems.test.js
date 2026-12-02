const path = require('path');
const { expect } = require('chai');
const { getSessionCookie, makeTestServer, knex } = require('./utils');
const db = require('../../src/db');

// Built inline, matching checklistItemSchema.js's createChecklistItem() shape (AN-11), rather
// than importing it: AN-11 and AN-12 are separate branches/pull requests, each starting clean
// from develop, so AN-12's own tests must not depend on a module that only exists on AN-11's
// branch.
function buildChecklistItem({
    category, description, found, sources = [], dueDate = null, possiblyAffectedByQualityIssue = false,
}) {
    return {
        category,
        description,
        found,
        sources,
        possiblyAffectedByQualityIssue,
        dueDate,
    };
}

const FIXTURE_PDF_PATH = path.join(__dirname, '..', 'fixtures', 'an08-sample.pdf');

// AN-12 added the real checklist_items storage functions; AN-14's generation and AN-15's HTTP
// routes reach them the same way this test exercises the storage layer directly.
describe('checklist item storage', () => {
    const agencyId = 0;
    const baseUrl = `/api/organizations/${agencyId}/compliance`;
    let server;
    let cookie;
    let adminUserId;
    let documentId;

    before(async function beforeHook() {
        this.timeout(15000);
        cookie = await getSessionCookie('grant-admin@usdigitalresponse.org');
        adminUserId = await knex('users').select('id').where({ email: 'grant-admin@usdigitalresponse.org' })
            .first()
            .then((row) => row.id);
        server = await makeTestServer();

        const uploadResponse = await server.post(`${baseUrl}/documents`)
            .set('Cookie', cookie)
            .field('grantId', '335255')
            .attach('file', FIXTURE_PDF_PATH);
        documentId = uploadResponse.body.document.id;
    });

    after(async () => {
        if (documentId) {
            await knex('checklist_items').where({ document_id: documentId }).del();
            await knex('grant_documents').where({ id: documentId }).del();
        }
        server.stop();
    });

    it('saves one initial checklist with storage-assigned audit fields even when analyses overlap', async () => {
        const empty = await db.createInitialChecklistItems({ documentId, items: [] });
        expect(empty).to.deep.equal([]);
        const request = {
            documentId,
            items: [
                buildChecklistItem({
                    category: 'reporting',
                    description: 'Submit quarterly performance reports within 30 days after each quarter.',
                    found: true,
                    sources: [{ documentId, pageNumber: 14, excerpt: 'Quarterly performance reports are due...' }],
                    dueDate: '2026-12-31',
                }),
                buildChecklistItem({
                    category: 'costShare',
                    description: 'Not found in the processed notice.',
                    found: false,
                }),
            ],
        };
        const saved = await Promise.all([
            db.createInitialChecklistItems(request),
            db.createInitialChecklistItems(request),
        ]);
        expect(saved.map((batch) => batch.length).sort()).to.deep.equal([0, 2]);
        const items = saved.flat();

        expect(items).to.have.length(2);
        const [reporting, costShare] = items;

        expect(reporting.document_id).to.equal(documentId);
        expect(reporting.category).to.equal('reporting');
        expect(reporting.found).to.equal(true);
        expect(reporting.sources).to.deep.equal([
            { documentId, pageNumber: 14, excerpt: 'Quarterly performance reports are due...' },
        ]);
        expect(reporting.due_date).to.equal('2026-12-31');
        expect(reporting.completion_status).to.equal('notStarted');
        expect(reporting.verification_status).to.equal('unverified');
        expect(reporting.is_user_edited).to.equal(false);
        expect(reporting.verified_by).to.equal(null);
        expect(reporting.version).to.equal(1);
        expect(reporting.id).to.be.a('number');
        expect(reporting.created_at).to.not.equal(null);

        expect(costShare.found).to.equal(false);
        expect(costShare.sources).to.deep.equal([]);
        expect(costShare.due_date).to.equal(null);
    });

    it('scopes reads to the organization that owns the document', async () => {
        const ownOrgItems = await db.getChecklistItemsForDocument({ documentId, agencyId });
        expect(ownOrgItems).to.have.length(2);

        const otherOrgItems = await db.getChecklistItemsForDocument({ documentId, agencyId: 384 });
        expect(otherOrgItems).to.have.length(0);
    });

    it('verifying an item sets verifiedBy/verifiedAt and bumps version without marking it user-edited', async () => {
        const [reporting] = await db.getChecklistItemsForDocument({ documentId, agencyId });

        const updated = await db.updateChecklistItem({
            itemId: reporting.id,
            agencyId,
            expectedVersion: reporting.version,
            verifiedByUserId: adminUserId,
            verificationStatus: 'verified',
        });

        expect(updated.verification_status).to.equal('verified');
        expect(updated.verified_by).to.equal(adminUserId);
        expect(updated.verified_at).to.not.equal(null);
        expect(updated.is_user_edited).to.equal(false);
        expect(updated.version).to.equal(reporting.version + 1);
    });

    it('editing content marks the item user-edited and leaves verification alone', async () => {
        const [, costShare] = await db.getChecklistItemsForDocument({ documentId, agencyId });

        const updated = await db.updateChecklistItem({
            itemId: costShare.id,
            agencyId,
            expectedVersion: costShare.version,
            description: 'A 10% local cost share is required per the notice.',
            userNotes: 'Confirmed with the program officer.',
        });

        expect(updated.description).to.equal('A 10% local cost share is required per the notice.');
        expect(updated.user_notes).to.equal('Confirmed with the program officer.');
        expect(updated.is_user_edited).to.equal(true);
        expect(updated.verification_status).to.equal('unverified');
        expect(updated.version).to.equal(costShare.version + 1);
    });

    it('sets and clears completedAt as completionStatus moves through states', async () => {
        const [reporting] = await db.getChecklistItemsForDocument({ documentId, agencyId });

        const completed = await db.updateChecklistItem({
            itemId: reporting.id,
            agencyId,
            expectedVersion: reporting.version,
            completionStatus: 'completed',
        });
        expect(completed.completion_status).to.equal('completed');
        expect(completed.completed_at).to.not.equal(null);

        const reopened = await db.updateChecklistItem({
            itemId: reporting.id,
            agencyId,
            expectedVersion: completed.version,
            completionStatus: 'inProgress',
        });
        expect(reopened.completion_status).to.equal('inProgress');
        expect(reopened.completed_at).to.equal(null);
    });

    it('rejects a stale expectedVersion instead of silently overwriting a concurrent edit', async () => {
        const [reporting] = await db.getChecklistItemsForDocument({ documentId, agencyId });

        const result = await db.updateChecklistItem({
            itemId: reporting.id,
            agencyId,
            expectedVersion: reporting.version - 1,
            userNotes: 'This should not be saved.',
        });

        expect(result).to.equal(null);
    });

    it('does not let a different organization update another organization\'s checklist item', async () => {
        const [reporting] = await db.getChecklistItemsForDocument({ documentId, agencyId });

        const result = await db.updateChecklistItem({
            itemId: reporting.id,
            agencyId: 384,
            expectedVersion: reporting.version,
            userNotes: 'Should not apply.',
        });

        expect(result).to.equal(null);
    });
});

// AN-15: the Checklist Contract's HTTP routes over the same storage layer the test above
// exercises directly. GET lists a document's items; PATCH edits, annotates, verifies, or rejects
// one by its own id, matching docs/g32-shared-api-contracts.md, "Checklist Contract".
describe('checklist items API', () => {
    const agencyId = 0;
    const otherAgencyId = 384;
    const baseUrl = `/api/organizations/${agencyId}/compliance`;
    const otherBaseUrl = `/api/organizations/${otherAgencyId}/compliance`;
    let server;
    let cookie;
    let nvCookie;
    let adminUserId;
    let documentId;
    let verifiableItem;
    let unverifiableItem;
    let notFoundItem;

    const PAGE_TEXT = 'Quarterly performance reports are due within 30 days after each quarter ends.';

    before(async function beforeHook() {
        this.timeout(15000);
        cookie = await getSessionCookie('grant-admin@usdigitalresponse.org');
        nvCookie = await getSessionCookie('user2@nv.example.com');
        adminUserId = await knex('users').select('id').where({ email: 'grant-admin@usdigitalresponse.org' })
            .first()
            .then((row) => row.id);
        server = await makeTestServer();

        const uploadResponse = await server.post(`${baseUrl}/documents`)
            .set('Cookie', cookie)
            .field('grantId', '335255')
            .attach('file', FIXTURE_PDF_PATH);
        documentId = uploadResponse.body.document.id;

        await knex('grant_document_pages').insert({
            document_id: documentId, page_number: 1, text: PAGE_TEXT, char_count: PAGE_TEXT.length,
        });

        const [verifiable, unverifiable, notFound] = await knex('checklist_items').insert([
            {
                document_id: documentId,
                category: 'reporting',
                description: 'Submit quarterly performance reports within 30 days after each quarter.',
                found: true,
                sources: JSON.stringify([{ documentId, pageNumber: 1, excerpt: PAGE_TEXT }]),
                completion_status: 'notStarted',
            },
            {
                document_id: documentId,
                category: 'costShare',
                description: 'A 10% local cost share is required.',
                found: true,
                sources: JSON.stringify([{ documentId, pageNumber: 1, excerpt: 'This sentence never appears on the page.' }]),
                completion_status: 'notStarted',
            },
            {
                document_id: documentId,
                category: 'eligibility',
                description: 'Not found in the processed notice.',
                found: false,
                sources: JSON.stringify([]),
                completion_status: 'notStarted',
            },
        ]).returning('*');
        verifiableItem = verifiable;
        unverifiableItem = unverifiable;
        notFoundItem = notFound;
    });

    after(async () => {
        if (documentId) {
            await knex('checklist_items').where({ document_id: documentId }).del();
            await knex('grant_document_pages').where({ document_id: documentId }).del();
            await knex('grant_documents').where({ id: documentId }).del();
        }
        server.stop();
    });

    describe('GET /documents/:documentId/checklist-items', () => {
        it('returns every item for the document, including one with no citation', async () => {
            const response = await server.get(`${baseUrl}/documents/${documentId}/checklist-items`).set('Cookie', cookie);
            expect(response.status).to.equal(200);
            expect(response.body.data).to.have.length(3);
            expect(response.body.pagination).to.deep.equal({
                currentPage: 1, perPage: 3, total: 3, lastPage: 1,
            });

            const item = response.body.data.find((row) => row.id === verifiableItem.id);
            expect(item).to.deep.include({
                id: verifiableItem.id,
                organizationId: agencyId,
                documentId,
                grantId: '335255',
                category: 'reporting',
                found: true,
                completionStatus: 'notStarted',
                isUserEdited: false,
                verificationStatus: 'unverified',
                verifiedBy: null,
                version: 1,
            });
            expect(item.sources).to.deep.equal([{ documentId, pageNumber: 1, excerpt: PAGE_TEXT }]);
        });

        it('returns 404 for a document that does not exist', async () => {
            const response = await server.get(`${baseUrl}/documents/999999999/checklist-items`).set('Cookie', cookie);
            expect(response.status).to.equal(404);
        });

        it('does not let a different organization list another organization\'s checklist items', async () => {
            const response = await server.get(`${otherBaseUrl}/documents/${documentId}/checklist-items`).set('Cookie', nvCookie);
            expect(response.status).to.equal(404);
        });
    });

    describe('PATCH /checklist-items/:itemId', () => {
        it('rejects an unknown field', async () => {
            const response = await server.patch(`${baseUrl}/checklist-items/${notFoundItem.id}`)
                .set('Cookie', cookie)
                .send({ expectedVersion: 1, category: 'other' });
            expect(response.status).to.equal(400);
            expect(response.body.error.details).to.deep.equal([{ field: 'category', issue: 'unsupported field' }]);
        });

        it('requires expectedVersion', async () => {
            const response = await server.patch(`${baseUrl}/checklist-items/${notFoundItem.id}`)
                .set('Cookie', cookie)
                .send({ userNotes: 'missing a version' });
            expect(response.status).to.equal(400);
            expect(response.body.error.details).to.deep.equal([{ field: 'expectedVersion', issue: 'must be a positive integer' }]);
        });

        it('requires at least one editable field', async () => {
            const response = await server.patch(`${baseUrl}/checklist-items/${notFoundItem.id}`)
                .set('Cookie', cookie)
                .send({ expectedVersion: 1 });
            expect(response.status).to.equal(400);
            expect(response.body.error.details[0].field).to.equal('body');
        });

        it('rejects an invalid dueDate', async () => {
            const response = await server.patch(`${baseUrl}/checklist-items/${notFoundItem.id}`)
                .set('Cookie', cookie)
                .send({ expectedVersion: 1, dueDate: 'not-a-date' });
            expect(response.status).to.equal(400);
            expect(response.body.error.details).to.deep.equal([{ field: 'dueDate', issue: 'must be a valid YYYY-MM-DD date, or null' }]);
        });

        it('rejects an invalid completionStatus', async () => {
            const response = await server.patch(`${baseUrl}/checklist-items/${notFoundItem.id}`)
                .set('Cookie', cookie)
                .send({ expectedVersion: 1, completionStatus: 'done' });
            expect(response.status).to.equal(400);
            expect(response.body.error.details).to.deep.equal([{ field: 'completionStatus', issue: 'must be one of notStarted, inProgress, completed, notApplicable' }]);
        });

        it('rejects an invalid verificationStatus', async () => {
            const response = await server.patch(`${baseUrl}/checklist-items/${notFoundItem.id}`)
                .set('Cookie', cookie)
                .send({ expectedVersion: 1, verificationStatus: 'approved' });
            expect(response.status).to.equal(400);
            expect(response.body.error.details).to.deep.equal([{ field: 'verificationStatus', issue: 'must be one of unverified, verified, rejected' }]);
        });

        it('returns 404 for an item that does not exist', async () => {
            const response = await server.patch(`${baseUrl}/checklist-items/999999999`)
                .set('Cookie', cookie)
                .send({ expectedVersion: 1, userNotes: 'anything' });
            expect(response.status).to.equal(404);
        });

        it('does not let a different organization patch another organization\'s checklist item', async () => {
            const response = await server.patch(`${otherBaseUrl}/checklist-items/${notFoundItem.id}`)
                .set('Cookie', nvCookie)
                .send({ expectedVersion: 1, userNotes: 'should not apply' });
            expect(response.status).to.equal(404);
        });

        it('edits the description and notes, marking the item user-edited without touching verification', async () => {
            const response = await server.patch(`${baseUrl}/checklist-items/${notFoundItem.id}`)
                .set('Cookie', cookie)
                .send({
                    expectedVersion: notFoundItem.version,
                    description: 'Confirmed not applicable to this notice.',
                    userNotes: 'Checked with the program officer.',
                });
            expect(response.status).to.equal(200);
            expect(response.body.checklistItem).to.deep.include({
                id: notFoundItem.id,
                description: 'Confirmed not applicable to this notice.',
                userNotes: 'Checked with the program officer.',
                isUserEdited: true,
                verificationStatus: 'unverified',
                version: notFoundItem.version + 1,
            });
            notFoundItem = { ...notFoundItem, version: notFoundItem.version + 1 };
        });

        it('clears a due date by sending null', async () => {
            const response = await server.patch(`${baseUrl}/checklist-items/${verifiableItem.id}`)
                .set('Cookie', cookie)
                .send({ expectedVersion: verifiableItem.version, dueDate: null });
            expect(response.status).to.equal(200);
            expect(response.body.checklistItem.dueDate).to.equal(null);
            verifiableItem = { ...verifiableItem, version: verifiableItem.version + 1 };
        });

        it('rejects a stale expectedVersion with a version conflict instead of overwriting it', async () => {
            const response = await server.patch(`${baseUrl}/checklist-items/${verifiableItem.id}`)
                .set('Cookie', cookie)
                .send({ expectedVersion: verifiableItem.version - 1, userNotes: 'should not be saved' });
            expect(response.status).to.equal(409);
            expect(response.body.error.code).to.equal('VERSION_CONFLICT');
        });

        it('refuses to verify a found item whose citation does not check out', async () => {
            const response = await server.patch(`${baseUrl}/checklist-items/${unverifiableItem.id}`)
                .set('Cookie', cookie)
                .send({ expectedVersion: unverifiableItem.version, verificationStatus: 'verified' });
            expect(response.status).to.equal(422);
            expect(response.body.error.code).to.equal('SOURCE_NOT_VERIFIABLE');
        });

        it('rejects an item without needing its citation to check out, since rejecting is not endorsing it', async () => {
            const response = await server.patch(`${baseUrl}/checklist-items/${unverifiableItem.id}`)
                .set('Cookie', cookie)
                .send({ expectedVersion: unverifiableItem.version, verificationStatus: 'rejected' });
            expect(response.status).to.equal(200);
            expect(response.body.checklistItem.verificationStatus).to.equal('rejected');
            expect(response.body.checklistItem.verifiedBy).to.equal(adminUserId);
        });

        it('verifies a found item whose citation checks out against the real page text', async () => {
            const response = await server.patch(`${baseUrl}/checklist-items/${verifiableItem.id}`)
                .set('Cookie', cookie)
                .send({ expectedVersion: verifiableItem.version, verificationStatus: 'verified' });
            expect(response.status).to.equal(200);
            expect(response.body.checklistItem).to.deep.include({
                id: verifiableItem.id,
                verificationStatus: 'verified',
                verifiedBy: adminUserId,
                // Already true from the earlier "clears a due date" test on this same item;
                // verifying an item is not itself a content edit, but it also does not undo one.
                isUserEdited: true,
                version: verifiableItem.version + 1,
            });
            expect(response.body.checklistItem.verifiedAt).to.not.equal(null);
        });
    });
});

// AN-16: the Checklist Contract's GET .../checklist-export, a readable CSV download over the
// same storage the tests above exercise directly, following the CSV download convention
// routes/grants.js already uses rather than inventing a new export mechanism.
describe('checklist export API', () => {
    const agencyId = 0;
    const otherAgencyId = 384;
    const baseUrl = `/api/organizations/${agencyId}/compliance`;
    const otherBaseUrl = `/api/organizations/${otherAgencyId}/compliance`;
    let server;
    let cookie;
    let nvCookie;
    let adminUser;
    let documentId;
    let emptyDocumentId;

    before(async function beforeHook() {
        this.timeout(15000);
        cookie = await getSessionCookie('grant-admin@usdigitalresponse.org');
        nvCookie = await getSessionCookie('user2@nv.example.com');
        adminUser = await knex('users').select('id', 'name', 'email').where({ email: 'grant-admin@usdigitalresponse.org' }).first();
        server = await makeTestServer();

        const upload = await server.post(`${baseUrl}/documents`)
            .set('Cookie', cookie)
            .field('grantId', '335255')
            .attach('file', FIXTURE_PDF_PATH);
        documentId = upload.body.document.id;

        // A second real upload of the same fixture bytes would collide on the (agencyId, sha256)
        // unique constraint (AN-05), so the empty-checklist case is a document row inserted
        // directly instead, needing no real PDF content since nothing here reads it.
        [{ id: emptyDocumentId }] = await knex('grant_documents').insert({
            agency_id: agencyId,
            grant_id: '335255',
            uploaded_by: adminUser.id,
            filename: 'empty-checklist-notice.pdf',
            mime_type: 'application/pdf',
            size_bytes: 0,
            sha256: 'an16-empty-checklist-document',
            storage_bucket: 'grant-documents',
            storage_key: 'an16-empty-checklist-document.pdf',
        }).returning('id');

        await knex('checklist_items').insert([
            {
                document_id: documentId,
                category: 'reporting',
                description: 'Submit quarterly performance reports within 30 days after each quarter.',
                found: true,
                sources: JSON.stringify([{ documentId, pageNumber: 14, excerpt: 'Quarterly reports are due...' }]),
                possibly_affected_by_quality_issue: false,
                due_date: '2026-12-31',
                completion_status: 'inProgress',
                user_notes: 'Confirmed with the program officer.',
                is_user_edited: true,
                verification_status: 'verified',
                verified_by: adminUser.id,
                verified_at: new Date(),
            },
            {
                document_id: documentId,
                category: 'costShare',
                description: 'Not found in the processed notice.',
                found: false,
                sources: JSON.stringify([]),
                completion_status: 'notStarted',
            },
        ]);
    });

    after(async () => {
        if (documentId) {
            await knex('checklist_items').where({ document_id: documentId }).del();
            await knex('grant_documents').where({ id: documentId }).del();
        }
        if (emptyDocumentId) {
            await knex('grant_documents').where({ id: emptyDocumentId }).del();
        }
        server.stop();
    });

    it('downloads a readable CSV with one row per checklist item', async () => {
        const response = await server.get(`${baseUrl}/documents/${documentId}/checklist-export`).set('Cookie', cookie);

        expect(response.status).to.equal(200);
        expect(response.headers['content-type']).to.match(/text\/csv/);
        expect(response.headers['content-disposition']).to.equal(`attachment; filename=checklist-document-${documentId}.csv`);

        const lines = response.text.trim().split('\n');
        expect(lines).to.have.length(3);
        expect(lines[0]).to.equal('Category,Description,Found,Source Citations,Possibly Affected By Quality Issue,Due Date,Completion Status,Verification Status,Verified By,Verified At,User Notes,Edited By User');

        expect(response.text).to.include('Reporting,Submit quarterly performance reports within 30 days after each quarter.,Yes,p.14: Quarterly reports are due...,No,2026-12-31,In progress,verified,');
        expect(response.text).to.include(adminUser.name || adminUser.email);
        // verifiedAt must be a real readable date, not a Date object silently cast to an epoch
        // number by csv-stringify.
        expect(response.text).to.match(/,\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z,Confirmed with the program officer\.,Yes/);
        expect(response.text).to.include('Cost share,Not found in the processed notice.,No,,No,,Not started,unverified,,,,No');
    });

    it('still returns a well-formed CSV with just a header when the document has no checklist items yet', async () => {
        const response = await server.get(`${baseUrl}/documents/${emptyDocumentId}/checklist-export`).set('Cookie', cookie);

        expect(response.status).to.equal(200);
        const lines = response.text.trim().split('\n');
        expect(lines[0]).to.equal('Category,Description,Found,Source Citations,Possibly Affected By Quality Issue,Due Date,Completion Status,Verification Status,Verified By,Verified At,User Notes,Edited By User');
        expect(lines).to.have.length(2);
    });

    it('returns 404 for a document that does not exist', async () => {
        const response = await server.get(`${baseUrl}/documents/999999999/checklist-export`).set('Cookie', cookie);
        expect(response.status).to.equal(404);
    });

    it('does not let a different organization export another organization\'s checklist', async () => {
        const response = await server.get(`${otherBaseUrl}/documents/${documentId}/checklist-export`).set('Cookie', nvCookie);
        expect(response.status).to.equal(404);
    });
});

// AN-17 follow-up (Connor's report): a retry after a partially-failed analysis run must be able
// to add the obligations it missed the first time, without duplicating what already saved
// successfully or touching anything a person has since edited or verified.
describe('addMissingChecklistItems (AN-17 follow-up retry behavior)', () => {
    const agencyId = 0;
    let server;
    let cookie;
    let documentId;

    before(async function beforeHook() {
        this.timeout(15000);
        cookie = await getSessionCookie('grant-admin@usdigitalresponse.org');
        server = await makeTestServer();

        const uploadResponse = await server.post(`/api/organizations/${agencyId}/compliance/documents`)
            .set('Cookie', cookie)
            .field('grantId', '335255')
            .attach('file', FIXTURE_PDF_PATH);
        documentId = uploadResponse.body.document.id;
    });

    after(async () => {
        if (documentId) {
            await knex('checklist_items').where({ document_id: documentId }).del();
            await knex('grant_documents').where({ id: documentId }).del();
        }
        server.stop();
    });

    it('adds only the items a retry found that an earlier, incomplete run missed', async () => {
        const [reporting] = await knex('checklist_items').insert({
            document_id: documentId,
            category: 'reporting',
            description: 'Submit quarterly performance reports within 30 days after each quarter.',
            found: true,
            sources: JSON.stringify([{ documentId, pageNumber: 1, excerpt: 'Quarterly reports are due...' }]),
            verification_status: 'verified',
        }).returning('*');

        const saved = await db.addMissingChecklistItems({
            documentId,
            items: [
                buildChecklistItem({
                    // Same description, due date, and cited excerpt as the existing item (AN-17
                    // follow-up, Connor's sixth report on pull request #57: all three must now
                    // agree to be treated as the same obligation the first run already found),
                    // so it is not added again.
                    category: 'reporting',
                    description: 'Submit quarterly performance reports within 30 days after each quarter.',
                    found: true,
                    sources: [{ documentId, pageNumber: 1, excerpt: 'Quarterly reports are due...' }],
                }),
                buildChecklistItem({
                    // A different category and page: the obligation the first, incomplete run
                    // never reached.
                    category: 'recordRetention',
                    description: 'Retain records for three years after closeout.',
                    found: true,
                    sources: [{ documentId, pageNumber: 5, excerpt: 'Records must be retained for three years' }],
                }),
            ],
        });

        expect(saved).to.have.length(1);
        expect(saved[0].category).to.equal('recordRetention');

        const allItems = await db.getChecklistItemsForDocument({ documentId, agencyId });
        expect(allItems).to.have.length(2);

        const unchangedReporting = allItems.find((item) => item.id === reporting.id);
        expect(unchangedReporting.version).to.equal(reporting.version);
        expect(unchangedReporting.verification_status).to.equal('verified');
        expect(unchangedReporting.description).to.equal(reporting.description);
    });

    it('adds nothing and returns an empty array when a candidate exactly repeats an item already on file', async () => {
        const saved = await db.addMissingChecklistItems({
            documentId,
            items: [
                buildChecklistItem({
                    category: 'recordRetention',
                    // Same description and cited excerpt as the saved recordRetention item,
                    // aside from case and whitespace, and the same (absent) due date: an exact
                    // repeat on all three, so it is skipped.
                    description: '  RETAIN RECORDS for three years   after closeout.',
                    found: true,
                    sources: [{ documentId, pageNumber: 5, excerpt: '  records must be retained   for three years' }],
                }),
            ],
        });

        expect(saved).to.deep.equal([]);
        const allItems = await db.getChecklistItemsForDocument({ documentId, agencyId });
        expect(allItems).to.have.length(2);
    });

    // AN-17 follow-up, Connor's fifth report on pull request #57: fuzzy matching on wording was
    // removed because it kept treating genuinely different obligations as duplicates. Worded
    // differently than the saved "Retain records for three years after closeout." and citing a
    // different excerpt, this no longer matches anything exactly, so it is kept for a person to
    // review instead of silently dropped.
    it('keeps a reworded repeat for human review now that fuzzy matching is removed', async () => {
        const saved = await db.addMissingChecklistItems({
            documentId,
            items: [
                buildChecklistItem({
                    category: 'recordRetention',
                    description: 'Records related to this award must be kept for a period of three years following closeout.',
                    found: true,
                    sources: [{ documentId, pageNumber: 5, excerpt: 'different excerpt, same page' }],
                }),
            ],
        });

        expect(saved).to.have.length(1);
        const allItems = await db.getChecklistItemsForDocument({ documentId, agencyId });
        expect(allItems).to.have.length(3);
    });

    it('returns an empty array for a document that does not exist, instead of throwing', async () => {
        const saved = await db.addMissingChecklistItems({
            documentId: 999999999,
            items: [buildChecklistItem({
                category: 'deadline', description: 'Should never be saved.', found: true, sources: [{ documentId: 999999999, pageNumber: 1, excerpt: 'x' }],
            })],
        });
        expect(saved).to.deep.equal([]);
    });
});

// Connor's bug report on pull request #57: a long page split across two chunks can state two
// different obligations in the same category. When one chunk fails and a retry later succeeds on
// both, the old category+page-only dedup key treated both as duplicates of the one obligation
// already on file and dropped the second, genuinely new one. Isolated in its own document rather
// than reusing the block above's, since that block's tests depend on each other's exact item
// counts.
describe('addMissingChecklistItems (distinguishes two obligations sharing a page and category)', () => {
    const agencyId = 0;
    let server;
    let cookie;
    let documentId;

    before(async function beforeHook() {
        this.timeout(15000);
        cookie = await getSessionCookie('grant-admin@usdigitalresponse.org');
        server = await makeTestServer();

        const uploadResponse = await server.post(`/api/organizations/${agencyId}/compliance/documents`)
            .set('Cookie', cookie)
            .field('grantId', '335255')
            .attach('file', FIXTURE_PDF_PATH);
        documentId = uploadResponse.body.document.id;
    });

    after(async () => {
        if (documentId) {
            await knex('checklist_items').where({ document_id: documentId }).del();
            await knex('grant_documents').where({ id: documentId }).del();
        }
        server.stop();
    });

    it('keeps a second, different obligation on the same page and category instead of dropping it alongside a true duplicate', async () => {
        await knex('checklist_items').insert({
            document_id: documentId,
            category: 'submission',
            description: 'Submit the original signed SF-424 application form with an original ink signature.',
            found: true,
            sources: JSON.stringify([{ documentId, pageNumber: 8, excerpt: 'Submit the signed SF-424...' }]),
        });

        const saved = await db.addMissingChecklistItems({
            documentId,
            items: [
                buildChecklistItem({
                    // Same description and cited excerpt as the item already on file (AN-17
                    // follow-up, Connor's sixth report on pull request #57: both, plus the due
                    // date, must now agree): the chunk that already succeeded on the first,
                    // incomplete run finding it again.
                    category: 'submission',
                    description: 'Submit the original signed SF-424 application form with an original ink signature.',
                    found: true,
                    sources: [{ documentId, pageNumber: 8, excerpt: 'Submit the signed SF-424...' }],
                }),
                buildChecklistItem({
                    // A genuinely different obligation, sharing only the category and page: the
                    // one the earlier run's failed chunk never reached.
                    category: 'submission',
                    description: 'Include a certificate of insurance covering the full project period.',
                    found: true,
                    sources: [{ documentId, pageNumber: 8, excerpt: 'A certificate of insurance...' }],
                }),
            ],
        });

        expect(saved).to.have.length(1);
        expect(saved[0].description).to.equal('Include a certificate of insurance covering the full project period.');

        const allItems = await db.getChecklistItemsForDocument({ documentId, agencyId });
        const submissionItems = allItems.filter((item) => item.category === 'submission');
        expect(submissionItems).to.have.length(2);
    });
});

// Connor's second round of feedback on pull request #57: two more retry cases the first fix
// missed. Isolated in its own document for the same reason as the block above.
describe('addMissingChecklistItems (edited items and numeric deadlines)', () => {
    const agencyId = 0;
    let server;
    let cookie;
    let documentId;

    before(async function beforeHook() {
        this.timeout(15000);
        cookie = await getSessionCookie('grant-admin@usdigitalresponse.org');
        server = await makeTestServer();

        const uploadResponse = await server.post(`/api/organizations/${agencyId}/compliance/documents`)
            .set('Cookie', cookie)
            .field('grantId', '335255')
            .attach('file', FIXTURE_PDF_PATH);
        documentId = uploadResponse.body.document.id;
    });

    after(async () => {
        if (documentId) {
            await knex('checklist_items').where({ document_id: documentId }).del();
            await knex('grant_documents').where({ id: documentId }).del();
        }
        server.stop();
    });

    // AN-17 follow-up, Connor's sixth report on pull request #57: recognizing an item by its
    // citation alone, regardless of its description, is no longer enough on its own; the skip
    // rule now also requires the description (and due date) to agree. A reworded description is
    // kept for review even when the retry quotes the exact same sentence the edited item's own
    // citation does, while the edited item's own edits and verification are left exactly as they
    // were.
    it('keeps a retry item whose description no longer matches an edited item, even when the citation is quoted exactly the same way', async () => {
        const [edited] = await knex('checklist_items').insert({
            document_id: documentId,
            category: 'reporting',
            // Reworded by a person into their own words, nothing like the AI's original phrasing.
            description: 'Already checked, we file this one on time every quarter.',
            found: true,
            sources: JSON.stringify([{ documentId, pageNumber: 3, excerpt: 'Quarterly performance reports are due within 30 days after each quarter.' }]),
            verification_status: 'verified',
            is_user_edited: true,
        }).returning('*');

        const saved = await db.addMissingChecklistItems({
            documentId,
            items: [
                buildChecklistItem({
                    category: 'reporting',
                    description: 'Submit quarterly performance reports to the awarding agency within 30 days after each quarter.',
                    found: true,
                    // Quotes the document the same way the original run did, aside from case and
                    // whitespace, but the description above no longer resembles the edited
                    // item's at all, so this is no longer recognized as the same obligation.
                    sources: [{ documentId, pageNumber: 3, excerpt: '  QUARTERLY performance reports are due within 30 days   after each quarter.' }],
                }),
            ],
        });

        expect(saved).to.have.length(1);

        const allItems = await db.getChecklistItemsForDocument({ documentId, agencyId });
        const page3Items = allItems.filter((item) => item.sources.some((source) => source.pageNumber === 3));
        expect(page3Items).to.have.length(2);
        const unchangedEdited = page3Items.find((item) => item.id === edited.id);
        expect(unchangedEdited.description).to.equal(edited.description);
        expect(unchangedEdited.verification_status).to.equal('verified');
        expect(unchangedEdited.version).to.equal(edited.version);
    });

    // AN-17 follow-up, Connor's fifth report on pull request #57: a retry's own quote of the same
    // page need not come out word-for-word the same way twice. With fuzzy matching removed, a
    // citation this differently worded no longer counts as the same evidence, so the retry item
    // is kept instead of silently dropped, while the person's edit and verification on the
    // existing item are left exactly as they were.
    it('keeps a reworded repeat alongside an edited item, without touching that item\'s edits or verification', async () => {
        const [edited] = await knex('checklist_items').insert({
            document_id: documentId,
            category: 'reporting',
            description: 'Already checked, we file this one on time every quarter, every year.',
            found: true,
            sources: JSON.stringify([{ documentId, pageNumber: 4, excerpt: 'Quarterly performance reports are due within 30 days after each quarter.' }]),
            verification_status: 'verified',
            is_user_edited: true,
        }).returning('*');

        const saved = await db.addMissingChecklistItems({
            documentId,
            items: [
                buildChecklistItem({
                    category: 'reporting',
                    description: 'Submit quarterly performance reports to the awarding agency within 30 days after each quarter.',
                    found: true,
                    sources: [{ documentId, pageNumber: 4, excerpt: 'Quarterly reports must be submitted within 30 days of each quarter.' }],
                }),
            ],
        });

        expect(saved).to.have.length(1);

        const allItems = await db.getChecklistItemsForDocument({ documentId, agencyId });
        const page4Items = allItems.filter((item) => item.sources.some((source) => source.pageNumber === 4));
        expect(page4Items).to.have.length(2);
        const unchangedEdited = page4Items.find((item) => item.id === edited.id);
        expect(unchangedEdited.description).to.equal(edited.description);
        expect(unchangedEdited.verification_status).to.equal('verified');
        expect(unchangedEdited.version).to.equal(edited.version);
    });

    it('keeps a different obligation with a different numeric deadline instead of treating it as a duplicate', async () => {
        await knex('checklist_items').insert({
            document_id: documentId,
            category: 'reporting',
            description: 'Submit a quarterly performance report to the awarding agency within 30 days after the end of each calendar quarter.',
            found: true,
            sources: JSON.stringify([{ documentId, pageNumber: 9, excerpt: 'Quarterly reports are due within 30 days.' }]),
        });

        const saved = await db.addMissingChecklistItems({
            documentId,
            items: [
                buildChecklistItem({
                    category: 'reporting',
                    description: 'Submit an annual performance report to the awarding agency within 90 days after the end of the project period.',
                    found: true,
                    sources: [{ documentId, pageNumber: 9, excerpt: 'An annual report is due within 90 days.' }],
                }),
            ],
        });

        expect(saved).to.have.length(1);
        expect(saved[0].description).to.equal('Submit an annual performance report to the awarding agency within 90 days after the end of the project period.');
    });

    // Connor's second report on pull request #57: a quarterly financial report for 2026 due in 30
    // days, and an annual financial report for 2026 due in 90 days, on the same page. A retry that
    // finds both after the annual report's chunk failed on the first run must keep both, not drop
    // the annual report as a duplicate of the quarterly one just because they share a year.
    it('keeps both obligations when the only thing they share is a reporting year, not the deadline itself', async () => {
        const [quarterly] = await knex('checklist_items').insert({
            document_id: documentId,
            category: 'reporting',
            description: 'Submit the quarterly financial report for 2026 within 30 days after the end of each quarter.',
            found: true,
            sources: JSON.stringify([{ documentId, pageNumber: 12, excerpt: 'The quarterly financial report for 2026 is due within 30 days.' }]),
        }).returning('*');

        const saved = await db.addMissingChecklistItems({
            documentId,
            items: [
                buildChecklistItem({
                    // Same description and cited excerpt as the item already on file (AN-17
                    // follow-up, Connor's sixth report on pull request #57): the chunk that
                    // already succeeded on the first, incomplete run finding it again.
                    category: 'reporting',
                    description: 'Submit the quarterly financial report for 2026 within 30 days after the end of each quarter.',
                    found: true,
                    sources: [{ documentId, pageNumber: 12, excerpt: 'The quarterly financial report for 2026 is due within 30 days.' }],
                }),
                buildChecklistItem({
                    // The annual report: a genuinely different obligation that shares the
                    // reporting year, and the page, with the quarterly one, but not the deadline.
                    category: 'reporting',
                    description: 'Submit the annual financial report for 2026 within 90 days after the end of the project period.',
                    found: true,
                    sources: [{ documentId, pageNumber: 12, excerpt: 'The annual financial report for 2026 is due within 90 days.' }],
                }),
            ],
        });

        expect(saved).to.have.length(1);
        expect(saved[0].description).to.equal('Submit the annual financial report for 2026 within 90 days after the end of the project period.');

        const allItems = await db.getChecklistItemsForDocument({ documentId, agencyId });
        const page12Items = allItems.filter((item) => item.sources.some((source) => source.pageNumber === 12));
        expect(page12Items).to.have.length(2);
        const unchangedQuarterly = page12Items.find((item) => item.id === quarterly.id);
        expect(unchangedQuarterly.description).to.equal(quarterly.description);
    });

    // Connor's third report on pull request #57: a quarterly report due in 30 days and an annual
    // report also due in 30 days, measured from the fiscal year rather than the quarter, were
    // wrongly treated as a duplicate since every number they mention matches. Only the reporting
    // cadence itself (quarter vs. fiscal year) tells them apart.
    it('keeps both obligations when they share every number but name a different reporting cadence', async () => {
        const [quarterly] = await knex('checklist_items').insert({
            document_id: documentId,
            category: 'reporting',
            description: 'Submit the quarterly financial report within 30 days after the end of each quarter.',
            found: true,
            sources: JSON.stringify([{ documentId, pageNumber: 15, excerpt: 'The quarterly financial report is due within 30 days after each quarter.' }]),
        }).returning('*');

        const saved = await db.addMissingChecklistItems({
            documentId,
            items: [
                buildChecklistItem({
                    // Same description and cited excerpt as the item already on file (AN-17
                    // follow-up, Connor's sixth report on pull request #57): the chunk that
                    // already succeeded on the first, incomplete run finding it again.
                    category: 'reporting',
                    description: 'Submit the quarterly financial report within 30 days after the end of each quarter.',
                    found: true,
                    sources: [{ documentId, pageNumber: 15, excerpt: 'The quarterly financial report is due within 30 days after each quarter.' }],
                }),
                buildChecklistItem({
                    // The annual report: a genuinely different obligation, sharing the category,
                    // page, and even the day count, but measured from the fiscal year instead.
                    category: 'reporting',
                    description: 'Submit the annual financial report within 30 days after the fiscal year ends.',
                    found: true,
                    sources: [{ documentId, pageNumber: 15, excerpt: 'The annual financial report is due within 30 days after the fiscal year ends.' }],
                }),
            ],
        });

        expect(saved).to.have.length(1);
        expect(saved[0].description).to.equal('Submit the annual financial report within 30 days after the fiscal year ends.');

        const allItems = await db.getChecklistItemsForDocument({ documentId, agencyId });
        const page15Items = allItems.filter((item) => item.sources.some((source) => source.pageNumber === 15));
        expect(page15Items).to.have.length(2);
        const unchangedQuarterly = page15Items.find((item) => item.id === quarterly.id);
        expect(unchangedQuarterly.description).to.equal(quarterly.description);
    });

    // Connor's fourth report on pull request #57: wording the year-end requirement as "after the
    // year ends" instead of "annual" or "fiscal" names no recognized cadence term at all, so the
    // previous fix (which only compared cadence when both sides named one) let it through
    // uncompared and the retry kept only the quarterly item.
    it('keeps both obligations when one names a cadence the other does not name at all', async () => {
        const [quarterly] = await knex('checklist_items').insert({
            document_id: documentId,
            category: 'reporting',
            description: 'Submit the quarterly financial report within 30 days after the end of each quarter.',
            found: true,
            sources: JSON.stringify([{ documentId, pageNumber: 21, excerpt: 'The quarterly financial report is due within 30 days after each quarter.' }]),
        }).returning('*');

        const saved = await db.addMissingChecklistItems({
            documentId,
            items: [
                buildChecklistItem({
                    // Same description and cited excerpt as the item already on file (AN-17
                    // follow-up, Connor's sixth report on pull request #57): the chunk that
                    // already succeeded on the first, incomplete run finding it again.
                    category: 'reporting',
                    description: 'Submit the quarterly financial report within 30 days after the end of each quarter.',
                    found: true,
                    sources: [{ documentId, pageNumber: 21, excerpt: 'The quarterly financial report is due within 30 days after each quarter.' }],
                }),
                buildChecklistItem({
                    // The year-end report: a genuinely different obligation, worded plainly enough
                    // that it names no recognized cadence term at all.
                    category: 'reporting',
                    description: 'Submit the financial report within 30 days after the year ends.',
                    found: true,
                    sources: [{ documentId, pageNumber: 21, excerpt: 'The financial report is due within 30 days after the year ends.' }],
                }),
            ],
        });

        expect(saved).to.have.length(1);
        expect(saved[0].description).to.equal('Submit the financial report within 30 days after the year ends.');

        const allItems = await db.getChecklistItemsForDocument({ documentId, agencyId });
        const page21Items = allItems.filter((item) => item.sources.some((source) => source.pageNumber === 21));
        expect(page21Items).to.have.length(2);
        const unchangedQuarterly = page21Items.find((item) => item.id === quarterly.id);
        expect(unchangedQuarterly.description).to.equal(quarterly.description);
    });
});

// Connor's fifth report on pull request #57: fuzzy matching between an existing item and a retry
// candidate was removed entirely, since each attempt to tune it around a reported false positive
// (shared boilerplate, a shared number, a shared or absent cadence term) just found a new one,
// here a month-end report and a year-end report sharing the same day count. A candidate is now
// skipped only when its description, due date, AND a cited excerpt all match an existing item's
// exactly, aside from case and whitespace on the text (AN-17 follow-up, Connor's sixth report:
// requiring all three, not just one, closed a gap where two different obligations could share an
// exact citation); anything less certain is kept for a person to review. Isolated in its own
// document for the same reason as the blocks above.
describe('addMissingChecklistItems (exact match only, fuzzy matching removed)', () => {
    const agencyId = 0;
    let server;
    let cookie;
    let documentId;

    before(async function beforeHook() {
        this.timeout(15000);
        cookie = await getSessionCookie('grant-admin@usdigitalresponse.org');
        server = await makeTestServer();

        const uploadResponse = await server.post(`/api/organizations/${agencyId}/compliance/documents`)
            .set('Cookie', cookie)
            .field('grantId', '335255')
            .attach('file', FIXTURE_PDF_PATH);
        documentId = uploadResponse.body.document.id;
    });

    after(async () => {
        if (documentId) {
            await knex('checklist_items').where({ document_id: documentId }).del();
            await knex('grant_documents').where({ id: documentId }).del();
        }
        server.stop();
    });

    it('keeps a month-end obligation and a year-end obligation that share the same day count', async () => {
        const [monthly] = await knex('checklist_items').insert({
            document_id: documentId,
            category: 'reporting',
            description: 'Submit the report within 30 days after each month ends.',
            found: true,
            sources: JSON.stringify([{ documentId, pageNumber: 30, excerpt: 'The report is due within 30 days after each month ends.' }]),
        }).returning('*');

        const saved = await db.addMissingChecklistItems({
            documentId,
            items: [
                buildChecklistItem({
                    // The year-end report: a genuinely different obligation, sharing the category,
                    // page, and day count, but measured from the year instead of the month.
                    category: 'reporting',
                    description: 'Submit the report within 30 days after the year ends.',
                    found: true,
                    sources: [{ documentId, pageNumber: 30, excerpt: 'The report is due within 30 days after the year ends.' }],
                }),
            ],
        });

        expect(saved).to.have.length(1);
        expect(saved[0].description).to.equal('Submit the report within 30 days after the year ends.');

        const allItems = await db.getChecklistItemsForDocument({ documentId, agencyId });
        const page30Items = allItems.filter((item) => item.sources.some((source) => source.pageNumber === 30));
        expect(page30Items).to.have.length(2);
        const unchangedMonthly = page30Items.find((item) => item.id === monthly.id);
        expect(unchangedMonthly.description).to.equal(monthly.description);
    });

    it('still skips an exact repeat of an existing item, aside from case and whitespace', async () => {
        await knex('checklist_items').insert({
            document_id: documentId,
            category: 'reporting',
            description: 'Submit the report within 30 days after each month ends.',
            found: true,
            sources: JSON.stringify([{ documentId, pageNumber: 31, excerpt: 'The report is due within 30 days after each month ends.' }]),
        });

        const saved = await db.addMissingChecklistItems({
            documentId,
            items: [
                buildChecklistItem({
                    category: 'reporting',
                    // Description and cited excerpt both match exactly, aside from case and
                    // whitespace, and the due date matches too (both absent).
                    description: '  submit THE report within 30 days   after each month ends.',
                    found: true,
                    sources: [{ documentId, pageNumber: 31, excerpt: '  THE REPORT is due within 30 days   after each month ends.' }],
                }),
            ],
        });

        expect(saved).to.deep.equal([]);
        const allItems = await db.getChecklistItemsForDocument({ documentId, agencyId });
        const page31Items = allItems.filter((item) => item.sources.some((source) => source.pageNumber === 31));
        expect(page31Items).to.have.length(1);
    });

    // Connor's sixth report on pull request #57: a single sentence can state two separate
    // deadlines, so two genuinely different obligations can cite the exact same excerpt.
    // Matching on the citation alone, as the previous round did, wrongly skipped the second one;
    // the skip rule now also requires the description and due date to agree.
    it('keeps two distinct obligations that cite the same sentence, since their descriptions and due dates differ', async () => {
        const sharedExcerpt = 'Submit the mid-year report by June 30, 2026, and the year-end report by December 31, 2026.';
        const [midYear] = await knex('checklist_items').insert({
            document_id: documentId,
            category: 'reporting',
            description: 'Submit the mid-year report.',
            found: true,
            due_date: '2026-06-30',
            sources: JSON.stringify([{ documentId, pageNumber: 40, excerpt: sharedExcerpt }]),
        }).returning('*');

        const saved = await db.addMissingChecklistItems({
            documentId,
            items: [
                buildChecklistItem({
                    // The chunk that already succeeded on the first, incomplete run finding the
                    // mid-year report again: a true duplicate, matching on description, due date,
                    // and citation all at once.
                    category: 'reporting',
                    description: 'Submit the mid-year report.',
                    found: true,
                    dueDate: '2026-06-30',
                    sources: [{ documentId, pageNumber: 40, excerpt: sharedExcerpt }],
                }),
                buildChecklistItem({
                    // The year-end report: a genuinely different obligation that happens to cite
                    // the exact same sentence, since that sentence states both deadlines at once.
                    category: 'reporting',
                    description: 'Submit the year-end report.',
                    found: true,
                    dueDate: '2026-12-31',
                    sources: [{ documentId, pageNumber: 40, excerpt: sharedExcerpt }],
                }),
            ],
        });

        expect(saved).to.have.length(1);
        expect(saved[0].description).to.equal('Submit the year-end report.');

        const allItems = await db.getChecklistItemsForDocument({ documentId, agencyId });
        const page40Items = allItems.filter((item) => item.sources.some((source) => source.pageNumber === 40));
        expect(page40Items).to.have.length(2);
        const unchangedMidYear = page40Items.find((item) => item.id === midYear.id);
        expect(unchangedMidYear.description).to.equal(midYear.description);
        expect(unchangedMidYear.due_date).to.equal('2026-06-30');
    });
});
