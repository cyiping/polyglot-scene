'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { recordingView, legacyVoices, voiceCatalog, resolveVoice, readLegacyCache } = require('../lib/tts');
const { wav } = require('../lib/audio');
const Speakers = require('../public/speakers');
const page = require('./offline-page');

const root = path.resolve(__dirname, '..');
const directory = path.resolve('__memory_only__', 'lessons');
const sha = (...values) => values.reduce((h, v) => h.update(v), createHash('sha256')).digest('hex');
const badge = item => item.querySelector('.recording-info').textContent;
const primary = item => item.querySelector('.tts-btn');
const alternate = item => item.querySelector('.legacy-btn');

// No real library, HTTP, provider, decoder or media device. Only test bytes in RAM.
function memory(t) {
  const files = new Map(), panels = [];
  const list = dir => [...files.keys()].filter(f => path.dirname(f) === dir).map(f => path.basename(f));
  const methods = {
    existsSync: p => files.has(p) || list(p).length > 0,
    readdirSync: list,
    readFileSync: p => Buffer.from(files.get(p)),
    lstatSync: p => files.has(p) ? { size: files.get(p).length, isFile: () => true } : { isDirectory: () => true },
  };
  for (const [method, fn] of Object.entries(methods)) {
    const original = fs[method];
    t.mock.method(fs, method, (p, ...args) => String(p).startsWith(directory) ? fn(p) : original(p, ...args));
  }
  const signature = () => [...files].map(([p, buf]) => [p, sha(buf)]);
  function open(record, history = true, response) {
    const before = signature(), json = JSON.stringify(record);
    const view = JSON.parse(json);
    if (history) Object.assign(view, recordingView(directory, record), { legacyVoices: legacyVoices(directory, record) });
    assert.equal(JSON.stringify(record), json);
    const panel = page(root, view, response);
    assert.deepEqual(signature(), before);
    panels.push(panel);
    return Object.assign(panel, { view });
  }
  t.after(() => {
    assert(panels.length);
    assert.equal(panels.reduce((n, p) => n + p.network, 0), 0);
  });
  return { files, open, signature };
}

function sample(value = 1200) {
  const pcm = Buffer.alloc(51840);
  for (let i = 0; i < 14400; i++) pcm.writeInt16LE(i % 24 < 12 ? value : -value, i * 2);
  return wav(pcm);
}

function old(...words) {
  return { id: 'history', lesson: { dialogue: words.map(ja => ({ speaker: '空', gender: 'female', ja })) } };
}

function pair(id, ids = 'BBAA', swap = false) {
  const speakers = Speakers.normalize(Speakers.defaults.map((s, i) => ({
    ...s, name: '空', voiceId: Speakers.defaults[swap ? 1 - i : i].voiceId,
  })), voiceCatalog);
  return { id, speakers, recordings: {}, lesson: {
    dialogue: [...ids].map(speakerId => ({ ja: 'はい。', speaker: '空', speakerId })),
  } };
}

function put(files, record, i, options = {}, bytes = sample(), rootDir = directory) {
  const line = record.lesson.dialogue[i], mapped = Speakers.isMapped(record);
  let spec, role;
  if (mapped) {
    role = Speakers.forLine(record.speakers, line);
    const { provider, model } = voiceCatalog.find(v => v.voiceId === role.voiceId);
    spec = { provider, model, voice: role.voiceId, language: 'ja', text: line.ja.trim(),
      lessonId: record.id, lineIndex: i, speakerId: role.speakerId, speakers: record.speakers };
  } else {
    spec = resolveVoice(options, line);
  }
  const key = sha(mapped ? 'v3-speakers-1' : 'v2-pcm24-1', JSON.stringify(spec));
  const file = 'audio/' + (mapped ? 'v3' : 'v2') + '/' + key + '.' + sha(key, bytes) + '.wav';
  const entry = path.join(rootDir, record.id, file);
  files.set(entry, bytes);
  if (mapped) record.recordings[i] = {
    speakerId: role.speakerId, voiceId: role.voiceId, voiceName: role.voiceName,
    provider: spec.provider, model: spec.model, evidence: spec.provider === 'openai-live' ? 'live-session' : 'speech-request',
    file, sha256: sha(bytes),
  };
  return entry;
}

test('single and history use speaker ID for equal names and equal text, including a manual registration', t => {
  const { files, open, signature } = memory(t);
  const r = pair('single');
  const first = open(r, false);
  assert.match(badge(first.items[0]), /指定 Harema.*未登錄/);
  assert.match(first.note, /指定音色不代表已有錄音/);
  assert.equal(first.click(primary(first.items[0])).speakerId, 'B');
  put(files, r, 0);
  put(files, r, 3);
  const before = signature();
  for (const p of [open(r), open(r)]) {
    assert.deepEqual(p.items.map(item => p.click(primary(item)).voice), ['harema', 'harema', 'shida', 'shida']);
    assert.match(badge(p.items[0]), /已登錄 Harema.*Live/);
    assert.match(badge(p.items[1]), /指定 Harema.*未登錄/);
    assert.match(badge(p.items[3]), /已登錄 Shida/);
    assert.match(primary(p.items[3]).title, /第 4 句.*A.*Shida/);
    assert.equal(p.items.filter(alternate).length, 0);
  }
  assert.deepEqual(signature(), before);
});

test('two batch snapshots retain swapped voices and independent lesson and line keys', t => {
  const { files, open } = memory(t);
  const a = pair('batch1', 'AABB', true), b = pair('batch2', 'BBAA', true);
  put(files, a, 0);
  put(files, b, 2);
  assert.notEqual(a.recordings[0].file, b.recordings[2].file);
  for (const r of [a, b]) {
    const p = open(r);
    for (const [i, item] of p.items.entries()) {
      const req = p.click(primary(item));
      assert.equal(req.lessonId, r.id);
      assert.equal(req.lineIndex, i);
      assert.equal(req.speakerId, r.lesson.dialogue[i].speakerId);
      assert.equal(req.voice, req.speakerId === 'A' ? 'harema' : 'shida');
      assert.equal(badge(item).startsWith('已登錄'), Boolean(r.recordings[i]));
    }
  }
  b.recordings[0] = a.recordings[0];
  assert.match(badge(open(b).items[0]), /待查.*無法播放/);
});

test('unlinked, wrong bytes, wrong metadata and missing registered files remain unresolved', t => {
  const { files, open } = memory(t);
  const r = pair('unresolved');
  const file = put(files, r, 0);
  const saved = r.recordings[0];
  delete r.recordings[0];
  const unlinked = open(r);
  assert.match(badge(unlinked.items[0]), /未登錄.*待查/);
  assert.deepEqual(unlinked.view.recordings, {});
  r.recordings[0] = { ...saved, voiceId: 'shida' };
  assert.match(badge(open(r).items[0]), /缺檔或不符/);
  r.recordings[0] = saved;
  files.set(file, sample(2000));
  assert.deepEqual(open(r).view.unavailableRecordings, [0]);
  files.delete(file);
  assert.match(badge(open(r).items[0]), /待查.*核對或還原/);
  files.set(file, sample());
  assert.match(badge(open(r).items[0]), /已登錄 Harema/);
});

test('legacy manual choice is distinct from the target and the separate MP3 route, including after reopen', t => {
  const { files, open, signature } = memory(t);
  const r = old('はい。');
  put(files, r, 0, { gender: 'female', voice: 'shida' });
  const suffix = createHash('md5').update('onyx:はい。').digest('hex').slice(0, 8);
  files.set(path.join(directory, r.id, 'audio', 'line_01_onyx_' + suffix + '.mp3'), Buffer.from('name only'));
  const before = signature(), original = JSON.stringify(r);
  const p = open(r), item = p.items[0];
  assert.match(badge(item), /其他查找參數.*Shida.*MP3.*未知/);
  assert.doesNotMatch(badge(item), /已核對 v2 快取參數/);
  assert.equal(p.click(primary(item)).voice, 'harema');
  assert.equal(p.click(alternate(item)).voice, 'onyx');
  assert(p.calls[1].legacy);
  const choice = p.ui.jpFemaleVoice;
  choice.value = 'shida';
  choice.events.change();
  assert.match(badge(item), /已核對 v2 快取參數.*Shida.*未知/);
  assert.match(primary(item).title, /Shida/);
  assert.equal(p.calls.length, 2);
  assert.equal(p.click(primary(item)).voice, 'shida');
  item.querySelector('.gender-btn').events.click();
  assert.doesNotMatch(badge(item), /已核對 v2 快取參數/);
  assert.equal(p.calls.length, 3);
  const changed = p.click(primary(item));
  assert.equal(changed.gender, 'male');
  assert.equal(changed.expectedGender, 'female');
  assert.equal(open(r).request(0).voice, 'harema');
  assert.equal(JSON.stringify(r), original);
  assert.deepEqual(signature(), before);
});

test('v2 exact model matters, multiple valid files stay distinct and unknown files are never assigned', t => {
  const { files, open } = memory(t);
  const r = old('まだ。');
  put(files, r, 0, { voice: 'ash', model: 'tts-1' });
  put(files, r, 0, { voice: 'harema' });
  put(files, old('いいえ。'), 0, { voice: 'shida' });
  const p = open(r), item = p.items[0];
  assert.match(badge(item), /已核對 v2 快取參數.*Harema.*其他查找參數.*tts-1/);
  assert.match(p.note, /本課有未對應音檔，待查/);
  assert.doesNotMatch(badge(item), /Shida/);
  p.ui.jpFemaleVoice.value = 'ash';
  p.ui.jpFemaleVoice.events.change();
  assert.doesNotMatch(badge(item), /已核對 v2 快取參數/);
  assert.equal(p.click(primary(item)).voice, 'ash');
  assert.equal(p.calls.length, 1);
});

test('ambiguous v2 keys, duplicate files and wrong bytes stop before playback, including play-all', t => {
  const { files, open, signature } = memory(t);
  const r = old('はい。', ' はい。 ');
  r.lesson.dialogue[1].gender = 'male';
  const file = put(files, r, 0);
  function check(p) {
    const before = signature();
    assert.match(badge(p.items[0]), /疑義.*待查/);
    primary(p.items[0]).events.click();
    p.ui.btnPlayAll.events.click();
    assert.equal(p.calls.length, 0);
    assert.match(p.messages.at(-1)[1], /唯一核對/);
    assert.deepEqual(signature(), before);
  }
  const ambiguous = open(r);
  check(ambiguous);
  assert.match(badge(ambiguous.items[1]), /另有快取待查/);
  r.lesson.dialogue.pop();
  const duplicate = put(files, r, 0, {}, sample(3000));
  check(open(r));
  files.delete(duplicate);
  files.set(file, sample(2000));
  check(open(r));
  files.set(file, sample());
  assert.match(badge(open(r).items[0]), /已核對 v2 快取參數.*Harema/);
});

test('a read-only memory hit keeps the MP3 and WAV badges separate and changing target clears the previous hit', async t => {
  const { files, open, signature } = memory(t);
  const r = old('はい。');
  const wavFile = put(files, r, 0);
  const suffix = createHash('md5').update('onyx:はい。').digest('hex').slice(0, 8);
  const mp3File = path.join(directory, r.id, 'audio', 'line_01_onyx_' + suffix + '.mp3');
  files.set(mp3File, Buffer.from('stand-in'));
  const before = signature();
  const p = open(r, true, request => {
    assert.equal(request.voice, request.legacy ? 'onyx' : 'harema');
    return { cache: request.legacy ? 'LEGACY' : 'HIT', blob: files.get(request.legacy ? mp3File : wavFile) };
  });
  const item = p.items[0];
  p.click(alternate(item));
  await new Promise(setImmediate);
  assert.match(badge(item), /MP3 舊檔名.*onyx.*未知/);
  p.click(primary(item));
  await new Promise(setImmediate);
  assert.match(badge(item), /v2 快取參數.*Harema.*未知/);
  assert.deepEqual(p.played, [files.get(mp3File), files.get(wavFile)]);
  p.ui.jpFemaleVoice.value = 'ash';
  p.ui.jpFemaleVoice.events.change();
  assert.match(badge(item), /未核到相符.*其他查找參數.*Harema/);
  assert.equal(p.calls.length, 2);
  assert.deepEqual(signature(), before);
});

test('a redirected cache directory cannot identify a voice or provide a primary target', t => {
  const { files, open } = memory(t);
  const r = old('はい。');
  put(files, r, 0);
  const original = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (p, ...args) => path.basename(p) === 'v2'
    ? { isDirectory: () => false } : original(p, ...args));
  const p = open(r);
  assert.match(badge(p.items[0]), /目錄待查/);
  primary(p.items[0]).events.click();
  assert.equal(p.calls.length, 0);
});

test('Speech registration is evidence of the requested voice only, and a missing choice has no fallback', t => {
  const { files, open, signature } = memory(t);
  const r = pair('speech');
  const choice = voiceCatalog.find(v => v.voiceId === 'ash');
  Object.assign(r.speakers[1], { voiceId: choice.voiceId, voiceName: choice.voiceName });
  put(files, r, 0);
  const source = signature();
  const p = open(r);
  assert.match(badge(p.items[0]), /已登錄 Ash.*Speech 請求音色/);
  assert.equal(p.click(primary(p.items[0])).voice, 'ash');
  delete r.speakers[1].voiceId;
  const pending = open(r);
  assert.match(badge(pending.items[0]), /音色未知，待查/);
  assert.equal(primary(pending.items[0]), undefined);
  assert.deepEqual(signature(), source);
});

test('old lessons without metadata never infer a recording from a default target', t => {
  const { open } = memory(t);
  const r = old('はい。');
  delete r.lesson.dialogue[0].gender;
  const p = open(r);
  assert.equal(badge(p.items[0]), '原選音色未知');
  assert.equal(p.request(0).voice, 'harema');
  assert.equal(p.view.speakers, undefined);
  assert.equal(p.view.recordings, undefined);
  assert.equal(p.calls.length, 0);
});

const tick = () => new Promise(setImmediate);
const missing = () => Object.assign(new Error('no entry'), { code: 'missing' });

for (const present of [false, true]) {
  test('v2 filenames only: ' + (present ? 'one late shared name' : 'empty listing'), async t => {
    const { files, open, signature } = memory(t);
    const record = old('確認。', ' 確認。 ');
    const key = '573546e79450f6b99b48e930e7b411c1d7627d60ee2463d467a3179c4ec32c2f';
    const file = path.join(directory, record.id, 'audio', 'v2', key + '.' + 'a'.repeat(64) + '.wav');
    const reads = [];
    const read = fs.readFileSync;
    t.mock.method(fs, 'readFileSync', (p, ...args) => {
      if (!String(p).startsWith(directory)) return read(p, ...args);
      reads.push(p);
      throw Error('listing only');
    });
    // Supply just a lookup outcome, never a file or a decoder. A retained view
    // must still reject this apparent hit before any handoff to the player.
    function result(request) {
      const spec = resolveVoice(request, record.lesson.dialogue[request.lineIndex]);
      assert.equal(sha('v2-pcm24-1', JSON.stringify(spec)), key);
      if (!files.has(file)) throw missing();
      return { cache: 'HIT', blob: 'name only' };
    }
    const held = [0, 1, 'all'].map(() => open(record, true, result));
    if (present) files.set(file, Buffer.alloc(0));
    const before = signature();
    const fresh = open(record, true, result);
    for (const [i, p] of held.entries()) {
      if (i === 2) p.ui.btnPlayAll.events.click();
      else primary(p.items[i]).events.click();
      await tick();
      assert.equal(p.played.length, 0);
      for (const item of p.items) {
        assert.equal(badge(item).includes('待查'), present);
        assert.equal(primary(item).title.includes('待查'), present);
      }
      assert.equal(p.calls.length, 1);
    }
    assert.equal(fresh.items.every(item => badge(item).includes('待查')), present);
    assert.deepEqual(reads, []);
    assert.deepEqual(signature(), before);
  });
}

function legacyLookup(record, rootDir = directory) {
  return request => {
    const line = record.lesson.dialogue[request.lineIndex];
    const spec = resolveVoice(request, line);
    const dir = path.join(rootDir, record.id, 'audio', 'v2');
    const blob = readLegacyCache(dir, record, request.lineIndex, spec);
    if (!blob) throw missing();
    return { cache: 'HIT', blob };
  };
}

test('F11: a late v2 file fails at lookup and marks both lines, without changing MP3 or other targets', async t => {
  const { files, open, signature } = memory(t);
  const r = old('同。', ' 同。 ');
  const suffix = createHash('md5').update('onyx:同。').digest('hex').slice(0, 8);
  const mp3 = path.join(directory, r.id, 'audio', 'line_01_onyx_' + suffix + '.mp3');
  files.set(mp3, Buffer.from('MP3 stand-in'));
  const route = legacyLookup(r);
  const respond = request => request.legacy ? { cache: 'LEGACY', blob: files.get(mp3) } : route(request);
  const original = JSON.stringify(r);
  const views = [0, 1, 'all'].map(() => open(r, true, respond));
  const before = views.map(p => p.items.map((_, i) => p.request(i)));
  const file = put(files, r, 0);
  assert.equal(path.basename(file).split('.')[0], '73e6b341f1eaf3af30e487591b456165ea66ab21bea05db3f8ebc8d4292d6c78');
  const stable = signature();
  for (const [i, p] of views.entries()) {
    const input = JSON.stringify(p.view);
    if (i === 2) p.ui.btnPlayAll.events.click();
    else primary(p.items[i]).events.click();
    await tick();
    assert.equal(p.calls.length, 1);
    assert.deepEqual(p.calls[0], before[i][i === 2 ? 0 : i]);
    assert.equal(p.played.length, 0);
    assert.match(p.messages.at(-1)[1], /唯一核對/);
    assert.deepEqual(p.items.map((_, j) => p.request(j)), before[i]);
    for (const item of p.items) {
      assert.match(badge(item), /疑義.*待查/);
      assert.match(primary(item).title, /待查/);
    }
    primary(p.items[1]).events.click();
    p.ui.btnPlayAll.events.click();
    assert.equal(p.calls.length, 1);
    assert.equal(JSON.stringify(p.view), input);
  }
  const p = views[0];
  const req = p.click(alternate(p.items[0]));
  await tick();
  assert.equal(req.voice, 'onyx');
  assert(req.legacy);
  assert.deepEqual(p.played, [files.get(mp3)]);
  assert.match(badge(p.items[0]), /MP3.*待查/);
  p.ui.jpFemaleVoice.value = 'shida';
  p.ui.jpFemaleVoice.events.change();
  assert.equal(p.calls.length, 2);
  assert.match(primary(p.items[0]).title, /Shida/);
  assert.throws(() => route(p.request(0)), { code: 'missing' });
  p.ui.jpFemaleVoice.value = 'harema';
  p.ui.jpFemaleVoice.events.change();
  assert(p.items.every(item => primary(item).title.includes('待查')));
  const reopened = open(r, true, respond);
  reopened.ui.btnPlayAll.events.click();
  assert.equal(reopened.calls.length, 0);
  assert(reopened.items.every(item => badge(item).includes('待查')));
  assert.equal(JSON.stringify(r), original);
  assert.deepEqual(signature(), stable);
});

test('F12: confirmed absence invalidates only that key, and restoration requires a verified result', async t => {
  const { files, open, signature } = memory(t);
  const r = old('還原。');
  const file = put(files, r, 0), bytes = files.get(file);
  const alt = put(files, r, 0, { voice: 'ash', model: 'tts-1' }, sample(2000));
  const otherVoice = put(files, r, 0, { voice: 'shida' }, sample(2500));
  const stable = signature(), original = JSON.stringify(r);
  const route = legacyLookup(r);
  const p = open(r, true, route), item = p.items[0];
  const initial = p.request(0);
  assert.match(badge(item), /已核對.*Harema.*tts-1/);
  files.delete(file);
  p.ui.btnPlayAll.events.click();
  await tick();
  assert.equal(p.played.length, 0);
  assert.match(badge(item), /目前查無.*tts-1/);
  assert.doesNotMatch(badge(item), /已核對|Harema/);
  const choice = p.ui.jpFemaleVoice;
  choice.value = 'ash';
  choice.events.change();
  assert.doesNotMatch(badge(item), /已核對|Harema/);
  assert.throws(() => route(p.request(0)), { code: 'missing' });
  assert.deepEqual(route({ ...p.request(0), model: 'tts-1' }).blob, files.get(alt));
  assert.throws(() => route({ ...p.request(0), model: 'tts-1-hd' }), { code: 'missing' });
  choice.value = 'shida';
  choice.events.change();
  assert.match(badge(item), /已核對.*Shida/);
  assert.deepEqual(route(p.request(0)).blob, files.get(otherVoice));
  choice.value = 'harema';
  choice.events.change();
  assert.equal(p.calls.length, 1);
  assert.doesNotMatch(badge(item), /已核對/);
  assert.doesNotMatch(badge(open(r).items[0]), /已核對/);
  files.set(file, bytes);
  assert.doesNotMatch(badge(item), /已核對/);
  assert.deepEqual(p.click(primary(item)), initial);
  await tick();
  assert.deepEqual(p.played, [bytes]);
  assert.match(badge(item), /已核對.*Harema/);
  assert.match(badge(open(r).items[0]), /已核對.*Harema/);
  assert.equal(JSON.stringify(r), original);
  assert.deepEqual(signature().sort(), stable.sort());
});

test('F11: a unique v2 hit remains local to its library, current lesson and full target', async t => {
  const { files, open, signature } = memory(t);
  const r = old('同。'), other = old('同。');
  const local = legacyLookup(r);
  const otherRoot = path.join(directory, 'second');
  const sibling = legacyLookup(other, otherRoot);
  const p = open(r, true, local);
  const initial = p.request(0);
  const f = put(files, r, 0);
  assert.throws(() => sibling(initial), { code: 'missing' });
  const bytes = sample(2300);
  put(files, other, 0, {}, bytes, otherRoot);
  const stable = signature();
  p.ui.btnPlayAll.events.click();
  await tick();
  assert.deepEqual(p.played, [files.get(f)]);
  assert.match(badge(p.items[0]), /已核對.*Harema/);
  assert.deepEqual(sibling(initial).blob, bytes);
  assert.notDeepEqual(local(initial).blob, sibling(initial).blob);
  assert.throws(() => local({ ...initial, voice: 'shida' }), { code: 'missing' });
  const changed = legacyLookup(old('同。', ' 同。 '), otherRoot);
  assert.throws(() => changed(initial), { code: 'ambiguous', status: 409 });
  assert.deepEqual(local(initial).blob, files.get(f));
  assert.deepEqual(p.request(0), initial);
  assert.deepEqual(signature(), stable);
});

test('F12: removal between listing and byte read clears the stale badge too', async t => {
  const { files, open, signature } = memory(t);
  const r = old('途中。');
  const file = put(files, r, 0), bytes = files.get(file);
  const stable = signature();
  const p = open(r, true, legacyLookup(r));
  const read = fs.readFileSync;
  const removal = t.mock.method(fs, 'readFileSync', (path, ...args) => {
    if (path !== file) return read(path, ...args);
    files.delete(file);
    throw Object.assign(new Error('removed'), { code: 'ENOENT' });
  });
  p.click(primary(p.items[0]));
  await tick();
  assert.equal(p.played.length, 0);
  assert.match(badge(p.items[0]), /目前查無/);
  assert.doesNotMatch(badge(p.items[0]), /已核對/);
  removal.mock.restore();
  files.set(file, bytes);
  p.ui.btnPlayAll.events.click();
  await tick();
  assert.deepEqual(p.played, [bytes]);
  assert.match(badge(p.items[0]), /已核對/);
  assert.deepEqual(signature(), stable);
});
