// The PayPal client: logging in, idempotency keys, and clear errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useFakePayPal, ctx } from './helpers.js';
import { PayPal, PayPalError } from '../src/paypal.js';

useFakePayPal();
const client = () => new PayPal({ clientId: 'id', clientSecret: 'secret', apiBase: ctx.pp.base });
const lastHeaders = path => ctx.pp.state.headers.filter(h => h.path === path).at(-1).headers;

test('paypal: not configured without both id and secret', () => {
  assert.equal(new PayPal({ clientId: '', clientSecret: 's', apiBase: 'x' }).configured(), false);
  assert.equal(new PayPal({ clientId: 'i', clientSecret: '', apiBase: 'x' }).configured(), false);
  assert.equal(new PayPal({ clientId: 'i', clientSecret: 's', apiBase: 'x' }).configured(), true);
});
test('paypal: refuses to call PayPal when not configured', async () => {
  await assert.rejects(new PayPal({ clientId: '', clientSecret: '', apiBase: ctx.pp.base }).getOrder('X'), /not configured/);
});
test('paypal: logs in with the client id and secret', async () => {
  await client().getOrder('ORDER_NONE').catch(() => {});
  assert.equal(lastHeaders('/v1/oauth2/token').authorization, 'Basic ' + Buffer.from('id:secret').toString('base64'));
});
test('paypal: reuses its login token instead of logging in every call', async () => {
  const pp = client();
  const before = ctx.pp.state.tokenCalls;
  await pp.createOrder({ amountCents: 100, currency: 'USD', description: 'a', customId: 'c1', returnUrl: 'r', cancelUrl: 'c', requestId: 'tok-1' });
  await pp.createOrder({ amountCents: 100, currency: 'USD', description: 'a', customId: 'c2', returnUrl: 'r', cancelUrl: 'c', requestId: 'tok-2' });
  assert.equal(ctx.pp.state.tokenCalls - before, 1);
});
test('paypal: a failed login is a clear error', async () => {
  ctx.pp.state.failNext.push({ match: /oauth2\/token/, status: 401, body: { error_description: 'Client Authentication failed' } });
  await assert.rejects(client().getOrder('X'), /PayPal login failed: Client Authentication failed/);
});
test('paypal: money-moving calls carry PayPal-Request-Id', async () => {
  const pp = client();
  await pp.createOrder({ amountCents: 500, currency: 'USD', description: 'x', customId: 'c', returnUrl: 'r', cancelUrl: 'c', requestId: 'req-order-1' });
  assert.equal(lastHeaders('/v2/checkout/orders')['paypal-request-id'], 'req-order-1');
});
test('paypal: the same request id never creates a second order', async () => {
  const pp = client();
  const args = { amountCents: 500, currency: 'USD', description: 'x', customId: 'c', returnUrl: 'r', cancelUrl: 'c', requestId: 'same-id' };
  const a = await pp.createOrder(args), b = await pp.createOrder(args);
  assert.equal(a.id, b.id);
});
test('paypal: POSTs ask for the full representation back', async () => {
  await client().createOrder({ amountCents: 500, currency: 'USD', description: 'x', customId: 'c', returnUrl: 'r', cancelUrl: 'c', requestId: 'pref-1' });
  assert.equal(lastHeaders('/v2/checkout/orders').prefer, 'return=representation');
});
test('paypal: amounts are sent as exact two-decimal strings', async () => {
  const o = await client().createOrder({ amountCents: 1999, currency: 'USD', description: 'x', customId: 'c', returnUrl: 'r', cancelUrl: 'c', requestId: 'amt-1' });
  assert.deepEqual(ctx.pp.state.orders[o.id].amount, { currency_code: 'USD', value: '19.99' });
});
test('paypal: long descriptions are cut to PayPal\'s 127 characters', async () => {
  const o = await client().createOrder({ amountCents: 100, currency: 'USD', description: 'd'.repeat(300), customId: 'c', returnUrl: 'r', cancelUrl: 'c', requestId: 'desc-1' });
  assert.equal(ctx.pp.state.orders[o.id].request.purchase_units[0].description.length, 127);
});
test('paypal: the checkout opens PayPal login, not the guest card form', async () => {
  const o = await client().createOrder({ amountCents: 100, currency: 'USD', description: 'x', customId: 'c', returnUrl: 'r', cancelUrl: 'c', requestId: 'land-1' });
  assert.equal(ctx.pp.state.orders[o.id].request.payment_source.paypal.experience_context.landing_page, 'LOGIN');
});
test('paypal: the approval link is returned', async () => {
  const o = await client().createOrder({ amountCents: 100, currency: 'USD', description: 'x', customId: 'c', returnUrl: 'r', cancelUrl: 'c', requestId: 'link-1' });
  assert.match(o.approveUrl, /checkout\?token=/);
});
test('paypal: errors name the call, status and PayPal\'s issue', async () => {
  ctx.pp.state.failNext.push({ method: 'POST', match: /\/capture$/, status: 422, body: { name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'INSTRUMENT_DECLINED' }], debug_id: 'abc123' } });
  const e = await client().captureOrder('ORDER1', 'cap-err').catch(x => x);
  assert.ok(e instanceof PayPalError);
  assert.equal(e.status, 422);
  assert.match(e.message, /PayPal POST \/v2\/checkout\/orders\/ORDER1\/capture failed \(422: INSTRUMENT_DECLINED\) debug_id=abc123/);
});
test('paypal: a non-JSON error page is still handled', async () => {
  ctx.pp.state.failNext.push({ method: 'GET', match: /^\/v2\/checkout\/orders\//, status: 502, body: '<html>Bad gateway</html>' });
  await assert.rejects(client().getOrder('X'), /failed \(502\)/);
});
test('paypal: order ids are escaped in the URL', async () => {
  await client().getOrder('../../v1/oauth2/token').catch(() => {});
  assert.ok(ctx.pp.state.calls.at(-1).includes('..%2F..%2Fv1%2Foauth2%2Ftoken'));
});
test('paypal: a refund is for the exact amount asked', async () => {
  const pp = client();
  const o = await pp.createOrder({ amountCents: 3000, currency: 'USD', description: 'x', customId: 'c', returnUrl: 'r', cancelUrl: 'c', requestId: 'ref-o' });
  ctx.pp.approve(o.id);
  const cap = await pp.captureOrder(o.id, 'ref-c');
  const r = await pp.refundCapture(cap.captureId, 1250, 'USD', 'ref-r');
  assert.equal(r.status, 'COMPLETED');
  assert.deepEqual(ctx.pp.state.refunds.at(-1).amount, { value: '12.50', currency_code: 'USD' });
});
test('paypal: payouts use the batch id as their idempotency key', async () => {
  await client().createPayout({ batchId: 'pay_123', itemId: 'pay_123', receiver: 'p@example.com', amountCents: 999, currency: 'USD', note: 'n' });
  assert.equal(lastHeaders('/v1/payments/payouts')['paypal-request-id'], 'pay_123');
});
test('paypal: a payout goes to one email for one amount', async () => {
  const r = await client().createPayout({ batchId: 'pay_456', itemId: 'pay_456', receiver: 'p@example.com', amountCents: 999, currency: 'USD', note: 'n' });
  const item = ctx.pp.state.payouts[r.batchId].request.items[0];
  assert.equal(item.recipient_type, 'EMAIL');
  assert.equal(item.receiver, 'p@example.com');
  assert.deepEqual(item.amount, { value: '9.99', currency: 'USD' });
  assert.equal(ctx.pp.state.payouts[r.batchId].request.items.length, 1);
});
test('paypal: payout status reads the item status', async () => {
  const pp = client();
  const r = await pp.createPayout({ batchId: 'pay_789', itemId: 'pay_789', receiver: 'p@example.com', amountCents: 100, currency: 'USD', note: 'n' });
  const st = await pp.getPayout(r.batchId);
  assert.equal(st.itemStatus, 'SUCCESS');
});
test('paypal: stress-test card orders pay by card with no approval link', async () => {
  const o = await client().createCardOrder({ amountCents: 1000, currency: 'USD', description: 'x', customId: 'c', requestId: 'card-1', card: { name: 'Test', number: '4111111111111111', expiry: '2030-01', cvv: '123' } });
  assert.equal(o.approveUrl, null);
  assert.equal(o.status, 'APPROVED');
  assert.equal(ctx.pp.state.orders[o.id].request.payment_source.card.number, '4111111111111111');
});
