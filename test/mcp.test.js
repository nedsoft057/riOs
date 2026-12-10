// The MCP server the AI talks to: the handshake, the 9 tools, and bad input.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useFakePayPal, ctx, setup, orderIdFrom } from './helpers.js';
import { handleMessage, TOOLS, SERVER_INFO } from '../src/mcp.js';

useFakePayPal();

async function app() {
  const s = setup();
  const { user } = await s.vault.createUser('Favour');
  const send = (method, params, id = 1) => handleMessage(s.vault, user, { jsonrpc: '2.0', id, method, params });
  const call = async (name, args) => (await send('tools/call', { name, arguments: args })).result;
  return { ...s, user, send, call };
}
const addArgs = { name: 'Spotify', payee_email: 'provider@example.com', monthly_amount: '10.00', next_billing_date: '2026-11-15' };

// ---------- protocol ----------
test('mcp: initialize answers with riOs and its instructions', async () => {
  const { send } = await app();
  const r = (await send('initialize', { protocolVersion: '2025-06-18' })).result;
  assert.equal(r.serverInfo.name, 'rios');
  assert.equal(r.serverInfo.title, 'riOs');
  assert.match(r.instructions, /only they can approve payments in PayPal/);
  assert.deepEqual(r.capabilities, { tools: { listChanged: false } });
});
test('mcp: every supported protocol version is echoed back', async () => {
  const { send } = await app();
  for (const v of ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']) assert.equal((await send('initialize', { protocolVersion: v })).result.protocolVersion, v);
});
test('mcp: an unknown protocol version gets the newest one', async () => {
  const { send } = await app();
  assert.equal((await send('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-11-25');
});
test('mcp: the server ships its logo', () => {
  assert.equal(SERVER_INFO.icons.length, 2);
  assert.match(SERVER_INFO.icons[1].src, /^data:image\/png;base64,/);
});
test('mcp: ping answers', async () => {
  const { send } = await app();
  assert.deepEqual((await send('ping')).result, {});
});
test('mcp: resources and prompts are empty lists', async () => {
  const { send } = await app();
  assert.deepEqual((await send('resources/list')).result, { resources: [] });
  assert.deepEqual((await send('prompts/list')).result, { prompts: [] });
});
test('mcp: notifications get no reply', async () => {
  const { vault, user } = await app();
  assert.equal(await handleMessage(vault, user, { jsonrpc: '2.0', method: 'notifications/initialized' }), null);
});
test('mcp: a message without jsonrpc 2.0 is an invalid request', async () => {
  const { vault, user } = await app();
  const r = await handleMessage(vault, user, { id: 1, method: 'ping' });
  assert.equal(r.error.code, -32600);
});
test('mcp: a message without a method is an invalid request', async () => {
  const { vault, user } = await app();
  assert.equal((await handleMessage(vault, user, { jsonrpc: '2.0', id: 1 })).error.code, -32600);
});
test('mcp: garbage input is an invalid request, not a crash', async () => {
  const { vault, user } = await app();
  for (const m of [null, 'hello', 42, []]) assert.equal((await handleMessage(vault, user, m)).error.code, -32600);
});
test('mcp: an unknown method is "method not found"', async () => {
  const { send } = await app();
  assert.equal((await send('tools/delete')).error.code, -32601);
});
test('mcp: the request id is always echoed back', async () => {
  const { send } = await app();
  assert.equal((await send('ping', {}, 'abc-123')).id, 'abc-123');
});

// ---------- the tool list ----------
test('tools: exactly the nine riOs tools', () => {
  assert.deepEqual(TOOLS.map(t => t.name).sort(), [
    'rios_activity', 'rios_add_subscription', 'rios_cancel_deposit', 'rios_check_funding', 'rios_fund_subscription',
    'rios_list_subscriptions', 'rios_plan_budget', 'rios_quote', 'rios_remove_subscription',
  ]);
});
test('tools: every tool has a title, a description and a strict schema', () => {
  for (const t of TOOLS) {
    assert.ok(t.title && t.description, t.name);
    assert.equal(t.inputSchema.type, 'object', t.name);
    assert.equal(t.inputSchema.additionalProperties, false, t.name);
  }
});
test('tools: read-only tools are marked read-only', () => {
  const ro = TOOLS.filter(t => t.annotations.readOnlyHint).map(t => t.name).sort();
  assert.deepEqual(ro, ['rios_activity', 'rios_list_subscriptions', 'rios_plan_budget', 'rios_quote']);
});
test('tools: cancelling and removing are marked destructive', () => {
  const d = TOOLS.filter(t => t.annotations.destructiveHint).map(t => t.name).sort();
  assert.deepEqual(d, ['rios_cancel_deposit', 'rios_remove_subscription']);
});
test('tools: no tool can edit a payee or an amount', () => {
  for (const t of TOOLS) assert.doesNotMatch(t.name, /edit|update|change|transfer|send/);
});
test('tools: months are limited to 1 to 24 in the schema', () => {
  for (const name of ['rios_quote', 'rios_fund_subscription']) {
    const m = TOOLS.find(t => t.name === name).inputSchema.properties.months;
    assert.deepEqual([m.minimum, m.maximum], [1, 24]);
  }
});
test('tools: the cancel tool tells the AI to confirm with the user first', () => {
  assert.match(TOOLS.find(t => t.name === 'rios_cancel_deposit').description, /Confirm with the user/);
});
test('tools: the AI is told never to ask for passwords', async () => {
  const { send } = await app();
  assert.match((await send('initialize', {})).result.instructions, /Never ask for card or PayPal passwords/);
});
test('tools: tools/list returns them all', async () => {
  const { send } = await app();
  assert.equal((await send('tools/list')).result.tools.length, 9);
});

// ---------- each tool ----------
test('tool rios_add_subscription: adds and returns the subscription', async () => {
  const { call } = await app();
  const r = await call('rios_add_subscription', addArgs);
  assert.equal(r.isError, false);
  assert.equal(r.structuredContent.name, 'Spotify');
  assert.equal(JSON.parse(r.content[0].text).subscription_id, r.structuredContent.subscription_id);
});
test('tool rios_add_subscription: a bad amount comes back as a readable error', async () => {
  const { call } = await app();
  const r = await call('rios_add_subscription', { ...addArgs, monthly_amount: 'free' });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /monthly_amount/);
});
test('tool rios_list_subscriptions: counts and lists', async () => {
  const { call } = await app();
  await call('rios_add_subscription', addArgs);
  const r = (await call('rios_list_subscriptions', {})).structuredContent;
  assert.equal(r.count, 1);
  assert.equal(r.subscriptions[0].name, 'Spotify');
});
test('tool rios_quote: prices a funding', async () => {
  const { call } = await app();
  const id = (await call('rios_add_subscription', addArgs)).structuredContent.subscription_id;
  assert.equal((await call('rios_quote', { subscription_id: id, months: 3 })).structuredContent.total_to_pay, '30.00');
});
test('tool rios_fund_subscription: returns an approval link, never moves money itself', async () => {
  const { call, store } = await app();
  const id = (await call('rios_add_subscription', addArgs)).structuredContent.subscription_id;
  const r = (await call('rios_fund_subscription', { subscription_id: id, months: 2 })).structuredContent;
  assert.ok(r.approve_url);
  assert.match(r.next_step, /approve the payment in PayPal/);
  assert.equal((await store.transact(db => db.deposits[0].status)), 'pending');
});
test('tool rios_check_funding: locks the money once the user approved', async () => {
  const { call } = await app();
  const id = (await call('rios_add_subscription', addArgs)).structuredContent.subscription_id;
  const f = (await call('rios_fund_subscription', { subscription_id: id, months: 2 })).structuredContent;
  assert.equal((await call('rios_check_funding', { deposit_id: f.deposit_id })).structuredContent.status, 'pending');
  ctx.pp.approve(orderIdFrom(f.approve_url));
  assert.equal((await call('rios_check_funding', { deposit_id: f.deposit_id })).structuredContent.status, 'locked');
});
test('tool rios_cancel_deposit: refunds inside the window', async () => {
  const { call } = await app();
  const id = (await call('rios_add_subscription', addArgs)).structuredContent.subscription_id;
  const f = (await call('rios_fund_subscription', { subscription_id: id, months: 2 })).structuredContent;
  ctx.pp.approve(orderIdFrom(f.approve_url));
  await call('rios_check_funding', { deposit_id: f.deposit_id });
  assert.equal((await call('rios_cancel_deposit', { deposit_id: f.deposit_id })).structuredContent.refunded, '20.00');
});
test('tool rios_plan_budget: suggests a split', async () => {
  const { call } = await app();
  await call('rios_add_subscription', addArgs);
  const r = (await call('rios_plan_budget', { budget: '25' })).structuredContent;
  assert.equal(r.plan[0].add_months, 2);
  assert.equal(r.left_over, '5.00');
});
test('tool rios_activity: wraps events in an object', async () => {
  const { call } = await app();
  const r = (await call('rios_activity', { limit: 5 })).structuredContent;
  assert.ok(Array.isArray(r.events));
  assert.equal(r.events[0].type, 'account_created');
});
test('tool rios_remove_subscription: removes an unfunded subscription', async () => {
  const { call } = await app();
  const id = (await call('rios_add_subscription', addArgs)).structuredContent.subscription_id;
  assert.equal((await call('rios_remove_subscription', { subscription_id: id })).structuredContent.removed, true);
});
test('tool call: an unknown tool is an invalid-params error', async () => {
  const { send } = await app();
  assert.equal((await send('tools/call', { name: 'rios_send_money', arguments: {} })).error.code, -32602);
});
test('tool call: missing arguments are treated as empty, giving a readable error', async () => {
  const { send } = await app();
  const r = (await send('tools/call', { name: 'rios_quote' })).result;
  assert.equal(r.isError, true);
});
test('tool call: a PayPal outage is reported as a PayPal problem, not a crash', async () => {
  const { call } = await app();
  const id = (await call('rios_add_subscription', addArgs)).structuredContent.subscription_id;
  ctx.pp.state.failNext.push({ method: 'POST', match: /^\/v2\/checkout\/orders$/, status: 503, body: {} });
  const r = await call('rios_fund_subscription', { subscription_id: id, months: 1 });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /^PayPal problem:/);
});
test('tool call: an unexpected error never leaks internals to the AI', async () => {
  const { vault, user } = await app();
  vault.listSubscriptions = async () => { throw new Error('secret stack detail'); };
  const orig = console.error; console.error = () => {};
  try {
    const r = (await handleMessage(vault, user, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'rios_list_subscriptions', arguments: {} } })).result;
    assert.equal(r.isError, true);
    assert.doesNotMatch(r.content[0].text, /secret/);
  } finally { console.error = orig; }
});
