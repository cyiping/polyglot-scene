'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixture, save, legacyPath, mp3, indexedMp3, caption, delta, tone } = require('./support');
const { pairedSample: sample } = require('../tests/fixtures');
const { browser } = require('./browser');

test('delayed-save, favorite-then-switch, manual voice, actual player and cache', async t => {
  const valid = mp3();
  const { origin, dataDir, state, live, calls } = await fixture(t, {
    fetch: () => new Response(valid, { headers: { 'Content-Type': 'audio/mpeg' } }),
  });
  save(dataDir, 'A', ['きのう。']);
  save(dataDir, 'B', ['あした。']);
  fs.writeFileSync(legacyPath(dataDir, 'B', 'あした。'), valid);
  const run = await browser(t, origin);
  assert.deepEqual(await run('chosenVoices()'), { male: 'shida', female: 'harema' });
  await run(`(async () => {
    await openLessonById('A');
    window.oldButton = document.querySelector('.fill-btn');
    window.holdSave = true;
    btnFavCurrent.click();
    await until(() => window.releaseSave, 'delayed A');
    await openLessonById('B');
    releaseSave();
    await until(() => !holdSave, 'release A');
    oldButton.click();
    await press('.fill-btn');
  })()`);
  assert.equal(live.calls.length + calls.length, 0);
  const snapshot = () => run(`[jpStatId.textContent, currentRecord.id, recordVersion, currentRecord.lesson.dialogue[0].ja,
    document.querySelector('.ja-line').textContent, document.querySelector('.gender-btn').className,
    currentRecord.lesson.dialogue[0].gender]`);
  const display = await snapshot();
  assert.deepEqual(display, ['B', 'B', 2, 'あした。', 'あした。', 'gender-btn female', 'female']);
  assert.equal((await run('log.requests')).length, 0);
  assert.match(await run('log.confirms.at(-1)'), /B[^]*あした。/);
  await run("allow = true; press('.fill-btn')");
  assert.equal(live.calls.length, 1);
  assert.equal(live.calls[0].text, 'あした。');
  const first = await run('log.requests[0]');
  assert.deepEqual([first.lessonId, first.lineIndex, first.text, first.used], ['B', 0, 'あした。', 'harema']);
  console.log('delayed-save', JSON.stringify({ display, cancelledCalls: 0, sent: [first.lessonId, 0, first.text, first.used] }));
  for (const sel of ['.tts-btn', '#btnFavCurrent', '#btnFavCurrent', '.gender-btn', '.tts-btn', '#btnPlayAll']) {
    await run("press('" + sel + "')");
  }
  assert.deepEqual((await snapshot()).slice(-2), ['gender-btn male', 'male']);
  assert.match(await run('jpStatusBanner.textContent'), /沒有這個音色/);
  assert.deepEqual(await run('log.requests.slice(-2).map(r => [r.gender,r.voice,r.status])'),
    [['male', 'shida', 404], ['male', 'shida', 404]]);
  assert.equal(await run('log.played'), 1);
  for (const sel of ['.fill-btn', '.tts-btn', '#btnPlayAll', '.gender-btn', '#btnPlayAll']) {
    await run("press('" + sel + "')");
  }
  assert.deepEqual(await run('log.requests.slice(-4).map(r => [r.gender,r.used,r.cache])'),
    [['male', 'shida', 'MISS'], ['male', 'shida', 'HIT'], ['male', 'shida', 'HIT'], ['female', 'harema', 'HIT']]);
  await run("jpFemaleVoice.value = 'nova'; press('.fill-btn')");
  state.key = '';
  await run("press('.tts-btn')");
  await run("press('.legacy-btn')");
  assert.equal(live.calls.length, 2);
  assert.equal(calls.length, 1);
  assert.deepEqual(await run('[log.played,log.errors,log.urls]'), [6, 0, 0]);
  assert.deepEqual(await run('log.requests.slice(-2).map(r=>[r.used,r.cache])'), [['nova','HIT'],['shimmer','LEGACY']]);
  console.log('favorite-then-switch', JSON.stringify(await run('({played:log.played, requests:log.requests.map(r=>[r.gender,r.voice,r.status,r.cache]), urls:log.urls})')));
});

test('middle-broken, changed selection, stop, stale same-ID action and full replay', async t => {
  const { dataDir, origin, live, calls, state } = await fixture(t);
  save(dataDir);
  const run = await browser(t, origin);
  await run(`(async () => {
    await openLessonById('B');
    window.staleButton = document.querySelector('.fill-btn');
    await openLessonById('B');
    allow = true;
    staleButton.click();
    const oldConfirm = window.confirm;
    window.confirm = () => { jpFemaleVoice.value = 'nova'; return true; };
    await press('.fill-btn');
    window.confirm = oldConfirm;
    jpFemaleVoice.value = 'harema';
  })()`);
  assert.equal(live.calls.length + calls.length, 0);
  assert.match(await run('jpStatusBanner.textContent'), /已變更/);
  await run("press('#btnFillAll')");
  assert.deepEqual(live.calls.map(c => c.session.audio.output.voice), ['harema', 'shida', 'harema']);
  const fileDir = path.join(dataDir, 'lessons', 'B', 'audio', 'v2');
  const middle = fs.readdirSync(fileDir).find(f => {
    const spec = { provider: 'openai-live', model: 'gpt-live-1.2', voice: 'shida', language: 'ja', gender: 'male', text: 'はい。' };
    return f.startsWith(require('node:crypto').createHash('sha256').update('v2-pcm24-1').update(JSON.stringify(spec)).digest('hex'));
  });
  const file = path.join(fileDir, middle);
  const retained = fs.readFileSync(file);
  const bad = Buffer.from('ID3 truncated data');
  fs.writeFileSync(file, bad);
  state.key = '';
  await run("log.requests=[]; press('#btnPlayAll')");
  assert.deepEqual(await run('log.requests.map(r=>[r.lineIndex,r.status])'), [[0,200],[1,409]]);
  assert.deepEqual(await run('[log.played,log.urls]'), [1,0]);
  assert.match(await run('jpStatusBanner.textContent'), /損壞/);
  assert.deepEqual(fs.readFileSync(file), bad);
  console.log('middle-broken', JSON.stringify(await run('({played:log.played,status:log.requests.map(r=>r.status),urls:log.urls})')));
  fs.writeFileSync(file, retained);
  await run(`(async () => {
    log.requests = [];
    document.querySelector('#btnPlayAll').click();
    await until(() => log.urls === 1, 'start');
    jpMaleVoice.value = 'ash';
    jpMaleVoice.dispatchEvent(new Event('change'));
    await until(() => log.urls === 0, 'voice stop');
    jpMaleVoice.value = 'shida';
    document.querySelector('#btnPlayAll').click();
    await until(() => log.urls === 1, 'start');
    document.querySelector('#btnStopAudio').click();
    await until(() => log.urls === 0, 'button stop');
  })()`);
  assert.deepEqual(await run('log.requests.map(r=>r.lineIndex)'), [0,0]);
  await run("log.requests=[]; press('#btnPlayAll')");
  assert.deepEqual(await run('log.requests.map(r=>r.used)'), ['harema','shida','harema']);
  assert.deepEqual(await run('[log.played,log.urls]'), [4,0]);
  assert.equal(live.calls.length, 3);
  assert.equal(calls.length, 0);
});

test('batch: cancel, optional audio, failed lesson count, explicit replacement, bad middle MP3 and Live defaults', async t => {
  const { short } = indexedMp3();
  let plans = 0, lessons = 0, failNext = true, answer, speech = 0;
  const { origin, calls, live } = await fixture(t, {
    fetch: (url, data) => {
      if (url.endsWith('audio/speech')) {
        speech++;
        return new Response(answer, { headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(answer.length) } });
      }
      assert.ok(url.endsWith('chat/completions'));
      let result;
      if (data.messages[0].content.includes('topics')) {
        plans++;
        result = { topics: [1, 2, 3].map(i => 'topic-' + plans + '-' + i) };
      } else {
        lessons++;
        if (failNext) {
          failNext = false;
          return Response.json({ error: {} }, { status: 400 });
        }
        result = sample('N1', 4);
        result.dialogue.forEach((line, i) => {
          line.speakerId = i === 1 ? 'A' : 'B';
          delete line.speaker;
        });
      }
      return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] });
    },
  });
  const run = await browser(t, origin);
  await run("switchTab('batch'); batchLevel.value=jpLevels.get('N1'); jpTurns.value='4'; batchCount.value='3'; batchGenImage.checked=false; batchGenAudio.checked");
  assert.equal(await run('batchGenAudio.checked'), false);
  await run("batchGenAudio.checked=true; press('#btnStartBatch')");
  assert.equal(calls.length + live.calls.length, 0);
  await run("batchGenAudio.checked=false; allow=true; press('#btnStartBatch')");
  assert.deepEqual([plans, lessons, live.calls.length, speech], [2,4,0,0]);
  const saved = await run('batchProgressText.textContent');
  assert.match(saved, /已存檔 3 \/ 3，文字失敗 1 則/);
  console.log('oneLessonFailed', JSON.stringify({ plans, lessons, saved }));
  for (answer of [Buffer.from('ID3 truncated data'), short]) {
    const before = live.calls.length, attempts = speech;
    await run("batchGenAudio.checked=true; batchSpeakersAVoiceId.value='ash'; press('#btnStartBatch')");
    assert.deepEqual([live.calls.length - before, speech - attempts], [9,3]);
    const status = await run('batchAudioText.textContent');
    assert.match(status, /配音成功 9 句，失敗 3 句/);
    assert.equal((await run('batchLog.textContent')).split('配音成功 3 句，失敗 1 句').length, 4);
    console.log('badMp3', JSON.stringify({ bytes: answer.length, live: live.calls.length - before, speech: speech - attempts, status }));
  }
  await run("batchSpeakersAVoiceId.value='shida'; press('#btnStartBatch')");
  assert.equal(live.calls.length, 30);
  assert.equal(speech, 6);
  assert.deepEqual(live.calls.slice(-4).map(c => c.session.audio.output.voice), ['harema','shida','harema','harema']);
  assert.match(await run('batchAudioText.textContent'), /配音成功 12 句，失敗 0 句/);
  console.log('Live batch', await run('batchAudioText.textContent'));
});

test('single generation double click, HTTP permission stop, explicit retry and player failure cleanup', async t => {
  let allowed = false;
  const { dataDir, origin, live, calls } = await fixture(t, {
    events: { output(c) {
      if (!allowed) return c.emit({ type: 'error', error: { code: 'permission_denied', message: 'must_not_echo' } });
      c.emit(caption(c.text));
      c.emit(delta(tone()));
    } },
  });
  save(dataDir);
  const run = await browser(t, origin);
  await run(`(async () => {
    await openLessonById('B');
    allow = true;
    const fill = document.querySelector('#btnFillAll');
    fill.click();
    fill.click();
    await until(() => !fill.disabled, 'permission');
  })()`);
  assert.equal(live.calls.length, 1);
  assert.equal(calls.length, 0);
  assert.deepEqual(await run('[log.confirms.length,log.requests.length,log.requests[0].status]'), [1,1,403]);
  assert.match(await run('jpStatusBanner.textContent'), /權限/);
  assert.doesNotMatch(await run('jpStatusBanner.textContent'), /must_not_echo/);
  allowed = true;
  await run("press('.fill-btn')");
  assert.equal(live.calls.length, 2);
  await run(`(async () => {
    log.requests=[];
    HTMLMediaElement.prototype.play = function () {
      queueMicrotask(() => this.dispatchEvent(new Event('error')));
      return Promise.resolve();
    };
    await press('#btnPlayAll');
  })()`);
  assert.deepEqual(await run('[log.played, log.urls, log.requests.length]'), [0,0,1]);
  assert.match(await run('jpStatusBanner.textContent'), /無法解碼/);
  assert.equal(live.calls.length, 2);
});
