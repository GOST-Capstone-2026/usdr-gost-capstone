// A-16: generating checklist items for the 12 faithfulness fixtures
// running anthony's real checklist code (AN-14) so A-16 can check what it keeps
// uses whatever AI_PROVIDER is set, so coecs = 12 paid calls, mock = free plumbing test:
//   AI_PROVIDER=coecs node src/scripts/generateFaithfulnessChecklist.js
// then scoring it:
//   yarn eval:faithfulness --replay <brief replies> --checklist <this output>
const fs = require('fs');
const path = require('path');
const { chunkPages } = require('../lib/documentChunking');
const { generateChecklistItems } = require('../lib/checklistGeneration');
const { getAiConfig, describeConfig, getAiProvider } = require('../lib/ai-provider');

const ROOT = path.join(__dirname, '..', '..');
const FIXTURES = path.join(ROOT, 'evaluation', 'faithfulness-fixtures.json');

// counting what the ai proposed, so we can see how many items the AN-13 check dropped
function countCandidates(text) {
    const cleaned = String(text || '').trim().replace(/^```(json)?/i, '').replace(/```$/, '')
        .trim();
    try {
        const v = JSON.parse(cleaned);
        if (Array.isArray(v)) return v.length;
        if (v && Array.isArray(v.items)) return v.items.length;
    } catch (err) {
        // unreadable reply, counted as 0
    }
    return 0;
}

async function main() {
    const config = getAiConfig();
    console.log('checklist generation with', describeConfig(config));
    const provider = getAiProvider();
    const { documents } = JSON.parse(fs.readFileSync(FIXTURES, 'utf8'));

    const out = {
        generatedAt: new Date().toISOString(), provider: config.provider, documents: [], replies: {},
    };
    const count = { proposed: 0 };
    let kept = 0;
    // eslint-disable-next-line no-restricted-syntax
    for (const doc of documents) {
        const chunks = chunkPages(doc.pages);
        let at = 0;
        // saving each raw reply so nothing has to be paid for twice
        const generateText = async (args) => {
            const chunk = chunks[at];
            at += 1;
            const result = await provider.generateText(args);
            out.replies[`${doc.id}#${chunk.chunkIndex}`] = result.text;
            count.proposed += countCandidates(result.text);
            return result;
        };
        // eslint-disable-next-line no-await-in-loop
        const items = await generateChecklistItems({
            documentId: doc.id, grantId: doc.grantId, chunks, generateText,
        });
        kept += items.length;
        out.documents.push({ id: doc.id, items });
        console.log(`  ${doc.id.padEnd(26)} ${items.length} item(s) kept`);
    }
    out.proposed = count.proposed;
    out.kept = kept;

    const date = new Date().toISOString().slice(0, 10);
    const file = path.join(ROOT, 'evaluation', 'faithfulness-runs', `checklist-${config.provider}-${date}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
    console.log(`\nai proposed ${count.proposed} item(s), kept ${kept} after the citation check (AN-13)`);
    console.log(`saved: ${path.relative(ROOT, file)}`);
}

if (require.main === module) {
    main().catch((err) => {
        console.error(err.message);
        process.exitCode = 1;
    });
}
