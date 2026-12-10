// Adding, listing and removing subscriptions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useFakePayPal, setup, addSub, fund, fundedSub } from './helpers.js';

useFakePayPal();

async function user(vault, name = 'Favour') { return (await vault.createUser(name)).user; }

test('add: a valid subscription is stored and described', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u, { name: 'Netflix', monthly_amount: '15.49' });
  assert.match(s.subscription_id, /^sub_/);
  assert.equal(s.name, 'Netflix');
  assert.equal(s.monthly, '15.49');
  assert.equal(s.currency, 'USD');
  assert.equal(s.status, 'active');
  assert.equal(s.locked_balance, '0.00');
  assert.equal(s.renewals_covered, 0);
  assert.equal(s.covered_through, null);
});
test('add: the payee email is stored lower-case', async () => {
  const { vault } = setup();
  const s = await addSub(vault, await user(vault), { payee_email: 'Billing@Provider.COM' });
  assert.equal(s.pays_to, 'billing@provider.com');
});
test('add: the name is trimmed', async () => {
  const { vault } = setup();
  const s = await addSub(vault, await user(vault), { name: '  Figma  ' });
  assert.equal(s.name, 'Figma');
});
test('add: the next billing date defaults to today', async () => {
  const { vault } = setup();
  const s = await addSub(vault, await user(vault), { next_billing_date: undefined });
  assert.equal(s.next_renewal, '2026-11-10');
});
test('add: a name is required', async () => {
  const { vault } = setup();
  await assert.rejects(addSub(vault, await user(vault), { name: '   ' }), /name is required/);
});
test('add: names over 60 characters are refused', async () => {
  const { vault } = setup();
  await assert.rejects(addSub(vault, await user(vault), { name: 'x'.repeat(61) }), /up to 60/);
});
test('add: a bad payee email is refused', async () => {
  const { vault } = setup();
  await assert.rejects(addSub(vault, await user(vault), { payee_email: 'not-an-email' }), /payee_email/);
});
test('add: a missing payee email is refused', async () => {
  const { vault } = setup();
  await assert.rejects(addSub(vault, await user(vault), { payee_email: undefined }), /payee_email/);
});
test('add: under $1.00 a month is refused', async () => {
  const { vault } = setup();
  await assert.rejects(addSub(vault, await user(vault), { monthly_amount: '0.99' }), /between 1.00/);
});
test('add: exactly $1.00 a month is allowed', async () => {
  const { vault } = setup();
  assert.equal((await addSub(vault, await user(vault), { monthly_amount: '1.00' })).monthly, '1.00');
});
test('add: exactly the $1,000 cap is allowed', async () => {
  const { vault } = setup();
  assert.equal((await addSub(vault, await user(vault), { monthly_amount: '1000.00' })).monthly, '1000.00');
});
test('add: one cent over the cap is refused', async () => {
  const { vault } = setup();
  await assert.rejects(addSub(vault, await user(vault), { monthly_amount: '1000.01' }), /between 1.00 and 1000.00/);
});
test('add: the cap follows configuration', async () => {
  const { vault } = setup({ RIOS_MAX_MONTHLY_CENTS: '5000' });
  await assert.rejects(addSub(vault, await user(vault), { monthly_amount: '60' }), /50.00/);
});
test('add: a billing date in the past is refused', async () => {
  const { vault } = setup();
  await assert.rejects(addSub(vault, await user(vault), { next_billing_date: '2026-11-09' }), /past/);
});
test('add: today is a valid billing date', async () => {
  const { vault } = setup();
  assert.equal((await addSub(vault, await user(vault), { next_billing_date: '2026-11-10' })).next_renewal, '2026-11-10');
});
test('add: exactly 12 months ahead is allowed', async () => {
  const { vault } = setup();
  assert.equal((await addSub(vault, await user(vault), { next_billing_date: '2027-11-10' })).next_renewal, '2027-11-10');
});
test('add: more than 12 months ahead is refused', async () => {
  const { vault } = setup();
  await assert.rejects(addSub(vault, await user(vault), { next_billing_date: '2027-11-11' }), /12 months/);
});
test('add: an impossible date is refused', async () => {
  const { vault } = setup();
  await assert.rejects(addSub(vault, await user(vault), { next_billing_date: '2027-02-30' }), /real date/);
});
test('add: a user can have 25 subscriptions, not 26', async () => {
  const { vault } = setup();
  const u = await user(vault);
  for (let i = 0; i < 25; i++) await addSub(vault, u, { name: `Tool ${i}` });
  await assert.rejects(addSub(vault, u, { name: 'One too many' }), /up to 25/);
});
test('add: removed subscriptions free up a slot', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const subs = [];
  for (let i = 0; i < 25; i++) subs.push(await addSub(vault, u, { name: `Tool ${i}` }));
  await vault.removeSubscription(u, subs[0].subscription_id);
  assert.equal((await addSub(vault, u, { name: 'Fits now' })).name, 'Fits now');
});
test('add: the 25 limit is per user', async () => {
  const { vault } = setup();
  const a = await user(vault, 'A'), b = await user(vault, 'B');
  for (let i = 0; i < 25; i++) await addSub(vault, a, { name: `Tool ${i}` });
  assert.ok(await addSub(vault, b, { name: 'Still fine' }));
});
test('add: riOs refuses to pay its own configured PayPal account', async () => {
  const { vault } = setup({ RIOS_MERCHANT_EMAIL: 'pay@riospay.xyz' });
  await assert.rejects(addSub(vault, await user(vault), { payee_email: 'PAY@riospay.xyz' }), /paying itself/);
});
test('add: the event is logged', async () => {
  const { vault } = setup();
  const u = await user(vault);
  await addSub(vault, u, { name: 'Notion' });
  const [e] = await vault.activity(u, 1);
  assert.equal(e.type, 'subscription_added');
  assert.equal(e.name, 'Notion');
});

test('list: empty for a new user', async () => {
  const { vault } = setup();
  assert.deepEqual(await vault.listSubscriptions(await user(vault)), []);
});
test('list: shows only the caller\'s subscriptions', async () => {
  const { vault } = setup();
  const a = await user(vault, 'A'), b = await user(vault, 'B');
  await addSub(vault, a, { name: 'Mine' });
  await addSub(vault, b, { name: 'Theirs' });
  const names = (await vault.listSubscriptions(a)).map(s => s.name);
  assert.deepEqual(names, ['Mine']);
});
test('list: removed subscriptions disappear', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  await vault.removeSubscription(u, s.subscription_id);
  assert.equal((await vault.listSubscriptions(u)).length, 0);
});
test('list: a pending funding shows its approval link', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  const f = await vault.startFunding(u, s.subscription_id, 2);
  const [row] = await vault.listSubscriptions(u);
  assert.equal(row.waiting_for_approval.length, 1);
  assert.equal(row.waiting_for_approval[0].deposit_id, f.deposit_id);
  assert.equal(row.waiting_for_approval[0].approve_url, f.approve_url);
  assert.equal(row.payee_locked, false);
});
test('list: covered_through is the day before the first unpaid renewal', async () => {
  const { vault } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 2);
  const [row] = await vault.listSubscriptions(u);
  assert.equal(row.covered_through, '2027-01-14');
});
test('list: a fresh deposit shows as cancellable with its deadline', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const { f } = await fundedSub(vault, u, 2);
  const [row] = await vault.listSubscriptions(u);
  assert.equal(row.cancellable_deposits[0].deposit_id, f.deposit_id);
  assert.equal(row.cancellable_deposits[0].refundable, '20.00');
  assert.equal(row.cancellable_deposits[0].cancel_until, '2026-11-13T09:00:00.000Z');
});
test('list: after the window a deposit is no longer listed as cancellable', async () => {
  const { vault, clock } = setup();
  const u = await user(vault);
  await fundedSub(vault, u, 2);
  clock.add(73);
  const [row] = await vault.listSubscriptions(u);
  assert.equal(row.cancellable_deposits.length, 0);
});

test('remove: an unfunded subscription can be removed', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  const r = await vault.removeSubscription(u, s.subscription_id);
  assert.deepEqual(r, { removed: true, subscription_id: s.subscription_id, name: 'Spotify' });
});
test('remove: a subscription with locked money cannot be removed', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const { sub } = await fundedSub(vault, u);
  await assert.rejects(vault.removeSubscription(u, sub.subscription_id), /locked funds/);
});
test('remove: a subscription with a funding awaiting approval cannot be removed', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  await vault.startFunding(u, s.subscription_id, 1);
  await assert.rejects(vault.removeSubscription(u, s.subscription_id), /waiting for approval/);
});
test('remove: after a full refund the subscription can be removed', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const { sub, f } = await fundedSub(vault, u);
  await vault.cancelDeposit(u, f.deposit_id);
  assert.equal((await vault.removeSubscription(u, sub.subscription_id)).removed, true);
});
test('remove: removing twice says not found', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  await vault.removeSubscription(u, s.subscription_id);
  await assert.rejects(vault.removeSubscription(u, s.subscription_id), /not found/i);
});
test('remove: a removed subscription can no longer be funded', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  await vault.removeSubscription(u, s.subscription_id);
  await assert.rejects(vault.startFunding(u, s.subscription_id, 1), /not found/i);
});

test('payee lock: once funded, the subscription reports its payee as locked', async () => {
  const { vault } = setup();
  const u = await user(vault);
  await fundedSub(vault, u);
  assert.equal((await vault.listSubscriptions(u))[0].payee_locked, true);
});
test('payee lock: the payee stays locked even after the money is refunded', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const { f } = await fundedSub(vault, u);
  await vault.cancelDeposit(u, f.deposit_id);
  assert.equal((await vault.listSubscriptions(u))[0].payee_locked, true);
});
test('payee lock: a cancelled, never-paid funding does not lock the payee', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const s = await addSub(vault, u);
  const f = await vault.startFunding(u, s.subscription_id, 1);
  await vault.cancelDeposit(u, f.deposit_id);
  assert.equal((await vault.listSubscriptions(u))[0].payee_locked, false);
});
test('payee lock: riOs has no way to edit a subscription at all', async () => {
  const { vault } = setup();
  const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(vault));
  assert.ok(!methods.some(m => /^(update|edit|change|set)/i.test(m)), `unexpected edit method in ${methods}`);
});

test('second funding for the same subscription adds months on top', async () => {
  const { vault } = setup();
  const u = await user(vault);
  const { sub } = await fundedSub(vault, u, 2);
  await fund(vault, u, sub.subscription_id, 3);
  const [row] = await vault.listSubscriptions(u);
  assert.equal(row.renewals_covered, 5);
  assert.equal(row.locked_balance, '50.00');
});
test('add: the subscription uses the account currency', async () => {
  const { vault } = setup({ RIOS_CURRENCY: 'EUR' });
  assert.equal((await addSub(vault, await user(vault))).currency, 'EUR');
});
