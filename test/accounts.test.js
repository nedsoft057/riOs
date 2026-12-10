// Accounts and keys, keeping users apart, the budget planner and the activity log.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useFakePayPal, setup, addSub, fund, fundedSub } from './helpers.js';
import { sha256 } from '../src/util.js';

useFakePayPal();

// ---------- accounts and keys ----------
test('account: a new user gets a riOs key', async () => {
  const { vault } = setup();
  const { user, apiKey } = await vault.createUser('Favour');
  assert.match(user.id, /^usr_/);
  assert.match(apiKey, /^rios_[A-Za-z0-9_-]{32}$/);
});
test('account: the key itself is never stored, only its fingerprint', async () => {
  const { vault, store } = setup();
  const { apiKey } = await vault.createUser('Favour');
  const db = await store.transact(d => d);
  assert.ok(!JSON.stringify(db).includes(apiKey));
  assert.equal(db.users[0].keyHash, sha256(apiKey));
});
test('account: every key is different', async () => {
  const { vault } = setup();
  const keys = new Set();
  for (let i = 0; i < 50; i++) keys.add((await vault.createUser(`U${i}`)).apiKey);
  assert.equal(keys.size, 50);
});
test('account: a blank name becomes "riOs user"', async () => {
  const { vault } = setup();
  assert.equal((await vault.createUser('   ')).user.name, 'riOs user');
});
test('account: long names are cut to 60 characters', async () => {
  const { vault } = setup();
  assert.equal((await vault.createUser('x'.repeat(100))).user.name.length, 60);
});
test('auth: the right key finds the account', async () => {
  const { vault } = setup();
  const { user, apiKey } = await vault.createUser('Favour');
  assert.deepEqual(await vault.authenticate(apiKey), { id: user.id, name: 'Favour' });
});
test('auth: a wrong key finds nothing', async () => {
  const { vault } = setup();
  await vault.createUser('Favour');
  assert.equal(await vault.authenticate('rios_wrong'), null);
});
test('auth: empty, missing and non-string keys find nothing', async () => {
  const { vault } = setup();
  await vault.createUser('Favour');
  for (const k of ['', null, undefined, 42, {}]) assert.equal(await vault.authenticate(k), null);
});
test('auth: a key with one character changed finds nothing', async () => {
  const { vault } = setup();
  const { apiKey } = await vault.createUser('Favour');
  const tweaked = apiKey.slice(0, -1) + (apiKey.at(-1) === 'a' ? 'b' : 'a');
  assert.equal(await vault.authenticate(tweaked), null);
});
test('rotate: the new key works and the old one stops at once', async () => {
  const { vault } = setup();
  const { user, apiKey } = await vault.createUser('Favour');
  const { apiKey: fresh } = await vault.rotateKey(user.id);
  assert.notEqual(fresh, apiKey);
  assert.equal(await vault.authenticate(apiKey), null);
  assert.equal((await vault.authenticate(fresh)).id, user.id);
});
test('rotate: subscriptions and money stay with the account', async () => {
  const { vault } = setup();
  const { user } = await vault.createUser('Favour');
  await fundedSub(vault, user, 2);
  const { apiKey } = await vault.rotateKey(user.id);
  const me = await vault.authenticate(apiKey);
  assert.equal((await vault.listSubscriptions(me))[0].locked_balance, '20.00');
});
test('rotate: an unknown account is refused', async () => {
  const { vault } = setup();
  await assert.rejects(vault.rotateKey('usr_nope'), /not found/i);
});
test('rotate: rotating is logged', async () => {
  const { vault } = setup();
  const { user } = await vault.createUser('Favour');
  await vault.rotateKey(user.id);
  assert.equal((await vault.activity(user, 1))[0].type, 'key_rotated');
});

// ---------- keeping users apart ----------
async function twoUsers() {
  const app = setup();
  const a = (await app.vault.createUser('A')).user;
  const b = (await app.vault.createUser('B')).user;
  const { sub, f } = await fundedSub(app.vault, a, 2);
  return { ...app, a, b, sub, f };
}
test('isolation: B cannot quote A\'s subscription', async () => {
  const { vault, b, sub } = await twoUsers();
  await assert.rejects(vault.quoteFunding(b, sub.subscription_id, 1), /not found/i);
});
test('isolation: B cannot fund A\'s subscription', async () => {
  const { vault, b, sub } = await twoUsers();
  await assert.rejects(vault.startFunding(b, sub.subscription_id, 1), /not found/i);
});
test('isolation: B cannot remove A\'s subscription', async () => {
  const { vault, b, sub } = await twoUsers();
  await assert.rejects(vault.removeSubscription(b, sub.subscription_id), /not found/i);
});
test('isolation: B cannot cancel A\'s deposit', async () => {
  const { vault, b, f } = await twoUsers();
  await assert.rejects(vault.cancelDeposit(b, f.deposit_id), /not found/i);
});
test('isolation: B cannot check A\'s funding', async () => {
  const { vault, b, f } = await twoUsers();
  await assert.rejects(vault.confirmFunding(f.deposit_id, { userId: b.id }), /not found/i);
});
test('isolation: B\'s budget plan never includes A\'s subscriptions', async () => {
  const { vault, b, sub } = await twoUsers();
  await addSub(vault, b, { name: 'Mine' });
  // Asking only for A's subscription finds nothing of B's to plan.
  await assert.rejects(vault.planBudget(b, '100', [sub.subscription_id]), /No active subscriptions/);
  // Mixed in with B's own, A's is silently dropped.
  const [mine] = await vault.listSubscriptions(b);
  const plan = await vault.planBudget(b, '100', [sub.subscription_id, mine.subscription_id]);
  assert.deepEqual(plan.plan.map(p => p.name), ['Mine']);
});
test('isolation: B\'s activity shows nothing of A\'s', async () => {
  const { vault, b } = await twoUsers();
  const events = await vault.activity(b, 100);
  assert.deepEqual(events.map(e => e.type), ['account_created']);
});

// ---------- budget planner ----------
test('budget: fills one month at a time across subscriptions', async () => {
  const { vault } = setup();
  const { user } = await vault.createUser('Favour');
  const a = await addSub(vault, user, { name: 'A', monthly_amount: '10.00' });
  const b = await addSub(vault, user, { name: 'B', monthly_amount: '10.00' });
  const p = await vault.planBudget(user, '40', [a.subscription_id, b.subscription_id]);
  assert.deepEqual(p.plan.map(x => x.add_months), [2, 2]);
  assert.equal(p.will_spend, '40.00');
  assert.equal(p.left_over, '0.00');
});
test('budget: priority order wins when money is short', async () => {
  const { vault } = setup();
  const { user } = await vault.createUser('Favour');
  const a = await addSub(vault, user, { name: 'A', monthly_amount: '10.00' });
  const b = await addSub(vault, user, { name: 'B', monthly_amount: '10.00' });
  const p = await vault.planBudget(user, '30', [b.subscription_id, a.subscription_id]);
  assert.deepEqual(p.plan.map(x => [x.name, x.add_months]), [['B', 2], ['A', 1]]);
});
test('budget: never plans to spend more than the budget', async () => {
  const { vault } = setup();
  const { user } = await vault.createUser('Favour');
  await addSub(vault, user, { name: 'A', monthly_amount: '7.00' });
  await addSub(vault, user, { name: 'B', monthly_amount: '11.00' });
  const p = await vault.planBudget(user, '50');
  assert.ok(Number(p.will_spend) <= 50);
  assert.equal((Number(p.will_spend) + Number(p.left_over)).toFixed(2), '50.00');
});
test('budget: uses leftovers on cheaper subscriptions', async () => {
  const { vault } = setup();
  const { user } = await vault.createUser('Favour');
  const big = await addSub(vault, user, { name: 'Big', monthly_amount: '30.00' });
  const small = await addSub(vault, user, { name: 'Small', monthly_amount: '5.00' });
  const p = await vault.planBudget(user, '45', [big.subscription_id, small.subscription_id]);
  assert.deepEqual(p.plan.map(x => x.add_months), [1, 3]);
});
test('budget: too little money plans nothing', async () => {
  const { vault } = setup();
  const { user } = await vault.createUser('Favour');
  await addSub(vault, user, { monthly_amount: '10.00' });
  const p = await vault.planBudget(user, '5');
  assert.equal(p.plan[0].add_months, 0);
  assert.equal(p.plan[0].cost, '0.00');
  assert.equal(p.left_over, '5.00');
});
test('budget: never plans more than 24 months for one subscription', async () => {
  const { vault } = setup();
  const { user } = await vault.createUser('Favour');
  await addSub(vault, user, { monthly_amount: '1.00' });
  assert.equal((await vault.planBudget(user, '1000')).plan[0].add_months, 24);
});
test('budget: includes the first-month fee when it applies', async () => {
  const { vault } = setup({ RIOS_FIRST_MONTH_FEE_BPS: '300' });
  const { user } = await vault.createUser('Favour');
  await addSub(vault, user, { monthly_amount: '20.00' });
  const p = await vault.planBudget(user, '60.00');
  assert.equal(p.plan[0].add_months, 2); // 3 months would be 60.60
  assert.equal(p.plan[0].cost, '40.60');
});
test('budget: shows when each subscription would be covered through', async () => {
  const { vault } = setup();
  const { user } = await vault.createUser('Favour');
  await addSub(vault, user, { monthly_amount: '10.00', next_billing_date: '2026-11-15' });
  const p = await vault.planBudget(user, '20');
  assert.equal(p.plan[0].covered_through_after, '2027-01-14');
});
test('budget: counts months already locked', async () => {
  const { vault } = setup();
  const { user } = await vault.createUser('Favour');
  await fundedSub(vault, user, 2);
  const p = await vault.planBudget(user, '10');
  assert.equal(p.plan[0].covered_through_after, '2027-02-14');
});
test('budget: no active subscriptions is a clear error', async () => {
  const { vault } = setup();
  const { user } = await vault.createUser('Favour');
  await assert.rejects(vault.planBudget(user, '50'), /No active subscriptions/);
});
test('budget: a bad amount is refused', async () => {
  const { vault } = setup();
  const { user } = await vault.createUser('Favour');
  await addSub(vault, user);
  await assert.rejects(vault.planBudget(user, 'lots'), /budget/);
});
test('budget: planning never charges anything', async () => {
  const { vault, store } = setup();
  const { user } = await vault.createUser('Favour');
  await addSub(vault, user);
  await vault.planBudget(user, '100');
  assert.equal((await store.transact(db => db.deposits)).length, 0);
});

// ---------- activity ----------
test('activity: newest first', async () => {
  const { vault } = setup();
  const { user } = await vault.createUser('Favour');
  await addSub(vault, user, { name: 'First' });
  await addSub(vault, user, { name: 'Second' });
  const [latest] = await vault.activity(user, 5);
  assert.equal(latest.name, 'Second');
});
test('activity: the limit is respected and clamped to 1 to 100', async () => {
  const { vault } = setup();
  const { user } = await vault.createUser('Favour');
  for (let i = 0; i < 5; i++) await addSub(vault, user, { name: `S${i}` });
  assert.equal((await vault.activity(user, 2)).length, 2);
  assert.equal((await vault.activity(user, 0)).length, 6); // 0 falls back to the default of 20
  assert.equal((await vault.activity(user, -5)).length, 1);
  assert.equal((await vault.activity(user, 'abc')).length, 6);
});
test('activity: a full funding and refund tell the whole story', async () => {
  const { vault } = setup();
  const { user } = await vault.createUser('Favour');
  const { f } = await fundedSub(vault, user, 1);
  await vault.cancelDeposit(user, f.deposit_id);
  const types = (await vault.activity(user, 20)).map(e => e.type).reverse();
  assert.deepEqual(types, ['account_created', 'subscription_added', 'funding_started', 'funding_locked', 'deposit_refunded']);
});
test('activity: the log is capped so it can never grow forever', async () => {
  const { vault, store } = setup();
  const { user } = await vault.createUser('Favour');
  await store.transact(db => { for (let i = 0; i < 5100; i++) db.events.push({ at: 'x', userId: user.id, type: 'filler' }); });
  await addSub(vault, user);
  assert.equal((await store.transact(db => db.events.length)), 5000);
});
