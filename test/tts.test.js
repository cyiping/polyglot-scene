'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { resolveVoice } = require('../lib/tts');
const { decodeWav, measure, checkLegacyMp3 } = require('../lib/audio');
const { fixture, intent, tone, mp3, indexedMp3, save, legacyPath, caption, delta } = require('./support');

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
    [{ maleVoice: 'onyx', femaleVoice: 'shimmer', gender: 'male' }, 'shida'],
    [{ maleVoice: 'onyx', femaleVoice: 'shimmer' }, 'harema'],
    [{ maleVoice: 'onyx', femaleVoice: 'shimmer', voice: 'shimmer' }, 'shimmer'],
    [{ maleVoice: 'onyx', femaleVoice: 'shimmer', lang: 'en' }, 'shimmer'],
    [{ maleVoice: 'onyx', gender: 'male' }, 'onyx'], [{ femaleVoice: 'shimmer' }, 'shimmer'],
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

test('Info and Xing validate each selected total, without counting ID3 tags or treating TOC as a length', () => {
  const { full } = indexedMp3();
  assert.equal(full.length, 24524);
  const tail = Buffer.alloc(128);
  tail.write('TAG');
  const tag = Buffer.from(full.subarray(0, 44));
  tag[5] = 16;
  tag.write('Xing', 20); // Not an MPEG header.
  const footer = Buffer.from(tag.subarray(0, 10));
  footer.write('3DI');
  const audio = full.subarray(44 + 288);
  assert.doesNotThrow(() => checkLegacyMp3(audio));
  const invalid = data => assert.throws(() => checkLegacyMp3(data), { code: 'mp3' });
  for (const marker of ['Info', 'Xing']) {
    for (const flags of [0, 1, 2, 3, 4, 8, 13, 14, 15]) {
      const info = Buffer.from(full.subarray(44, 44 + 288));
      info.write(marker, 13);
      info.writeUInt32BE(flags, 17);
      info.fill(0x33, 21);
      if (flags & 1) info.writeUInt32BE(84, 21);
      if (flags & 2) info.writeUInt32BE(24480, flags & 1 ? 25 : 21);
      const join = () => Buffer.concat([tag, footer, info, audio, tail]);
      assert.doesNotThrow(() => checkLegacyMp3(join()));
      if (flags & 3) invalid(Buffer.concat([info, audio.subarray(0, -288)]));
      for (const offset of [flags & 1 ? 21 : 0, flags & 2 ? (flags & 1 ? 25 : 21) : 0].filter(Boolean)) {
        const total = info.readUInt32BE(offset);
        for (const value of [0, total - 1, total + 1]) {
          info.writeUInt32BE(value, offset);
          invalid(join());
        }
        info.writeUInt32BE(total, offset);
      }
    }
  }
  invalid(Buffer.concat([tag, audio])); // missing ID3v2.4 footer
  invalid(full.subarray(0, 44 + 288)); // metadata only
  const tiny = Buffer.from(full.subarray(44, 44 + 24));
  tiny[2] = 0x14; // 8 kbps at 24 kHz
  tiny.writeUInt32BE(4, 17); // TOC would cross into the next frame
  invalid(Buffer.concat([tiny, audio]));
});

test('Xing location follows MPEG version, side information and CRC, including variable padded frames', () => {
  // Fixed vectors for the framing check only. Integration tests use encoded audio.
  for (const [header, channel, offset, lengths] of [
    [0xfb, 0xc0, 21, [417, 523]], // MPEG-1 mono, 44.1 kHz
    [0xfb, 0x00, 36, [417, 523]], // MPEG-1 stereo
    [0xf3, 0x00, 21, [261, 314]], // MPEG-2 stereo, 22.05 kHz
    [0xf2, 0xc0, 15, [261, 314]], // MPEG-2 mono, CRC
    [0xf2, 0xc0, 13, [261, 314]], // CRC with fixed Xing offset
    [0xe3, 0xc0, 13, [522, 627]], // MPEG-2.5 mono, 11.025 kHz
  ]) {
    const [a, b] = lengths;
    const buf = Buffer.alloc(a + b + a);
    buf.set([255, header, 0x90, channel], 0);
    buf.set([255, header, 0xa2, channel], a);
    buf.set([255, header, 0x90, channel], a + b);
    buf.write('Xing', offset);
    buf.writeUInt32BE(3, offset + 4);
    buf.writeUInt32BE(2, offset + 8);
    buf.writeUInt32BE(buf.length, offset + 12);
    assert.doesNotThrow(() => checkLegacyMp3(buf));
    assert.throws(() => checkLegacyMp3(buf.subarray(0, a + b)), /宣告 2 個音框，實收 1 個/);
  }
});

test('whole-frame cut with matching HTTP length cannot be played or published, new intent recovers', async t => {
  const { full, short } = indexedMp3();
  let answer = short;
  assert.equal(short.length, 7532);
  const { post, dataDir, calls, live } = await fixture(t, {
    fetch: () => new Response(answer, { headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(answer.length) } }),
  });
  save(dataDir);
  const line = { lessonId: 'B', lineIndex: 0, voice: 'ash' };
  const old = legacyPath(dataDir, 'B', 'あした。', 'ash');
  fs.writeFileSync(old, short);
  await err(await post({ ...line, legacy: true }), 'mp3');
  assert.equal(calls.length, 0);
  const req = intent(line);
  const res = await post(req);
  assert.equal(res.status, 422);
  assert.match(await res.text(), /宣告 84 個音框，實收 25 個.*宣告 24480 個 MPEG 位元組，實收 7488 個/);
  answer = full;
  await err(await post(req), 'replay');
  await err(await post(line), 'missing');
  assert.equal(wavs(dataDir).length, 0);
  assert.equal(calls.length, 1);
  clean(dataDir);
  const recovered = await post(intent(line));
  assert.equal(recovered.headers.get('X-TTS-Cache'), 'MISS');
  const bytes = Buffer.from(await recovered.arrayBuffer());
  const play = await post(line);
  assert.equal(play.headers.get('X-TTS-Cache'), 'HIT');
  assert.deepEqual(Buffer.from(await play.arrayBuffer()), bytes);
  assert.equal(wavs(dataDir).length, 1);
  assert.equal(calls.length, 2);
  assert.equal(live.calls.length, 0);
  assert.deepEqual(fs.readFileSync(old), short);
  clean(dataDir);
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

for (const event of ['started', 'closed']) {
  test('each conflicting or malformed ' + event + ' setting blocks Live publication and replay', async t => {
    let patch;
    const { post, dataDir, calls, live } = await fixture(t, { events: {
      start(c) {
        c.emit({ type: 'session.started', session: event === 'started' ? { ...c.session, ...patch } : c.session });
      },
      close(c, end) {
        if (event === 'closed') Object.assign(end.session, patch);
        c.emit(end);
      },
    } });
    for (patch of [{ store: true }, { delegation: { type: 'responses' } }, { store: 0 },
                   { delegation: {} }, { delegation: { type: null } }, { delegation: 'client' }]) {
      const body = intent();
      const before = live.calls.length;
      await err(await post(body), 'config');
      await err(await post(body), 'replay');
      await err(await post({ text: body.text }), 'missing');
      assert.equal(live.calls.length, before + 1);
      assert.ok(live.audits.at(-1).released);
      assert.equal(wavs(dataDir).length, 0);
      clean(dataDir);
    }
    assert.equal(calls.length, 0);
  });
}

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
