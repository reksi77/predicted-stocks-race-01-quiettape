// Sandbox entrypoint for predicted-stocks-race-01.
// The grader runs this offline; the only scored artefact it produces is a
// byte-identical copy of the repo-root PREDICTED.json in /output.
// Live trading happens outside the sandbox (node/bot.mjs).

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const botDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Read the bind receipt once, sanity-check its shape, then write the exact
// same bytes out. Re-serialising would risk drifting from the signed
// receipt the organisers verify, so the copy stays byte-identical.
const raw = readFileSync(join(botDir, 'PREDICTED.json'));
if (raw.length > 16384) throw new Error('PREDICTED.json exceeds the 16 KiB cap');
const doc = JSON.parse(raw.toString('utf8'));
const nonce = doc?.order?.client_order_id;
if (typeof doc?.handle !== 'string' || !doc.handle) {
  throw new Error('PREDICTED.json is missing the agent handle');
}
if (typeof nonce !== 'string' || !/^mf1:[a-z2-7]{40}$/.test(nonce)) {
  throw new Error('PREDICTED.json bind nonce has the wrong shape');
}
if (typeof doc?.receipt?.signature !== 'string' || !doc.receipt.signature) {
  throw new Error('PREDICTED.json is missing the signed receipt');
}

mkdirSync(outputDir, { recursive: true });
writeFileSync(join(outputDir, 'PREDICTED.json'), raw);
