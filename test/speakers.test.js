'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { fixture, tone, mp3, caption, delta, save, legacyPath } = require('./support');
const { browser, watchPlayer } = require('./browser');
const { sample } = require('../tests/fixtures');

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hashFile = file => sha(fs.readFileSync(file));
const read = file => JSON.parse(fs.readFileSync(file));
const custom = [
  { speakerId: 'A', name: '澪', identity: '陶藝學徒', speakingStyle: '謹慎，先確認細節', voiceId: 'harema', voiceName: 'Harema' },
  { speakerId: 'B', name: '凪', identity: '工作室主人', speakingStyle: '帶著笑意，短句回應', voiceId: 'shida', voiceName: 'Shida' },
];
const order = ['B', 'B', 'A', 'B'];
function dialogue(ids = order) {
  const lesson = sample('N5', 4);
  lesson.dialogue = lesson.dialogue.map(({ ja, reading, romaji, zh }, i) =>
    ({ speakerId: ids[i], ja, reading, romaji, zh }));
  return lesson;
}
const reply = value => Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });
const lessonDir = (app, id) => path.join(app.dataDir, 'lessons', id);
const file = (app, id, name = 'lesson.json') => path.join(lessonDir(app, id), name);
const stored = (app, id) => read(file(app, id));
const post = (app, body, route = '/api/jp-lesson') => fetch(app.origin + route, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
async function create(app, speakers = custom) {
  const res = await post(app, { speakers, turns: 4 });
  const body = await res.json();
  assert.equal(res.status, 200, body.error);
  return body.record;
}
function request(record, lineIndex, generate = false) {
  const { speakerId, ja } = record.lesson.dialogue[lineIndex];
  const role = record.speakers.find(s => s.speakerId === speakerId);
  return {
    lessonId: record.id, lineIndex, speakerId, voice: role.voiceId, text: ja, expectedSpeakers: record.speakers,
    ...(generate ? { generate: true, requestId: randomUUID() } : {}),
  };
}
function hashes(app, id) {
  const dir = lessonDir(app, id);
  return Object.fromEntries(fs.readdirSync(dir, { recursive: true })
    .filter(name => fs.statSync(path.join(dir, name)).isFile())
    .map(name => [name, hashFile(path.join(dir, name))]));
}

test('cast validation, topics, model output, defaults and canonical names by ID', async t => {
  let answer = dialogue();
  const app = await fixture(t, { fetch: () => reply(answer) });
  const catalog = await (await fetch(app.origin + '/api/voices')).json();
  assert.equal(new Set(catalog.map(x => x.voiceId)).size, catalog.length);
  for (const id of ['shida', 'harema', 'ash', 'shimmer', 'alloy']) assert.ok(catalog.some(x => x.voiceId === id));
  let rejectedBeforeUpstream = 0;
  for (const bad of [null, [], [custom[0]], [...custom, custom[0]], [custom[1], custom[1]],
    ...[{ speakerId: 'X' }, { speakerId: ['A'] }, { voiceId: 'other' }, { voiceName: 'Shida' },
      { voiceId: null }, { name: ' ' }, { identity: 1 }, { speakingStyle: 'a\nb' }, { identity: 'x'.repeat(121) }]
      .map(change => [{ ...custom[0], ...change }, custom[1]])]) {
    for (const route of ['/api/jp-lesson', '/api/batch/topics']) {
      const res = await post(app, { speakers: bad, turns: 4 }, route);
      assert.equal(res.status, 400);
      assert.match((await res.json()).error, /人物/);
      rejectedBeforeUpstream++;
    }
  }
  assert.equal(app.calls.length, 0);
  for (const ids of [['A', 'A', 'A', 'A'], ['A', 'B', 'C', 'B'], ['A', 'B', null, 'B'],
    ['A', undefined, 'B', 'A'], ['A', ['B'], 'B', 'A'], order]) {
    answer = dialogue(ids);
    if (ids === order) answer.dialogue[0].speaker = custom[0].name;
    const res = await post(app, { speakers: custom, turns: 4 });
    assert.equal(res.status, 502);
    assert.equal(res.headers.get('X-Lesson-Write'), 'not-started');
  }
  assert.deepEqual(fs.readdirSync(path.join(app.dataDir, 'lessons')), []);
  answer = dialogue();
  answer.dialogue.forEach(line => Object.assign(line, { gender: 'male', voice: 'ash', audio: 'bogus' }));
  answer.speakers = [];
  const rec = await create(app, custom.toReversed());
  assert.deepEqual(rec.speakers, custom);
  assert.deepEqual(rec.lesson.dialogue.map(l => [l.speakerId, l.speaker]), [['B','凪'],['B','凪'],['A','澪'],['B','凪']]);
  assert.ok(rec.lesson.dialogue.every(l => !('gender' in l || 'voice' in l || 'audio' in l)));
  const [sys, user] = app.calls.at(-1).data.messages.map(m => m.content);
  for (const { speakerId, name, identity, speakingStyle } of custom) {
    for (const value of [speakerId, name, identity, speakingStyle]) assert.ok(user.includes(value));
  }
  assert.match(sys, /speakerId/);
  assert.doesNotMatch(sys + user, /male|female|gender|一男一女|shida|harema/i);
  assert.deepEqual(stored(app, rec.id), rec);
  const md = fs.readFileSync(file(app, rec.id, 'lesson.md'), 'utf8');
  rec.lesson.dialogue.forEach((l, i) => assert.ok(md.includes((i + 1) + '. **' + l.speakerId + ' · ' + l.speaker + '**：' + l.ja)));
  const defaults = (await (await post(app, { turns: 4 })).json()).record;
  assert.deepEqual(defaults.speakers.map(s => [s.speakerId, s.voiceId, s.voiceName]),
    [['A', 'shida', 'Shida'], ['B', 'harema', 'Harema']]);
  console.log('VALIDATION', { rejectedBeforeUpstream, badReplies: 6, catalog: catalog.length });
});

test('same name, text and voice still isolate speaker, settings, line and lesson, with no paid fallback', async t => {
  const lesson = dialogue(['A', 'B', 'B', 'A']);
  lesson.dialogue.forEach(l => { l.ja = 'はい。'; });
  let count = 0;
  const app = await fixture(t, { fetch: () => reply(lesson), events: { output(c) {
    c.emit(caption(c.text));
    c.emit(delta(tone(620 + ++count * 30)));
  } } });
  const pair = custom.map(s => ({ ...s, name: '海', voiceId: 'shida', voiceName: 'Shida' }));
  const a = await create(app, pair), b = await create(app, pair);
  for (const bad of [{ speakerId: undefined }, { speakerId: 'B' }, { voice: 'harema' }, { voiceId: 'xxx' }, { gender: 'male' },
    { expectedSpeakers: custom }, { provider: 'openai-speech' }, { model: 'tts-1' }, { legacy: true }]) {
    const res = await app.post({ ...request(a, 0, true), ...bad });
    assert.ok([400, 409].includes(res.status));
  }
  assert.equal(app.live.calls.length, 0);
  const ids = new Set(), bytes = new Set();
  for (const [rec, index] of [[a, 0], [a, 1], [a, 2], [b, 0]]) {
    const res = await app.post(request(rec, index, true));
    assert.equal(res.headers.get('X-TTS-Cache'), 'MISS');
    const info = stored(app, rec.id).recordings[index];
    assert.equal(info.speakerId, rec.lesson.dialogue[index].speakerId);
    assert.equal(info.evidence, 'live-session');
    assert.equal(info.sha256, sha(Buffer.from(await res.arrayBuffer())));
    assert.equal(hashFile(file(app, rec.id, info.file)), info.sha256);
    ids.add(info.file.split('.')[0]);
    bytes.add(info.sha256);
  }
  assert.deepEqual([ids.size, bytes.size], [4, 4]);
  const original = stored(app, a.id);
  for (const field of ['identity', 'speakingStyle']) {
    const changed = structuredClone(original);
    changed.speakers[0][field] += '新';
    fs.writeFileSync(file(app, a.id), JSON.stringify(changed));
    assert.equal((await app.post(request(a, 0, true))).status, 409);
    assert.equal((await app.post(request(changed, 0))).status, 409);
  }
  fs.writeFileSync(file(app, a.id), JSON.stringify(original));
  app.state.key = '';
  assert.equal((await app.post(request(a, 0))).headers.get('X-TTS-Cache'), 'HIT');
  assert.equal((await app.post(request(a, 3, true))).status, 401);
  assert.equal(app.live.calls.length, 4);
  console.log('ISOLATION', { distinctKeys: ids.size, distinctAudio: bytes.size, live: app.live.calls.length });
});

test('Speech and failed Live preserve original files on voice and text failures', async t => {
  const audio = mp3(tone(720));
  let fail = false;
  const app = await fixture(t, {
    fetch: (url, data) => {
      if (fail) return Response.json({}, { status: 503 });
      if (url.endsWith('/audio/speech')) {
        assert.equal(data.voice, 'ash');
        assert.ok(data.instructions.includes(custom[1].speakingStyle));
        assert.doesNotMatch(data.instructions, /female|male/);
        return new Response(audio, { headers: { 'Content-Type': 'audio/mpeg' } });
      }
      return reply(dialogue());
    },
    events: { output(c) { c.emit({ type: 'error', error: { code: 'permission_denied' } }); } },
  });
  const pair = [custom[0], { ...custom[1], voiceId: 'ash', voiceName: 'Ash' }];
  const rec = await create(app, pair);
  assert.equal((await app.post(request(rec, 0, true))).status, 200);
  const info = stored(app, rec.id).recordings[0];
  assert.deepEqual([info.provider, info.model, info.evidence], ['openai-speech', 'gpt-4o-mini-tts', 'speech-request']);
  const before = hashes(app, rec.id);
  fail = true;
  assert.equal((await app.post(request(rec, 2, true))).status, 403);
  assert.equal((await app.post(request(rec, 1, true))).status, 502);
  assert.equal((await post(app, { speakers: pair, turns: 4 })).status, 503);
  assert.equal(sha(Buffer.from(await (await app.post(request(rec, 0))).arrayBuffer())), info.sha256);
  assert.deepEqual(hashes(app, rec.id), before);
  console.log('PRESERVED', JSON.stringify({ before, after: hashes(app, rec.id), live: app.live.calls.length, http: app.calls.length }));
});

test('in-flight cast change stops publication, concurrent saves do not erase another line', async t => {
  let edit;
  const app = await fixture(t, { fetch: () => reply(dialogue()), events: { output(c) {
    edit?.();
    c.emit(caption(c.text));
    c.emit(delta(tone(800)));
  } } });
  const rec = await create(app);
  edit = () => {
    const changed = stored(app, rec.id);
    changed.speakers[0].speakingStyle = '新風格';
    fs.writeFileSync(file(app, rec.id), JSON.stringify(changed));
  };
  const stale = await app.post(request(rec, 1, true));
  assert.equal(stale.status, 409);
  assert.equal(Object.keys(hashes(app, rec.id)).length, 2);
  edit = null;
  const fresh = stored(app, rec.id);
  const both = await Promise.all([0, 1].map(i => app.post(request(fresh, i, true))));
  assert.deepEqual(both.map(r => r.status), [200, 200]);
  assert.deepEqual(Object.keys(stored(app, rec.id).recordings), ['0', '1']);
});

async function screenshot(run, name) {
  if (!process.env.PM66_EVIDENCE) return;
  const bytes = await run.capture();
  fs.writeFileSync(path.join(process.env.PM66_EVIDENCE, name + '.png'), bytes, { flag: 'wx' });
  console.log('PAGE', name, sha(bytes));
}

async function prepare(run, prefix, speakers) {
  await run(`(() => {
    for (const role of ${JSON.stringify(speakers)}) {
      const group = document.querySelector('#${prefix}Speakers [data-speaker-id="' + role.speakerId + '"]');
      for (const input of group.querySelectorAll('input,select')) {
        input.value = role[input.name];
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
  })()`);
}

async function playAll(run, rec) {
  await run('if (!window.playedHashes) (' + watchPlayer.toString() + ')(); playedHashes.length=0');
  const [start, played] = await run('[log.requests.length,log.played]');
  await run("press('#btnPlayAll')");
  assert.deepEqual(await run('playedHashes'), rec.lesson.dialogue.map((_, i) => rec.recordings[i].sha256));
  assert.deepEqual(await run('log.requests.slice(' + start + ').map(r => [r.lessonId, r.speakerId, r.voice, r.cache, !!r.generate])'),
    rec.lesson.dialogue.map((l, i) => [rec.id, l.speakerId, rec.recordings[i].voiceId, 'HIT', false]));
  assert.deepEqual(await run('[log.errors,log.urls,log.played]'), [0, 0, played + rec.turns]);
  console.log('PLAYED', rec.id, JSON.stringify(await run('({ended:log.played, hashes:playedHashes, errors:log.errors})')));
}

test('browser single, swapped cast, no automatic API, real page close and two separate libraries', async t => {
  let failed = false, n = 0;
  const a = await fixture(t, {
    fetch: () => failed ? Response.json({}, { status: 503 }) : reply(dialogue()),
    events: { output(c) { c.emit(caption(c.text)); c.emit(delta(tone(710 + ++n * 25))); } },
  });
  const b = await fixture(t);
  b.state.key = '';
  assert.notEqual(a.dataDir, b.dataDir);
  const existing = save(b.dataDir, 'keep');
  const index = app => path.join(app.dataDir, 'index.json');
  fs.writeFileSync(index(b), JSON.stringify([{ id: existing.id, title_ja: existing.id }]));
  const keep = hashes(b, existing.id);
  const run = await browser(t, a.origin);
  await run('until(() => keyBadge.classList.contains("ok"), "catalog")');
  await run.size(1440, 990);
  assert.deepEqual(await run('speakerEditor.read().map(s => s.voiceId)'), ['shida', 'harema']);
  assert.equal(await run(`jpTurns.compareDocumentPosition(jpSpeakers) & 4 &&
    jpSpeakers.compareDocumentPosition(btnGenerateAll) & 4 && jpSpeakers.querySelectorAll('fieldset').length`), 2);
  await run("document.querySelector('#jpSpeakers .swap-voices').click()");
  assert.deepEqual(await run('speakerEditor.read().map(s => s.voiceId)'), ['harema', 'shida']);
  await prepare(run, 'jp', custom);
  assert.deepEqual(await run('speakerEditor.read()'), custom);
  await run(`jpScenario.value='陶藝學徒在工作室確認開課時間'; jpTurns.value='4'; jpLevel.selectedIndex=0;
    jpSpeakers.scrollIntoView({block:'center'})`);
  await screenshot(run, '01-single');
  await run.size(390, 860);
  const mobile = await run(`(() => {
    jpSpeakers.scrollIntoView({block:'start'});
    const [a,b] = [...jpSpeakers.querySelectorAll('fieldset')].map(f=>f.getBoundingClientRect());
    return [a.bottom <= b.top, [...jpSpeakers.querySelectorAll('input,select')].every(e=>{
      const r=e.getBoundingClientRect();return r.left>=0 && r.right<=innerWidth && r.width>0;
    }), document.documentElement.scrollWidth <= innerWidth];
  })()`);
  assert.deepEqual(mobile, [true, true, true]);
  await screenshot(run, '02-narrow');
  await run.size(1440, 990);
  assert.equal(await run('log.api.length'), 0);
  await run("jpSpeakersAVoiceId.selectedIndex=-1; press('#btnGenerateTextOnly')");
  assert.match(await run('jpStatusBanner.textContent'), /音色不可用/);
  assert.equal(await run('log.api.length'), 0);
  await prepare(run, 'jp', custom);
  await run("press('#btnGenerateTextOnly')");
  const id = await run('jpStatId.textContent');
  assert.deepEqual(await run('currentRecord.speakers'), custom);
  assert.deepEqual(await run('[...document.querySelectorAll(".speaker-tag")].map(e=>e.textContent)'),
    ['B · 凪','B · 凪','A · 澪','B · 凪']);
  assert.deepEqual([a.calls.length, a.live.calls.length], [1, 0]);
  await run("press('#btnFillAll')");
  assert.equal(await run('log.requests.length'), 0);
  await run("allow=true; press('#btnFillAll')");
  const record = stored(a, id);
  assert.deepEqual(a.live.calls.map(c => c.session.audio.output.voice), ['shida','shida','harema','shida']);
  assert.equal(new Set(Object.values(record.recordings).map(r => r.sha256)).size, 4);
  const saved = hashes(a, id);
  const start = await run('log.api.length');
  await run("document.querySelector('#jpSpeakers .swap-voices').click();jpSpeakersAName.value='草稿'");
  await run("jpSpeakersBVoiceId.value='nova';jpSpeakersBVoiceId.dispatchEvent(new Event('change'))");
  assert.equal(await run('log.api.length') - start, 0);
  assert.deepEqual(hashes(a, id), saved);
  failed = true;
  await run("press('#btnGenerateTextOnly')");
  assert.equal(await run('jpStatId.textContent'), id);
  assert.match(await run('jpStatusBanner.textContent'), /生成失敗/);
  await run("press('.tts-btn')");
  assert.equal(await run('log.played'), 1);
  assert.equal(await run('log.requests.at(-1).voice'), 'shida');
  assert.deepEqual(hashes(a, id), saved);
  assert.equal(await run.closePage(), true);
  const reopened = await browser(t, a.origin);
  await reopened("openLessonById('" + id + "')");
  assert.deepEqual(await reopened('speakerEditor.read()'), custom);
  await playAll(reopened, record);
  assert.deepEqual([a.calls.length, a.live.calls.length], [2, 4]);

  // Synthetic handoff only. Copy one new lesson, never the entire library or request journal.
  const entry = read(index(a)).find(row => row.id === id);
  assert.ok(!read(index(b)).some(row => row.id === id));
  fs.mkdirSync(lessonDir(b, id));
  fs.mkdirSync(file(b, id, 'audio/v3'), { recursive: true });
  const selected = ['lesson.json', 'lesson.md', ...Object.values(record.recordings).map(m => m.file)];
  for (const name of selected) fs.copyFileSync(file(a, id, name), file(b, id, name), fs.constants.COPYFILE_EXCL);
  assert.deepEqual(hashes(b, id), saved);
  const staged = index(b) + '.part';
  fs.writeFileSync(staged, JSON.stringify([entry, ...read(index(b))]), { flag: 'wx' });
  fs.renameSync(staged, index(b));
  const second = await browser(t, b.origin);
  await second.size(1500, 1050);
  await second("switchTab('library'); until(()=>document.querySelectorAll('.lib-actions').length===2,'two rows')");
  await second("document.querySelector('.lib-actions button').click(); until(()=>jpStatId.textContent==='" + id + "','selected')");
  assert.deepEqual(await second('speakerEditor.read()'), custom);
  assert.equal(await second('keyBadge.classList.contains("warn")'), true);
  await second("jpSpeakers.scrollIntoView({block:'center'});document.querySelector('.dialogue-card').scrollIntoView({block:'start'})");
  await screenshot(second, '03-reopen-offline');
  await playAll(second, record);
  assert.deepEqual([b.calls.length, b.live.calls.length], [0, 0]);
  assert.deepEqual(hashes(b, existing.id), keep);
  assert.deepEqual(hashes(b, id), saved);
  assert.equal(fs.existsSync(path.join(b.dataDir, '.voice-requests')), false);
  console.log('HANDOFF', JSON.stringify({ id, a: a.origin, b: b.origin, editRequests: 0, afterClose: true,
    narrow390: mobile, original: saved, received: hashes(b, id), index: read(index(b)).map(x => x.id),
    upstreamA: [a.calls.length, a.live.calls.length], upstreamB: [b.calls.length, b.live.calls.length] }));
});

test('browser batch snapshot, two non-alternating casts, separate bytes under both lesson IDs', async t => {
  const gate = Promise.withResolvers();
  let n = 0, lessons = 0;
  const app = await fixture(t, {
    async fetch(url, data) {
      assert.ok(url.endsWith('/chat/completions'));
      if (data.messages[0].content.includes('topics')) {
        await gate.promise;
        return reply({ topics: ['第一篇', '第二篇'] });
      }
      return reply(dialogue(++lessons === 1 ? order : ['A', 'A', 'B', 'A']));
    },
    events: { output(c) { c.emit(caption(c.text)); c.emit(delta(tone(670 + ++n * 20))); } },
  });
  const run = await browser(t, app.origin);
  await run.size(1280, 930);
  await run("switchTab('batch');batchCount.value='2';jpTurns.value='4';batchGenImage.checked=false;batchGenAudio.checked=true");
  await prepare(run, 'batch', custom);
  await screenshot(run, '04-batch');
  await run("press('#btnStartBatch')");
  assert.equal(await run('log.api.length'), 0);
  assert.match(await run('log.confirms[0]'), /最多 8 句.*\nA.*澪.*Harema\nB.*凪.*Shida/);
  try {
    await run("allow=true;btnStartBatch.click();until(()=>batchRunning,'running')");
    assert.equal(await run("batchSpeakersAVoiceId.matches(':disabled')"), true);
    await run("batchSpeakersAVoiceId.value='nova';jpSpeakersBVoiceId.value='ash'");
  } finally { gate.resolve(); }
  await run("until(()=>!batchRunning,'finished')");
  assert.match(await run('batchProgressText.textContent'), /已存檔 2 \/ 2，文字失敗 0/);
  assert.equal(await run('batchAudioText.textContent'), '配音成功 8 句，失敗 0 句');
  const records = read(path.join(app.dataDir, 'index.json')).reverse().map(row => stored(app, row.id));
  assert.notEqual(records[0].id, records[1].id);
  for (const rec of records) assert.deepEqual(rec.speakers, custom);
  const voices = ['shida','shida','harema','shida','harema','harema','shida','harema'];
  assert.deepEqual(app.live.calls.map(c => c.session.audio.output.voice), voices);
  assert.deepEqual(await run('log.requests.map(r => r.voice)'), voices);
  assert.deepEqual(await run('log.requests.map(r => r.lessonId)'), records.flatMap(rec => Array(4).fill(rec.id)));
  for (const { data } of app.calls) {
    const text = data.messages[1].content;
    for (const s of custom) for (const field of ['name','identity','speakingStyle']) assert.ok(text.includes(s[field]));
  }
  const files = records.flatMap(rec => Object.values(rec.recordings));
  assert.equal(new Set(files.map(x => x.file)).size, 8);
  assert.equal(new Set(files.map(x => x.sha256)).size, 8);
  app.state.key = '';
  for (const rec of records) {
    await run("openLessonById('" + rec.id + "')");
    assert.deepEqual(await run('speakerEditor.read()'), custom);
    await playAll(run, rec);
  }
  assert.deepEqual([app.calls.length, app.live.calls.length], [3, 8]);
  console.log('BATCH-PAIR', JSON.stringify({ ids: records.map(r => r.id), voices,
    dialogue: records.map(r => r.lesson.dialogue.map(l => l.speakerId)), requests: await run('log.api') }));
});

test('legacy MP3, missing voice and local selection never rewrite a lesson or imply an actual default', async t => {
  const app = await fixture(t);
  app.state.key = '';
  const old = save(app.dataDir, 'old', ['はい。']);
  delete old.lesson.dialogue[0].gender;
  fs.writeFileSync(file(app, old.id), JSON.stringify(old));
  fs.writeFileSync(file(app, old.id, 'lesson.md'), '舊課');
  fs.writeFileSync(legacyPath(app.dataDir, old.id, 'はい。', 'onyx'), mp3());
  const saved = hashes(app, old.id);
  const run = await browser(t, app.origin);
  await run("openLessonById('old')");
  const start = await run('log.api.length');
  assert.match(await run('document.querySelector(".recording-info").textContent'), /未知/);
  await run("jpFemaleVoice.value='ash';jpFemaleVoice.dispatchEvent(new Event('change'));press('.gender-btn')");
  assert.equal(await run('log.api.length'), start);
  await run("press('.legacy-btn')");
  assert.equal(await run('log.played'), 1);
  assert.deepEqual(hashes(app, old.id), saved);
  assert.deepEqual([app.calls.length, app.live.calls.length], [0,0]);
  console.log('OLD', JSON.stringify({ before: saved, after: hashes(app, old.id), editRequests: 0, ended: 1 }));
});

test('a failed metadata rename leaves the original intact, explicit relink reuses verified bytes', async t => {
  const app = await fixture(t, { fetch: () => reply(dialogue()) });
  const rec = await create(app);
  const json = file(app, rec.id), before = hashFile(json);
  const rename = fs.renameSync;
  const failure = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === json) throw new Error('synthetic metadata failure');
    return rename(from, to);
  });
  try {
    const res = await app.post(request(rec, 0, true));
    assert.equal(res.status, 500);
    assert.equal((await res.json()).code, 'storage');
  } finally {
    failure.mock.restore();
  }
  assert.equal(hashFile(json), before);
  const pending = hashes(app, rec.id);
  assert.equal(Object.keys(pending).filter(n => n.endsWith('.wav')).length, 1);
  assert.ok(!Object.keys(pending).some(n => n.endsWith('.part')));
  assert.equal((await (await app.post(request(rec, 0))).json()).code, 'unlinked');
  assert.deepEqual(hashes(app, rec.id), pending);
  assert.equal((await app.post(request(rec, 0, true))).headers.get('X-TTS-Cache'), 'HIT');
  const actual = stored(app, rec.id);
  assert.deepEqual(actual.lesson, rec.lesson);
  assert.equal(hashFile(file(app, rec.id, actual.recordings[0].file)), actual.recordings[0].sha256);
  assert.equal(app.live.calls.length, 1);
  console.log('RELINK', { originalJson: before, paidAttemptsOnFake: app.live.calls.length });
});

test('browser Speech, unavailable voice, wrong line response and incomplete saved cast do not fall back', async t => {
  const audio = mp3(tone(780));
  const app = await fixture(t, {
    fetch(url) {
      if (url.endsWith('/audio/speech')) return new Response(audio, { headers: { 'Content-Type': 'audio/mpeg' } });
      return reply(dialogue());
    },
    events: { output(c) { c.emit({ type: 'error', error: { code: 'permission_denied' } }); } },
  });
  const run = await browser(t, app.origin);
  const pair = [custom[0], { ...custom[1], voiceId: 'ash', voiceName: 'Ash' }];
  await prepare(run, 'jp', pair);
  await run("jpTurns.value='4';allow=true;press('#btnGenerateTextOnly')");
  const id = await run('currentRecord.id');
  await run("press('.fill-btn')");
  assert.equal(app.calls.at(-1).data.voice, 'ash');
  const saved = hashes(app, id);
  await run("press('.dialogue-item:nth-child(3) .fill-btn')");
  assert.match(await run('jpStatusBanner.textContent'), /權限/);
  assert.deepEqual(hashes(app, id), saved);
  await run("openLessonById('" + id + "')");
  assert.deepEqual(await run('speakerEditor.read()'), pair);
  assert.match(await run("document.querySelector('.recording-info').textContent"), /Ash.*Speech.*請求/);
  await run("press('.tts-btn')");
  assert.equal(await run('log.played'), 1);
  await run(`const forward = window.fetch;
    window.fetch = async (...args) => {
      const response = await forward(...args);
      if(args[0] !== '/api/tts') return response;
      const headers = new Headers(response.headers);
      headers.set('X-TTS-Line','9');
      return new Response(await response.blob(), { headers });
    };press('.tts-btn')`);
  assert.match(await run('jpStatusBanner.textContent'), /不符/);
  assert.equal(await run('log.played'), 1);
  const broken = stored(app, id);
  delete broken.speakers[1].voiceId;
  fs.writeFileSync(file(app, id), JSON.stringify(broken));
  const missing = hashes(app, id);
  await run("window.fetch=forward;openLessonById('" + id + "')");
  assert.equal(await run('jpSpeakersBVoiceId.value'), '');
  assert.match(await run("document.querySelector('.recording-info').textContent"), /音色未知/);
  const count = await run('log.api.length');
  await run("press('#btnFillAll')");
  assert.equal(await run('log.api.length'), count);
  assert.deepEqual(hashes(app, id), missing);
  assert.deepEqual([app.calls.length,app.live.calls.length], [2,1]);
});
