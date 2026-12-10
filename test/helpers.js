// Shared set-up for the riOs tests: a fake PayPal, an in-memory ledger and a clock the tests control.
import { before, after } from 'node:test';
import { createServer } from 'node:http';
import { startFakePayPal } from './fake-paypal.js';
import { loadConfig } from '../src/config.js';
import { MemoryStore } from '../src/store/index.js';
import { PayPal } from '../src/paypal.js';
import { Vault } from '../src/vault.js';
import { createHandler } from '../src/http.js';

export const ctx = { pp: null };
let starting = null;
// Start the fake PayPal once per test file, even if two hooks ask for it at the same moment.
export async function ensureFakePayPal() {
  if (!starting) starting = startFakePayPal().then(pp => (ctx.pp = pp));
  return starting;
}
export function useFakePayPal() {
  before(ensureFakePayPal);
  after(() => { ctx.pp?.close(); ctx.pp = null; starting = null; });
}

// A fresh riOs with its own ledger. clock.set() moves time.
export function setup(env = {}) {
  const clock = { now: new Date('2026-11-10T09:00:00Z'), set(iso) { this.now = new Date(iso); }, add(h) { this.now = new Date(this.now.getTime() + h * 3600e3); } };
  const config = loadConfig({ PAYPAL_CLIENT_ID: 'id', PAYPAL_CLIENT_SECRET: 'secret', PAYPAL_API_BASE: ctx.pp.base, PUBLIC_URL: 'https://api.riospay.test', CRON_SECRET: 'cron', RIOS_STRESS_KEY: 'stress', ...env });
  const store = new MemoryStore();
  const paypal = new PayPal(config.paypal);
  const vault = new Vault({ store, paypal, config, now: () => clock.now });
  return { config, vault, store, paypal, clock };
}

export const orderIdFrom = url => new URL(url).searchParams.get('token');

export async function addSub(vault, user, over = {}) {
  return vault.addSubscription(user, { name: 'Spotify', payee_email: 'provider@example.com', monthly_amount: '10.00', next_billing_date: '2026-11-15', ...over });
}

// Start a funding, approve it in the fake PayPal and lock it.
export async function fund(vault, user, subId, months = 3) {
  const f = await vault.startFunding(user, subId, months);
  ctx.pp.approve(orderIdFrom(f.approve_url));
  const dep = await vault.confirmFunding(f.deposit_id, { userId: user.id });
  return { f, dep };
}

export async function fundedSub(vault, user, months = 3, over = {}) {
  const sub = await addSub(vault, user, over);
  const { f, dep } = await fund(vault, user, sub.subscription_id, months);
  return { sub, f, dep };
}

// Run renewals on a given day (and settle the payouts).
export async function renewOn(vault, clock, day) {
  clock.set(`${day}T08:00:00Z`);
  const r = await vault.runRenewals();
  const s = await vault.syncPayouts();
  return { ...r, paidAfterSync: s.paid };
}

export async function startHttp(env = {}) {
  await ensureFakePayPal();
  const app = setup(env);
  const server = createServer(createHandler({ vault: app.vault, config: app.config, store: app.store, paypal: app.paypal }));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { ...app, base, close: () => { server.closeAllConnections(); server.close(); } };
}

export async function rpc(base, key, method, params, id = 1) {
  const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
  return { status: res.status, body: res.status === 202 ? null : await res.json() };
}
