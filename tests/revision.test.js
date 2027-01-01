const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { sandbox, until } = require('./offline');
const { pairedSample, sample } = require('./fixtures');

const levels = ['N5', 'N4', 'N3', 'N2', 'N1', '商業敬語'];
const legacy = [
  ['missing', {}, ''],
  ['empty', { level: '' }, ''],
  ['spaces', { level: '　 ', levelCode: null }, ''],
  ['mixed', { level: 'N2/N1' }, ''],
  ['conflict', { level: 'N1', levelCode: 'N4' }, ''],
  ['unknown', { level: 'N10' }, ''],
  ['badcode', { level: 'N1', levelCode: '錯碼' }, ''],
  ['old', { level: 'N3（舊版）' }, 'N3'],
  ['work', { level: '職場敬語' }, '商業敬語'],
  ['business', { level: '商業敬語（職場）' }, '商業敬語'],
  ['code', { levelCode: 'N2' }, 'N2'],
  ['normal', { level: 'N1（高階語用）', levelCode: 'N1' }, 'N1'],
];
const fields = (obj) => Object.fromEntries(Object.entries(obj).filter(([key]) => ['level','levelCode'].includes(key)));
const digest = (text) => createHash('sha256').update(text).digest('hex');
const log = (type, result) => console.log(type, JSON.stringify(result));

test('舊教材唯讀、修改、重啟與下載', async (t) => {
  const { dir, api, chrome, restart, calls } = await sandbox(t);
  const root = path.join(dir, 'data');
  const file = (id, name) => path.join(root, 'lessons', id, 'lesson.' + name);
  const index = path.join(root, 'index.json');
  const read = (name) => JSON.parse(fs.readFileSync(name, 'utf8'));
  const record = (id) => read(file(id, 'json'));
  const indexed = (id) => read(index).find((item) => item.id === id);
  const originals = legacy.map(([id, level]) => ({
    id, ...level, scenario: '離線舊課' + id, favorite: false, createdAt: '2026-01-01', turns: 4,
    lesson: { ...sample('N1', 4), title_zh: id },
  }));
  for (const rec of originals) {
    fs.mkdirSync(path.dirname(file(rec.id, 'json')));
    fs.writeFileSync(file(rec.id, 'json'), JSON.stringify(rec, null, 2));
    fs.writeFileSync(file(rec.id, 'md'), '# 離線原件 ' + rec.id);
  }
  fs.writeFileSync(index, JSON.stringify(originals.map(({ lesson, ...rest }) => ({ ...rest, title_zh: lesson.title_zh }))));
  function hashes() {
    return Object.fromEntries([index, ...legacy.flatMap(([id]) => [file(id,'json'), file(id,'md')])]
      .map((name) => [path.relative(root, name), digest(fs.readFileSync(name))]));
  }

  const { run, wait, open, download } = await chrome();
  async function library() {
    await wait(`navLibCount.textContent === '${legacy.length}'`);
    const { counts } = await api('/api/lessons');
    const filters = {};
    await run('libSearch.value=""; libLevelFilter.value="ALL"; loadLibrary()');
    for (const code of ['ALL', ...levels]) {
      filters[code] = await run(`libLevelFilter.value='${code}'; libLevelFilter.dispatchEvent(new Event('input'));
        [...document.querySelectorAll('.lib-title-zh')].map(el => el.textContent).sort()`);
    }
    return { counts, filters };
  }
  async function visit(id) {
    await run(`jpLevel.value='N5（入門基礎）'; document.querySelector('[data-tab="library"]').click(); libLevelFilter.value='ALL';
      libSearch.value='離線舊課${id}'; libSearch.dispatchEvent(new Event('input'));
      document.querySelector('.lib-actions button').click()`);
    await wait(`jpStatId.textContent === '${id}'`);
    return run(`({ value: jpLevel.value.split('（')[0], title: jpTitleZh.textContent, banner: jpStatusBanner.textContent,
      pill: document.querySelector('.level-pill').textContent })`);
  }

  const before = hashes();
  const first = await library();
  const seen = {};
  for (const [id] of legacy) {
    seen[id] = await visit(id);
    assert.equal(await download(), '# 離線原件 ' + id);
  }
  log('READ', { first, seen, before, after: hashes() });
  assert.deepEqual(hashes(), before);

  // 阻擋退修前版本誤送的請求，獨立計算未選級即嘗試生成的次數。
  await run(`const original = window.fetch.bind(window); window.attempts = [];
    window.fetch = (url, init) => {
      if (url !== '/api/jp-lesson') return original(url, init);
      attempts.push(JSON.parse(init.body).level);
      return Promise.resolve(Response.json({error: '僅記錄請求'}, { status: 400 }));
    }`);
  for (const [i, [id, initial, wanted]] of legacy.entries()) {
    await t.test('舊課 ' + id, async () => {
      const selected = await visit(id);
      assert.deepEqual(fields(await api('/api/lessons/' + id)), initial);
      const count = await run('attempts.length');
      if (!wanted) {
        for (const btn of ['btnGenerateTextOnly', 'btnGenerateAll']) {
          await run(btn + '.click()');
          await wait('!btnGenerateTextOnly.disabled');
        }
      }
      const attempted = await run(`attempts.slice(${count})`);
      const states = [];
      for (const favorite of [true, false, true, false]) {
        await run('btnFavCurrent.click()');
        await wait(`currentRecord.favorite === ${favorite}`);
        const stored = record(id);
        const item = indexed(id);
        assert.equal(item.favorite, favorite);
        states.push({ favorite: stored.favorite, level: fields(stored), index: fields(item),
          changed: Object.keys({ ...stored, ...originals[i] }).filter((k) => JSON.stringify(stored[k]) !== JSON.stringify(originals[i][k])) });
      }
      await api('/api/lessons/' + id, { image_prompt: 'offline edit', level: 'N5', levelCode: 'N5' }, 200, 'PATCH');
      log('PATCH', { id, initial, wanted, selected, attempted, states, end: fields(record(id)), index: fields(indexed(id)) });
      assert.equal(selected.value, wanted);
      assert.deepEqual(attempted, []);
      if (!wanted) {
        assert.match(selected.banner, /重新選擇/);
        assert.match(selected.pill, /未確認/);
        for (const raw of Object.values(initial)) if (raw?.trim()) assert.ok(selected.title.includes(raw));
        await run("jpLevel.value='N2（進階道地）'; btnGenerateTextOnly.click()");
        await wait('!btnGenerateTextOnly.disabled');
        assert.deepEqual(await run(`attempts.slice(${count})`), ['N2（進階道地）']);
      }
      assert.deepEqual(states, [true,false,true,false].map((favorite) => ({
        favorite, level: initial, index: initial, changed: favorite ? ['favorite'] : [],
      })));
      assert.deepEqual(record(id), { ...originals[i], lesson: { ...originals[i].lesson, image_prompt: 'offline edit' } });
      assert.deepEqual(fields(indexed(id)), initial);
    });
  }

  const afterEdits = hashes();
  await restart();
  await open();
  const second = await library();
  const reopened = {};
  for (const [id] of legacy) {
    reopened[id] = await visit(id);
    const md = await download();
    assert.equal(md, fs.readFileSync(file(id, 'md'), 'utf8'));
    reopened[id].export = md.split('\n').find((line) => line.startsWith('- 程度'));
  }
  log('REOPEN', { second, reopened, afterEdits, after: hashes() });
  assert.deepEqual(hashes(), afterEdits);
  assert.equal(calls.length, 0);
  assert.deepEqual(second, first);
  for (const code of ['ALL', ...levels]) {
    const ids = legacy.filter(([, , expected]) => code === 'ALL' || expected === code).map(([id]) => id).sort();
    assert.deepEqual(second.filters[code], ids);
    assert.equal(second.counts[code === 'ALL' ? 'total' : code], ids.length);
  }
  for (const [id, initial, wanted] of legacy) {
    assert.equal(reopened[id].value, wanted);
    assert.deepEqual(fields(record(id)), initial);
    for (const raw of Object.values(initial)) if (raw?.trim()) assert.ok(reopened[id].export.includes(raw));
    if (!wanted) assert.match(reopened[id].export, /未確認/);
  }
});

test('批次只在確認未存時補量', async (t) => {
  const { dir, calls, replies, chrome, failIndexOnce } = await sandbox(t);
  const { run, wait, open } = await chrome();
  const data = path.join(dir, 'data');
  const saved = () => fs.readdirSync(path.join(data, 'lessons'));
  const indexed = () => fs.existsSync(path.join(data, 'index.json'))
    ? JSON.parse(fs.readFileSync(path.join(data, 'index.json'), 'utf8')).map((item) => item.id) : [];
  const plan = (n) => ({ value: { topics: Array.from({ length: n }, (_, i) => '離線主題 ' + i) } });
  const ok = () => ({ value: pairedSample('N1', 4) });
  const fail = { error: true };
  const progress = () => run(`({ text: batchProgressText.textContent, bar: batchProgressBar.style.width,
    audio: document.getElementById('batchAudioText')?.textContent || '', nav: Number(navLibCount.textContent) })`);

  // 只替換瀏覽器收到的回應，先等待服務實際寫完。原始狀態、磁碟、索引和假上游分開核對。
  await run(`const forward = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      const res = await forward(url, init);
      if (url !== '/api/jp-lesson') return res;
      window.statuses.push(res.status);
      if (statuses.length !== trigger) return res;
      if (fault === 'lost') throw new TypeError('回應遺失');
      if (fault === 'http500') return Response.json({error: '未知結果'}, {status: 500});
      if (!res.ok || !fault) return res;
      const body = await res.json();
      if (fault === 'missingCode') delete body.record.levelCode;
      if (fault === 'missingLevel') delete body.record.level;
      if (fault === 'wrongLevel') body.record.level = 'N2（進階道地）';
      if (fault === 'wrongCode') body.record.levelCode = 'N2';
      if (fault === 'badText') body.record.lesson.dialogue[0].ja = ' ';
      if (fault === 'oldId') body.record.id = cachedLibrary[0].id;
      return Response.json(body);
    }`);

  async function batch(name, queue, { fault = '', trigger = 1, audio = false, stop = 0, pause = 0 } = {}) {
    const start = calls.length;
    const prev = saved();
    const prevIndex = indexed();
    const gate = Promise.withResolvers();
    if (stop || pause) queue[(stop || pause) - 1] = { ...queue[(stop || pause) - 1], gate: gate.promise };
    replies.push(...queue);
    let initial;
    try {
      await run(`window.statuses=[]; window.fault='${fault}'; window.trigger=${trigger};
        document.querySelector('[data-tab="batch"]').click();
        batchLevel.value='N1（高階語用）'; batchCount.value='3'; jpTurns.value='4';
        batchGenImage.checked=false; batchGenAudio.checked=${audio}; btnStartBatch.click()`);
      if (stop || pause) {
        await until(() => calls.length === start + (stop || pause), name);
        initial = await progress();
        if (stop) await run('btnStopBatch.click()');
      }
    } finally {
      gate.resolve();
    }
    await wait('!btnStartBatch.disabled && btnStopBatch.disabled');
    const result = await progress();
    const statuses = await run('statuses');
    const ids = saved().filter((id) => !prev.includes(id));
    const added = indexed().filter((id) => !prevIndex.includes(id));
    const files = ids.map((id) => fs.readdirSync(path.join(data,'lessons',id), { recursive: true }));
    const sent = calls.slice(start);
    const prompts = sent.filter((x) => x.url === '/v1/chat/completions').map((x) => x.body.messages[1].content);
    const plans = prompts.filter((text) => text.startsWith('請產生')).map((text) => Number(text.match(/請產生 (\d+)/)[1]));
    const stats = { plans, generated: prompts.length - plans.length,
      json: files.filter((f) => f.includes('lesson.json')).length, md: files.filter((f) => f.includes('lesson.md')).length,
      index: added.length, tts: sent.filter((x) => x.url === '/v1/live/sessions').length,
      cached: files.flat().filter((name) => name.endsWith('.wav')).length };
    log('BATCH', { name, initial, statuses, stats, ids, added, result, log: await run('batchLog.textContent') });
    replies.length = 0; // 退修前可能加送補量請求，未取用的備用回應不可混入下一案。
    assert.equal(stats.generated, statuses.length);
    assert.equal(stats.json, ids.length);
    assert.equal(stats.md, ids.length);
    assert.equal(indexed().length, prevIndex.length + added.length);
    return { initial, result, stats, ids, added, statuses };
  }

  await t.test('同頁三則成功後新批全敗，開始即歸零，空陣列、缺句與缺 ja 都不完成', async () => {
    const page = await run('performance.timeOrigin');
    const rendered = 'Math.round(100 * batchProgressBar.getBoundingClientRect().width / batchProgressBar.parentElement.clientWidth)';
    const complete = await batch('complete', [plan(3),ok(),ok(),ok()]);
    assert.equal(complete.result.bar, '100%');
    await wait(rendered + ' === 100');
    const fullWidth = await run(rendered);
    assert.deepEqual(complete.stats, { plans:[3],generated:3,json:3,md:3,index:3,tts:0,cached:0 });
    const bad = [ok(), ok(), ok()];
    bad[0].value.dialogue = [];
    bad[1].value.dialogue.pop();
    delete bad[2].value.dialogue[0].ja;
    const failed = await batch('reset', [plan(3),...bad], { pause: 1 });
    await wait(rendered + ' === 0');
    assert.equal(await run('performance.timeOrigin'), page);
    log('RESET', { page, fullWidth, resetWidth: await run(rendered) });
    assert.equal(failed.initial.bar, '0%');
    assert.equal(failed.result.bar, '0%');
    assert.match(failed.initial.text, /0 \/ 3.*文字失敗 0/);
    assert.match(failed.result.text, /0 \/ 3.*文字失敗 3/);
    assert.deepEqual(failed.statuses, [502,502,502]);
    assert.deepEqual(failed.stats, { plans:[3],generated:3,json:0,md:0,index:0,tts:0,cached:0 });
  });

  await t.test('空白日文與明確上游 503 都在存檔前失敗，只補兩則', async () => {
    const blank = ok();
    blank.value.dialogue[2].ja = '　 ';
    const out = await batch('partial', [plan(3),blank,ok(),fail,plan(2),ok(),ok()]);
    assert.match(out.result.text, /3 \/ 3.*文字失敗 2/);
    assert.deepEqual(out.statuses, [502,200,503,200,200]);
    assert.deepEqual(out.stats, { plans:[3,2],generated:5,json:3,md:3,index:3,tts:0,cached:0 });
  });

  for (const fault of ['lost','missingLevel','missingCode','wrongLevel','wrongCode','http500','index','badText','oldId']) {
    await t.test('結果不確定立即停補 ' + fault, async () => {
      if (fault === 'index') await failIndexOnce();
      const prior = fault === 'wrongLevel' ? 1 : 0;
      const out = await batch(fault, [plan(3),ok(),ok(),ok(),plan(1),ok()], { fault, trigger: prior + 1, audio: fault === 'lost' });
      const n = prior + 1;
      const index = fault === 'index' ? 0 : n;
      assert.deepEqual(out.stats, { plans:[3],generated:n,json:n,md:n,index,tts:0,cached:0 });
      assert.deepEqual(out.statuses, fault === 'index' ? [500] : Array(n).fill(200));
      assert.equal(out.result.nav, indexed().length);
      assert.match(out.result.text, /已中斷.*待核對 1.*教材庫/);
      assert.ok(out.result.text.includes(`已確認 ${prior} / 3`));
      assert.doesNotMatch(out.result.text, /已存檔 0|文字失敗 [1-9]/);
      assert.equal(out.result.bar, prior ? '33%' : '0%');
      if (fault === 'index') assert.ok((await run('batchLog.textContent')).includes(out.ids[0]));
    });
  }

  await t.test('按下開始即停、第一則已存第二則送出時停止', async () => {
    const early = await batch('stop-plan', [plan(3)], { stop: 1 });
    const mid = await batch('stop-text', [plan(3), ok(), ok()], { stop: 3 });
    for (const [out, n] of [[early, 0],[mid, 2]]) {
      assert.deepEqual(out.stats, { plans:[3],generated:n,json:n,md:n,index:n,tts:0,cached:0 });
      assert.match(out.result.text, /已停止/);
      assert.ok(out.result.text.includes(`${n} / 3`));
    }
  });

  await t.test('配音按句獨立計算，九次送出八句成功一句失敗仍存三份教材', async () => {
    const out = await batch('audio', [plan(3),ok(),{},{},{},{},ok(),{ mismatch:true },ok(),{},{},{},{}], { audio: true });
    assert.deepEqual(out.stats, { plans:[3],generated:3,json:3,md:3,index:3,tts:9,cached:8 });
    assert.match(out.result.text, /3 \/ 3.*文字失敗 0.*媒體失敗 1/);
    assert.match(out.result.audio, /配音成功 8 句.*失敗 1 句/);
  });
  const n = calls.length;
  await open();
  await wait(`navLibCount.textContent === '${indexed().length}'`);
  assert.equal(calls.length, n);
});
