'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { browser, watchPlayer } = require('./browser');
const { fixture, save, caption, delta, tone } = require('./support');
const { sample } = require('../tests/fixtures');

const hash = data => createHash('sha256').update(data).digest('hex');
const file = (app, id, name = 'lesson.json') => path.join(app.dataDir, 'lessons', id, name);
const read = name => JSON.parse(fs.readFileSync(name));
const index = app => path.join(app.dataDir, 'index.json');
const stored = (app, id) => read(file(app, id));
function hashes(app, id) {
  const files = fs.readdirSync(file(app, id, ''), { recursive: true });
  return Object.fromEntries(files.filter(name => fs.statSync(file(app, id, name)).isFile())
    .map(name => [name, hash(fs.readFileSync(file(app, id, name)))]));
}
function proof(name, data) {
  if (!process.env.PM66_R1_PROOF) return;
  const bytes = Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 2) + '\n';
  fs.writeFileSync(path.join(process.env.PM66_R1_PROOF, name), bytes, { flag: 'wx' });
  console.log('EVIDENCE', name, hash(bytes));
}
async function screen(run, name) {
  if (process.env.PM66_R1_PROOF) proof(name + '.png', await run.capture());
}

// Keep identical text and the same cast in both orders. A mistaken last-key
// parse would produce a structurally valid lesson with both A and B present.
function rawLesson(order = 'BBAA') {
  const value = sample('N5', 4);
  value.dialogue = [...order].map(speakerId => ({ speakerId, ja: 'はい。', reading: 'はい。', romaji: 'Hai.', zh: '好。' }));
  return JSON.stringify(value);
}
const conflicts = [
  '"speakerId":"A","speakerId":"B"',
  '"speakerId":"B","speakerId":"A"',
  '"speakerId":"A", "speak\\u0065rId" : "B"',
  '"\\u0073peakerId":"B","speakerId":"A"',
].map(keys => rawLesson().replace('"speakerId":"B"', keys));
const reply = content => Response.json({ choices: [{ message: { content } }] });
function mock(t, responses, plans = []) {
  return fixture(t, {
    fetch(url, body) {
      assert.ok(url.endsWith('/chat/completions'));
      if (body.messages[0].content.includes('topics')) return reply(JSON.stringify({ topics: plans.shift() }));
      return reply(responses.shift());
    },
    events: { output(c) {
      c.emit(caption(c.text));
      c.emit(delta(c.session.audio.output.voice === 'shida' ? tone(620, 460) : tone(600, 480)));
    } },
  });
}

function observe() {
  window.writes = [];
  const forward = window.fetch;
  window.fetch = async (url, opts) => {
    const res = await forward(url, opts);
    if (url === '/api/jp-lesson') {
      const body = await res.clone().json();
      writes.push({ status: res.status, write: res.headers.get('X-Lesson-Write'),
        scenario: JSON.parse(opts.body).scenario, id: body.record?.id, error: body.error });
      if (window.hold) await new Promise(resolve => { window.release = resolve; });
    }
    return res;
  };
}
async function page(t, app) {
  const run = await browser(t, app.origin);
  await run.size(1440, 1100);
  await run('(' + observe.toString() + ')();allow=true;jpTurns.value="4";jpScenario.value="離線合成情境"');
  return run;
}
function rejected(row) {
  assert.deepEqual([row.status, row.write, row.id], [502, 'not-started', undefined]);
  assert.match(row.error, /第 1 句.*speakerId 重複.*未存檔/);
}
async function noPublication(app, run) {
  assert.deepEqual(fs.readdirSync(path.join(app.dataDir, 'lessons')), []);
  assert.equal(fs.existsSync(index(app)), false);
  assert.deepEqual([await run('log.requests.length'), app.live.calls.length], [0, 0]);
}
async function batch(run) {
  await run("switchTab('batch');batchCount.value='2';batchGenImage.checked=false;batchGenAudio.checked=true;press('#btnStartBatch')");
  assert.match(await run('log.confirms.at(-1)'), /最多 8 句/);
}

test('raw speakerId collisions reject single lessons before publication, escaped text and independent keys work', async t => {
  const normal = rawLesson().replace('"ja":', '"extra":{"speakerId":"A"},"ja":')
    .replace('"speakerId"', '"speak\\u0065rId"')
    .replace('"好。"', JSON.stringify('字串 } [, \\"speakerId":"A","speakerId":"B" { 末尾\\'));
  const app = await mock(t, [...conflicts, normal]);
  const run = await page(t, app);
  for (let i = 0; i < conflicts.length; i++) {
    await run("press('#btnGenerateTextOnly')");
    rejected(await run('writes.at(-1)'));
    assert.match(await run('jpStatusBanner.textContent'), /speakerId 重複/);
    await noPublication(app, run);
  }
  await screen(run, '01-single-rejected');
  await run("press('#btnGenerateTextOnly')");
  const row = await run('writes.at(-1)');
  assert.equal(row.status, 200);
  const rec = stored(app, row.id);
  assert.equal(rec.lesson.dialogue.map(line => line.speakerId).join(''), 'BBAA');
  assert.equal(rec.lesson.dialogue[0].zh, JSON.parse(normal).dialogue[0].zh);
  assert.deepEqual(read(index(app)).map(r => r.id), [row.id]);
  assert.deepEqual([app.calls.length, app.live.calls.length], [5, 0]);
  proof('01-single.json', { raw: [...conflicts, normal], writes: await run('writes'), tts: await run('log.requests') });
});

test('confirmed two-lesson batches reject both orders and escaped collisions with no index, directory or TTS', async t => {
  const app = await mock(t, [...conflicts], [['正序', '反序'], ['跳脫一', '跳脫二']]);
  const run = await page(t, app);
  for (let i = 0; i < 2; i++) {
    await batch(run);
    const rows = await run('writes.slice(-2)');
    assert.equal(rows.length, 2);
    rows.forEach(rejected);
    assert.equal(await run('batchLog.textContent.split("speakerId 重複").length-1'), 2);
    assert.match(await run('batchProgressText.textContent'), /已存檔 0 \/ 2，文字失敗 2/);
    await noPublication(app, run);
  }
  assert.equal(app.calls.length, 6);
  await screen(run, '02-batch-rejected');
  proof('02-batch.json', await run('({writes, confirms:log.confirms, api:log.api, tts:log.requests, result:batchLog.textContent})'));
});

test('batch fills only the remaining slot with a new topic and voices only the two successful IDs', async t => {
  const app = await mock(t, [conflicts[2], rawLesson(), rawLesson('AABB')], [['拒收', '有效'], ['另補']]);
  const run = await page(t, app);
  await batch(run);
  const rows = await run('writes');
  rejected(rows[0]);
  assert.deepEqual(rows.map(r => r.scenario), ['拒收', '有效', '另補']);
  const ids = read(index(app)).reverse().map(r => r.id);
  assert.deepEqual(ids, rows.slice(1).map(r => r.id));
  assert.equal(fs.readdirSync(path.join(app.dataDir, 'lessons')).length, 2);
  assert.deepEqual(await run('log.requests.map(r=>r.lessonId)'), ids.flatMap(id => Array(4).fill(id)));
  assert.equal(await run('log.requests.map(r=>r.speakerId).join("")'), 'BBAAAABB');
  assert.deepEqual([app.calls.length, app.live.calls.length], [5, 8]);
  assert.match(await run('batchProgressText.textContent'), /已存檔 2 \/ 2，文字失敗 1/);
  assert.match(await run('batchAudioText.textContent'), /配音成功 8 句，失敗 0/);
  await screen(run, '03-batch-refill');
  proof('03-batch-refill.json', await run('({writes, api:log.api, tts:log.requests, result:batchLog.textContent})'));
});

function checkMarkdown(bytes, rec) {
  const md = bytes.toString('utf8');
  assert.ok(md.includes('編號：' + rec.id));
  assert.match(md, /## 人物對照[\s\S]*指定音色是配音設定。實際錄音.*lesson.json.*recordings/);
  const cast = [...md.matchAll(/^- \*\*([AB]) · (.+)\*\*\n  - 身分：(.+)\n  - 說話方式：(.+)\n  - 指定音色：(.+)（(.+)）$/gm)];
  assert.deepEqual(cast.map(([, speakerId, name, identity, speakingStyle, voiceName, voiceId]) =>
    ({ speakerId, name, identity, speakingStyle, voiceId, voiceName })), rec.speakers);
  const lines = [...md.matchAll(/^(\d+)\. \*\*([AB]) · (.+)\*\*：(.+)$/gm)];
  assert.deepEqual(lines.map(m => m.slice(1)), rec.lesson.dialogue.map((l, i) =>
    [String(i + 1), l.speakerId, l.speaker, l.ja]));
  return lines.map(m => m[2]).join('');
}

test('same-name same-text BBAA and AABB survive disk and actual Markdown downloads from two private libraries', async t => {
  const a = await mock(t, [rawLesson(), rawLesson('AABB')]);
  const b = await fixture(t);
  b.state.key = '';
  assert.notEqual(a.dataDir, b.dataDir);
  const first = await page(t, a);
  await first('jpSpeakersAName.value=jpSpeakersBName.value="空"');
  for (const order of ['BBAA', 'AABB']) {
    await first("press('#btnGenerateTextOnly')");
    const id = await first('currentRecord.id');
    const md = fs.readFileSync(file(a, id, 'lesson.md'));
    assert.equal(checkMarkdown(md, stored(a, id)), order);
    await first("press('#btnFillAll')");
    const rec = stored(a, id);
    assert.equal(Object.keys(rec.recordings).length, 4);
    assert.deepEqual(await first('currentRecord.recordings'), rec.recordings);
    assert.deepEqual(fs.readFileSync(file(a, id, 'lesson.md')), md);
    fs.mkdirSync(file(b, id, 'audio/v3'), { recursive: true });
    for (const name of ['lesson.json', 'lesson.md', ...Object.values(rec.recordings).map(r => r.file)]) {
      fs.copyFileSync(file(a, id, name), file(b, id, name), fs.constants.COPYFILE_EXCL);
    }
    assert.deepEqual(hashes(a, id), hashes(b, id));
    proof('04-' + order + '-lesson.json', fs.readFileSync(file(a, id)));
    proof('04-' + order + '-disk.md', md);
  }
  assert.ok(await first.closePage());
  fs.copyFileSync(index(a), index(b), fs.constants.COPYFILE_EXCL);
  save(b.dataDir, 'old');
  fs.writeFileSync(file(b, 'old', 'lesson.md'), '1. **客（女）**：はい。\n');
  const before = hashes(b, 'old');
  const results = [];
  for (const [site, app] of [['sender', a], ['receiver', b]]) {
    const run = await page(t, app);
    const orders = [];
    for (const { id } of read(index(app)).reverse()) {
      await run('openLessonById("' + id + '")');
      const rec = stored(app, id);
      assert.deepEqual(await run('currentRecord.speakers'), rec.speakers);
      assert.deepEqual(rec.speakers.map(s => s.name), ['空', '空']);
      assert.deepEqual(rec.lesson.dialogue.map(l => l.ja), Array(4).fill('はい。'));
      const disk = fs.readFileSync(file(app, id, 'lesson.md'));
      const download = await run.downloadMarkdown();
      assert.deepEqual(download, disk);
      const order = checkMarkdown(download, rec);
      orders.push(order);
      results.push({ site, id, order, disk: hash(disk), download: hash(download), json: hash(fs.readFileSync(file(app, id))) });
      proof('04-' + order + '-' + site + '.md', download);
      if (site === 'receiver') await screen(run, '04-' + order + '-receiver');
    }
    assert.deepEqual(orders, ['BBAA', 'AABB']);
    if (app === b) {
      await run("openLessonById('old')");
      assert.deepEqual(await run.downloadMarkdown(), fs.readFileSync(file(b, 'old', 'lesson.md')));
      assert.deepEqual(hashes(b, 'old'), before);
    }
    assert.equal(await run('log.requests.length'), 0);
  }
  assert.deepEqual([a.calls.length, a.live.calls.length, b.calls.length, b.live.calls.length], [2, 8, 0, 0]);
  proof('04-downloads.json', { results, oldBefore: before, oldAfter: hashes(b, 'old') });
});

function interceptAudio(base64) {
  const forward = window.fetch;
  const play = HTMLMediaElement.prototype.play;
  window.attempts = 0;
  HTMLMediaElement.prototype.play = function () {
    attempts++;
    return play.call(this);
  };
  window.fault = '';
  window.faultLine = 0;
  window.injected = [];
  const wrong = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  window.fetch = async (url, opts) => {
    const res = await forward(url, opts);
    if (!fault || url !== '/api/tts' || !res.ok || JSON.parse(opts.body).lineIndex !== faultLine) return res;
    const headers = new Headers(res.headers);
    const original = await res.arrayBuffer();
    if (fault === 'header') headers.set('X-TTS-Line', '9');
    const body = fault === 'body' ? wrong : original;
    injected.push({ fault, original: original.byteLength, delivered: body.byteLength,
      headers: Object.fromEntries([...headers].filter(([name]) => name.startsWith('x-tts-') || name.startsWith('content-'))) });
    return new Response(body, { headers });
  };
}
async function watch(run, wrong) {
  await run('(' + watchPlayer.toString() + ')();(' + interceptAudio.toString() + ')("' + wrong.toString('base64') + '")');
}
const info = 'document.querySelector(".recording-info").textContent';
const status = 'jpStatusBanner.textContent';
const counts = '[attempts,log.played,log.errors,log.urls]';

test('single and continuous playback reject equal-size wrong WAV and wrong headers, then recover without overwriting', async t => {
  const app = await mock(t, [rawLesson()]);
  const run = await page(t, app);
  await run("press('#btnGenerateTextOnly')");
  const id = await run('currentRecord.id');
  await run("press('#btnFillAll')");
  const rec = stored(app, id);
  const before = hashes(app, id);
  assert.deepEqual(await run('currentRecord.recordings'), rec.recordings);
  assert.match(await run(info), /Harema.*Live/);
  await run('openLessonById("' + id + '")');
  assert.deepEqual(await run('currentRecord.recordings'), rec.recordings);
  const expected = rec.recordings[0], other = rec.recordings[2];
  const bytes = fs.readFileSync(file(app, id, expected.file));
  const wrong = fs.readFileSync(file(app, id, other.file));
  assert.equal(rec.lesson.dialogue[0].ja, rec.lesson.dialogue[2].ja);
  assert.deepEqual([expected.speakerId, other.speakerId, bytes.length, wrong.length], ['B', 'A', 51884, 51884]);
  assert.deepEqual([hash(bytes), hash(wrong)], [expected.sha256, other.sha256]);
  assert.notEqual(expected.sha256, other.sha256);
  await watch(run, wrong);
  const results = [];
  for (const fault of ['body', 'header']) {
    for (const button of ['.tts-btn', '#btnPlayAll']) {
      const prior = await run('log.requests.length');
      await run('fault="' + fault + '";press("' + button + '")');
      const message = await run(status);
      assert.match(message, fault === 'body' ? /停止.*SHA-256 不符/ : /停止.*來源.*不符/);
      assert.deepEqual(await run(counts), [0, 0, 0, 0]);
      assert.equal(await run('log.requests.length'), prior + 1);
      assert.deepEqual(await run('currentRecord.recordings'), rec.recordings);
      assert.deepEqual(hashes(app, id), before);
      const injected = await run('window.injected.at(-1)');
      assert.deepEqual([injected.original, injected.delivered, injected.headers['x-tts-line'],
        injected.headers['x-tts-lesson'], injected.headers['x-tts-speaker'], injected.headers['x-tts-voice']],
      [51884, 51884, fault === 'body' ? '0' : '9', id, 'B', expected.voiceId]);
      results.push({ button, message, injected, playback: await run(counts) });
    }
    await screen(run, '05-wrong-' + fault);
  }
  await run("fault='body';faultLine=1;press('#btnPlayAll')");
  assert.match(await run(status), /第 2 句.*SHA-256 不符/);
  assert.deepEqual(await run('playedHashes'), [expected.sha256]);
  assert.deepEqual(await run(counts), [1, 1, 0, 0]);
  await run("fault='';press('.tts-btn')");
  await run("press('#btnPlayAll')");
  assert.deepEqual(await run(counts), [6, 6, 0, 0]);
  const played = await run('playedHashes');
  assert.deepEqual(played, [expected.sha256, expected.sha256, ...Object.values(rec.recordings).map(r => r.sha256)]);
  assert.deepEqual(hashes(app, id), before);
  assert.equal(app.live.calls.length, 4);
  proof('05-wav.json', { expected, other, results, played, before, after: hashes(app, id),
    countFields: ['play', 'ended', 'error', 'openObjectURLs'], playback: await run(counts),
    api: await run('log.api'), fakeLive: app.live.calls.length });
});

test('new recording uses published registration on this page, never a digest learned from the returned audio', async t => {
  const app = await mock(t, [rawLesson()]);
  const run = await page(t, app);
  await run("press('#btnGenerateTextOnly')");
  const id = await run('currentRecord.id');
  const wrong = require('../lib/audio').wav(tone(620, 460));
  await watch(run, wrong);
  await run("fault='body';press('.fill-btn')");
  const rec = stored(app, id), before = hashes(app, id);
  assert.notEqual(hash(wrong), rec.recordings[0].sha256);
  assert.match(await run(status), /SHA-256 不符/);
  assert.deepEqual(await run('currentRecord.recordings'), {});
  assert.deepEqual(await run(counts), [0, 0, 0, 0]);
  await run("fault='';press('.fill-btn')");
  assert.deepEqual(await run('currentRecord.recordings'), rec.recordings);
  assert.match(await run(info), /Harema.*Live/);
  await run("fault='body';press('.tts-btn')");
  assert.match(await run(status), /SHA-256 不符/);
  assert.deepEqual(await run(counts), [0, 0, 0, 0]);
  await run("fault='';press('.tts-btn')");
  assert.deepEqual(await run('playedHashes'), [rec.recordings[0].sha256]);
  assert.deepEqual(await run('log.requests.map(r=>r.cache)'), ['MISS', 'HIT', 'HIT', 'HIT']);
  assert.deepEqual(hashes(app, id), before);
  assert.equal(app.live.calls.length, 1);
  proof('05-sync.json', { injected: hash(wrong), published: rec.recordings, displayed: await run('currentRecord.recordings'),
    played: await run('playedHashes'), api: await run('log.api'), fakeLive: app.live.calls.length });
});

test('registered missing file is visibly unavailable, both actions stay at 409, restoring the original allows playback', async t => {
  const app = await mock(t, [rawLesson()]);
  const run = await page(t, app);
  await run("press('#btnGenerateTextOnly')");
  const id = await run('currentRecord.id');
  await run("press('.fill-btn')");
  const rec = stored(app, id), before = hashes(app, id);
  const wav = file(app, id, rec.recordings[0].file);
  const moved = path.join(app.dataDir, 'held.wav');
  fs.renameSync(wav, moved);
  const absent = hashes(app, id);
  await run("press('.tts-btn')");
  assert.match(await run(info), /缺檔.*無法播放.*還原/);
  assert.deepEqual(await run('currentRecord.unavailableRecordings'), [0]);
  await run('openLessonById("' + id + '")');
  const opened = await run(info);
  assert.match(opened, /缺檔.*無法播放.*還原/);
  assert.deepEqual(await run('currentRecord.unavailableRecordings'), [0]);
  assert.equal(Object.hasOwn(stored(app, id), 'unavailableRecordings'), false);
  const messages = [];
  for (const button of ['.tts-btn', '.fill-btn']) {
    await run('press("' + button + '")');
    messages.push(await run(status));
    assert.match(messages.at(-1), /已停止.*缺檔.*核對或還原/);
    assert.doesNotMatch(messages.at(-1), /移出|再明確補配/);
    assert.deepEqual(hashes(app, id), absent);
  }
  assert.equal(await run('log.played'), 0);
  await screen(run, '06-missing');
  fs.writeFileSync(wav, Buffer.alloc(51884));
  await run("press('.fill-btn')");
  assert.match(await run(status), /核對或還原/);
  assert.deepEqual(fs.readFileSync(wav), Buffer.alloc(51884));
  fs.unlinkSync(wav);
  fs.renameSync(moved, wav);
  await run("press('.tts-btn')");
  assert.deepEqual(await run('log.requests.map(r=>r.status)'), [200, 409, 409, 409, 409, 200]);
  assert.deepEqual(await run('currentRecord.unavailableRecordings'), []);
  assert.match(await run(info), /Harema.*Live/);
  assert.deepEqual([await run('log.played'), app.live.calls.length], [1, 1]);
  assert.deepEqual(hashes(app, id), before);
  await screen(run, '06-restored');
  proof('06-missing.json', { opened, messages, before, absent, restored: hashes(app, id),
    status: await run('log.requests.map(r=>[r.generate||false,r.status,r.cache])'), ended: await run('log.played'), fakeLive: app.live.calls.length });
});

test('interrupted registration preserves JSON and relinks on explicit confirmation without another synthesis', async t => {
  const app = await mock(t, [rawLesson()]);
  const run = await page(t, app);
  await run("press('#btnGenerateTextOnly')");
  const id = await run('currentRecord.id');
  const before = hashes(app, id);
  const rename = fs.renameSync;
  const error = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === file(app, id)) throw new Error('synthetic metadata write interruption');
    return rename(from, to);
  });
  try { await run("press('.fill-btn')"); } finally { error.mock.restore(); }
  const pending = hashes(app, id);
  assert.equal(pending['lesson.json'], before['lesson.json']);
  assert.equal(pending['lesson.md'], before['lesson.md']);
  const wav = Object.keys(pending).filter(name => name.endsWith('.wav'));
  assert.equal(wav.length, 1);
  await run("press('.tts-btn')");
  assert.match(await run(status), /尚未登錄.*重新連結/);
  assert.deepEqual(hashes(app, id), pending);
  assert.deepEqual(await run('currentRecord.recordings'), {});
  await run("press('.fill-btn')");
  const rec = stored(app, id);
  assert.deepEqual(await run('currentRecord.recordings'), rec.recordings);
  assert.equal(rec.recordings[0].sha256, pending[wav[0]]);
  assert.match(await run(info), /Harema.*Live/);
  await run("press('.tts-btn')");
  const responses = await run('log.requests.map(r=>[r.status,r.cache])');
  assert.deepEqual(responses, [[500, null], [409, null], [200, 'HIT'], [200, 'HIT']]);
  assert.deepEqual([await run('log.played'), app.live.calls.length], [1, 1]);
  await screen(run, '07-relinked');
  proof('07-relinked.json', { before, pending, after: hashes(app, id), responses, recording: rec.recordings[0],
    ended: await run('log.played'), fakeLive: app.live.calls.length });
});

test('delayed success and failure keep the next draft editable, swapping is local and the next lesson uses it', async t => {
  const app = await mock(t, [rawLesson(), conflicts[0], rawLesson('AABB')]);
  const run = await page(t, app);
  const snapshots = [];
  for (const [button, name, voice] of [['btnGenerateTextOnly', '小雪', 'ash'], ['btnGenerateAll', '楓', 'nova']]) {
    const submitted = await run('speakerEditor.read()');
    await run('window.hold=true;window.release=null;' + button + '.click();until(()=>!!window.release,"hold")');
    const before = await run('log.api.length');
    assert.equal(await run('jpSpeakersAName.disabled || jpSpeakersBVoiceId.disabled || document.querySelector("#jpSpeakers .swap-voices").disabled'), false);
    await run('jpSpeakersAName.value="' + name + '";jpSpeakersBVoiceId.value="' + voice + '";' +
      'jpSpeakersBVoiceId.dispatchEvent(new Event("change",{bubbles:true}));document.querySelector("#jpSpeakers .swap-voices").click()');
    const draft = await run('speakerEditor.read()');
    assert.deepEqual([draft[0].name, draft[0].voiceId], [name, voice]);
    const edits = await run('log.api.length') - before;
    assert.equal(edits, 0);
    await run('hold=false;release();until(()=>!btnGenerateTextOnly.disabled&&!btnGenerateAll.disabled,"release")');
    assert.deepEqual(await run('speakerEditor.read()'), draft);
    const row = await run('writes.at(-1)');
    if (button === 'btnGenerateTextOnly') {
      assert.equal(row.status, 200);
      assert.deepEqual(stored(app, row.id).speakers, submitted);
      assert.deepEqual(await run('currentRecord.speakers'), submitted);
    } else {
      rejected(row);
      assert.match(await run('jpStatusBanner.textContent'), /speakerId 重複/);
      assert.equal(read(index(app)).length, 1);
      assert.deepEqual(await run('currentRecord.speakers'), snapshots[0].submitted);
    }
    snapshots.push({ submitted, draft, edits, row, restored: await run('speakerEditor.read()') });
    await screen(run, '08-draft-' + row.status);
  }
  const next = snapshots.at(-1).draft;
  await run("press('#btnGenerateTextOnly')");
  const final = stored(app, await run('currentRecord.id'));
  assert.deepEqual(final.speakers, next);
  assert.deepEqual(await run('currentRecord.speakers'), next);
  assert.deepEqual([read(index(app)).length, app.calls.length, app.live.calls.length], [2, 3, 0]);
  assert.ok(app.calls[1].data.messages[1].content.includes('小雪'));
  assert.ok(app.calls[2].data.messages[1].content.includes('楓'));
  proof('08-drafts.json', { snapshots, next: final.speakers, api: await run('log.api') });
});
