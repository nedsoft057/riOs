// Configuration and public pricing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { pricing, LAUNCH_FIRST_MONTH_FEE_BPS, LAUNCH_CARD_FEE_CENTS } from '../src/pricing.js';

test('config: defaults to the PayPal sandbox', () => {
  const c = loadConfig({});
  assert.equal(c.paypal.env, 'sandbox');
  assert.equal(c.paypal.apiBase, 'https://api-m.sandbox.paypal.com');
});
test('config: live PayPal is refused without RIOS_ALLOW_LIVE', () => assert.throws(() => loadConfig({ PAYPAL_ENV: 'live' }), /blocked/));
test('config: live PayPal is refused when RIOS_ALLOW_LIVE is anything but "yes"', () => {
  assert.throws(() => loadConfig({ PAYPAL_ENV: 'live', RIOS_ALLOW_LIVE: 'true' }), /blocked/);
  assert.throws(() => loadConfig({ PAYPAL_ENV: 'live', RIOS_ALLOW_LIVE: '1' }), /blocked/);
});
test('config: live PayPal works only with RIOS_ALLOW_LIVE=yes, and uses the live API', () => {
  const c = loadConfig({ PAYPAL_ENV: 'live', RIOS_ALLOW_LIVE: 'yes' });
  assert.equal(c.paypal.apiBase, 'https://api-m.paypal.com');
});
test('config: PAYPAL_ENV is case-insensitive, so "LIVE" is still blocked', () => assert.throws(() => loadConfig({ PAYPAL_ENV: 'LIVE' }), /blocked/));
test('config: trailing slashes are stripped from URLs', () => {
  const c = loadConfig({ PUBLIC_URL: 'https://api.riospay.xyz/', PAYPAL_API_BASE: 'http://pp.test/' });
  assert.equal(c.publicUrl, 'https://api.riospay.xyz');
  assert.equal(c.paypal.apiBase, 'http://pp.test');
});
test('config: the 3-day cancel window is the default', () => assert.equal(loadConfig({}).cancelWindowHours, 72));
test('config: up to 24 months can be prepaid by default', () => assert.equal(loadConfig({}).maxMonths, 24));
test('config: monthly amounts are capped at $1,000 by default', () => assert.equal(loadConfig({}).maxMonthlyCents, 100000));
test('config: fees are off by default (beta)', () => {
  const c = loadConfig({});
  assert.equal(c.firstMonthFeeBps, 0);
  assert.equal(c.feeBps, 0);
});
test('config: the riOs Card fee is $1.50 by default', () => assert.equal(loadConfig({}).cardFeeCents, 150));
test('config: the merchant email is stored lower-case', () => assert.equal(loadConfig({ RIOS_MERCHANT_EMAIL: ' Pay@RiOsPay.XYZ ' }).merchantEmail, 'pay@riospay.xyz'));
test('config: no merchant email means riOs learns it later', () => assert.equal(loadConfig({}).merchantEmail, null));
test('config: sign-ups are open unless set to "no"', () => {
  assert.equal(loadConfig({}).allowSignup, true);
  assert.equal(loadConfig({ RIOS_ALLOW_SIGNUP: 'no' }).allowSignup, false);
});
test('config: Upstash settings are read from either naming scheme', () => {
  assert.equal(loadConfig({ UPSTASH_REDIS_REST_URL: 'u1', UPSTASH_REDIS_REST_TOKEN: 't1' }).store.upstashUrl, 'u1');
  assert.equal(loadConfig({ KV_REST_API_URL: 'u2', KV_REST_API_TOKEN: 't2' }).store.upstashToken, 't2');
});
test('config: currency defaults to USD', () => assert.equal(loadConfig({}).currency, 'USD'));

test('pricing: launch prices are 3% of the first month and a $1.50 card', () => {
  assert.equal(LAUNCH_FIRST_MONTH_FEE_BPS, 300);
  assert.equal(LAUNCH_CARD_FEE_CENTS, 150);
});
test('pricing: beta is free and says so', () => {
  const p = pricing(loadConfig({}));
  assert.equal(p.beta, true);
  assert.equal(p.first_month_fee_percent, 0);
  assert.match(p.summary, /Free during the beta/);
});
test('pricing: later months are always free', () => {
  assert.equal(pricing(loadConfig({})).later_months_fee_percent, 0);
  assert.equal(pricing(loadConfig({ RIOS_FIRST_MONTH_FEE_BPS: '300' })).later_months_fee_percent, 0);
});
test('pricing: with the launch fee switched on, beta is over', () => {
  const p = pricing(loadConfig({ RIOS_FIRST_MONTH_FEE_BPS: '300' }));
  assert.equal(p.beta, false);
  assert.equal(p.first_month_fee_percent, 3);
  assert.match(p.summary, /3% of the first month/);
});
test('pricing: the worked example matches the $20 ChatGPT case', () => {
  const ex = pricing(loadConfig({})).example;
  assert.equal(ex.first_funding.fee, '0.60');
  assert.equal(ex.first_funding.total, '60.60');
  assert.equal(ex.next_funding.fee, '0.00');
  assert.equal(ex.next_funding.total, '60.00');
});
test('pricing: the riOs Card is published as roadmap with no monthly fee', () => {
  const card = pricing(loadConfig({})).card;
  assert.equal(card.status, 'roadmap');
  assert.equal(card.one_time_fee, '1.50');
  assert.equal(card.monthly_fee, '0.00');
  assert.equal(card.funding, 'just_in_time');
});
