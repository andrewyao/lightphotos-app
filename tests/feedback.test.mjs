import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
const dir = new URL('../workers/feedback/', import.meta.url);
const schema = await readFile(new URL('migrations/0001_init.sql', dir), 'utf8');
const { default: worker } = await import(new URL('index.js', dir));
// The failures below are on purpose, and the Worker logs each one.
console.error = () => {};

const ID = '3f2b8c1e-0d4a-4b7c-9e21-5a6d7c8b9f00';
const HOUR = 3600;

function environment({ ai, email, allowed = true } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  const audio = new Map();
  const sent = [];
  const heard = [];
  const statement = (sql, args = []) => ({
    bind: (...next) => statement(sql, next),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => { db.prepare(sql).run(...args); },
  });
  return {
    db, audio, sent, heard, FEEDBACK_TO: 'owner@example.com',
    DB: { prepare: (sql) => statement(sql), batch: async (all) => { for (const s of all) await s.run(); } },
    AUDIO: {
      put: async (key, file) => { audio.set(key, await file.arrayBuffer()); },
      get: async (key) => audio.has(key) ? { arrayBuffer: async () => audio.get(key) } : null,
      delete: async (keys) => { for (const k of keys) audio.delete(k); },
    },
    AI: { run: ai ?? (async (_model, input) => { heard.push(input.audio); return { text: ' add a crop button ' }; }) },
    EMAIL: { send: email ?? (async (message) => { sent.push(message); }) },
    LIMIT: { limit: async () => ({ success: allowed }) },
  };
}
const recording = (type = 'audio/webm;codecs=opus', bytes = 'sound') => new File([bytes], 'x', { type });
async function send(env, fields, headers = {}) {
  const body = new FormData();
  for (const [k, v] of Object.entries({ id: ID, ...fields })) body.set(k, v);
  const waits = [];
  const response = await worker.fetch(
    new Request('https://lightphotos.app/api/feedback', { method: 'POST', headers, body }),
    env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  return { status: response.status, ...(await response.json()) };
}
const rows = (env) => env.db.prepare('SELECT * FROM feedback').all();
const later = (env, secs) => env.db.prepare('UPDATE feedback SET claimed_at = claimed_at - ?').run(secs);

test('a recording is stored, transcribed and emailed with the audio', async () => {
  const env = environment();
  const reply = await send(env, {
    audio: recording(), text: 'Typed too', email: 'me@example.com',
    details: JSON.stringify({ version: '0.1.42', os: 'macos', path: '/Users/me/secret.jpg' }),
  });
  assert.equal(reply.status, 200);
  assert.deepEqual(env.heard, [btoa('sound')]);
  const [mail] = env.sent;
  assert.equal(mail.to, 'owner@example.com');
  assert.equal(mail.replyTo, 'me@example.com');
  assert.match(mail.text, /Said:\nadd a crop button\n/);
  assert.match(mail.text, /Typed:\nTyped too/);
  assert.match(mail.text, /version: 0\.1\.42/);
  assert.ok(!mail.text.includes('secret'), 'unknown details are dropped');
  assert.equal(mail.attachments[0].filename, 'feedback.webm');
  assert.equal(Buffer.from(mail.attachments[0].content).toString(), 'sound');
});
test('text alone is enough, and needs no transcription', async () => {
  const env = environment();
  assert.equal((await send(env, { text: 'Hello' })).status, 200);
  assert.equal(env.heard.length, 0);
  assert.equal(env.sent[0].attachments, undefined);
  assert.equal(env.sent[0].subject, 'Feedback: Hello');
  assert.deepEqual(env.sent[0].from, { email: 'feedback@lightphotos.app', name: 'LightPhotos feedback' });
});
test('a message about another app is emailed under its name', async () => {
  const env = environment();
  await send(env, { text: 'Hello', details: JSON.stringify({ product: 'Light Cricket' }) });
  assert.equal(env.sent[0].subject, 'Light Cricket feedback: Hello');
  assert.deepEqual(env.sent[0].from, { email: 'feedback@lightphotos.app', name: 'Light Cricket feedback' });
});
test('sending the same message again stores and emails it once', async () => {
  const env = environment();
  for (let i = 0; i < 3; i++) assert.equal((await send(env, { text: 'Hello' })).status, 200);
  assert.equal(rows(env).length, 1);
  assert.equal(env.sent.length, 1);
});
test('bad messages get an error and leave nothing behind', async () => {
  const cases = [
    [{}, 400, 'empty'],
    [{ text: '   ' }, 400, 'empty'],
    [{ text: 'x', id: '../../etc' }, 400, 'id'],
    [{ text: 'x'.repeat(5001) }, 400, 'text'],
    [{ text: 'x', email: 'nobody' }, 400, 'email'],
    [{ text: 'x', email: 'a@b.co\r\nBcc: c@d.co' }, 400, 'email'],
    [{ audio: recording('text/html') }, 415, 'audio'],
    [{ audio: recording('audio/wav', new Uint8Array(5 * 1024 * 1024 + 1)) }, 413, 'too_large'],
  ];
  for (const [fields, status, error] of cases) {
    const env = environment();
    assert.deepEqual(await send(env, fields), { status, error }, error);
    assert.equal(rows(env).length + env.audio.size + env.sent.length, 0);
  }
});
test('other sites and hurried senders are refused', async () => {
  assert.equal((await send(environment(), { text: 'x' }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await send(environment(), { text: 'x' }, { Origin: 'https://lightphotos.app' })).status, 200);
  assert.equal((await send(environment({ allowed: false }), { text: 'x' })).status, 429);
});
test('a body that is not a form, or hides its length, is refused', async () => {
  const post = (body, headers) => worker.fetch(new Request('https://lightphotos.app/api/feedback',
    { method: 'POST', body, headers, duplex: 'half' }), environment(), { waitUntil() {} });
  assert.equal((await post('{}', { 'Content-Type': 'application/json' })).status, 400);
  assert.equal((await post('junk', { 'Content-Type': 'multipart/form-data; boundary=x' })).status, 400);
  const endless = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1 << 20)); } });
  assert.equal((await post(endless, { 'Content-Type': 'multipart/form-data; boundary=x' })).status, 413);
});
test('a failed transcription still emails the recording', async () => {
  const env = environment({ ai: async () => { throw new Error('down'); } });
  assert.equal((await send(env, { audio: recording() })).status, 200);
  assert.match(env.sent[0].text, /transcription failed/);
  assert.equal(env.sent[0].attachments.length, 1);
});
test('a failed email is kept and the cron sends it, once', async () => {
  let down = true;
  const sent = [];
  const env = environment({ email: async (m) => { if (down) throw new Error('down'); sent.push(m); } });
  assert.equal((await send(env, { audio: recording() })).status, 200);
  assert.equal(rows(env)[0].emailed_at, null);
  down = false;
  await worker.scheduled({}, env);
  assert.equal(sent.length, 0, 'too soon: the first try may still be running');
  later(env, HOUR);
  await worker.scheduled({}, env);
  later(env, HOUR);
  await worker.scheduled({}, env);
  assert.equal(sent.length, 1);
  assert.equal(env.heard.length, 1, 'the transcript is reused');
});
test('a message that never sends stops being tried', async () => {
  let tries = 0;
  const env = environment({ email: async () => { tries++; throw new Error('down'); } });
  await send(env, { text: 'x' });
  for (let i = 0; i < 10; i++) { later(env, HOUR); await worker.scheduled({}, env); }
  assert.equal(tries, 5);
  assert.equal(rows(env).length, 1, 'and is still stored');
});
test('past the daily email cap a message waits for the next day', async () => {
  const env = environment();
  const day = new Date().toISOString().slice(0, 10);
  env.db.prepare("INSERT INTO usage VALUES (?, 'email', 200)").run(day);
  assert.equal((await send(env, { text: 'x' })).status, 200);
  for (let i = 0; i < 24; i++) { later(env, HOUR); await worker.scheduled({}, env); }
  assert.equal(env.sent.length, 0);
  env.db.exec('DELETE FROM usage');
  later(env, HOUR);
  await worker.scheduled({}, env);
  assert.equal(env.sent.length, 1);
});
test('past the daily transcription cap the recording is emailed as it is', async () => {
  const env = environment();
  const day = new Date().toISOString().slice(0, 10);
  env.db.prepare("INSERT INTO usage VALUES (?, 'transcript', 200)").run(day);
  await send(env, { audio: recording() });
  assert.equal(env.heard.length, 0);
  assert.equal(env.sent[0].attachments.length, 1);
});
test('messages and recordings are deleted after 180 days', async () => {
  const env = environment();
  await send(env, { audio: recording() });
  await worker.scheduled({}, env);
  assert.equal(rows(env).length, 1);
  env.db.prepare('UPDATE feedback SET ts = ts - ?').run(181 * 24 * HOUR);
  await worker.scheduled({}, env);
  assert.equal(rows(env).length + env.audio.size, 0);
});
