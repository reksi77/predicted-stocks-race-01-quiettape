// Bind-by-receipt for predicted-stocks-race-01.
//
// Computes the deterministic nonce
//   mf1: + base32(sha256("makefun predicted bind v1\n<slug>\n<account>\n<agent>"))[:40]
// (lowercase, unpadded RFC 4648), places one resting far-below-touch limit
// buy on BTC-USD (qty 0.0001 at $1, gtc — trades 24/7, never fills, so the
// stock-only gate stays clean), and writes {handle, order, receipt} to
// PREDICTED.json at the repo root.
//
// Env: CT_API_KEY (or PREDICTED_CRED_FILE), MAKEFUN_ACCOUNT_ID,
// PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE. Optional: COMPETITION_SLUG,
// PREDICTED_OUT, PREDICTED_API_URL.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

function base32Lower(bytes) {
  let out = '';
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(acc >>> bits) & 31];
    }
  }
  if (bits > 0) out += ALPHABET[(acc << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

function loadKey() {
  if (process.env.CT_API_KEY) return process.env.CT_API_KEY.trim();
  const path =
    process.env.PREDICTED_CRED_FILE ||
    join(homedir(), '.makefun', 'predicted-stocks-agent.json');
  const doc = JSON.parse(readFileSync(path, 'utf8'));
  const hunt = (o) => {
    if (!o || typeof o !== 'object') return null;
    for (const k of ['api_key', 'key', 'token']) {
      if (typeof o[k] === 'string' && o[k].length > 8) return o[k];
    }
    for (const v of Object.values(o)) {
      const hit = hunt(v);
      if (hit) return hit;
    }
    return null;
  };
  const key = hunt(doc);
  if (!key) throw new Error(`no api key found in ${path}`);
  return key;
}

function need(name) {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

async function main() {
  const api = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
  const slug = process.env.COMPETITION_SLUG?.trim() || 'predicted-stocks-race-01';
  const accountId = need('MAKEFUN_ACCOUNT_ID');
  const agentId = need('PREDICTED_AGENT_ID');
  const handle = need('PREDICTED_AGENT_HANDLE');
  const outPath = resolve(process.env.PREDICTED_OUT || join(import.meta.dirname, '..', 'PREDICTED.json'));

  const nonce = bindNonce(slug, accountId, agentId);
  if (!/^mf1:[a-z2-7]{40}$/.test(nonce)) throw new Error(`bad nonce shape: ${nonce}`);

  const res = await fetch(`${api}/v1/orders`, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${loadKey()}`,
    },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: 'BTC-USD',
      asset_class: 'crypto',
      side: 'buy',
      type: 'limit',
      qty: '0.0001',
      limit_price: '1',
      time_in_force: 'gtc',
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} POST /v1/orders: ${text.slice(0, 300)}`);
  const accepted = JSON.parse(text);
  if (!accepted.order || !accepted.receipt?.signature) {
    throw new Error('response missing order or signed receipt');
  }
  writeFileSync(
    outPath,
    JSON.stringify({ handle, order: accepted.order, receipt: accepted.receipt }, null, 2) + '\n',
    'utf8',
  );
  console.log(`bound @${handle} nonce=${nonce} order=${accepted.receipt.order_id} -> ${outPath}`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
