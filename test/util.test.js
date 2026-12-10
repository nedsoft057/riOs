// Money, dates and small helpers. These sit under every money rule in riOs, so they get checked hard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCents, money, parseDate, addMonths, addDays, today, isEmail, id, sha256, UserError } from '../src/util.js';

// ---------- toCents ----------
test('toCents: whole dollars', () => assert.equal(toCents('10'), 1000));
test('toCents: one decimal place', () => assert.equal(toCents('10.5'), 1050));
test('toCents: two decimal places', () => assert.equal(toCents('10.99'), 1099));
test('toCents: a leading dollar sign is accepted', () => assert.equal(toCents('$12.50'), 1250));
test('toCents: spaces around the amount are ignored', () => assert.equal(toCents('  7.25 '), 725));
test('toCents: numbers work as well as strings', () => assert.equal(toCents(12.5), 1250));
test('toCents: cents only', () => assert.equal(toCents('0.01'), 1));
test('toCents: zero is zero', () => assert.equal(toCents('0'), 0));
test('toCents: no floating-point drift on 0.1 + 0.2 style amounts', () => {
  assert.equal(toCents('0.30'), 30);
  assert.equal(toCents('19.99'), 1999);
  assert.equal(toCents('1.15'), 115);
});
test('toCents: three decimal places are refused', () => assert.throws(() => toCents('1.999'), UserError));
test('toCents: negative amounts are refused', () => assert.throws(() => toCents('-5'), UserError));
test('toCents: words are refused', () => assert.throws(() => toCents('ten'), UserError));
test('toCents: empty string is refused', () => assert.throws(() => toCents(''), UserError));
test('toCents: null and undefined are refused', () => {
  assert.throws(() => toCents(null), UserError);
  assert.throws(() => toCents(undefined), UserError);
});
test('toCents: objects and arrays are refused', () => {
  assert.throws(() => toCents({}), UserError);
  assert.throws(() => toCents([5]), UserError);
});
test('toCents: Infinity and NaN are refused', () => {
  assert.throws(() => toCents(Infinity), UserError);
  assert.throws(() => toCents(NaN), UserError);
});
test('toCents: thousands separators are refused rather than misread', () => assert.throws(() => toCents('1,000'), UserError));
test('toCents: scientific notation is refused', () => assert.throws(() => toCents('1e3'), UserError));
test('toCents: the error names the field', () => assert.throws(() => toCents('x', 'monthly_amount'), /monthly_amount/));

// ---------- money ----------
test('money: formats cents with two decimals', () => assert.equal(money(1099), '10.99'));
test('money: pads single-digit cents', () => assert.equal(money(1005), '10.05'));
test('money: zero', () => assert.equal(money(0), '0.00'));
test('money: under a dollar', () => assert.equal(money(7), '0.07'));
test('money: negative amounts keep their sign', () => assert.equal(money(-250), '-2.50'));
test('money: large amounts', () => assert.equal(money(123456789), '1234567.89'));
test('money and toCents round-trip', () => {
  for (const s of ['0.01', '1.00', '9.99', '10.10', '999.95', '1000.00']) assert.equal(money(toCents(s)), s);
});

// ---------- dates ----------
test('today: UTC calendar day', () => assert.equal(today(new Date('2026-11-10T23:59:59Z')), '2026-11-10'));
test('today: just after midnight UTC is the new day', () => assert.equal(today(new Date('2026-11-11T00:00:01Z')), '2026-11-11'));
test('parseDate: accepts a real date', () => assert.equal(parseDate('2026-12-01'), '2026-12-01'));
test('parseDate: accepts 29 February in a leap year', () => assert.equal(parseDate('2028-02-29'), '2028-02-29'));
test('parseDate: refuses 29 February in a normal year', () => assert.throws(() => parseDate('2027-02-29'), /not a real date/));
test('parseDate: refuses 31 April', () => assert.throws(() => parseDate('2026-04-31'), /not a real date/));
test('parseDate: refuses month 13', () => assert.throws(() => parseDate('2026-13-01'), UserError));
test('parseDate: refuses day/month/year order', () => assert.throws(() => parseDate('01-12-2026'), UserError));
test('parseDate: refuses a date with a time attached', () => assert.throws(() => parseDate('2026-12-01T10:00'), UserError));
test('parseDate: refuses non-strings', () => assert.throws(() => parseDate(20261201), UserError));

test('addMonths: same day next month', () => assert.equal(addMonths('2026-11-15', 1), '2026-12-15'));
test('addMonths: across the year end', () => assert.equal(addMonths('2026-12-15', 1), '2027-01-15'));
test('addMonths: 31 January becomes the last day of February', () => assert.equal(addMonths('2027-01-31', 1), '2027-02-28'));
test('addMonths: 31 January in a leap year becomes 29 February', () => assert.equal(addMonths('2028-01-31', 1), '2028-02-29'));
test('addMonths: 31 March becomes 30 April', () => assert.equal(addMonths('2026-03-31', 1), '2026-04-30'));
test('addMonths: 31 August becomes 30 September', () => assert.equal(addMonths('2026-08-31', 1), '2026-09-30'));
test('addMonths: twelve months is the same day next year', () => assert.equal(addMonths('2026-05-20', 12), '2027-05-20'));
test('addMonths: twenty-four months', () => assert.equal(addMonths('2026-11-10', 24), '2028-11-10'));
test('addMonths: zero months changes nothing', () => assert.equal(addMonths('2026-11-10', 0), '2026-11-10'));
test('addMonths: negative months go back', () => assert.equal(addMonths('2027-01-15', -1), '2026-12-15'));
test('addMonths: always counts from the original day, not the clipped one', () => {
  assert.equal(addMonths('2027-01-31', 2), '2027-03-31');
  assert.equal(addMonths('2027-01-31', 3), '2027-04-30');
});

test('addDays: next day', () => assert.equal(addDays('2026-11-10', 1), '2026-11-11'));
test('addDays: across a month end', () => assert.equal(addDays('2026-11-30', 1), '2026-12-01'));
test('addDays: across a year end', () => assert.equal(addDays('2026-12-31', 1), '2027-01-01'));
test('addDays: backwards', () => assert.equal(addDays('2027-03-01', -1), '2027-02-28'));
test('addDays: backwards into a leap day', () => assert.equal(addDays('2028-03-01', -1), '2028-02-29'));

// ---------- emails ----------
test('isEmail: ordinary address', () => assert.equal(isEmail('billing@spotify.com'), true));
test('isEmail: plus addressing and subdomains', () => assert.equal(isEmail('a+b@mail.co.uk'), true));
test('isEmail: PayPal sandbox address', () => assert.equal(isEmail('sb-gohuf53656565@business.example.com'), true));
test('isEmail: missing @ is refused', () => assert.equal(isEmail('spotify.com'), false));
test('isEmail: missing domain dot is refused', () => assert.equal(isEmail('a@localhost'), false));
test('isEmail: spaces are refused', () => assert.equal(isEmail('a b@example.com'), false));
test('isEmail: two @ signs are refused', () => assert.equal(isEmail('a@b@example.com'), false));
test('isEmail: non-strings are refused', () => {
  assert.equal(isEmail(null), false);
  assert.equal(isEmail(42), false);
});
test('isEmail: absurdly long addresses are refused', () => assert.equal(isEmail(`${'a'.repeat(250)}@x.com`), false));

// ---------- ids and hashing ----------
test('id: carries its prefix', () => assert.match(id('sub'), /^sub_[A-Za-z0-9_-]{12}$/));
test('id: never repeats', () => {
  const seen = new Set(Array.from({ length: 2000 }, () => id('dep')));
  assert.equal(seen.size, 2000);
});
test('sha256: fixed output for a fixed input', () => assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'));
test('sha256: different keys never share a fingerprint', () => assert.notEqual(sha256('rios_a'), sha256('rios_b')));

test('UserError: carries a code and is marked as safe to show', () => {
  const e = new UserError('nope', 'not_found');
  assert.equal(e.code, 'not_found');
  assert.equal(e.user, true);
  assert.equal(new UserError('x').code, 'invalid_request');
});
