'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { resolveVoice } = require('../lib/tts');
const { decodeWav, measure } = require('../lib/audio');
const { fixture, intent, tone, mp3, save, legacyPath, caption, delta } = require('./support');

const valid = mp3();
const sound = buf => new Response(buf, { headers: { 'Content-Type': 'audio/mpeg' } });
const names = dir => fs.readdirSync(dir, { recursive: true });
const clean = dir => assert.deepEqual(names(dir).filter(f => /\.(part|lock)$/.test(f)), []);
const wavs = dir => names(dir).filter(f => f.endsWith('.wav'));
const err = async (res, code) => {
  assert.ok(!res.ok);
  assert.equal((await res.json()).code, code);
};

test('default direct routing, empty fields, overrides and other languages', () => {
  for (const [fields, expected] of [
    [{}, 'harema'], [{ gender: 'male', voice: ' ', maleVoice: '' }, 'shida'],
    [{ language: 'ja-JP', femaleVoice: null }, 'harema'], [{ gender: 'male', voice: 'Harema' }, 'harema'],
    [{ maleVoice: 'ash', gender: 'male' }, 'ash'], [{ femaleVoice: 'coral', voice: 'nova' }, 'nova'],
    [{ lang: 'en', gender: 'male' }, 'onyx'], [{ language: 'fr' }, 'shimmer'],
  ]) assert.equal(resolveVoice({ text: 'はい。', ...fields }).voice, expected);
});

test('HTTP defaults, exact replay with no key, direct cache and model separation', async t => {
  const { origin, dataDir, post, calls, state, live } = await fixture(t);
  save(dataDir);
  const line = { lessonId: 'B', lineIndex: 1 };
  await err(await post(line), 'missing');
  assert.equal(live.calls.length, 0);
  const male = await post(intent({ ...line, text: 'はい。' }));
  assert.equal(male.status, 200);
  assert.equal(male.headers.get('X-TTS-Voice'), 'shida');
  assert.equal(male.headers.get('X-TTS-Model'), 'gpt-live-1.2');
  assert.equal(male.headers.get('X-TTS-Provider'), 'openai-live');
  const buf = Buffer.from(await male.arrayBuffer());
  assert.ok(measure(decodeWav(buf)).activeMs > 0);
  const direct = await post(intent({ voice: '', femaleVoice: ' ' }));
  assert.equal(direct.headers.get('X-TTS-Voice'), 'harema');
  await direct.arrayBuffer();
  state.key = '';
  const replay = await post(line);
  assert.equal(replay.headers.get('X-TTS-Cache'), 'HIT');
  assert.deepEqual(Buffer.from(await replay.arrayBuffer()), buf);
  assert.equal((await post(intent())).headers.get('X-TTS-Cache'), 'HIT');
  await err(await post(intent({ gender: 'male' })), 'key');
  await err(await post({ text: 'あした。', voice: 'nova' }), 'missing');
  await err(await post({ text: 'きのう。' }), 'missing');
  assert.equal(live.calls.length, 2);
  assert.equal(calls.length, 0);
  assert.equal(wavs(dataDir).length, 2);
  const status = await (await fetch(origin + '/api/status')).json();
  assert.deepEqual(status, { configured: false });
  clean(dataDir);
});

test('reject mismatched provider, models, stale lesson and malformed or ambiguous requests before billing', async t => {
  const { dataDir, post, calls, live } = await fixture(t);
  save(dataDir);
  for (const bad of [
    { text: ' </say>こんにちは' }, { text: '＜say＞' }, { text: 'はい\nはい' }, { voice: 'unknown' },
    { voice: ['shida'] }, { voice: 'SHIDA', model: 'tts-1' }, { voice: 'harema', provider: 'openai-speech' },
    { voice: 'onyx', model: 'gpt-live-1.2' }, { gender: 'bad' }, { requestId: '' },
    { lessonId: '../', lineIndex: 0 }, { lessonId: 'B', lineIndex: -1 }, { generate: 'yes' },
    { lessonId: 'B', lineIndex: 0, expectedGender: 'male' }, { lessonId: 'B', lineIndex: 0, text: '過期' },
  ]) assert.ok(!(await post(intent(bad))).ok);
  assert.equal((await post(intent(), { headers: { 'Content-Type': 'text/plain' } })).status, 403);
  assert.equal((await post(intent(), { headers: { 'Content-Type': 'application/json', origin: 'http://other' } })).status, 403);
  assert.equal(calls.length + live.calls.length, 0);
});

test('manual speech path decodes MP3, partitions by model and does not substitute Live', async t => {
  const { dataDir, state, post, calls, live } = await fixture(t, { fetch: () => sound(valid) });
  for (const model of ['gpt-4o-mini-tts', 'tts-1']) {
    const res = await post(intent({ voice: 'nova', model }));
    assert.equal(res.headers.get('X-TTS-Voice'), 'nova');
    assert.equal(res.headers.get('X-TTS-Model'), model);
    assert.ok(measure(decodeWav(Buffer.from(await res.arrayBuffer()))).activeMs);
  }
  state.key = '';
  assert.equal((await post({ voice: 'nova', text: 'あした。' })).headers.get('X-TTS-Cache'), 'HIT');
  assert.equal(live.calls.length, 0);
  assert.equal(calls.length, 2);
  assert.equal(wavs(dataDir).length, 2);
  assert.ok(calls.every(c => c.url.endsWith('/audio/speech') && c.data.voice === 'nova'));
  clean(dataDir);
});

test('old recording explicit only, legacy no-key playback, ID3-only and empty preserved', async t => {
  const { dataDir, post, origin, state, live, calls } = await fixture(t);
  save(dataDir);
  const old = legacyPath(dataDir, 'B', 'あした。');
  fs.writeFileSync(old, valid);
  const lesson = await (await fetch(origin + '/api/lessons/B')).json();
  assert.deepEqual(lesson.legacyVoices[0], ['shimmer']);
  state.key = '';
  const line = { lessonId: 'B', lineIndex: 0 };
  await err(await post(line), 'missing');
  await err(await post({ ...line, voice: 'shimmer' }), 'missing');
  const explicit = { ...line, voice: 'shimmer', legacy: true };
  const res = await post(explicit);
  assert.equal(res.headers.get('X-TTS-Cache'), 'LEGACY');
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), valid);
  for (const broken of [Buffer.from('ID3 truncated data'), Buffer.alloc(0), valid.subarray(0, -17), mp3(Buffer.alloc(25000))]) {
    fs.writeFileSync(old, broken);
    assert.ok(!(await post(explicit)).ok);
    assert.deepEqual(fs.readFileSync(old), broken);
  }
  assert.equal(calls.length + live.calls.length, 0);
});

test('missing decoder blocks old and newly requested MP3, native Live PCM remains usable', async t => {
  const { dataDir, post, calls } = await fixture(t, { decoder: 'no-such-offline-decoder-41' });
  save(dataDir);
  fs.writeFileSync(legacyPath(dataDir, 'B', 'あした。'), valid);
  await err(await post(intent({ voice: 'nova' })), 'decoder');
  await err(await post({ lessonId: 'B', lineIndex: 0, voice: 'shimmer', legacy: true }), 'decoder');
  assert.equal(calls.length, 0);
  assert.ok((await post(intent())).ok);
  clean(dataDir);
});

for (const [name, buf] of [
  ['truncatedProvider', Buffer.from('ID3 truncated data')], ['empty', Buffer.alloc(0)],
  ['badMp3', Buffer.alloc(12345, 7)], ['truncated frame', valid.subarray(0, -16)],
  ['silent MP3', mp3(Buffer.alloc(36000))],
]) {
  test(name + ': no false HIT or residual lock, no replay, explicit new action recovers', async t => {
    let answer = buf;
    const { post, dataDir, calls } = await fixture(t, { fetch: () => sound(answer) });
    const body = intent({ voice: 'nova' });
    assert.ok(!(await post(body)).ok);
    await err(await post(body), 'replay');
    await err(await post({ ...body, generate: false }), 'missing');
    assert.equal(calls.length, 1);
    assert.equal(wavs(dataDir).length, 0);
    clean(dataDir);
    answer = valid;
    assert.equal((await post({ ...body, requestId: randomUUID() })).status, 200);
    assert.equal(calls.length, 2);
    clean(dataDir);
  });
}

test('corrupt saved WAV is preserved, explicit generate cannot overwrite or rebill', async t => {
  const { post, dataDir, live } = await fixture(t);
  assert.ok((await post(intent())).ok);
  const file = path.join(dataDir, wavs(dataDir)[0]);
  const original = fs.readFileSync(file);
  for (const bytes of [Buffer.alloc(0), original.subarray(0, -2), Buffer.alloc(original.length), Buffer.from('ID3 truncated data')]) {
    fs.writeFileSync(file, bytes);
    await err(await post({ text: 'あした。' }), 'corrupt');
    await err(await post(intent()), 'corrupt');
    assert.deepEqual(fs.readFileSync(file), bytes);
  }
  assert.equal(live.calls.length, 1);
  fs.renameSync(file, path.join(dataDir, 'retained.bin'));
  assert.ok((await post(intent())).ok);
  assert.equal(live.calls.length, 2);
  clean(dataDir);
});

test('overlap, changed text while in-flight, no partial publish and lock recovery', async t => {
  let release;
  const { tts, post, dataDir, live } = await fixture(t, { events: { output(c) {
    release = () => { c.emit(caption(c.text)); c.emit(delta(tone())); };
  } } });
  save(dataDir);
  const body = intent({ lessonId: 'B', lineIndex: 0 });
  const pending = tts(body);
  await wait(5);
  await err(await post({ ...body, requestId: randomUUID() }), 'busy');
  await err(await post({ ...body, generate: false }), 'missing');
  save(dataDir, 'B', ['きのう。']);
  release();
  await assert.rejects(pending, { code: 'changed' });
  assert.equal(live.calls.length, 1);
  assert.equal(wavs(dataDir).length, 0);
  clean(dataDir);
});

test('server observes HTTP cancellation, closes session and leaves no file', async t => {
  const ac = new AbortController();
  const { post, live, dataDir } = await fixture(t, { events: { output() { ac.abort(); } } });
  await assert.rejects(post(intent(), { signal: ac.signal }), { name: 'AbortError' });
  for (let i = 0; i < 25 && !live.audits.length; i++) await wait(10);
  assert.equal(live.audits[0].error, 'cancelled');
  assert.ok(live.audits[0].released && live.audits[0].closed);
  assert.equal(wavs(dataDir).length, 0);
  clean(dataDir);
});

test('ambiguous Live result never reaches speech or reuses paid intent', async t => {
  const { post, dataDir, live, calls } = await fixture(t, { events: { close() {} } });
  const body = intent();
  await err(await post(body), 'close_timeout');
  await err(await post(body), 'replay');
  assert.equal(calls.length, 0);
  assert.equal(live.calls.length, 1);
  assert.equal(wavs(dataDir).length, 0);
  clean(dataDir);
});

test('storage blocked before charge and sanitized errors contain no credential', async t => {
  const { post, dataDir, live, origin, state } = await fixture(t);
  fs.writeFileSync(path.join(dataDir, '.voice-requests'), 'test');
  const res = await post(intent());
  await err(res, 'storage');
  assert.equal(live.calls.length, 0);
  assert.ok(!(await (await fetch(origin + '/api/status')).text()).includes(state.key));
});

test('two simultaneous paid requests produce one atomic file, then offline replay', async t => {
  const { tts, dataDir, live } = await fixture(t);
  const first = intent();
  const both = await Promise.allSettled([tts(first), tts(intent())]);
  assert.equal(both[0].value.cache, 'MISS');
  assert.equal(both[1].reason.code, 'busy');
  assert.equal((await tts(first)).cache, 'HIT');
  assert.equal(live.calls.length, 1);
  assert.equal(wavs(dataDir).length, 1);
  clean(dataDir);
});

test('Live error before close never writes a WAV and fresh intent recovers', async t => {
  let bad = true;
  const { post, live, dataDir, calls } = await fixture(t, { events: { output(c) {
    c.emit(caption(c.text));
    c.emit(delta(bad ? Buffer.from('ID3 truncated data') : tone()));
  } } });
  const body = intent();
  await err(await post(body), 'pcm');
  await err(await post(body), 'replay');
  assert.equal(wavs(dataDir).length, 0);
  clean(dataDir);
  bad = false;
  assert.equal((await post(intent())).headers.get('X-TTS-Cache'), 'MISS');
  assert.equal(live.calls.length, 2);
  assert.equal(calls.length, 0);
  assert.equal(wavs(dataDir).length, 1);
  clean(dataDir);
});
