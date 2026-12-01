const { expect } = require('chai');
const {
    CHECKLIST_CATEGORIES, COMPLETION_STATUSES, createChecklistItem, describesSameObligation,
} = require('../../src/lib/checklistItemSchema');

const baseArgs = {
    documentId: 27,
    grantId: 335255,
    category: 'reporting',
    description: 'Submit quarterly performance reports within 30 days after each quarter.',
    found: true,
    sources: [{ documentId: 27, pageNumber: 14, excerpt: 'Quarterly performance reports are due within 30 days...' }],
};

describe('createChecklistItem', () => {
    it('builds an item carrying every field the Checklist Contract requires', () => {
        const item = createChecklistItem(baseArgs);
        expect(item.documentId).to.equal(27);
        expect(item.grantId).to.equal(335255);
        expect(item.category).to.equal('reporting');
        expect(item.description).to.equal(baseArgs.description);
        expect(item.found).to.equal(true);
        expect(item.sources).to.deep.equal(baseArgs.sources);
        expect(item.possiblyAffectedByQualityIssue).to.equal(false);
        expect(item.dueDate).to.equal(null);
        expect(item.completionStatus).to.equal('notStarted');
        expect(item.userNotes).to.equal(null);
        expect(item.isUserEdited).to.equal(false);
        expect(item.verificationStatus).to.equal('unverified');
        expect(item.verifiedBy).to.equal(null);
        expect(item.verifiedAt).to.equal(null);
    });

    it('accepts a due date and a quality-issue flag', () => {
        const item = createChecklistItem({
            ...baseArgs, dueDate: '2026-12-31', possiblyAffectedByQualityIssue: true,
        });
        expect(item.dueDate).to.equal('2026-12-31');
        expect(item.possiblyAffectedByQualityIssue).to.equal(true);
    });

    it('defaults sources to an empty array when not given', () => {
        const item = createChecklistItem({ ...baseArgs, sources: undefined, found: false });
        expect(item.sources).to.deep.equal([]);
    });

    it('does not share a sources array reference across two items', () => {
        const first = createChecklistItem({ ...baseArgs, sources: undefined });
        const second = createChecklistItem({ ...baseArgs, sources: undefined });
        first.sources.push({ documentId: 27, pageNumber: 1, excerpt: 'x' });
        expect(second.sources).to.deep.equal([]);
    });

    it('rejects a category outside the contract', () => {
        expect(() => createChecklistItem({ ...baseArgs, category: 'invalidCategory' }))
            .to.throw('Unknown checklist item category: invalidCategory');
    });

    CHECKLIST_CATEGORIES.forEach((category) => {
        it(`accepts the allowed category "${category}"`, () => {
            const item = createChecklistItem({ ...baseArgs, category });
            expect(item.category).to.equal(category);
        });
    });
});

describe('COMPLETION_STATUSES', () => {
    it('matches the Checklist Completion States the shared contract defines', () => {
        expect(COMPLETION_STATUSES).to.deep.equal([
            'notStarted', 'inProgress', 'completed', 'notApplicable',
        ]);
    });
});

describe('describesSameObligation', () => {
    it('treats a reworded repeat of the same obligation as the same obligation', () => {
        expect(describesSameObligation(
            'Retain records for three years after closeout.',
            'Records related to this award must be kept for a period of three years following closeout.',
        )).to.equal(true);
    });

    it('treats two different obligations sharing a page and category as different', () => {
        expect(describesSameObligation(
            'Submit the original signed SF-424 application form with an original ink signature.',
            'Include a certificate of insurance covering the full project period.',
        )).to.equal(false);
    });

    it('is not fooled by two different obligations that happen to share a few common words', () => {
        expect(describesSameObligation(
            'Submit a certified audit report within 90 days of the project end date.',
            'Submit a certificate of insurance within 30 days of the award start date.',
        )).to.equal(false);
    });

    it('returns false when either description is empty', () => {
        expect(describesSameObligation('', 'Retain records for three years.')).to.equal(false);
        expect(describesSameObligation('Retain records for three years.', '')).to.equal(false);
        expect(describesSameObligation(null, null)).to.equal(false);
    });

    // Connor's follow-up report on pull request #57: a quarterly report due in 30 days and an
    // annual report due in 90 days, both built from the same boilerplate pattern, were wrongly
    // treated as a duplicate. The day count is often the only thing distinguishing them.
    it('treats a difference in a numeric deadline as a different obligation, even with heavy shared boilerplate', () => {
        expect(describesSameObligation(
            'Submit a quarterly performance report to the awarding agency within 30 days after the end of each calendar quarter during the project period.',
            'Submit an annual performance report to the awarding agency within 90 days after the end of the project period.',
        )).to.equal(false);
    });

    // Connor's second report on pull request #57: a quarterly financial report for 2026 due in 30
    // days, and an annual financial report for 2026 due in 90 days, were wrongly treated as a
    // duplicate because they also share the reporting year. A number in common must not excuse a
    // different one disagreeing.
    it('treats a shared year as insufficient to excuse a differing day count', () => {
        expect(describesSameObligation(
            'Submit the quarterly financial report for 2026 within 30 days after the end of each quarter.',
            'Submit the annual financial report for 2026 within 90 days after the end of the project period.',
        )).to.equal(false);
    });

    // Connor's third report on pull request #57: a quarterly report due in 30 days and an annual
    // report also due in 30 days (measured from the fiscal year, not the quarter) were wrongly
    // treated as a duplicate, since they share every number. The reporting cadence itself (quarter
    // vs. fiscal year) is the only thing that tells them apart here.
    it('treats a different reporting cadence as a different obligation, even when every number matches', () => {
        expect(describesSameObligation(
            'Submit the quarterly financial report within 30 days after the end of each quarter.',
            'Submit the annual financial report within 30 days after the fiscal year ends.',
        )).to.equal(false);
    });

    it('still recognizes a reworded repeat when both mention the same reporting cadence', () => {
        expect(describesSameObligation(
            'Submit the quarterly financial report within 30 days after the end of each quarter.',
            'The quarterly financial report is due to the awarding agency within 30 days of each quarter.',
        )).to.equal(true);
    });

    // Connor's fourth report on pull request #57: wording this plainly, "after the year ends"
    // instead of "annual" or "fiscal", names no recognized cadence term at all, so the previous
    // fix's both-sides-must-have-a-term check let it slip past uncompared and the heavy shared
    // boilerplate pushed the word overlap over the threshold. One side naming a cadence the other
    // doesn't name at all is itself reason enough not to assume these are the same obligation.
    it('treats one side naming a cadence the other does not name at all as a different obligation', () => {
        expect(describesSameObligation(
            'Submit the quarterly financial report within 30 days after the end of each quarter.',
            'Submit the financial report within 30 days after the year ends.',
        )).to.equal(false);
    });

    it('does not let a shared number alone force a match when the surrounding wording still differs', () => {
        expect(describesSameObligation(
            'Submit a certified audit report within 30 days of the project end date.',
            'Submit a certificate of insurance within 30 days of the award start date.',
        )).to.equal(false);
    });

    it('still recognizes a reworded repeat when both mention the same number', () => {
        expect(describesSameObligation(
            'Retain records for 3 years after closeout.',
            'Records related to this award must be kept for a period of 3 years following closeout.',
        )).to.equal(true);
    });
});
