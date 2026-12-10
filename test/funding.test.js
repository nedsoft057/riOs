// Quotes, fundings, fees and the 3-day refund window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useFakePayPal, ctx, setup, addSub, fund, fundedSub, orderIdFrom } from './helpers.js';

useFakePayPal();
async function user(vault, name = 'Favour') { return (await vault.createUser(name)).user; }

// ---------- quotes ----------
test('quote: months times the monthly price, no fee in beta', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u, { monthly_amount: '20.00' });
  const q = await vault.quoteFunding(u, s.subscription_id, 6);
  assert.equal(q.covered_amount, '120.00');
  assert.equal(q.fee, '0.00');
  assert.equal(q.total_to_pay, '120.00');
});
test('quote: lists exactly the renewal dates it covers', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u, { next_billing_date: '2027-01-31' });
  const q = await vault.quoteFunding(u, s.subscription_id, 3);
  assert.deepEqual(q.renewals_covered, ['2027-01-31', '2027-02-28', '2027-03-31']);
});
test('quote: with the launch fee, 3% of ONE month on the first funding', async () => {
  const { vault } = setup({ RIOS_FIRST_MONTH_FEE_BPS: '300' });
  const u = await user(vault);
  const s = await addSub(vault, u, { monthly_amount: '20.00' });
  const q = await vault.quoteFunding(u, s.subscription_id, 6);
  assert.equal(q.first_funding, true);
  assert.equal(q.first_month_fee, '0.60');
  assert.equal(q.total_to_pay, '120.60');
});
test('quote: the first-month fee does not grow with the number of months', async () => {
  const { vault } = setup({ RIOS_FIRST_MONTH_FEE_BPS: '300' });
  const u = await user(vault);
  const s = await addSub(vault, u, { monthly_amount: '20.00' });
  assert.equal((await vault.quoteFunding(u, s.subscription_id, 1)).fee, '0.60');
  assert.equal((await vault.quoteFunding(u, s.subscription_id, 24)).fee, '0.60');
});
test('quote: the first-month fee rounds up to the next cent', async () => {
  const { vault } = setup({ RIOS_FIRST_MONTH_FEE_BPS: '300' });
  const u = await user(vault);
  const s = await addSub(vault, u, { monthly_amount: '5.99' }); // 3% = 17.97 cents
  assert.equal((await vault.quoteFunding(u, s.subscription_id, 1)).fee, '0.18');
});
test('quote: after the first funding, extra months are free', async () => {
  const { vault } = setup({ RIOS_FIRST_MONTH_FEE_BPS: '300' });
  const u = await user(vault);
  const { sub } = await fundedSub(vault, u, 2, { monthly_amount: '20.00' });
  const q = await vault.quoteFunding(u, sub.subscription_id, 4);
  assert.equal(q.first_funding, false);
  assert.equal(q.fee, '0.00');
  assert.match(q.fee_note, /extra months are free/);
});
test('quote: each new subscription gets its own first-month fee', async () => {
  const { vault } = setup({ RIOS_FIRST_MONTH_FEE_BPS: '300' });
  const u = await user(vault);
  await fundedSub(vault, u, 1, { monthly_amount: '20.00' });
  const other = await addSub(vault, u, { name: 'Figma', monthly_amount: '15.00' });
  assert.equal((await vault.quoteFunding(u, other.subscription_id, 1)).fee, '0.45');
});
test('quote: months must be a whole number from 1 to 24', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  for (const m of [0, -1, 25, 1.5, 'two', null]) await assert.rejects(vault.quoteFunding(u, s.subscription_id, m), /months must be/, `months=${m}`);
});
test('quote: 24 months is allowed', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  assert.equal((await vault.quoteFunding(u, s.subscription_id, 24)).renewals_covered.length, 24);
});
test('quote: months given as a numeric string still work', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  assert.equal((await vault.quoteFunding(u, s.subscription_id, '3')).months, 3);
});
test('quote: never charges or contacts PayPal', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  const before = ctx.pp.state.calls.length;
  await vault.quoteFunding(u, s.subscription_id, 3);
  assert.equal(ctx.pp.state.calls.length, before);
});
test('quote: legacy per-deposit fee is worked out on the total', async () => {
  const { vault } = setup({ RIOS_FEE_BPS: '200' });
  const u = await user(vault);
  const s = await addSub(vault, u, { monthly_amount: '49.00' });
  const q = await vault.quoteFunding(u, s.subscription_id, 2);
  assert.equal(q.fee, '2.00');
  assert.equal(q.total_to_pay, '100.00');
});

// ---------- starting a funding ----------
test('fund: returns a PayPal approval link and waits', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  const f = await vault.startFunding(u, s.subscription_id, 2);
  assert.equal(f.status, 'waiting_for_approval');
  assert.match(f.approve_url, /^https:\/\/sandbox\.paypal\.test\/checkout\?token=ORDER/);
  assert.equal(f.total_to_pay, '20.00');
});
test('fund: the PayPal order is for exactly the quoted total', async () => {
  const { vault } = setup({ RIOS_FIRST_MONTH_FEE_BPS: '300' });
  const u = await user(vault);
  const s = await addSub(vault, u, { monthly_amount: '20.00' });
  const f = await vault.startFunding(u, s.subscription_id, 6);
  assert.deepEqual(ctx.pp.state.orders[orderIdFrom(f.approve_url)].amount, { currency_code: 'USD', value: '120.60' });
});
test('fund: the order is sent with an idempotency key', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  const f = await vault.startFunding(u, s.subscription_id, 1);
  const h = ctx.pp.state.headers.filter(x => x.path === '/v2/checkout/orders' && x.method === 'POST').at(-1);
  assert.equal(h.headers['paypal-request-id'], `order-${f.deposit_id}`);
});
test('fund: return and cancel links point back to riOs', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  const f = await vault.startFunding(u, s.subscription_id, 1);
  const ctx2 = ctx.pp.state.orders[orderIdFrom(f.approve_url)].request.payment_source.paypal.experience_context;
  assert.equal(ctx2.return_url, `https://api.riospay.test/paypal/return?deposit=${f.deposit_id}`);
  assert.equal(ctx2.cancel_url, `https://api.riospay.test/paypal/cancel?deposit=${f.deposit_id}`);
  assert.equal(ctx2.shipping_preference, 'NO_SHIPPING');
});
test('fund: no more than 3 fundings can wait for approval at once', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  for (let i = 0; i < 3; i++) await vault.startFunding(u, s.subscription_id, 1);
  await assert.rejects(vault.startFunding(u, s.subscription_id, 1), /already 3 fundings/);
});
test('fund: a paused subscription cannot be funded', async () => {
  const { vault, store } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  await store.transact(db => { db.subscriptions[0].status = 'paused'; });
  await assert.rejects(vault.startFunding(u, s.subscription_id, 1), /paused/);
});
test('fund: if PayPal refuses the order, the funding is marked failed', async () => {
  const { vault, store } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  ctx.pp.state.failNext.push({ method: 'POST', match: /^\/v2\/checkout\/orders$/, status: 500, body: { name: 'INTERNAL_SERVER_ERROR' } });
  await assert.rejects(vault.startFunding(u, s.subscription_id, 1), /PayPal POST \/v2\/checkout\/orders failed \(500/);
  const dep = await store.transact(db => db.deposits[0]);
  assert.equal(dep.status, 'failed');
});
test('fund: a failed order does not block a retry', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  ctx.pp.state.failNext.push({ method: 'POST', match: /^\/v2\/checkout\/orders$/, status: 503, body: {} });
  await assert.rejects(vault.startFunding(u, s.subscription_id, 1));
  assert.equal((await vault.startFunding(u, s.subscription_id, 1)).status, 'waiting_for_approval');
});
test('fund: a failed order does not use up the first-month fee', async () => {
  const { vault } = setup({ RIOS_FIRST_MONTH_FEE_BPS: '300' });
  const u = await user(vault);
  const s = await addSub(vault, u, { monthly_amount: '20.00' });
  ctx.pp.state.failNext.push({ method: 'POST', match: /^\/v2\/checkout\/orders$/, status: 500, body: {} });
  await assert.rejects(vault.startFunding(u, s.subscription_id, 1));
  assert.equal((await vault.quoteFunding(u, s.subscription_id, 1)).first_funding, true);
});
test('fund: refuses a payee that turns out to be the riOs account', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u, { payee_email: 'merchant@rios.test' });
  // The first confirmed order teaches riOs its own PayPal address.
  const other = await addSub(vault, u, { name: 'Other' });
  await fund(vault, u, other.subscription_id, 1);
  await assert.rejects(vault.startFunding(u, s.subscription_id, 1), /riOs PayPal account itself/);
});

// ---------- confirming ----------
test('confirm: an approved order is captured and locked', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const { dep } = await fundedSub(vault, u, 2);
  assert.equal(dep.status, 'locked');
  assert.equal(dep.remaining, '20.00');
  assert.equal(dep.cancel_until, '2026-11-13T09:00:00.000Z');
});
test('confirm: the capture carries an idempotency key', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const { f } = await fundedSub(vault, u, 1);
  const h = ctx.pp.state.headers.filter(x => x.path.endsWith('/capture')).at(-1);
  assert.equal(h.headers['paypal-request-id'], `capture-${f.deposit_id}`);
});
test('confirm: an order already captured in PayPal is still locked correctly', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  const f = await vault.startFunding(u, s.subscription_id, 1);
  const oid = orderIdFrom(f.approve_url);
  const o = ctx.pp.state.orders[oid];
  o.status = 'COMPLETED'; o.capture = { id: 'CAPX', status: 'COMPLETED', amount: o.amount };
  const d = await vault.confirmFunding(f.deposit_id, { userId: u.id });
  assert.equal(d.status, 'locked');
});
test('confirm: a voided order tells the user to start again', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  const f = await vault.startFunding(u, s.subscription_id, 1);
  ctx.pp.state.orders[orderIdFrom(f.approve_url)].status = 'VOIDED';
  const d = await vault.confirmFunding(f.deposit_id, { userId: u.id });
  assert.equal(d.status, 'pending');
  assert.match(d.next_step, /cancelled/);
});
test('confirm: a capture PayPal holds for review stays pending, nothing locked', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  const f = await vault.startFunding(u, s.subscription_id, 1);
  ctx.pp.approve(orderIdFrom(f.approve_url));
  ctx.pp.state.captureStatus = 'PENDING';
  try {
    const d = await vault.confirmFunding(f.deposit_id, { userId: u.id });
    assert.equal(d.status, 'pending');
    assert.equal(d.paypal_status, 'PENDING');
    assert.equal((await vault.listSubscriptions(u))[0].locked_balance, '0.00');
  } finally { ctx.pp.state.captureStatus = null; }
});
test('confirm: a capture for the wrong amount is rejected, nothing locked', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  const f = await vault.startFunding(u, s.subscription_id, 2);
  ctx.pp.approve(orderIdFrom(f.approve_url));
  ctx.pp.state.captureAmount = { currency_code: 'USD', value: '1.00' };
  try {
    await assert.rejects(vault.confirmFunding(f.deposit_id, { userId: u.id }), /does not match/);
    assert.equal((await vault.listSubscriptions(u))[0].locked_balance, '0.00');
  } finally { ctx.pp.state.captureAmount = null; }
});
test('confirm: a capture in the wrong currency is rejected', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  const f = await vault.startFunding(u, s.subscription_id, 1);
  ctx.pp.approve(orderIdFrom(f.approve_url));
  ctx.pp.state.captureAmount = { currency_code: 'EUR', value: '10.00' };
  try { await assert.rejects(vault.confirmFunding(f.deposit_id, { userId: u.id }), /does not match/); }
  finally { ctx.pp.state.captureAmount = null; }
});
test('confirm: someone else\'s funding is not found', async () => {
  const { vault } = setup();
  const a = await user(vault, 'A'), b = await user(vault, 'B');
  const s = await addSub(vault, a);
  const f = await vault.startFunding(a, s.subscription_id, 1);
  await assert.rejects(vault.confirmFunding(f.deposit_id, { userId: b.id }), /not found/i);
});
test('confirm: from the PayPal return page, the order id must match', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  const f = await vault.startFunding(u, s.subscription_id, 1);
  await assert.rejects(vault.confirmFunding(f.deposit_id, { orderId: 'ORDER_FAKE' }), /does not match/);
});
test('confirm: an unknown deposit id is not found', async () => {
  const { vault } = setup();
  await assert.rejects(vault.confirmFunding('dep_nope', {}), /not found/i);
});
test('confirm: locking clears an "unfunded" warning', async () => {
  const { vault, store, clock } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u, { next_billing_date: '2026-11-10' });
  await vault.runRenewals();
  assert.equal((await vault.listSubscriptions(u))[0].attention, 'unfunded');
  await fund(vault, u, s.subscription_id, 1);
  assert.equal((await vault.listSubscriptions(u))[0].attention, null);
});
test('confirm: riOs learns its own PayPal address from the order', async () => {
  const { vault } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 1);
  assert.equal(await vault.merchantEmail(), 'merchant@rios.test');
});
test('confirm: PayPal being down while checking leaves the funding pending', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  const f = await vault.startFunding(u, s.subscription_id, 1);
  ctx.pp.state.failNext.push({ method: 'GET', match: /^\/v2\/checkout\/orders\//, status: 503, body: {} });
  await assert.rejects(vault.confirmFunding(f.deposit_id, { userId: u.id }), /503/);
  assert.equal((await vault.listSubscriptions(u))[0].waiting_for_approval.length, 1);
});

// ---------- cancelling ----------
test('cancel: a funding never approved is just cancelled, nothing refunded', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  const f = await vault.startFunding(u, s.subscription_id, 1);
  const before = ctx.pp.state.refunds.length;
  const r = await vault.cancelDeposit(u, f.deposit_id);
  assert.equal(r.status, 'cancelled');
  assert.equal(r.refunded, '0.00');
  assert.equal(ctx.pp.state.refunds.length, before);
});
test('cancel: inside the window refunds everything not yet paid out', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const { f } = await fundedSub(vault, u, 3);
  const r = await vault.cancelDeposit(u, f.deposit_id);
  assert.equal(r.status, 'refunded');
  assert.equal(r.refunded, '30.00');
  assert.equal(r.remaining, '0.00');
});
test('cancel: the refund goes back through PayPal with an idempotency key', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const { f } = await fundedSub(vault, u, 1);
  await vault.cancelDeposit(u, f.deposit_id);
  const h = ctx.pp.state.headers.filter(x => x.path.endsWith('/refund')).at(-1);
  assert.equal(h.headers['paypal-request-id'], `refund-${f.deposit_id}`);
  assert.deepEqual(ctx.pp.state.refunds.at(-1).amount, { value: '10.00', currency_code: 'USD' });
});
test('cancel: one second before the window closes still works', async () => {
  const { vault, clock } = setup();
  const u = await user(vault);
  const { f } = await fundedSub(vault, u, 1);
  clock.set('2026-11-13T08:59:59Z');
  assert.equal((await vault.cancelDeposit(u, f.deposit_id)).status, 'refunded');
});
test('cancel: exactly at 72 hours the window has closed', async () => {
  const { vault, clock } = setup();
  const u = await user(vault);
  const { f } = await fundedSub(vault, u, 1);
  clock.set('2026-11-13T09:00:00Z');
  await assert.rejects(vault.cancelDeposit(u, f.deposit_id), /cancel window ended on 2026-11-13/);
});
test('cancel: after the window the money stays locked and keeps paying', async () => {
  const { vault, clock } = setup();
  const u = await user(vault);
  const { f } = await fundedSub(vault, u, 2);
  clock.add(24 * 5);
  await assert.rejects(vault.cancelDeposit(u, f.deposit_id), /locked/);
  assert.equal((await vault.listSubscriptions(u))[0].locked_balance, '20.00');
});
test('cancel: the window length follows configuration', async () => {
  const { vault, clock } = setup({ RIOS_CANCEL_WINDOW_HOURS: '24' });
  const u = await user(vault);
  const { f } = await fundedSub(vault, u, 1);
  clock.add(25);
  await assert.rejects(vault.cancelDeposit(u, f.deposit_id), /1-day cancel window/);
});
test('cancel: a deposit cannot be refunded twice', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const { f } = await fundedSub(vault, u, 1);
  await vault.cancelDeposit(u, f.deposit_id);
  await assert.rejects(vault.cancelDeposit(u, f.deposit_id), /refunded and can't be cancelled/);
});
test('cancel: someone else\'s deposit is not found', async () => {
  const { vault } = setup();
  const a = await user(vault, 'A'), b = await user(vault, 'B');
  const { f } = await fundedSub(vault, a, 1);
  await assert.rejects(vault.cancelDeposit(b, f.deposit_id), /not found/i);
});
test('cancel: if PayPal refuses the refund, the money stays locked and safe', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const { f } = await fundedSub(vault, u, 2);
  ctx.pp.state.failNext.push({ method: 'POST', match: /\/refund$/, status: 500, body: { name: 'INTERNAL_SERVER_ERROR' } });
  await assert.rejects(vault.cancelDeposit(u, f.deposit_id), /500/);
  const [row] = await vault.listSubscriptions(u);
  assert.equal(row.locked_balance, '20.00');
  assert.equal(row.cancellable_deposits.length, 1);
});
test('cancel: after a failed refund, trying again works', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const { f } = await fundedSub(vault, u, 1);
  ctx.pp.state.failNext.push({ method: 'POST', match: /\/refund$/, status: 502, body: {} });
  await assert.rejects(vault.cancelDeposit(u, f.deposit_id));
  assert.equal((await vault.cancelDeposit(u, f.deposit_id)).refunded, '10.00');
});
test('cancel: with the launch fee on, the fee is kept and the rest refunded', async () => {
  const { vault } = setup({ RIOS_FIRST_MONTH_FEE_BPS: '300' });
  const u = await user(vault);
  const { f } = await fundedSub(vault, u, 6, { monthly_amount: '20.00' });
  const r = await vault.cancelDeposit(u, f.deposit_id);
  assert.equal(r.refunded, '120.00');
  assert.equal(r.fee_kept, '0.60');
});
test('cancel: a refunded first funding still counts, so a new funding has no fee', async () => {
  const { vault } = setup({ RIOS_FIRST_MONTH_FEE_BPS: '300' });
  const u = await user(vault);
  const { sub, f } = await fundedSub(vault, u, 1, { monthly_amount: '20.00' });
  await vault.cancelDeposit(u, f.deposit_id);
  assert.equal((await vault.quoteFunding(u, sub.subscription_id, 1)).fee, '0.00');
});
test('cancel: the PayPal cancel page marks the funding cancelled', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  const f = await vault.startFunding(u, s.subscription_id, 1);
  const d = await vault.markFundingCancelled(f.deposit_id);
  assert.equal(d.status, 'cancelled');
});
test('cancel: the PayPal cancel page never touches a locked deposit', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const { f } = await fundedSub(vault, u, 1);
  assert.equal((await vault.markFundingCancelled(f.deposit_id)).status, 'locked');
});
test('cancel: the PayPal cancel page ignores unknown deposits', async () => {
  const { vault } = setup();
  assert.equal(await vault.markFundingCancelled('dep_nope'), null);
});
test('confirm: once locked, the approval link is no longer shown', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const { dep } = await fundedSub(vault, u, 1);
  assert.equal(dep.approve_url, undefined);
});
test('quote: the month limit follows configuration', async () => {
  const { vault } = setup({ RIOS_MAX_MONTHS: '12' });
  const u = await user(vault);
  const s = await addSub(vault, u);
  await assert.rejects(vault.quoteFunding(u, s.subscription_id, 13), /from 1 to 12/);
});
