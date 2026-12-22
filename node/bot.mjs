// Quiet Tape Equities — live paper-trading bot for predicted-stocks-race-01.
//
// Why this shape: the race ranks by MPPM at gamma = 10 over daily splits.
// At gamma 10 a -1% day costs roughly 9.5% in the certainty-equivalent
// transform while a +1% day gains only about 8.6%, and any liquidation
// floors the score at -100. So this desk trades small on purpose:
//
//   * gross exposure capped near 16-20% of equity, spread over six liquid
//     names (two index ETFs, three mega-cap tech, one bank) so no single
//     print can dominate the day;
//   * long only, no leverage, no shorts, market orders in regular hours;
//   * two tranches: an opening basket, then a small add-on only if the
//     account is not underwater at the midday check (never average down);
//   * a variance guard that halves every position if equity is down more
//     than 0.35% at the afternoon check;
//   * everything flattened before the close, so the split is locked in
//     cash and no overnight gap can rewrite it.
//
// The 10-fill gate is met by construction: six opening buys plus six
// closing sells is twelve fills before any conditional tranche. Every
// order is tagged mf1.<commit8>.<n> with a counter persisted to disk
// before the order is sent, so a crashed or repeated run can never reuse
// a tag (the venue also treats client_order_id as an idempotency key).
//
// Phases are keyed to the NYSE session of 2026-12-22 (14:30-21:00 UTC),
// the one full session left in the race window. Each phase records itself
// in the state file only after its orders are accepted, and every phase
// re-reads live positions first, so re-running the bot is a no-op for
// work already done. Outside the session window the bot refuses to trade
// (a fill outside the window would break the genesis gate).
//
// Usage:
//   node node/bot.mjs --status          read-only account/positions dump
//   DRY_RUN=1 node node/bot.mjs         print the due phase's orders, send none
//   RACE_COMMIT8=<8hex> node node/bot.mjs            run the due phase live
//   RACE_COMMIT8=<8hex> node node/bot.mjs --phase flatten
//
// Credentials: CT_API_KEY, or PREDICTED_CRED_FILE (default
// ~/.makefun/predicted-stocks-agent.json) holding the registration
// response. Keys never live in this repository.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const DRY_RUN = process.env.DRY_RUN === '1';
const STATE_PATH =
  process.env.BOT_STATE || join(homedir(), '.makefun', 'predicted-stocks-bot-state.json');
const CRED_PATH =
  process.env.PREDICTED_CRED_FILE || join(homedir(), '.makefun', 'predicted-stocks-agent.json');

// Session clock (UTC) for 2026-12-22. WIB is UTC+7.
const SESSION = { open: '2026-12-22T14:30:00Z', close: '2026-12-22T21:00:00Z' };
const PHASES = [
  { name: 'tranche1', at: '2026-12-22T14:36:00Z' }, // 21:36 WIB
  { name: 'tranche2', at: '2026-12-22T16:05:00Z' }, // 23:05 WIB, conditional add
  { name: 'guard', at: '2026-12-22T18:35:00Z' }, //    01:35 WIB, conditional halve
  { name: 'flatten', at: '2026-12-22T20:35:00Z' }, //  03:35 WIB, sell everything
];

// Opening basket as a fraction of equity. Sums to 0.16.
const BASKET = [
  ['SPY', 0.04],
  ['QQQ', 0.03],
  ['AAPL', 0.025],
  ['MSFT', 0.025],
  ['NVDA', 0.02],
  ['JPM', 0.02],
];
// Conditional add-on (only when not underwater). Sums to 0.04.
const ADDON = [
  ['SPY', 0.02],
  ['QQQ', 0.02],
];
const GUARD_DRAWDOWN = 0.0035; // halve everything past -0.35% on the day

function loadKey() {
  if (process.env.CT_API_KEY) return process.env.CT_API_KEY.trim();
  const doc = JSON.parse(readFileSync(CRED_PATH, 'utf8'));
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
  if (!key) throw new Error(`no api key found in ${CRED_PATH}`);
  return key;
}

function loadState() {
  if (existsSync(STATE_PATH)) return JSON.parse(readFileSync(STATE_PATH, 'utf8'));
  return { seq: 0, phases: {}, startEquity: null, log: [] };
}

function saveState(state) {
  mkdirSync(dirname(STATE_PATH), { recursive: true });
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
}

async function api(key, path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

function positionsBySymbol(doc) {
  const items = doc.items || doc.positions || (Array.isArray(doc) ? doc : []);
  const map = new Map();
  for (const p of items) {
    const qty = Number(p.qty ?? p.quantity ?? 0);
    if (p.symbol && qty !== 0) map.set(String(p.symbol), { qty, raw: p });
  }
  return map;
}

async function placeOrder(key, state, commit8, order) {
  state.seq += 1;
  const tag = `mf1.${commit8}.${state.seq}`;
  saveState(state); // persist the counter before sending: never reuse a tag
  const body = { client_order_id: tag, asset_class: 'stock', time_in_force: 'day', ...order };
  if (DRY_RUN) {
    console.log(`[dry-run] would place ${JSON.stringify(body)}`);
    state.log.push({ at: new Date().toISOString(), tag, dry: true, ...order });
    saveState(state);
    return { dry: true, tag };
  }
  const accepted = await api(key, '/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  const status = accepted.order?.status ?? 'accepted';
  console.log(`placed ${tag} ${order.side} ${order.symbol} status=${status}`);
  state.log.push({ at: new Date().toISOString(), tag, status, ...order });
  saveState(state);
  return accepted;
}

async function runPhase(key, state, commit8, phase) {
  // Offline dry-run (no key): assume the standard $100k paper account and a
  // flat book so the intended orders can be inspected without any network.
  const offline = DRY_RUN && !key;
  const account = offline ? { equity: 100000 } : await api(key, '/v1/account');
  const equity = Number(account.equity ?? account.cash ?? 0);
  if (!(equity > 0)) throw new Error(`equity unavailable: ${JSON.stringify(account).slice(0, 200)}`);
  if (state.startEquity === null && !offline) {
    state.startEquity = equity;
    saveState(state);
  }
  const positions = offline
    ? new Map()
    : positionsBySymbol(await api(key, '/v1/positions'));
  const startEquity = state.startEquity ?? equity;
  const dayReturn = equity / startEquity - 1;
  console.log(
    `phase=${phase} equity=${equity.toFixed(2)} start=${startEquity.toFixed(2)} ` +
      `day=${(dayReturn * 100).toFixed(3)}% positions=${[...positions.keys()].join(',') || 'none'}`,
  );

  if (phase === 'tranche1' || phase === 'tranche2') {
    if (phase === 'tranche2' && dayReturn < 0) {
      console.log('tranche2 skipped: account underwater, no averaging down');
      return 'skipped-underwater';
    }
    const legs = phase === 'tranche1' ? BASKET : ADDON;
    for (const [symbol, frac] of legs) {
      if (phase === 'tranche1' && positions.has(symbol)) {
        console.log(`skip ${symbol}: already held (idempotent re-run)`);
        continue;
      }
      const notional = Math.max(1, Math.floor(equity * frac * 100) / 100);
      await placeOrder(key, state, commit8, {
        symbol, side: 'buy', type: 'market', notional: notional.toFixed(2),
      });
    }
    return 'done';
  }

  if (phase === 'guard') {
    if (dayReturn > -GUARD_DRAWDOWN) {
      console.log('guard not triggered: drawdown inside tolerance');
      return 'not-triggered';
    }
    for (const [symbol, pos] of positions) {
      if (pos.qty <= 0) continue;
      const half = Math.floor((pos.qty / 2) * 1e6) / 1e6;
      if (half <= 0) continue;
      await placeOrder(key, state, commit8, {
        symbol, side: 'sell', type: 'market', qty: half.toFixed(6),
      });
    }
    return 'halved';
  }

  if (phase === 'flatten') {
    for (const [symbol, pos] of positions) {
      if (pos.qty <= 0) continue; // long only: never sell what we do not hold
      await placeOrder(key, state, commit8, {
        symbol, side: 'sell', type: 'market', qty: pos.qty.toFixed(6),
      });
    }
    return 'flat';
  }

  throw new Error(`unknown phase ${phase}`);
}

async function main() {
  const args = process.argv.slice(2);
  let key = null;
  try {
    key = loadKey();
  } catch (err) {
    if (!DRY_RUN) throw err;
    console.log(`dry-run without credentials (${err.message}); using offline assumptions`);
  }

  if (args.includes('--status')) {
    const account = await api(key, '/v1/account');
    const positions = await api(key, '/v1/positions');
    const fills = await api(key, '/v1/fills').catch((e) => ({ error: e.message }));
    console.log(JSON.stringify({ account, positions, fills }, null, 2).slice(0, 4000));
    return;
  }

  const commit8 = (process.env.RACE_COMMIT8 || '').trim().toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(commit8)) {
    throw new Error('RACE_COMMIT8 must be the first 8 hex chars of the submitted commit');
  }

  const now = new Date();
  const inSession = now >= new Date(SESSION.open) && now <= new Date(SESSION.close);
  const forced = args.includes('--phase') ? args[args.indexOf('--phase') + 1] : null;
  if (!inSession && !DRY_RUN && !forced) {
    console.log(`outside session window ${SESSION.open}..${SESSION.close}; no-op`);
    return;
  }

  const state = loadState();
  const due = forced
    ? PHASES.filter((p) => p.name === forced)
    : PHASES.filter((p) => now >= new Date(p.at));
  if (due.length === 0) {
    console.log('no phase due yet; no-op');
    return;
  }
  for (const phase of due) {
    if (state.phases[phase.name] && !DRY_RUN) {
      console.log(`phase ${phase.name} already recorded (${state.phases[phase.name]}); skip`);
      continue;
    }
    const result = await runPhase(key, state, commit8, phase.name);
    if (!DRY_RUN) {
      state.phases[phase.name] = result;
      saveState(state);
    }
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
