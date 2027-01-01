const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { sandbox, until } = require('./offline');
const { pairedSample, sample } = require('./fixtures');

const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const fields = (item) => Object.fromEntries(Object.entries(item).filter(([k]) => k === 'level' || k === 'levelCode'));
const plan = { topics: ['離線主題一', '離線主題二', '離線主題三'] };
const idle = '!btnStartBatch.disabled && btnStopBatch.disabled';
const progress = `({ text: batchProgressText.textContent, bar: batchProgressBar.style.width,
  audio: batchAudioText.textContent, nav: Number(navLibCount.textContent) })`;
const start = (code, audio = false, image = false) => `document.querySelector('[data-tab="batch"]').click();
  batchLevel.value=jpLevels.get('${code}'); batchCount.value='3'; jpTurns.value='4';
  batchGenImage.checked=${image}; batchGenAudio.checked=${audio}; btnStartBatch.click()`;

// 左欄是教材原件，右欄是同一編號的舊索引。只有第 2、8 份能判定為 N3。
const split = [
  [{}, { level: '', levelCode: 'N4' }],
  [{ level: 'N3（舊版）' }, { level: 'N3（舊版）', levelCode: 'N3' }],
  [{ level: 'N2/N1' }, { level: 'N2/N1', levelCode: 'N2' }],
  [{ level: 'N1', levelCode: 'N4' }, { levelCode: 'N4' }],
  [{ level: ' \t　' }, { level: '', levelCode: 'N4' }],
  [{ level: 'N2（N1）' }, { level: 'N2（N1）' }],
  [{ level: 'N1（高階語用）', levelCode: 'N4' }, { level: 'N1（高階語用）', levelCode: 'N4' }],
  [{ level: 'N3（舊版）', levelCode: null }, { levelCode: 'N3' }],
];
const n3 = ['ob002z', 'ob008z'];

test('split 舊索引與原件不同時，清單和主題規劃與詳情一致', async (t) => {
  const { dir, api, chrome, restart, calls, replies } = await sandbox(t);
  const data = path.join(dir, 'data');
  const index = path.join(data, 'index.json');
  const file = (id, ext) => path.join(data, 'lessons', id, 'lesson.' + ext);
  const rows = split.map(([raw, indexed], i) => {
    const id = `ob00${i + 1}z`;
    const base = { id, scenario: '合成教材 ' + id, createdAt: '2000-02-03', favorite: false };
    const turns = [4, 6, 8][i % 3];
    const lesson = { ...sample('N1', turns), title_zh: id };
    fs.mkdirSync(path.dirname(file(id, 'json')));
    fs.writeFileSync(file(id, 'json'), JSON.stringify({ ...base, ...raw, turns, lesson }));
    fs.writeFileSync(file(id, 'md'), '# 合成舊課 ' + id + '\n' + lesson.dialogue[0].ja);
    return { ...base, title_zh: id, ...indexed };
  });
  fs.writeFileSync(index, JSON.stringify(rows));
  const hashes = () => Object.fromEntries([index, ...rows.flatMap(({ id }) => [file(id,'json'),file(id,'md')])]
    .map((f) => [path.relative(data, f), createHash('sha256').update(fs.readFileSync(f)).digest('hex')]));
  const before = hashes();
  const { run, wait, open, download } = await chrome();

  async function inspect(edited) {
    const { lessons, counts } = await api('/api/lessons');
    await run(`document.querySelector('[data-tab="library"]').click(); loadLibrary()`);
    const ui = await run(`({ pills: [...libGrid.querySelectorAll('.level-pill')].map(el => el.textContent),
      progress: [progN4Text.textContent, progN4Bar.style.width, progN3Text.textContent, progN3Bar.style.width],
      total: navLibCount.textContent })`);
    const filters = {};
    for (const code of ['N5','N4','N3','N2','N1','商業敬語','ALL']) {
      filters[code] = await run(`libLevelFilter.value='${code}'; libLevelFilter.dispatchEvent(new Event('input'));
        [...libGrid.querySelectorAll('.lib-title-zh')].map(el => el.textContent)`);
    }
    const details = [];
    for (const [i, { id }] of rows.entries()) {
      const detail = await api('/api/lessons/' + id);
      const code = n3.includes(id) ? 'N3' : null;
      assert.deepEqual(fields(detail), split[i][0]);
      assert.deepEqual(fields(lessons[i]), split[i][1]);
      assert.equal(detail.levelView.code, code);
      await run(`jpLevel.value=jpLevels.get('${edited ? 'N1' : 'N5'}'); openLessonById('${id}')`);
      assert.equal(await run('jpLevel.value'), code ? 'N3（中級自然）' : '');
      const md = await download();
      assert.equal(md, fs.readFileSync(file(id, 'md'), 'utf8'));
      const header = md.split('\n').find(line => line.startsWith('- 程度'));
      if (edited) assert.equal(header, '- 程度：' + (code ? 'N3（舊版）' : detail.levelView.label));
      details.push({ id, ...detail.levelView, header });
    }
    console.log('SPLIT', JSON.stringify({ edited, counts, ui, filters, details }));
    return { counts, ui, filters, details, views: lessons.map(row => row.levelView) };
  }

  const first = await inspect(false);
  assert.equal(calls.length, 0);
  const topics = {};
  for (const code of ['N4','N3']) {
    const gate = Promise.withResolvers();
    const offset = calls.length;
    replies.push({ value: plan, gate: gate.promise });
    try {
      await run(start(code));
      await until(() => calls.length > offset, '等待規劃請求');
      await run('btnStopBatch.click()');
    } finally {
      gate.resolve();
    }
    await wait(idle);
    const [system, user] = calls[offset].body.messages;
    const result = await run(progress);
    topics[code] = system.content.match(/必須避開以下已經建立過的主題：\n([^\n]+)/)[1];
    console.log('PLAN', JSON.stringify({ code, prompt: user.content, existing: topics[code], result }));
    assert.equal(calls.length, offset + 1);
    assert.ok(user.content.includes('請產生 3 個不重複的 ' + code));
    assert.match(result.text, /已停止.*已存檔 0 \/ 3.*文字失敗 0.*媒體失敗 0/);
    assert.equal(result.bar, '0%');
    assert.equal(result.nav, 8);
  }
  console.log('BOUNDARY', JSON.stringify({ before, after: hashes(), upstream: calls.map(c => c.url) }));
  assert.deepEqual(hashes(), before);

  // 純讀驗畢後，僅在合成副本模擬使用者編輯。兩邊的原始程度都須分別保留。
  for (const [i, { id }] of rows.entries()) {
    await run(`openLessonById('${id}')`);
    for (const favorite of [true, false, true, false]) {
      await run('btnFavCurrent.click()');
      await wait(`currentRecord.favorite === ${favorite}`);
      assert.equal(read(file(id, 'json')).favorite, favorite);
      assert.deepEqual(fields(read(file(id,'json'))), split[i][0]);
      assert.deepEqual(fields(read(index)[i]), split[i][1]);
    }
    for (const patch of [{ image_prompt: 'offline ' + id, level: 'N5', levelCode: 'N5' },
      { lineIndex: 0, gender: 'male' }, { lineIndex: 0, gender: 'female' }]) {
      await api('/api/lessons/' + id, patch, 200, 'PATCH');
      for (const [j, entry] of [read(file(id, 'json')), read(index)[i]].entries()) {
        assert.deepEqual(fields(entry), split[i][j]);
        assert.ok(!Object.hasOwn(entry, 'levelView'));
      }
    }
  }
  const edited = hashes();
  await restart();
  await open();
  const reopened = await inspect(true);
  assert.deepEqual(hashes(), edited);
  assert.equal(calls.length, 2);
  await t.test('boundary 規劃已建主題依原件分級', () => {
    assert.deepEqual(topics, { N4: '（目前尚無）', N3: n3.join('、') });
  });
  for (const [name, result] of [['初讀', first], ['編輯重啟', reopened]]) {
    await t.test(name + ' 只計兩份 N3，六份未確認', () => {
      const { counts, ui, filters, details, views } = result;
      assert.deepEqual(counts, { N5:0, N4:0, N3:2, N2:0, N1:0, 商業敬語:0, total:8 });
      assert.deepEqual(ui.progress, ['0 / 100','0%','2 / 100','2%']);
      assert.equal(ui.total, '8');
      assert.deepEqual(ui.pills, details.map(d => d.label));
      assert.deepEqual(views, details.map(({ code, label }) => ({ code, label })));
      assert.deepEqual(filters, { N5:[], N4:[], N3:n3, N2:[], N1:[], 商業敬語:[], ALL:rows.map(r => r.id) });
    });
  }
});

test('批次存後回覆不是有效路由編號就中斷，停送文字及媒體', async (t) => {
  const { dir, chrome, calls, replies } = await sandbox(t);
  const { run, wait } = await chrome();
  const data = path.join(dir, 'data');
  const library = path.join(data, 'lessons');
  const index = path.join(data, 'index.json');
  const indexed = () => fs.existsSync(index) ? read(index).map(row => row.id) : [];

  // 等本機服務完成寫檔，只替換瀏覽器收到的指定一筆編號。
  await run(`const forward = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      if (init?.method === 'POST') window.posts.push(url);
      const res = await forward(url, init);
      if (url !== '/api/jp-lesson' || !res.ok) return res;
      const body = await res.json();
      window.ids.push(body.record.id);
      if (ids.length === window.trigger) {
        body.record.id = window.fault === 'array' ? [body.record.id] : window.fault;
      }
      return Response.json(body);
    }`);

  async function check(fault, trigger, audio, image = false) {
    const offset = calls.length;
    const previous = indexed();
    const dirs = fs.readdirSync(library);
    // 留足三篇及媒體的回覆，讓錯誤續送也會被計入。
    replies.push({ value: plan }, ...Array(18).fill({ value: pairedSample('N1', 4) }));
    await run(`window.posts=[]; window.ids=[]; window.fault=${JSON.stringify(fault)}; window.trigger=${trigger};
      ${start('N1', audio, image)}`);
    await wait(idle);
    replies.length = 0;
    const { ids, posts, ui } = await run(`({ ids, posts, ui: ${progress} })`);
    const saved = fs.readdirSync(library).filter(id => !dirs.includes(id));
    const added = indexed().filter(id => !previous.includes(id));
    const files = ids.map(id => fs.readdirSync(path.join(library, id), { recursive: true }));
    const sent = calls.slice(offset);
    const stats = {
      plan: sent.filter(c => c.body.messages?.[1].content.startsWith('請產生')).length,
      generated: sent.filter(c => c.url === '/v1/chat/completions' && !c.body.messages[1].content.startsWith('請產生')).length,
      json: files.filter(f => f.includes('lesson.json')).length, md: files.filter(f => f.includes('lesson.md')).length,
      index: added.length, images: sent.filter(c => c.url === '/v1/images/generations').length,
      tts: sent.filter(c => c.url === '/v1/live/sessions').length,
      cached: files.map(f => f.filter(name => name.endsWith('.wav')).length),
      pictures: files.map(f => f.filter(name => name.startsWith('scene_')).length),
    };
    console.log('IDCASE', JSON.stringify({ fault, trigger, audio, image, ids, saved, added, stats, ui, posts }));
    const prior = trigger - 1;
    const tts = audio ? prior * 4 : 0;
    const images = image ? prior : 0;
    assert.deepEqual(saved.sort(), [...ids].sort());
    assert.deepEqual(added, [...ids].reverse());
    assert.deepEqual(stats, { plan:1, generated:trigger, json:trigger, md:trigger, index:trigger, images, tts,
      cached: prior ? [tts,0] : [0], pictures: prior ? [images,0] : [0] });
    assert.deepEqual(posts, ['/api/batch/topics', ...Array(prior).fill('/api/jp-lesson'),
      ...Array(images).fill('/api/generate-image'), ...Array(tts).fill('/api/tts'), '/api/jp-lesson']);
    assert.equal(ui.nav, previous.length + trigger);
    assert.match(ui.text, /已中斷.*待核對 1 則，請先查教材庫，文字失敗 0 則，媒體失敗 0 則/);
    assert.ok(ui.text.includes(`已確認 ${prior} / 3`));
    assert.equal(ui.bar, prior ? '33%' : '0%');
    assert.equal(ui.audio, audio ? `配音成功 ${tts} 句，失敗 0 句` : '');
  }
  for (const [name, fault] of [['空白', '   '], ['陣列', 'array']]) {
    for (const trigger of [1, 2]) {
      for (const audio of [false, true]) {
        await t.test(`第 ${trigger} 筆${name}，${audio ? '有' : '無'}配音`, () => check(fault, trigger, audio));
      }
    }
  }
  await t.test('首筆數字編號，不送圖片或配音', () => check(123, 1, true, true));
  await t.test('次筆含斜線，僅前篇存圖片及配音', () => check('bad/id', 2, true, true));
});
