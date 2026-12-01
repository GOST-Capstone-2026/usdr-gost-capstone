// F1 — Grant Analysis and Compliance Checklist subsystem (AN-11).
// Defines the shape of one checklist item, matching docs/g32-shared-api-contracts.md,
// "Checklist Contract". AN-12 adds the real table and storage functions; AN-14 fills these in
// from the AI adapter's output. This file only defines what one checklist item looks like
// before it is persisted — id, organizationId, version, createdAt, and updatedAt are assigned by
// storage, not here.

// The only categories the Checklist Contract allows for a checklist item.
const CHECKLIST_CATEGORIES = [
    'eligibility', 'applicationMaterial', 'submission', 'costShare',
    'reporting', 'recordRetention', 'deadline', 'other',
];

// Checklist completion status, separate from verificationStatus (see shared contract's "Human
// Verification and Completion States").
const COMPLETION_STATUSES = ['notStarted', 'inProgress', 'completed', 'notApplicable'];

// A person's three possible verdicts on an AI-generated checklist item (AN-15). Rejecting one
// keeps its original generation and revision history rather than deleting it (Checklist Update
// Request contract).
const VERIFICATION_STATUSES = ['unverified', 'verified', 'rejected'];

/**
 * Builds one AI-identified compliance obligation, not yet saved. `found` and `sources` follow
 * the same source traceability contract as grant-brief fields: a claim marked found carries at
 * least one source reference.
 *
 * @param {object} args
 * @param {number} args.documentId
 * @param {number|string} args.grantId
 * @param {string} args.category one of CHECKLIST_CATEGORIES
 * @param {string} args.description
 * @param {boolean} args.found
 * @param {Array<{documentId: number, pageNumber: number, excerpt: string}>} [args.sources]
 * @param {string|null} [args.dueDate] YYYY-MM-DD, or null when no date was found
 * @param {boolean} [args.possiblyAffectedByQualityIssue] true when the source page(s) were
 *   degraded or unreadable, so a person should double-check this item against the original PDF
 * @returns {object} one checklist item, ready for AN-12's storage layer to persist
 */
function createChecklistItem({
    documentId,
    grantId,
    category,
    description,
    found,
    sources = [],
    dueDate = null,
    possiblyAffectedByQualityIssue = false,
}) {
    if (!CHECKLIST_CATEGORIES.includes(category)) {
        throw new Error(`Unknown checklist item category: ${category}`);
    }

    return {
        documentId,
        grantId,
        category,
        description,
        found,
        sources,
        possiblyAffectedByQualityIssue,
        dueDate,
        completionStatus: 'notStarted',
        userNotes: null,
        isUserEdited: false,
        verificationStatus: 'unverified',
        verifiedBy: null,
        verifiedAt: null,
    };
}

// A retry (AN-17 follow-up) can find the same real-world obligation worded slightly differently
// than an earlier run did, since the AI rarely repeats an exact phrasing. Earlier rounds tried to
// recognize that kind of rewording with fuzzy matching (word overlap, then overrides for shared
// numbers and reporting-cadence terms), but each fix only found a new way for two genuinely
// different obligations built from similar boilerplate to look like the same one (AN-17
// follow-up, Connor's fifth report on pull request #57: a report due 30 days after each month
// ends and one due 30 days after the year ends still passed as a duplicate). A missed obligation
// is far worse than an extra one: an extra kept item is visible and easy for a person to reject,
// a silently dropped one is not. So this now only recognizes a repeat when the wording matches
// exactly, aside from case and whitespace; anything less certain is kept for a person to review.
function normalizeForExactMatch(text) {
    return String(text || '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ');
}

/**
 * True when two checklist item descriptions, or two source excerpts, are the same text once case
 * and whitespace differences are ignored. Used to tell a retry's exact repeat of an existing
 * item's description or source citation apart from everything else, including a rewording of the
 * same real-world obligation, which is deliberately NOT recognized here (AN-17 follow-up,
 * Connor's fifth report on pull request #57).
 *
 * @param {string} textA
 * @param {string} textB
 * @returns {boolean}
 */
function describesSameObligation(textA, textB) {
    const normalizedA = normalizeForExactMatch(textA);
    const normalizedB = normalizeForExactMatch(textB);
    if (!normalizedA || !normalizedB) return false;
    return normalizedA === normalizedB;
}

module.exports = {
    CHECKLIST_CATEGORIES,
    COMPLETION_STATUSES,
    VERIFICATION_STATUSES,
    createChecklistItem,
    describesSameObligation,
};
