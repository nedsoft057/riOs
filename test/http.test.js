// Every web route: pages, the console API, MCP over HTTP, PayPal returns, cron and admin.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { useFakePayPal, ctx, startHttp, rpc, orderIdFrom } from './helpers.js';

useFakePayPal();

let h; let key; let user;
before(async () => { h = await startHttp(); ({ apiKey: key, user } = await h.vault.createUser('Favour')); });
after(() => h.close());

const get = (path, headers = {}) => fetch(`${h.base}${path}`, { headers });
const api = (method, path, body, k = key) => fetch(`${h.base}${path}`, { method, headers: { Authorization: `Bearer ${k}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const addBody = { name: 'Spotify', payee_email: 'provider@example.com', monthly_amount: '10.00', next_billing_date: '2026-11-15' };

// ---------- public pages ----------
test('http: /health reports ok and the PayPal mode', async () => {
  const r = await (await get('/health')).json();
  assert.equal(r.ok, true);
  assert.equal(r.paypal, 'sandbox');
  assert.equal(r.server.name, 'rios');
});
test('http: the home page loads', async () => {
  const r = await get('/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
});
test('http: the console page loads', async () => assert.equal((await get('/app')).status, 200));
test('http: the docs page loads and lists the tools', async () => {
  const r = await get('/docs');
  assert.equal(r.status, 200);
  assert.match(await r.text(), /rios_fund_subscription/);
});
test('http: the proof page loads', async () => assert.equal((await get('/proof')).status, 200));
test('http: proof.json is valid JSON, empty before any test run', async () => {
  const r = await get('/proof.json');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /application\/json/);
  assert.equal(await r.json(), null);
});
test('http: pricing.json is public', async () => {
  const r = await (await get('/pricing.json')).json();
  assert.equal(r.model, 'first_month_fee');
  assert.equal(r.beta, true);
});
test('http: the icon is served as a PNG', async () => {
  const r = await get('/icon.png');
  assert.equal(r.headers.get('content-type'), 'image/png');
  const buf = Buffer.from(await r.arrayBuffer());
  assert.deepEqual([...buf.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});
test('http: favicon and apple touch icon are served', async () => {
  assert.equal((await get('/favicon.ico')).status, 200);
  assert.equal((await get('/apple-touch-icon.png')).status, 200);
});
test('http: unknown paths are 404', async () => assert.equal((await get('/nope')).status, 404));
test('http: trailing slashes are ignored', async () => assert.equal((await get('/health/')).status, 200));
test('http: Vercel-style rewritten paths work', async () => {
  assert.equal((await get('/api/index?__path=/pricing.json')).status, 200);
  assert.equal((await get('/api/pricing.json')).status, 200);
});
test('http: JSON responses are never cached', async () => assert.equal((await get('/health')).headers.get('cache-control'), 'no-store'));

// ---------- MCP over HTTP ----------
test('http mcp: no key is refused with a sign-up hint', async () => {
  const r = await fetch(`${h.base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) });
  assert.equal(r.status, 401);
  assert.equal(r.headers.get('www-authenticate'), 'Bearer realm="riOs"');
  assert.match((await r.json()).error.message, /signup/);
});
test('http mcp: a wrong key is refused', async () => assert.equal((await rpc(h.base, 'rios_wrong', 'ping', {})).status, 401));
test('http mcp: the right key works', async () => assert.deepEqual((await rpc(h.base, key, 'ping', {})).body.result, {}));
test('http mcp: the key also works in the URL path', async () => {
  const r = await fetch(`${h.base}/mcp/k/${encodeURIComponent(key)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) });
  assert.equal(r.status, 200);
});
test('http mcp: GET is not allowed', async () => {
  const r = await get('/mcp');
  assert.equal(r.status, 405);
  assert.equal(r.headers.get('allow'), 'POST');
});
test('http mcp: DELETE ends a session politely', async () => assert.equal((await fetch(`${h.base}/mcp`, { method: 'DELETE' })).status, 204));
test('http mcp: PUT is not allowed', async () => assert.equal((await fetch(`${h.base}/mcp`, { method: 'PUT' })).status, 405));
test('http mcp: unreadable JSON is a parse error', async () => {
  const r = await fetch(`${h.base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: '{not json' });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error.code, -32700);
});
test('http mcp: batches get one answer per request', async () => {
  const r = await fetch(`${h.base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { jsonrpc: '2.0', method: 'notifications/initialized' }]) });
  const out = await r.json();
  assert.deepEqual(out.map(x => x.id), [1, 2]);
});
test('http mcp: a batch of only notifications gets 202', async () => {
  const r = await fetch(`${h.base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify([{ jsonrpc: '2.0', method: 'notifications/initialized' }]) });
  assert.equal(r.status, 202);
});
test('http mcp: browsers on unknown sites are blocked', async () => {
  const r = await fetch(`${h.base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) });
  assert.equal(r.status, 403);
});
test('http mcp: Claude, ChatGPT and local origins are allowed', async () => {
  for (const origin of ['https://claude.ai', 'https://chatgpt.com', 'https://chat.openai.com', 'http://localhost:3000', 'https://api.riospay.test']) {
    const r = await fetch(`${h.base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) });
    assert.equal(r.status, 200, origin);
  }
});
test('http mcp: look-alike domains are blocked', async () => {
  for (const origin of ['https://claude.ai.evil.com', 'https://notclaude.ai.attacker.io', 'not a url']) {
    const r = await fetch(`${h.base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) });
    assert.equal(r.status, 403, origin);
  }
});

// ---------- console API ----------
test('api: no key is 401', async () => assert.equal((await fetch(`${h.base}/v1/me`)).status, 401));
test('api: /v1/me returns the account name', async () => assert.deepEqual(await (await api('GET', '/v1/me')).json(), { name: 'Favour' }));
test('api: add, list, quote and fund a subscription', async () => {
  const s = await (await api('POST', '/v1/subscriptions', addBody)).json();
  assert.equal(s.name, 'Spotify');
  const list = await (await api('GET', '/v1/subscriptions')).json();
  assert.ok(list.some(x => x.subscription_id === s.subscription_id));
  const q = await (await api('POST', `/v1/subscriptions/${s.subscription_id}/quote`, { months: 2 })).json();
  assert.equal(q.total_to_pay, '20.00');
  const f = await (await api('POST', `/v1/subscriptions/${s.subscription_id}/fund`, { months: 2 })).json();
  assert.ok(f.approve_url);
});
test('api: check and cancel a deposit', async () => {
  const s = await (await api('POST', '/v1/subscriptions', { ...addBody, name: 'Check me' })).json();
  const f = await (await api('POST', `/v1/subscriptions/${s.subscription_id}/fund`, { months: 1 })).json();
  ctx.pp.approve(orderIdFrom(f.approve_url));
  assert.equal((await (await api('POST', `/v1/deposits/${f.deposit_id}/check`)).json()).status, 'locked');
  assert.equal((await (await api('POST', `/v1/deposits/${f.deposit_id}/cancel`)).json()).status, 'refunded');
});
test('api: remove a subscription', async () => {
  const s = await (await api('POST', '/v1/subscriptions', { ...addBody, name: 'Remove me' })).json();
  assert.equal((await (await api('DELETE', `/v1/subscriptions/${s.subscription_id}`)).json()).removed, true);
});
test('api: a bad request is 400 with the reason', async () => {
  const r = await api('POST', '/v1/subscriptions', { ...addBody, payee_email: 'nope' });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /payee_email/);
});
test('api: an unknown subscription is 404', async () => assert.equal((await api('POST', '/v1/subscriptions/sub_nope/quote', { months: 1 })).status, 404));
test('api: an unknown API route is 404', async () => assert.equal((await api('GET', '/v1/nothing')).status, 404));
test('api: activity is listed', async () => {
  const events = await (await api('GET', '/v1/activity?limit=3')).json();
  assert.ok(events.length <= 3 && events.length > 0);
});
test('api: rotating the key from the console', async () => {
  const { apiKey: k1 } = await h.vault.createUser('Rotator');
  const { apiKey: k2 } = await (await api('POST', '/v1/key/rotate', null, k1)).json();
  assert.equal((await api('GET', '/v1/me', null, k1)).status, 401);
  assert.equal((await api('GET', '/v1/me', null, k2)).status, 200);
});
test('api: a PayPal outage is 502, not a crash', async () => {
  const s = await (await api('POST', '/v1/subscriptions', { ...addBody, name: 'Outage' })).json();
  ctx.pp.state.failNext.push({ method: 'POST', match: /^\/v2\/checkout\/orders$/, status: 503, body: {} });
  const orig = console.error; console.error = () => {};
  try { assert.equal((await api('POST', `/v1/subscriptions/${s.subscription_id}/fund`, { months: 1 })).status, 502); }
  finally { console.error = orig; }
});

// ---------- PayPal return and cancel pages ----------
test('paypal return: locks the funds and shows the covered page', async () => {
  const s = await h.vault.addSubscription(user, { ...addBody, name: 'Return' });
  const f = await h.vault.startFunding(user, s.subscription_id, 3);
  ctx.pp.approve(orderIdFrom(f.approve_url));
  const r = await get(`/paypal/return?deposit=${f.deposit_id}&token=${orderIdFrom(f.approve_url)}`);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /funded for 3 months/);
});
test('paypal return: missing details is a 400 page', async () => assert.equal((await get('/paypal/return?deposit=dep_x')).status, 400));
test('paypal return: a mismatched order is a 404 page that says the money is safe', async () => {
  const s = await h.vault.addSubscription(user, { ...addBody, name: 'Mismatch' });
  const f = await h.vault.startFunding(user, s.subscription_id, 1);
  const r = await get(`/paypal/return?deposit=${f.deposit_id}&token=ORDER_OTHER`);
  assert.equal(r.status, 404);
  assert.match(await r.text(), /Your money is safe/);
});
test('paypal return: not approved yet shows "almost there"', async () => {
  const s = await h.vault.addSubscription(user, { ...addBody, name: 'Not yet' });
  const f = await h.vault.startFunding(user, s.subscription_id, 1);
  const r = await get(`/paypal/return?deposit=${f.deposit_id}&token=${orderIdFrom(f.approve_url)}`);
  assert.match(await r.text(), /Almost there/);
});
test('paypal return: nothing from the link is echoed back unescaped', async () => {
  const r = await get(`/paypal/return?deposit=${encodeURIComponent('<b id=xss>hi</b>')}&token=${encodeURIComponent('<i id=xss2>')}`);
  const page = await r.text();
  assert.doesNotMatch(page, /<b id=xss>/);
  assert.doesNotMatch(page, /<i id=xss2>/);
});
test('paypal cancel: shows that nothing was charged and cancels the funding', async () => {
  const s = await h.vault.addSubscription(user, { ...addBody, name: 'Cancel page' });
  const f = await h.vault.startFunding(user, s.subscription_id, 1);
  const r = await get(`/paypal/cancel?deposit=${f.deposit_id}`);
  assert.match(await r.text(), /No money was taken/);
  const row = (await h.vault.listSubscriptions(user)).find(x => x.subscription_id === s.subscription_id);
  assert.equal(row.waiting_for_approval.length, 0);
});

// ---------- sign-up ----------
test('signup: the form loads', async () => assert.equal((await get('/signup')).status, 200));
test('signup: posting creates a key that works', async () => {
  const r = await fetch(`${h.base}/signup`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'name=New+User' });
  const k = (await r.text()).match(/rios_[A-Za-z0-9_-]{20,}/)[0];
  assert.equal((await rpc(h.base, k, 'ping', {})).status, 200);
});
test('signup: the name is escaped on the key page', async () => {
  const r = await fetch(`${h.base}/signup`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'name=%3Cimg+src%3Dx+onerror%3Dalert(1)%3E' });
  assert.doesNotMatch(await r.text(), /<img src=x onerror/);
});
test('signup: can be closed', async () => {
  const closed = await startHttp({ RIOS_ALLOW_SIGNUP: 'no' });
  try { assert.equal((await fetch(`${closed.base}/signup`)).status, 403); } finally { closed.close(); }
});

// ---------- cron and admin ----------
test('cron: refused without the secret', async () => assert.equal((await fetch(`${h.base}/cron/renew`, { method: 'POST' })).status, 401));
test('cron: refused with the wrong secret', async () => assert.equal((await fetch(`${h.base}/cron/renew`, { method: 'POST', headers: { Authorization: 'Bearer nope' } })).status, 401));
test('cron: runs renewals with the right secret', async () => {
  const r = await fetch(`${h.base}/cron/renew`, { method: 'POST', headers: { Authorization: 'Bearer cron' } });
  assert.equal(r.status, 200);
  assert.ok('submitted' in (await r.json()));
});
test('cron: with no secret configured, nobody can trigger it', async () => {
  const open = await startHttp({ CRON_SECRET: '' });
  try { assert.equal((await fetch(`${open.base}/cron/renew`, { method: 'POST', headers: { Authorization: 'Bearer ' } })).status, 401); } finally { open.close(); }
});
test('admin: the stress endpoint needs its key', async () => {
  assert.equal((await get('/admin/stress')).status, 401);
  assert.equal((await get('/admin/stress?key=wrong')).status, 401);
});
test('admin: key recovery needs the stress key', async () => {
  assert.equal((await get(`/admin/rekey?user=${user.id}`)).status, 401);
  assert.equal((await get(`/admin/rekey?user=${user.id}&key=nope`)).status, 401);
});
test('admin: with no stress key configured, admin is closed to everyone', async () => {
  const closed = await startHttp({ RIOS_STRESS_KEY: '' });
  try { assert.equal((await fetch(`${closed.base}/admin/rekey?user=x&key=`)).status, 401); } finally { closed.close(); }
});
test('admin: key recovery with the stress key issues a new key for that account', async () => {
  const { user: u, apiKey: old } = await h.vault.createUser('Lost key');
  const r = await get(`/admin/rekey?user=${u.id}&key=stress`);
  assert.equal(r.status, 200);
  const { apiKey } = await r.json();
  assert.equal(await h.vault.authenticate(old), null);
  assert.equal((await h.vault.authenticate(apiKey)).id, u.id);
});
test('admin: key recovery for an unknown account is 404', async () => assert.equal((await get('/admin/rekey?user=usr_nope&key=stress')).status, 404));
