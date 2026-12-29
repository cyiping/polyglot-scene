'use strict';

// Run only against the pinned baseline's two source files. No user data,
// settings, existing processes or partially staged working files are read.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const { scratch, save, bind, mp3 } = require('./support');
const { browser } = require('./browser');

const base = '5a821a3a9ee3d5c0fe81ca916da94d5dec32f18c';
const repo = path.resolve(__dirname, '..');
const source = file => execFileSync('git', ['-c', 'safe.directory=' + repo.replaceAll('\\','/'),
  '-C', repo, 'show', base + ':' + file], { encoding: 'utf8' });

test('baseline evidence for stale favorites, role switch and invalid MP3', async t => {
  const dir = scratch(t);
  fs.mkdirSync(path.join(dir, 'public'));
  fs.writeFileSync(path.join(dir, 'public', 'index.html'), source('public/index.html'));
  const valid = mp3(), bad = Buffer.from('ID3 truncated data');
  let server, calls = 0;
  vm.runInNewContext(source('server.js'), {
    __dirname: dir, console: { log() {}, error() {} }, process: { env: { OPENAI_API_KEY: 'synthetic' } },
    URL, Buffer, fetch: async (url, options) => {
      assert.ok(url.endsWith('/audio/speech'));
      calls++;
      const body = JSON.parse(options.body);
      return new Response(body.input === 'こわれた。' ? bad : valid, { headers: { 'Content-Type':'audio/mpeg' } });
    },
    require(name) {
      if (name === 'http') return { createServer(handler) { server = http.createServer(handler); return { listen() {} }; } };
      if (!['path', 'fs', 'crypto'].includes(name)) throw new Error('Unexpected module');
      return require(name);
    },
  });
  const origin = await bind(t, server);
  const data = path.join(dir, 'data');
  save(data, 'A', ['きのう。']);
  save(data, 'B', ['あした。']);
  save(data, 'C', ['こわれた。']);
  const run = await browser(t, origin);
  await run(`(async () => {
    await openLessonById('A');
    window.holdSave = true;
    btnFavCurrent.click();
    await until(() => window.releaseSave, 'favorite');
    await openLessonById('B');
    releaseSave();
    await until(() => currentRecord.id === 'A', 'late A replaces B');
    document.querySelector('#btnPlayAll').click();
    await until(() => log.requests.length && !btnPlayAll.disabled, 'late playback');
  })()`);
  const stale = await run('[jpStatId.textContent,document.querySelector(".ja-line").textContent,currentRecord.id,log.requests[0].text]');
  assert.deepEqual(stale, ['B','あした。','A','きのう。']);
  console.log('BASE delayed-save', JSON.stringify({ base, stale, calls, played: await run('log.played') }));
  await run(`(async () => {
    await openLessonById('B');
    btnFavCurrent.click();
    await until(() => currentRecord.favorite, 'favorite on');
    btnFavCurrent.click();
    await until(() => !currentRecord.favorite, 'favorite off');
    document.querySelector('.gender-btn').click();
    await press('.tts-btn');
    btnPlayAll.click();
    await until(() => log.requests.length >= 3 && !btnPlayAll.disabled, 'switch');
  })()`);
  const role = await run('[document.querySelector(".gender-btn").className,currentRecord.lesson.dialogue[0].gender,log.requests.slice(1).map(r=>[r.gender,r.used])]');
  assert.deepEqual(role, ['gender-btn male','female',[['male','onyx'],['female','shimmer']]]);
  console.log('BASE favorite-then-switch', JSON.stringify({ role, calls, played: await run('log.played') }));
  const fail = () => fetch(origin + '/api/tts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lessonId: 'C', lineIndex: 0, text: 'こわれた。' }),
  });
  const before = calls, received = [];
  for (let i = 0; i < 2; i++) {
    const res = await fail();
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), bad);
    received.push([res.status,res.headers.get('X-TTS-Cache')]);
  }
  assert.deepEqual(received, [[200,'MISS'],[200,'HIT']]);
  assert.equal(calls - before, 1);
  console.log('BASE truncatedProvider', JSON.stringify({ bytes: bad.length, received, upstream: calls - before }));
});
