// The ledger store: changes are all-or-nothing and one at a time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { MemoryStore, FileStore, UpstashStore, emptyDb, createStore } from '../src/store/index.js';
import { loadConfig } from '../src/config.js';

test('store: a new ledger starts empty', () => {
  assert.deepEqual(emptyDb(), { version: 1, users: [], subscriptions: [], deposits: [], payments: [], events: [] });
});

for (const [name, make] of [
  ['memory', async () => ({ store: new MemoryStore(), done: async () => {} })],
  ['file', async () => { const dir = await mkdtemp(join(tmpdir(), 'rios-')); return { store: new FileStore(join(dir, 'db.json')), done: () => rm(dir, { recursive: true }) }; }],
]) {
  test(`${name} store: saves what a change writes`, async () => {
    const { store, done } = await make();
    try {
      await store.transact(db => { db.users.push({ id: 'u1' }); });
      assert.equal(await store.transact(db => db.users.length), 1);
    } finally { await done(); }
  });
  test(`${name} store: returns what the change returns`, async () => {
    const { store, done } = await make();
    try { assert.equal(await store.transact(() => 'answer'), 'answer'); } finally { await done(); }
  });
  test(`${name} store: a change that throws saves nothing`, async () => {
    const { store, done } = await make();
    try {
      await assert.rejects(store.transact(db => { db.users.push({ id: 'half' }); throw new Error('stop'); }), /stop/);
      assert.equal(await store.transact(db => db.users.length), 0);
    } finally { await done(); }
  });
  test(`${name} store: a failed change does not block the next one`, async () => {
    const { store, done } = await make();
    try {
      await assert.rejects(store.transact(() => { throw new Error('x'); }));
      await store.transact(db => { db.users.push({ id: 'ok' }); });
      assert.equal(await store.transact(db => db.users.length), 1);
    } finally { await done(); }
  });
  test(`${name} store: 50 changes at once all land, none lost`, async () => {
    const { store, done } = await make();
    try {
      await Promise.all(Array.from({ length: 50 }, (_, i) => store.transact(async db => {
        const n = db.users.length;
        await new Promise(r => setTimeout(r, Math.random() * 3));
        db.users.push({ id: `u${n}`, i });
      })));
      const users = await store.transact(db => db.users);
      assert.equal(users.length, 50);
      assert.equal(new Set(users.map(u => u.id)).size, 50);
    } finally { await done(); }
  });
  test(`${name} store: async changes are awaited before saving`, async () => {
    const { store, done } = await make();
    try {
      await store.transact(async db => { await new Promise(r => setTimeout(r, 5)); db.events.push({ type: 'late' }); });
      assert.equal(await store.transact(db => db.events[0].type), 'late');
    } finally { await done(); }
  });
}

test('memory store: a change cannot reach in and edit the saved copy afterwards', async () => {
  const store = new MemoryStore();
  let leaked;
  await store.transact(db => { db.users.push({ id: 'u1', name: 'A' }); leaked = db.users[0]; });
  leaked.name = 'tampered';
  assert.equal(await store.transact(db => db.users[0].name), 'A');
});
test('file store: a missing file is an empty ledger', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rios-'));
  try { assert.deepEqual(await new FileStore(join(dir, 'none.json')).read(), emptyDb()); } finally { await rm(dir, { recursive: true }); }
});
test('file store: creates its folder and writes readable JSON', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rios-'));
  try {
    const path = join(dir, 'nested', 'deeper', 'db.json');
    await new FileStore(path).transact(db => { db.users.push({ id: 'u1' }); });
    assert.equal(JSON.parse(await readFile(path, 'utf8')).users[0].id, 'u1');
  } finally { await rm(dir, { recursive: true }); }
});
test('file store: a corrupt file is an error, not silently wiped', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rios-'));
  try {
    const path = join(dir, 'db.json');
    await (await import('node:fs/promises')).writeFile(path, '{broken');
    await assert.rejects(new FileStore(path).transact(db => db));
    assert.equal(await readFile(path, 'utf8'), '{broken');
  } finally { await rm(dir, { recursive: true }); }
});

// ---------- Upstash (Redis over REST), against a tiny stand-in ----------
async function fakeUpstash() {
  const kv = new Map(); const seen = [];
  const server = createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const [cmd, ...args] = JSON.parse(body); seen.push({ cmd, args, auth: req.headers.authorization });
    let result = null;
    if (cmd === 'SET') {
      if (args.includes('NX') && kv.has(args[0])) result = null;
      else { kv.set(args[0], args[1]); result = 'OK'; }
    } else if (cmd === 'GET') result = kv.get(args[0]) ?? null;
    else if (cmd === 'EVAL') { const key = args[2], token = args[3]; if (kv.get(key) === token) { kv.delete(key); result = 1; } else result = 0; }
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ result }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/`, kv, seen, close: () => { server.closeAllConnections(); server.close(); } };
}
test('upstash store: reads, changes and saves the ledger', async () => {
  const up = await fakeUpstash();
  try {
    const s = new UpstashStore(up.url, 'tok');
    await s.transact(db => { db.users.push({ id: 'u1' }); });
    assert.equal(JSON.parse(up.kv.get('rios:db')).users[0].id, 'u1');
    assert.equal(await s.transact(db => db.users.length), 1);
  } finally { up.close(); }
});
test('upstash store: sends the token on every call', async () => {
  const up = await fakeUpstash();
  try {
    await new UpstashStore(up.url, 'secret-token').transact(() => {});
    assert.ok(up.seen.every(c => c.auth === 'Bearer secret-token'));
  } finally { up.close(); }
});
test('upstash store: takes the lock before reading and releases it after', async () => {
  const up = await fakeUpstash();
  try {
    await new UpstashStore(up.url, 't').transact(() => {});
    assert.deepEqual(up.seen.map(c => c.cmd), ['SET', 'GET', 'SET', 'EVAL']);
    assert.ok(up.seen[0].args.includes('NX'));
    assert.equal(up.kv.has('rios:lock'), false);
  } finally { up.close(); }
});
test('upstash store: the lock is released even when the change fails', async () => {
  const up = await fakeUpstash();
  try {
    await assert.rejects(new UpstashStore(up.url, 't').transact(() => { throw new Error('boom'); }), /boom/);
    assert.equal(up.kv.has('rios:lock'), false);
    assert.equal(up.kv.has('rios:db'), false);
  } finally { up.close(); }
});
test('upstash store: two changes at once queue up and both land', async () => {
  const up = await fakeUpstash();
  try {
    const a = new UpstashStore(up.url, 't'), b = new UpstashStore(up.url, 't');
    await Promise.all([
      a.transact(async db => { await new Promise(r => setTimeout(r, 30)); db.users.push({ id: 'a' }); }),
      b.transact(async db => { db.users.push({ id: 'b' }); }),
    ]);
    assert.equal(JSON.parse(up.kv.get('rios:db')).users.length, 2);
  } finally { up.close(); }
});
test('upstash store: a server error is reported clearly', async () => {
  const server = createServer((req, res) => { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'ERR quota' })); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try { await assert.rejects(new UpstashStore(`http://127.0.0.1:${server.address().port}`, 't').transact(() => {}), /Upstash error: ERR quota/); }
  finally { server.closeAllConnections(); server.close(); }
});

test('createStore: uses Upstash when its settings are present', () => {
  const s = createStore(loadConfig({ UPSTASH_REDIS_REST_URL: 'https://x.upstash.io', UPSTASH_REDIS_REST_TOKEN: 't' }));
  assert.ok(s instanceof UpstashStore);
});
test('createStore: uses a local file otherwise', () => {
  const prev = process.env.VERCEL; delete process.env.VERCEL;
  try { assert.ok(createStore(loadConfig({ RIOS_DATA_FILE: '/tmp/rios-test.json' })) instanceof FileStore); }
  finally { if (prev !== undefined) process.env.VERCEL = prev; }
});
test('createStore: on Vercel without Upstash, it refuses to start rather than lose data', () => {
  const prev = process.env.VERCEL; process.env.VERCEL = '1';
  try { assert.throws(() => createStore(loadConfig({})), /needs Upstash/); }
  finally { if (prev === undefined) delete process.env.VERCEL; else process.env.VERCEL = prev; }
});
