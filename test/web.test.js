// The pages people see: right content, and nothing a user types can break out of the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { esc, homePage, signupPage, keyPage, coveredPage, messagePage, consolePage, proofPage } from '../src/web.js';
import { docsPage } from '../src/docs.js';
import { TOOLS } from '../src/mcp.js';

const evil = '<script>alert("x")</script>';

test('esc: escapes the five HTML characters', () => assert.equal(esc(`<a href="x" title='y'>&</a>`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;'));
test('esc: empty values become empty strings', () => {
  assert.equal(esc(null), '');
  assert.equal(esc(undefined), '');
});
test('esc: numbers are turned into text', () => assert.equal(esc(42), '42'));

test('pages: every page is a complete HTML document with a title', () => {
  for (const html of [homePage(), signupPage(), consolePage('https://api.riospay.test'), proofPage(null), docsPage('https://api.riospay.test'), messagePage('Hi', 'there')]) {
    assert.match(html, /^<!doctype html>/i);
    assert.match(html, /<title>[^<]+<\/title>/);
  }
});
test('pages: every page uses the riOs icon', () => {
  for (const html of [homePage(), signupPage(), docsPage('https://x.test')]) assert.match(html, /href="\/favicon\.png"/);
});
test('signup page: posts a name, nothing else', () => {
  const html = signupPage();
  assert.match(html, /<form method="post">/);
  assert.match(html, /name="name"/);
  assert.doesNotMatch(html, /type="password"|card number/i);
});
test('signup page: says no real money moves yet', () => assert.match(signupPage(), /No real money moves/));
test('key page: shows the key and the connector link', () => {
  const html = keyPage('https://api.riospay.test', { name: 'Favour' }, 'rios_abc123');
  assert.match(html, /rios_abc123/);
  assert.match(html, /https:\/\/api\.riospay\.test\/mcp\/k\/rios_abc123/);
});
test('key page: warns to treat the key like a password', () => assert.match(keyPage('https://x.test', { name: 'A' }, 'rios_k'), /like a password/));
test('key page: a name with HTML in it is shown as text', () => {
  const html = keyPage('https://x.test', { name: evil }, 'rios_k');
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&lt;script&gt;alert/);
});
test('key page: offers set-up for Claude, ChatGPT, Cursor and Claude Code', () => {
  const html = keyPage('https://x.test', { name: 'A' }, 'rios_k');
  for (const t of ['claude', 'chatgpt', 'cursor', 'code']) assert.match(html, new RegExp(`data-t="${t}"`));
});
test('covered page: shows the subscription, amount, months and refund deadline', () => {
  const html = coveredPage({ subscription: 'Spotify', months: 3, covers: '32.97', cancel_until: '2026-11-13T09:00:00.000Z' });
  assert.match(html, /Spotify is funded for 3 months/);
  assert.match(html, /\$32\.97/);
  assert.match(html, /until 2026-11-13/);
});
test('covered page: one month is singular', () => assert.match(coveredPage({ subscription: 'A', months: 1, covers: '1.00', cancel_until: '' }), /funded for 1 month\./));
test('covered page: a subscription name with HTML in it is shown as text', () => {
  const html = coveredPage({ subscription: evil, months: 2, covers: '2.00', cancel_until: '' });
  assert.doesNotMatch(html, /<script>alert/);
});
test('message page: the title is escaped', () => assert.doesNotMatch(messagePage(evil, 'ok'), /<script>alert/));
test('proof page: before any test run, says so', () => assert.match(proofPage(null), /Not run yet/));
test('proof page: lists each run and its transactions', () => {
  // Same shape as the real proof records (src/stress.js).
  const tx = [
    { run: 1, kind: 'funding', ref: 'CAP1', amount: '30.00', status: 'COMPLETED', what: 'Spotify · 3 mo locked', at: '2026-11-11T10:00:00Z' },
    { run: 1, kind: 'refund', ref: 'REF1', amount: '10.00', status: 'COMPLETED', what: 'Spotify · cancelled in window', at: '2026-11-11T10:05:00Z' },
    { run: 1, kind: 'renewal', ref: 'BATCH1', amount: '10.00', status: 'PAID', what: 'Spotify · renewal 2026-11-15', at: '2026-11-11T10:10:00Z' },
  ];
  const counts = { funding: 1, refund: 1, renewal: 1, paid: 1, failed: 0, total: 3 };
  const html = proofPage({ counts, volume: '50.00', payee: 'provider@example.com', runs: [{ run: 1, title: 'Lock, cancel, renew', counts, tx }], tx });
  assert.match(html, /Run 1/);
  for (const id of ['CAP1', 'REF1', 'BATCH1']) assert.match(html, new RegExp(id));
  assert.match(html, /Orders v2 · capture/);
  assert.match(html, /Payments v2 · refund/);
  assert.match(html, /Payouts v1/);
});
test('proof page: transaction text is escaped', () => {
  const tx = [{ run: 1, kind: 'funding', ref: '<i>x</i>', amount: '1.00', status: 'COMPLETED', what: '<b>bad</b>', at: '' }];
  const counts = { funding: 1, refund: 0, renewal: 0, paid: 0, failed: 0, total: 1 };
  const html = proofPage({ counts, volume: '1.00', payee: 'p@example.com', runs: [{ run: 1, title: 'T', counts, tx }], tx });
  assert.doesNotMatch(html, /<b>bad<\/b>|<i>x<\/i>/);
});
test('docs page: documents every one of the 9 tools', () => {
  const html = docsPage('https://api.riospay.test');
  for (const t of TOOLS) assert.match(html, new RegExp(`id="${t.name}"`), t.name);
});
test('docs page: shows the real MCP address', () => assert.match(docsPage('https://api.riospay.test'), /https:\/\/api\.riospay\.test\/mcp/));
test('docs page: states the money rules', () => {
  const html = docsPage('https://x.test');
  assert.match(html, /3 days/);
  assert.match(html, /How the money moves/);
});
test('console page: talks to the riOs API with the stored key', () => {
  const html = consolePage('https://api.riospay.test');
  assert.match(html, /fetch\('\/v1'/);
  assert.match(html, /Authorization: 'Bearer ' \+/);
});
