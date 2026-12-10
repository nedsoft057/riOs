// The daily renewal run: paying providers on time, once, from the right money.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useFakePayPal, ctx, setup, addSub, fund, fundedSub, renewOn } from './helpers.js';

useFakePayPal();
async function user(vault, name = 'Favour') { return (await vault.createUser(name)).user; }
const payments = store => store.transact(db => db.payments);

test('renewal: nothing is paid before the due date', async () => {
  const { vault, clock } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 2);
  const r = await renewOn(vault, clock, '2026-11-14');
  assert.equal(r.submitted, 0);
});
test('renewal: one month is paid on the due date', async () => {
  const { vault, clock, store } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 2);
  const r = await renewOn(vault, clock, '2026-11-15');
  assert.equal(r.submitted, 1);
  const [p] = await payments(store);
  assert.equal(p.amountCents, 1000);
  assert.equal(p.period, '2026-11-15');
  assert.equal(p.payeeEmail, 'provider@example.com');
});
test('renewal: running twice on the same day pays once', async () => {
  const { vault, clock, store } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 2);
  await renewOn(vault, clock, '2026-11-15');
  const again = await renewOn(vault, clock, '2026-11-15');
  assert.equal(again.submitted, 0);
  assert.equal((await payments(store)).length, 1);
});
test('renewal: a missed day is caught up the next day', async () => {
  const { vault, clock } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 2);
  const r = await renewOn(vault, clock, '2026-11-16');
  assert.equal(r.submitted, 1);
});
test('renewal: a long gap still pays only one month per run', async () => {
  const { vault, clock } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 3);
  const r = await renewOn(vault, clock, '2027-01-20');
  assert.equal(r.submitted, 1);
});
test('renewal: the next due date moves forward one month', async () => {
  const { vault, clock } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 2);
  await renewOn(vault, clock, '2026-11-15');
  assert.equal((await vault.listSubscriptions(u))[0].next_renewal, '2026-12-15');
});
test('renewal: month-end subscriptions follow short months', async () => {
  const { vault, clock } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u, { next_billing_date: '2027-01-31' });
  await fund(vault, u, s.subscription_id, 3);
  await renewOn(vault, clock, '2027-01-31');
  assert.equal((await vault.listSubscriptions(u))[0].next_renewal, '2027-02-28');
});
test('renewal: the locked balance goes down by exactly one month', async () => {
  const { vault, clock } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 3);
  await renewOn(vault, clock, '2026-11-15');
  const [row] = await vault.listSubscriptions(u);
  assert.equal(row.locked_balance, '20.00');
  assert.equal(row.renewals_covered, 2);
});
test('renewal: payouts are marked paid once PayPal confirms', async () => {
  const { vault, clock, store } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 1);
  const r = await renewOn(vault, clock, '2026-11-15');
  assert.equal(r.paidAfterSync, 1);
  assert.equal((await payments(store))[0].status, 'paid');
});
test('renewal: each payout uses its own id as the PayPal idempotency key', async () => {
  const { vault, clock, store } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 1);
  await renewOn(vault, clock, '2026-11-15');
  const [p] = await payments(store);
  const h = ctx.pp.state.headers.filter(x => x.path === '/v1/payments/payouts' && x.method === 'POST').at(-1);
  assert.equal(h.headers['paypal-request-id'], p.id);
});
test('renewal: the payout goes to the subscription\'s payee for the monthly amount', async () => {
  const { vault, clock, store } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 1, { payee_email: 'billing@figma.test', monthly_amount: '15.00' });
  await renewOn(vault, clock, '2026-11-15');
  const [p] = await payments(store);
  const item = ctx.pp.state.payouts[p.batchId].request.items[0];
  assert.equal(item.receiver, 'billing@figma.test');
  assert.deepEqual(item.amount, { value: '15.00', currency: 'USD' });
});
test('renewal: the oldest deposit is spent first', async () => {
  const { vault, clock, store } = setup();
  const u = await user(vault);
  const { sub, f: first } = await fundedSub(vault, u, 1);
  clock.add(1);
  const { f: second } = await fund(vault, u, sub.subscription_id, 1);
  await renewOn(vault, clock, '2026-11-15');
  const deps = await store.transact(db => Object.fromEntries(db.deposits.map(d => [d.id, d.remainingCents])));
  assert.equal(deps[first.deposit_id], 0);
  assert.equal(deps[second.deposit_id], 1000);
});
test('renewal: one month can be paid from two deposits together', async () => {
  const { vault, clock, store } = setup({ RIOS_FEE_BPS: '0' });
  const u = await user(vault);
  const s = await addSub(vault, u, { monthly_amount: '10.00' });
  await fund(vault, u, s.subscription_id, 1);
  // Leave half a month in the first deposit, then top up.
  await store.transact(db => { db.deposits[0].remainingCents = 500; });
  clock.add(1);
  await fund(vault, u, s.subscription_id, 1);
  await renewOn(vault, clock, '2026-11-15');
  const [p] = await payments(store);
  assert.equal(p.allocations.length, 2);
  assert.equal(p.allocations.reduce((t, a) => t + a.cents, 0), 1000);
});
test('renewal: with no money left, the renewal is held, not paid', async () => {
  const { vault, clock } = setup();
  const u = await user(vault);
  await addSub(vault, u, { next_billing_date: '2026-11-15' });
  const r = await renewOn(vault, clock, '2026-11-15');
  assert.equal(r.submitted, 0);
  assert.equal(r.unfunded, 1);
  assert.equal((await vault.listSubscriptions(u))[0].attention, 'unfunded');
});
test('renewal: less than one month left is not enough to pay', async () => {
  const { vault, clock, store } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 1);
  await store.transact(db => { db.deposits[0].remainingCents = 999; });
  const r = await renewOn(vault, clock, '2026-11-15');
  assert.equal(r.submitted, 0);
  assert.equal(r.unfunded, 1);
});
test('renewal: the "unfunded" warning is logged once, not every day', async () => {
  const { vault, clock } = setup();
  const u = await user(vault);
  await addSub(vault, u, { next_billing_date: '2026-11-15' });
  await renewOn(vault, clock, '2026-11-15');
  await renewOn(vault, clock, '2026-11-16');
  await renewOn(vault, clock, '2026-11-17');
  const events = (await vault.activity(u, 100)).filter(e => e.type === 'renewal_unfunded');
  assert.equal(events.length, 1);
});
test('renewal: topping up a held subscription lets the next run pay it', async () => {
  const { vault, clock } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u, { next_billing_date: '2026-11-15' });
  await renewOn(vault, clock, '2026-11-15');
  clock.set('2026-11-16T09:00:00Z');
  await fund(vault, u, s.subscription_id, 1);
  const r = await renewOn(vault, clock, '2026-11-16');
  assert.equal(r.submitted, 1);
});
test('renewal: a subscription covered for 3 months pays 3 times, then is held', async () => {
  const { vault, clock } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 3);
  const results = [];
  for (const day of ['2026-11-15', '2026-12-15', '2027-01-15', '2027-02-15']) results.push((await renewOn(vault, clock, day)).submitted);
  assert.deepEqual(results, [1, 1, 1, 0]);
  assert.equal((await vault.listSubscriptions(u))[0].attention, 'unfunded');
});
test('renewal: paused subscriptions are skipped', async () => {
  const { vault, clock, store } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 2);
  await store.transact(db => { db.subscriptions[0].status = 'paused'; });
  assert.equal((await renewOn(vault, clock, '2026-11-15')).submitted, 0);
});
test('renewal: removed subscriptions are never paid', async () => {
  const { vault, clock } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u, { next_billing_date: '2026-11-15' });
  await vault.removeSubscription(u, s.subscription_id);
  const r = await renewOn(vault, clock, '2026-11-15');
  assert.equal(r.submitted + r.unfunded, 0);
});
test('renewal: many subscriptions across many users are all paid in one run', async () => {
  const { vault, clock } = setup();
  for (let i = 0; i < 5; i++) {
    const u = await user(vault, `U${i}`);
    await fundedSub(vault, u, 1, { name: 'A' });
    await fundedSub(vault, u, 1, { name: 'B' });
  }
  assert.equal((await renewOn(vault, clock, '2026-11-15')).submitted, 10);
});
test('renewal: limiting a run to one user leaves everyone else alone', async () => {
  const { vault, clock } = setup();
  const a = await user(vault, 'A'), b = await user(vault, 'B');
  await fundedSub(vault, a, 1);
  await fundedSub(vault, b, 1);
  clock.set('2026-11-15T08:00:00Z');
  const r = await vault.runRenewals({ userId: a.id });
  assert.equal(r.submitted, 1);
  assert.equal((await vault.listSubscriptions(b))[0].locked_balance, '10.00');
});

// ---------- failures ----------
test('failed payout: the money goes back to the locked balance', async () => {
  const { vault, clock } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 2);
  ctx.pp.state.payoutStatus = 'FAILED';
  try { await renewOn(vault, clock, '2026-11-15'); } finally { ctx.pp.state.payoutStatus = 'SUCCESS'; }
  assert.equal((await vault.listSubscriptions(u))[0].locked_balance, '20.00');
});
test('failed payout: the subscription is paused for a person to check', async () => {
  const { vault, clock } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 2);
  ctx.pp.state.payoutStatus = 'RETURNED';
  try { await renewOn(vault, clock, '2026-11-15'); } finally { ctx.pp.state.payoutStatus = 'SUCCESS'; }
  const [row] = await vault.listSubscriptions(u);
  assert.equal(row.status, 'paused');
  assert.equal(row.attention, 'payout_failed');
  assert.equal(row.next_renewal, '2026-11-15');
});
test('failed payout: every final PayPal failure status is handled the same way', async () => {
  for (const status of ['FAILED', 'RETURNED', 'BLOCKED', 'REFUNDED', 'REVERSED', 'DENIED']) {
    const { vault, clock } = setup();
    const u = await user(vault);
    await fundedSub(vault, u, 1);
    ctx.pp.state.payoutStatus = status;
    try { await renewOn(vault, clock, '2026-11-15'); } finally { ctx.pp.state.payoutStatus = 'SUCCESS'; }
    assert.equal((await vault.listSubscriptions(u))[0].attention, 'payout_failed', status);
  }
});
test('failed payout: the reason is logged for the user', async () => {
  const { vault, clock } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 1);
  ctx.pp.state.payoutStatus = 'BLOCKED';
  try { await renewOn(vault, clock, '2026-11-15'); } finally { ctx.pp.state.payoutStatus = 'SUCCESS'; }
  const e = (await vault.activity(u, 50)).find(x => x.type === 'renewal_failed');
  assert.match(e.reason, /BLOCKED/);
  assert.equal(e.fundsReturnedToBalance, '10.00');
});
test('failed payout: PayPal refusing to create it returns the money at once', async () => {
  const { vault, clock } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 2);
  ctx.pp.state.failNext.push({ method: 'POST', match: /^\/v1\/payments\/payouts$/, status: 422, body: { name: 'INSUFFICIENT_FUNDS' } });
  clock.set('2026-11-15T08:00:00Z');
  const r = await vault.runRenewals();
  assert.equal(r.failed, 1);
  assert.match(r.errors[0], /INSUFFICIENT_FUNDS/);
  assert.equal((await vault.listSubscriptions(u))[0].locked_balance, '20.00');
});
test('failed payout: a paused subscription is not retried automatically', async () => {
  const { vault, clock, store } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 2);
  ctx.pp.state.payoutStatus = 'FAILED';
  try { await renewOn(vault, clock, '2026-11-15'); } finally { ctx.pp.state.payoutStatus = 'SUCCESS'; }
  await renewOn(vault, clock, '2026-11-16');
  assert.equal((await payments(store)).filter(p => p.status !== 'failed').length, 0);
});
test('unclaimed payout: kept as unclaimed, the money is not returned', async () => {
  const { vault, clock, store } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 2);
  ctx.pp.state.payoutStatus = 'UNCLAIMED';
  try { await renewOn(vault, clock, '2026-11-15'); } finally { ctx.pp.state.payoutStatus = 'SUCCESS'; }
  assert.equal((await payments(store))[0].status, 'unclaimed');
  assert.equal((await vault.listSubscriptions(u))[0].locked_balance, '10.00');
});
test('unclaimed payout: becomes paid once the provider claims it', async () => {
  const { vault, clock, store } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 2);
  ctx.pp.state.payoutStatus = 'UNCLAIMED';
  await renewOn(vault, clock, '2026-11-15');
  const [p] = await payments(store);
  ctx.pp.state.payouts[p.batchId].status = 'SUCCESS';
  ctx.pp.state.payoutStatus = 'SUCCESS';
  await vault.syncPayouts();
  assert.equal((await payments(store))[0].status, 'paid');
});
test('pending payout: stays pending while PayPal is still working on it', async () => {
  const { vault, clock, store } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 1);
  ctx.pp.state.payoutStatus = 'PENDING';
  try { await renewOn(vault, clock, '2026-11-15'); } finally { ctx.pp.state.payoutStatus = 'SUCCESS'; }
  assert.equal((await payments(store))[0].status, 'pending');
});
test('sync: PayPal being down is reported and retried on the next run', async () => {
  const { vault, clock, store } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 1);
  clock.set('2026-11-15T08:00:00Z');
  await vault.runRenewals();
  ctx.pp.state.failNext.push({ method: 'GET', match: /^\/v1\/payments\/payouts\//, status: 503, body: {} });
  const r = await vault.syncPayouts();
  assert.equal(r.errors.length, 1);
  assert.equal((await payments(store))[0].status, 'pending');
  await vault.syncPayouts();
  assert.equal((await payments(store))[0].status, 'paid');
});
test('sync: a paid payout is never changed again', async () => {
  const { vault, clock, store } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 1);
  await renewOn(vault, clock, '2026-11-15');
  const [p] = await payments(store);
  ctx.pp.state.payouts[p.batchId].status = 'FAILED';
  await vault.syncPayouts();
  assert.equal((await payments(store))[0].status, 'paid');
  assert.equal((await vault.listSubscriptions(u))[0].status, 'active');
});
test('sync: a failure is applied only once even if seen twice', async () => {
  const { vault, clock, store } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 2);
  clock.set('2026-11-15T08:00:00Z');
  await vault.runRenewals();
  const [p] = await payments(store);
  await store.transact(db => {
    const r = { failed: 0 };
    vault.failPayment(db, p.id, 'test', r);
    vault.failPayment(db, p.id, 'test again', r);
  });
  assert.equal((await vault.listSubscriptions(u))[0].locked_balance, '20.00');
});
test('renewal: the payout note tells the provider which subscription and month it pays', async () => {
  const { vault, clock, store } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 1, { name: 'Figma' });
  await renewOn(vault, clock, '2026-11-15');
  const [p] = await payments(store);
  assert.equal(ctx.pp.state.payouts[p.batchId].request.items[0].note, 'riOs renewal for Figma (2026-11-15)');
});
