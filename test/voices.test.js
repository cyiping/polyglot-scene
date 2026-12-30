'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { fixture, save, legacyPath, mp3, caption, delta, tone } = require('./support');
const { browser } = require('./browser');
const { sample } = require('../tests/fixtures');

const hash = (...parts) => parts.reduce((h, p) => h.update(p), createHash('sha256')).digest('hex');

// Check the on-disk key independently of the route and browser headers.
function recording(dir, id, text, gender, voice) {
  const live = voice === 'shida' || voice === 'harema';
  const spec = {
    provider: live ? 'openai-live' : 'openai-speech', model: live ? 'gpt-live-1.2' : 'gpt-4o-mini-tts',
    voice, language: 'ja', gender, text,
  };
  const key = hash('v2-pcm24-1', JSON.stringify(spec));
  const folder = path.join(dir, 'lessons', id, 'audio', 'v2');
  const files = fs.readdirSync(folder).filter(f => f.startsWith(key + '.'));
  assert.equal(files.length, 1);
  const bytes = fs.readFileSync(path.join(folder, files[0]));
  assert.equal(files[0], key + '.' + hash(key, bytes) + '.wav');
  return { key, sha: hash(bytes) };
}

function watchPlayer() {
  const make = URL.createObjectURL;
  const del = URL.revokeObjectURL;
  const play = HTMLMediaElement.prototype.play;
  const blobs = new Map();
  window.playedHashes = [];
  URL.createObjectURL = b => {
    const url = make(b);
    blobs.set(url, b);
    return url;
  };
  URL.revokeObjectURL = url => { blobs.delete(url); del(url); };
  HTMLMediaElement.prototype.play = async function () {
    const data = await blobs.get(this.src).arrayBuffer();
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    playedHashes.push(Array.from(bytes, x => x.toString(16).padStart(2, '0')).join(''));
    return play.call(this);
  };
}

test('old Japanese settings, legacy MP3, current Live and explicit onyx/shimmer stay separate', async t => {
  const voices = ['onyx', 'shimmer'], defaults = ['shida', 'harema'];
  const old = [mp3(tone(420, 240)), mp3(tone(560, 210))];
  const manual = [mp3(tone(520, 300)), mp3(tone(680, 240))];
  const { origin, dataDir, state, post, live, calls } = await fixture(t, {
    fetch(url, body) {
      assert.ok(url.endsWith('/audio/speech'));
      assert.equal(body.model, 'gpt-4o-mini-tts');
      assert.ok(voices.includes(body.voice));
      return new Response(manual[voices.indexOf(body.voice)], { headers: { 'Content-Type': 'audio/mpeg' } });
    },
    events: { output(c) {
      c.emit(caption(c.text));
      c.emit(delta(tone(c.session.audio.output.voice === 'shida' ? 620 : 740)));
    } },
  });
  const record = save(dataDir, 'old', ['あした。', 'きのう。']);
  const pair = { maleVoice: 'onyx', femaleVoice: 'shimmer' };
  Object.assign(record, pair);
  const lines = record.lesson.dialogue;
  const legacy = lines.map((line, i) => {
    Object.assign(line, { speaker: ['健太', '美咲'][i], gender: ['male', 'female'][i] });
    const file = legacyPath(dataDir, 'old', line.ja, voices[i], i);
    fs.writeFileSync(file, old[i]);
    return file;
  });
  const file = path.join(dataDir, 'lessons', 'old', 'lesson.json');
  fs.writeFileSync(file, JSON.stringify(record));
  state.key = '';
  const run = await browser(t, origin);
  await run('(' + watchPlayer.toString() + ')()');
  await run("openLessonById('old')");
  const tags = () => run("Array.from(document.querySelectorAll('.gender-btn'), b=>b.textContent)");
  assert.deepEqual(await tags(), ['👨 男聲 · Shida', '👩 女聲 · Harema']);
  assert.deepEqual(await run("Array.from(document.querySelectorAll('.legacy-btn'), b=>b.textContent)"),
    ['舊錄音 · onyx', '舊錄音 · shimmer']);
  await run("press('#btnPlayAll')");
  for (const i of [0, 1]) {
    const missing = await post({ ...pair, lessonId: 'old', lineIndex: i });
    assert.equal((await missing.json()).code, 'missing');
    await run("press('.dialogue-item:nth-child(" + (i + 1) + ") .legacy-btn')");
  }
  assert.deepEqual(await run('log.requests.map(r=>[r.voice,r.status,r.cache])'),
    [['shida',404,null],['onyx',200,'LEGACY'],['shimmer',200,'LEGACY']]);
  assert.deepEqual(await run('playedHashes'), old.map(bytes => hash(bytes)));
  assert.equal(live.calls.length + calls.length, 0);

  state.key = 'offline';
  await run("allow=true; press('#btnFillAll')");
  assert.deepEqual(live.calls.map(c => [c.session.model, c.session.audio.output.voice, c.text]),
    lines.map((line, i) => ['gpt-live-1.2', defaults[i], line.ja]));
  const saved = lines.map((line, i) => recording(dataDir, 'old', line.ja, line.gender, defaults[i]));
  for (const i of [0, 1]) {
    const hit = await post({ ...pair, lessonId: 'old', lineIndex: i });
    assert.equal(hit.headers.get('X-TTS-Voice'), defaults[i]);
    assert.equal(hash(Buffer.from(await hit.arrayBuffer())), saved[i].sha);
  }
  await run("press('#btnPlayAll')");
  await run(`jpMaleVoice.value='onyx'; jpFemaleVoice.value='shimmer';
    [jpMaleVoice,jpFemaleVoice].forEach(e=>e.dispatchEvent(new Event('change')));`);
  assert.deepEqual(await tags(), ['👨 男聲 · onyx', '👩 女聲 · shimmer']);
  await run("press('#btnPlayAll')");
  assert.equal(await run('log.requests.at(-1).status'), 404);
  assert.equal(calls.length, 0);
  await run("press('#btnFillAll')");
  const chosen = lines.map((line, i) => recording(dataDir, 'old', line.ja, line.gender, voices[i]));
  assert.equal(new Set([...chosen,...saved].map(x=>x.key)).size, 4);
  assert.deepEqual(calls.map(c => [c.data.input, c.data.voice]), lines.map((line,i) => [line.ja, voices[i]]));
  state.key = '';
  await run("openLessonById('old')");
  await run("press('#btnPlayAll')");
  await run("press('#btnPlayAll')");
  assert.deepEqual(await run('playedHashes'), [...old.map(bytes => hash(bytes)), ...[...saved,...chosen,...chosen].map(x=>x.sha)]);
  assert.deepEqual(await run('[log.played,log.urls,log.errors]'), [8,0,0]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), record);
  legacy.forEach((f,i) => assert.deepEqual(fs.readFileSync(f), old[i]));
  assert.deepEqual([live.calls.length,calls.length], [2,2]);
  console.log('old/new', JSON.stringify({ saved, chosen,
    requests: await run('log.requests.map(r=>[r.lineIndex,r.voice,r.status,r.providerUsed,r.modelUsed,r.cache])'),
    ended: await run('log.played'), played: await run('playedHashes') }));
});

test('N5 through N1 batch preloads exactly the confirmed voices, no charge on replay or permission fallback', async t => {
  let level, denied = false;
  const { dataDir, origin, live, calls, state } = await fixture(t, {
    fetch(url, data) {
      assert.ok(url.endsWith('/chat/completions'));
      const result = data.messages[0].content.includes('topics') ? { topics: ['a','b','c'] } : sample(level, 4);
      return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] });
    },
    events: { start(c) {
      if (denied) c.emit({ type: 'error', error: { code: 'permission_denied' } });
      else c.emit({ type: 'session.started', session: c.session });
    } },
  });
  const run = await browser(t, origin);
  await run("switchTab('batch'); batchCount.value='3'; jpTurns.value='4'; batchGenImage.checked=false; batchGenAudio.checked=true; allow=true");
  for (level of ['N5','N4','N3','N2','N1']) {
    const before = live.calls.length;
    await run("batchLevel.value=jpLevels.get('" + level + "'); press('#btnStartBatch')");
    assert.equal(await run('batchAudioText.textContent'), '配音成功 12 句，失敗 0 句');
    const data = JSON.parse(fs.readFileSync(path.join(dataDir, 'index.json')));
    const expected = [];
    for (const { id, levelCode } of data.slice(0,3).reverse()) {
      assert.equal(levelCode, level);
      const rec = JSON.parse(fs.readFileSync(path.join(dataDir, 'lessons', id, 'lesson.json')));
      for (const { gender, ja } of rec.lesson.dialogue) {
        const voice = gender === 'male' ? 'shida' : 'harema';
        expected.push(['gpt-live-1.2', voice, ja]);
        recording(dataDir, id, ja, gender, voice);
      }
    }
    assert.equal(expected.length, 12);
    assert.deepEqual(live.calls.slice(before).map(c=>[c.session.model,c.session.audio.output.voice,c.text]), expected);
    console.log('batch',level,expected.map(x=>x[1]).join(','),await run('batchAudioText.textContent'));
    if (level === 'N1') {
      state.key = '';
      await run("openLessonById('" + data[0].id + "')");
      await run("press('#btnPlayAll')");
      assert.deepEqual(await run('log.requests.slice(-4).map(r=>[r.used,r.cache])'), expected.slice(-4).map(x=>[x[1],'HIT']));
      assert.deepEqual(await run('[log.played,log.urls,log.errors]'), [4,0,0]);
      state.key = 'offline';
    }
  }
  assert.equal(live.calls.length, 60);
  denied = true;
  const count = calls.length;
  await run("switchTab('batch'); press('#btnStartBatch')");
  assert.equal(calls.length - count, 2);
  assert.equal(live.calls.length, 61);
  assert.match(await run('batchProgressText.textContent'), /已停止.*已存檔 1 \/ 3/);
  assert.match(await run('batchAudioText.textContent'), /配音成功 0 句，失敗 1 句，未處理 3 句/);
  assert.ok(calls.every(c => c.url.endsWith('/chat/completions')));
  assert.ok(live.calls.every(c=>c.destroyed===1));
});
