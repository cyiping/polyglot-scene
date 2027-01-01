const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { sandbox, until } = require('./offline');
const { pairedSample: sample, scenario } = require('./fixtures');

// 獨立列出預期程度和難度要點，不從應用程式或假回應推算。
const labels = {
  N5: 'N5（入門基礎）', N4: 'N4（初級生活）', N3: 'N3（中級自然）',
  N2: 'N2（進階道地）', N1: 'N1（高階語用）', 商業敬語: '商業敬語（職場）',
};
const focus = {
  N5: /基本助詞.*簡單問答/, N4: /日常動詞.*先後.*原因/, N3: /替代方案.*條件.*轉折/,
  N2: /條件限制.*比較.*明說取捨和理由/,
  N1: /角色關係.*言外之意.*讓步.*省略.*遮住最後一句.*推知隱含立場.*避免堆砌/,
  商業敬語: /內外關係.*動作主體.*尊敬語.*謙讓語/,
};
const printed = new Set();
function checkPrompt(call, code, turns, count = null) {
  assert.equal(call.url, '/v1/chat/completions');
  const [system, user] = call.body.messages;
  assert.equal(system.role, 'system');
  assert.equal(user.role, 'user');
  const sys = system.content;
  const text = user.content;
  assert.match(sys, focus[code]);
  assert.doesNotMatch(sys, /できなくもない|ならいざ知らず|離れて座るくらいなら|久別重逢/);
  if (count !== null) {
    assert.ok(sys.includes(`請為 ${code} 程度設計 ${count} 個`));
    assert.ok(sys.includes(`在 ${turns} 句對話內展開`));
    assert.ok(text.includes(`${count} 個不重複的 ${code} 日語`));
  } else {
    assert.ok(sys.includes(`本課程度固定為 ${labels[code]}。對話恰好 ${turns} 句`));
    assert.ok(text.includes(`日語程度：${labels[code]}\n對話總句數：${turns} 句`));
    assert.match(sys, /重點詞彙.*本句的詞義.*文法解說.*前後文.*逐句翻譯分開.*日文原句、假名、羅馬音及繁中翻譯/);
    if (code === 'N1') assert.match(sys, /保留假設、讓步和省略.*不將假設當作事實.*補寫未明說的結論.*推論/);
  }
  const key = code + (count ? ' 規劃' : ' 生成');
  if (['N1', 'N2'].includes(code) && !printed.has(key)) {
    printed.add(key);
    console.log(`[假上游收到 ${key}]\n${sys.split(count ? '必須避開' : '重要規則')[0].trim()}\n${text}`);
  }
}

function checkMarkdown(md, rec) {
  assert.ok(md.includes(`- 程度：${labels[rec.levelCode]}`));
  assert.ok(md.includes(rec.id) && md.includes(rec.scenario));
  assert.equal(md.match(/^\d+\. \*\*/gm)?.length, rec.turns);
  for (const [i, line] of rec.lesson.dialogue.entries()) {
    assert.ok(md.includes(`${i + 1}. **${line.speakerId} · ${line.speaker}**：${line.ja}\n   - 讀音：${line.reading}\n   - 羅馬音：${line.romaji}\n   - 中文：${line.zh}`));
  }
  for (const v of rec.lesson.vocab) {
    assert.ok(md.includes(`**${v.word}**（${v.reading}）：${v.meaning_zh} — ${v.note}`));
  }
  for (const tip of rec.lesson.grammar_tips) assert.ok(md.includes(tip));
}

test('日語分級離線驗收', async (t) => {
  const { dir, calls, replies, api, chrome, restart } = await sandbox(t);
  const lesson = '/api/jp-lesson';
  const plan = '/api/batch/topics';
  const library = '/api/lessons';
  const data = (...names) => path.join(dir, 'data', ...names);
  const json = (...names) => JSON.parse(fs.readFileSync(data(...names), 'utf8'));
  const topics = (n) => ({ value: { topics: Array.from({ length: n }, (_, i) => scenario + ' ' + (i + 1)) } });
  const entry = (code, turns) => ({ value: sample(code, turns) });

  await t.test('未選、混合等級、錯誤句數和錯誤規劃數量不送往上游', async () => {
    for (const bad of [{ level: '' }, { levelCode: 'N10' }, { level: 'N1/N2' }, { level: 'N1', levelCode: 'N2' },
      { level: ['N1'] }, { levelCode: null }, { turns: 5 }, { turns: [4] }]) {
      await api(lesson, bad, 400);
      await api(plan, bad, 400);
    }
    for (const bad of [{ levelCode: '商業敬語' }, { count: 0 }, { count: 51 }, { count: 1.5 }]) await api(plan, bad, 400);
    assert.equal(calls.length, 0);
  });

  await t.test('舊請求省略設定沿用單篇 N4 六句、規劃 N5 十則，單傳代碼 N1 也不降級', async () => {
    replies.push(entry('N4', 6), topics(10), entry('N1', 4));
    const initial = await api(lesson, { save: false });
    assert.equal(initial.record.levelCode, 'N4');
    checkPrompt(calls.at(-1), 'N4', 6);
    assert.equal((await api(plan, {})).topics.length, 10);
    checkPrompt(calls.at(-1), 'N5', 6, 10);
    const n1 = await api(lesson, { levelCode: 'N1', scenario, turns: '4', save: false });
    assert.equal(n1.record.levelCode, 'N1');
    checkPrompt(calls.at(-1), 'N1', 4);
    assert.equal((await api(library)).counts.total, 0);
  });

  await t.test('假回應錯標、句數不符或缺少必要欄位不存檔', async () => {
    for (const edit of [
      (v) => { v.levelCode = 'N2'; }, (v) => { v.level = 'N2'; }, (v) => v.dialogue.pop(),
      ...['ja', 'reading', 'romaji', 'zh'].map((key) => (v) => { v.dialogue[0][key] = ' '; }),
      (v) => { v.vocab = []; }, (v) => { v.grammar_tips = ['']; },
    ]) {
      const reply = entry('N1', 4);
      edit(reply.value);
      replies.push(reply);
      await api(lesson, { level: 'N1', turns: 4, scenario }, 502);
    }
    replies.push({ value: { topics: ['主題'], levelCode: 'N2' } }, { value: { topics: ['  '] } });
    for (let i = 0; i < 2; i++) await api(plan, { levelCode: 'N1', count: 1 }, 502);
    assert.deepEqual(fs.readdirSync(data('lessons')), []);
    assert.equal((await api(library)).counts.total, 0);
  });

  const legacy = {
    id: 'old', createdAt: '2020-01-02', level: 'N3（舊版）', scenario: '自製舊教材', favorite: true,
    lesson: { title_zh: '離線舊版', dialogue: [{ speaker: '客', ja: 'こんにちは。' }] },
  };
  fs.mkdirSync(data('lessons', 'old'));
  fs.writeFileSync(data('lessons', 'old', 'lesson.json'), JSON.stringify(legacy));
  fs.writeFileSync(data('lessons', 'old', 'lesson.md'), '# 離線舊教材');
  fs.writeFileSync(data('index.json'), JSON.stringify([{ id: 'old', level: legacy.level, favorite: true, title_zh: legacy.lesson.title_zh }]));
  const start = calls.length;
  const { run, wait, open, download } = await chrome();

  async function filter(code, count) {
    await run(`document.querySelector('[data-tab="library"]').click(); libLevelFilter.value = '${code}'; libLevelFilter.dispatchEvent(new Event('input'))`);
    await wait(`document.querySelectorAll('.level-pill').length === ${count} && [...document.querySelectorAll('.level-pill')].every(x => x.textContent === '${code}')`);
  }
  async function reopen(rec, index) {
    await run(`document.querySelectorAll('.lib-actions button:first-child')[${index}].click()`);
    await wait(`document.getElementById('view-jp').classList.contains('active') && jpStatId.textContent === '${rec.id}'`);
    assert.deepEqual(await run('[jpLevel.value, jpTurns.value, jpTitleZh.textContent, jpScenario.value]'),
      [rec.level, String(rec.turns), `${rec.levelCode} ｜ ${rec.lesson.title_zh}`, rec.scenario]);
    const shown = await run(`[...jpDialogueList.children].map(item => ['ja','reading','romaji','zh'].map(k => item.querySelector('.'+k+'-line').textContent))`);
    assert.deepEqual(shown, rec.lesson.dialogue.map(({ ja, reading, romaji, zh }) => [ja, reading, romaji, zh]));
    assert.deepEqual(await run('[...jpTipsList.children].map(x => x.textContent)'), rec.lesson.grammar_tips);
    assert.deepEqual(await run(`[...jpVocabGrid.children].map(x => [...x.children].map(y => y.textContent))`),
      rec.lesson.vocab.map(({ word, reading, meaning_zh, note }) => [word, reading, meaning_zh, note]));
    const md = await download();
    checkMarkdown(md, rec);
    assert.equal(md, fs.readFileSync(data('lessons', rec.id, 'lesson.md'), 'utf8'));
  }

  await t.test('瀏覽器預設、舊教材無代碼與缺少新欄位時仍可篩選、重開和下載', async () => {
    await wait('navLibCount.textContent === "1"');
    assert.deepEqual(await run('[jpLevel.value, jpTurns.value, batchLevel.value, batchCount.value, batchGenImage.checked, batchGenAudio.checked]'),
      [labels.N4, '6', labels.N5, '10', true, false]);
    assert.deepEqual(await run('[...jpLevel.options].map(o => o.value)'), Object.values(labels));
    assert.deepEqual(await run('[...batchLevel.options].map(o => o.value)'), Object.values(labels).slice(0, 5));
    assert.deepEqual(await run('[...batchCount.options].map(o => o.value)'), ['2','3','10','25','50','100']);
    assert.deepEqual(await run("['N5','N4','N3','N2','N1'].map(c => document.getElementById('prog'+c+'Text').textContent)"),
      ['0 / 100', '0 / 100', '1 / 100', '0 則', '0 則']);
    await filter('N3', 1);
    await run('document.querySelector(".lib-actions button").click()');
    await wait('jpStatId.textContent === "old"');
    assert.deepEqual(await run('[jpLevel.value, jpDialogueList.querySelector(".ja-line").textContent]'), [labels.N3, 'こんにちは。']);
    assert.equal(await download(), '# 離線舊教材');
    assert.equal(calls.length, start);
  });

  const records = [];
  for (const [code, turns] of [['N1',4], ['N1',6], ['N1',8], ['N2',4], ['N5',6], ['N4',6], ['N3',6], ['商業敬語',6]]) {
    await t.test(`瀏覽器單篇 ${code} ${turns} 句、上游提示、完整教材與索引`, async () => {
      const before = calls.length;
      replies.push(entry(code, turns));
      const topic = code === 'N1' || code === 'N2' ? scenario : '在櫃檯詢問服務時間';
      await run(`jpScenario.value = '${topic}'; jpLevel.value = '${labels[code]}'; jpTurns.value = '${turns}'; btnGenerateTextOnly.click()`);
      await wait('!btnGenerateTextOnly.disabled');
      assert.equal(calls.length, before + 1);
      checkPrompt(calls.at(-1), code, turns);
      assert.ok(calls.at(-1).body.messages[1].content.includes(topic));
      const id = await run('jpStatId.textContent');
      const rec = json('lessons', id, 'lesson.json');
      assert.deepEqual([rec.levelCode, rec.level, rec.turns, rec.scenario], [code, labels[code], turns, topic]);
      assert.deepEqual(rec.lesson, sample(code, turns));
      const index = json('index.json')[0];
      assert.deepEqual([index.id, index.level, index.levelCode], [id, rec.level, code]);
      records.push(rec);
    });
  }

  await t.test('重啟隔離伺服器與網頁後，所有單篇依程度篩選、逐欄比對與實際下載 Markdown', async () => {
    const before = calls.length;
    await restart();
    await open();
    const { lessons, counts } = await api(library);
    assert.deepEqual(counts, { N1: 3, N2: 1, N3: 2, N4: 1, N5: 1, 商業敬語: 1, total: 9 });
    const old = lessons.find((item) => item.id === 'old');
    assert.equal(Object.hasOwn(old, 'levelCode'), false);
    assert.equal(old.levelView.code, 'N3');
    for (const rec of records) {
      const group = lessons.filter((item) => item.levelView.code === rec.levelCode);
      assert.equal(group.length, counts[rec.levelCode]);
      await filter(rec.levelCode, group.length);
      await reopen(rec, group.findIndex((item) => item.id === rec.id));
    }
    assert.equal(calls.length, before);
    assert.deepEqual(json('lessons', 'old', 'lesson.json'), legacy);
  });

  await t.test('收藏後仍為 N1，更新不能篡改人物、級別或句數', async () => {
    const rec = records[0];
    await api(library + '/' + rec.id, { lineIndex: 0, gender: 'female' }, 400, 'PATCH');
    const updated = await api(library + '/' + rec.id, {
      favorite: true, level: 'N2', levelCode: 'N2', turns: 6,
    }, 200, 'PATCH');
    assert.deepEqual([updated.levelCode, updated.turns, updated.lesson.dialogue[0].speakerId, updated.favorite], ['N1', 4, 'A', true]);
    assert.equal(json('index.json').find((item) => item.id === rec.id).levelCode, 'N1');
    checkMarkdown(fs.readFileSync(data('lessons', rec.id, 'lesson.md'), 'utf8'), updated);
  });

  await t.test('規劃只列同級的既有主題，舊教材與 N1 索引互不混用', async () => {
    for (const code of ['N3', 'N1']) {
      replies.push(topics(1));
      const result = await api(plan, { levelCode: code, count: 1, turns: 6 });
      assert.equal(result.existingCount, code === 'N3' ? 2 : 3);
      const sys = calls.at(-1).body.messages[0].content;
      assert.equal(sys.includes('離線舊版'), code === 'N3');
      assert.equal(sys.includes('離線示例・拉麵店候位'), code === 'N1');
      checkPrompt(calls.at(-1), code, 6, 1);
    }
  });

  const batchTab = `document.querySelector('[data-tab="batch"]').click();`;
  async function begin(code, turns = 6, count = 3, image = false, audio = false) {
    const before = calls.length;
    await run(`${batchTab}
      batchLevel.value='${labels[code]}'; batchCount.value='${count}'; jpTurns.value='${turns}';
      batchGenImage.checked=${image}; batchGenAudio.checked=${audio}; btnStartBatch.click();`);
    return before;
  }
  async function finish(status, n, total, errors = 0, media = 0) {
    await wait('!btnStartBatch.disabled && btnStopBatch.disabled');
    const text = await run('batchProgressText.textContent');
    assert.ok(text.startsWith(status), text);
    assert.ok(text.endsWith(`已存檔 ${n} / ${total}，文字失敗 ${errors} 則，媒體失敗 ${media} 則`), text);
    assert.equal(await run('batchProgressBar.style.width'), Math.round(n / total * 100) + '%');
    assert.equal(replies.length, 0);
  }
  function checkBatch(before, code, turns, sizes) {
    for (const [offset, count] of sizes.entries()) checkPrompt(calls[before + offset], code, turns, count);
    assert.equal(calls.length - before, sizes.length);
  }
  function verifyNew(code, n, previous) {
    const items = json('index.json');
    assert.equal(items.length, previous + n);
    for (const item of items.slice(0, n)) {
      assert.equal(item.levelCode, code);
      const rec = json('lessons', item.id, 'lesson.json');
      assert.equal(rec.levelCode, code);
      assert.deepEqual(rec.lesson, sample(code, rec.turns));
    }
  }

  await t.test('未選程度或數量、單篇未選程度均不發請求', async () => {
    const before = calls.length;
    await run('jpLevel.selectedIndex=-1; btnGenerateTextOnly.click()');
    await wait('!btnGenerateTextOnly.disabled');
    assert.match(await run('jpStatusBanner.textContent'), /選擇有效/);
    await run(batchTab + 'batchLevel.selectedIndex=-1; btnStartBatch.click()');
    assert.match(await run('batchLog.textContent'), /選擇有效/);
    await run("batchLevel.selectedIndex=0; batchCount.selectedIndex=-1; btnStartBatch.click()");
    assert.match(await run('batchLog.textContent'), /生成則數/);
    assert.equal(calls.length, before);
  });

  await t.test('重開不啟動，預設仍只做十則 N5，原有進度目標不增加', async () => {
    const before = calls.length;
    const previous = json('index.json').length;
    await run(`localStorage.setItem('ui_font_scale', '1.25'); localStorage.setItem('batchLevel', 'N1'); localStorage.setItem('batchRunning', 'true')`);
    await open();
    await wait('navLibCount.textContent === "9"');
    assert.deepEqual(await run('[fontScale, batchLevel.value, batchCount.value, batchRunning, jpTurns.value]'),
      [1.25, labels.N5, '10', false, '6']);
    assert.equal(calls.length, before);
    replies.push(topics(10), ...Array.from({ length: 10 }, () => entry('N5', 6)));
    await run(batchTab + 'batchGenImage.checked=false; btnStartBatch.click()');
    await finish('文字目標已達成', 10, 10);
    checkBatch(before, 'N5', 6, [10, ...Array(10).fill(null)]);
    verifyNew('N5', 10, previous);
    assert.deepEqual(await run("['N5','N4','N3','N2','N1'].map(c => document.getElementById('prog'+c+'Text').textContent)"),
      ['11 / 100', '1 / 100', '2 / 100', '1 則', '3 則']);
  });

  for (const [code, turns] of [['N4',6], ['N3',6], ['N2',4], ['N1',4], ['N1',6], ['N1',8]]) {
    await t.test(`批次明選 ${code} ${turns} 句，規劃和生成、單一程度、重開與下載`, async () => {
      const previous = json('index.json').length;
      replies.push(topics(3), entry(code, turns), entry(code, turns), entry(code, turns));
      const before = await begin(code, turns);
      await finish('文字目標已達成', 3, 3);
      checkBatch(before, code, turns, [3, null, null, null]);
      verifyNew(code, 3, previous);
      const rec = json('lessons', json('index.json')[0].id, 'lesson.json');
      assert.equal(rec.scenario, scenario + ' 3');
      assert.ok(calls.at(-1).body.messages[1].content.includes(rec.scenario));
      const count = (await api(library)).counts[code];
      await open();
      await wait(`navLibCount.textContent === '${previous + 3}'`);
      assert.deepEqual(await run('[batchLevel.value, batchCount.value, batchRunning]'), [labels.N5, '10', false]);
      await filter(code, count);
      await reopen(rec, 0);
      assert.equal(calls.length, before + 4);
    });
  }

  await t.test('負例能查出上游提示偷偷改成 N2、拿錯難度或句數', () => {
    const last = calls.slice(-4);
    for (const [call, n] of [[last[0],3], [last[1],null]]) {
      checkPrompt(call, 'N1', 8, n);
      for (const [from, to] of [['N1', 'N2'], ['推知隱含立場', '直接表達'], ['8 句', '6 句']]) {
        const changed = JSON.parse(JSON.stringify(call).replaceAll(from, to));
        assert.throws(() => checkPrompt(changed, 'N1', 8, n), assert.AssertionError);
      }
    }
  });

  await t.test('部分失敗僅補足缺額，三則成功共四次嘗試，不能重複啟動', async () => {
    const previous = json('index.json').length;
    const gate = Promise.withResolvers();
    replies.push({ ...topics(3), gate: gate.promise }, entry('N1', 4), { error: true }, entry('N1', 4),
      topics(1), entry('N1', 4));
    const before = await begin('N1', 4);
    try {
      await until(() => calls.length > before, '等待規劃');
      assert.equal(await run('btnStartBatch.disabled && batchLevel.disabled && batchCount.disabled'), true);
      await run("jpLevel.value='N4（初級生活）'; jpTurns.value='8'; btnStartBatch.click()");
    } finally {
      gate.resolve();
    }
    await finish('文字目標已達成', 3, 3, 1);
    checkBatch(before, 'N1', 4, [3, null, null, null, 1, null]);
    verifyNew('N1', 3, previous);
  });

  await t.test('整輪皆失敗即停止，不以嘗試次數灌滿進度或無限重試', async () => {
    const previous = json('index.json').length;
    replies.push(topics(3), { error: true }, { error: true }, { error: true });
    const before = await begin('N2', 4);
    await finish('已中斷', 0, 3, 3);
    checkBatch(before, 'N2', 4, [3, null, null, null]);
    verifyNew('N2', 0, previous);
  });

  await t.test('成功回應遭改標時立即中斷，不再盲目補做或顯示已完成', async () => {
    const previous = json('index.json').length;
    replies.push(topics(3), entry('N1', 4));
    await run(`const originalFetch = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      const response = await originalFetch(url, init);
      if (url !== '/api/jp-lesson') return response;
      const data = await response.json();
      data.record.levelCode = 'N2';
      return Response.json(data);
    }`);
    try {
      const before = await begin('N1', 4);
      await wait('!btnStartBatch.disabled && btnStopBatch.disabled');
      assert.match(await run('batchProgressText.textContent'), /^已中斷.*已確認 0 \/ 3，待核對 1 則.*請先查教材庫.*文字失敗 0 則，媒體失敗 0 則$/);
      assert.equal(await run('batchProgressBar.style.width'), '0%');
      assert.equal(replies.length, 0);
      assert.match(await run('batchLog.textContent'), /回傳教材的程度或句數不符/);
      checkBatch(before, 'N1', 4, [3, null]);
      verifyNew('N1', 1, previous);
    } finally {
      await open();
    }
  });

  await t.test('原百則目標每輪最多規劃 25 則，停止時不再生成', async () => {
    const previous = json('index.json').length;
    const gate = Promise.withResolvers();
    replies.push({ ...topics(25), gate: gate.promise });
    const before = await begin('N3', 6, 100);
    try {
      await until(() => calls.length > before, '等待首輪規劃');
      await run('btnStopBatch.click()');
    } finally {
      gate.resolve();
    }
    await finish('已停止', 0, 100);
    checkBatch(before, 'N3', 6, [25]);
    verifyNew('N3', 0, previous);
  });

  await t.test('N1 第二則生成中停止，保留第一則失敗和第二則成功數，沒有後續圖片、配音或自動恢復', async () => {
    const previous = json('index.json').length;
    const gate = Promise.withResolvers();
    replies.push(topics(3), { error: true }, { ...entry('N1', 6), gate: gate.promise });
    const before = await begin('N1', 6, 3, true, true);
    try {
      await until(() => calls.length === before + 3, '等待第二則');
      await run('btnStopBatch.click()');
    } finally {
      gate.resolve();
    }
    await finish('已停止', 1, 3, 1);
    await open();
    await wait(`navLibCount.textContent === '${previous + 1}'`);
    checkBatch(before, 'N1', 6, [3, null, null]);
    verifyNew('N1', 1, previous);
  });

  await t.test('圖片或配音失敗另計，文字教材不重建，雙人物配音與本機快取仍可使用', async () => {
    const previous = json('index.json').length;
    replies.push(topics(3), entry('N1', 4), { error: true }, {}, {}, {}, {},
      entry('N1', 4), {}, { mismatch: true }, entry('N1', 4), {}, {}, {}, {}, {});
    const before = await begin('N1', 4, 3, true, true);
    await finish('文字目標已達成', 3, 3, 0, 2);
    verifyNew('N1', 3, previous);
    const media = calls.slice(before).filter((call) => call.url === '/v1/live/sessions');
    assert.equal(media.length, 9);
    assert.ok(media.every(call => call.body.model === 'gpt-live-1.2'));
    assert.equal(calls.slice(before).filter(call => call.url === '/v1/audio/speech').length, 0);
    assert.deepEqual(media.slice(-4).map((call) => [call.body.voice, call.body.input]),
      sample('N1', 4).dialogue.map((line) => [line.speakerId === 'A' ? 'shida' : 'harema', line.ja]));
    const rec = json('lessons', json('index.json')[0].id, 'lesson.json');
    assert.equal(rec.images.length, 1);
    assert.equal(fs.readdirSync(data('lessons', rec.id, 'audio', 'v3')).filter(name => name.endsWith('.wav')).length, 4);
    const n = calls.length;
    assert.equal(await run(`fetch('/api/tts', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({
      text:'${rec.lesson.dialogue[0].ja}', speakerId:'A', lessonId:'${rec.id}', lineIndex:0
    })}).then(res => res.headers.get('X-TTS-Cache'))`), 'HIT');
    assert.equal(calls.length, n);
    checkMarkdown(fs.readFileSync(data('lessons', rec.id, 'lesson.md'), 'utf8'), rec);
  });

  await t.test('其他語言的一般對話原樣傳遞，不混入日文程度設定', async () => {
    const messages = [{ role: 'user', content: 'Bonjour !' }];
    replies.push({ value: 'Salut !' });
    await api('/api/chat', { messages, stream: false });
    assert.deepEqual(calls.at(-1).body.messages, messages);
    assert.deepEqual(json('lessons', 'old', 'lesson.json'), legacy);
  });
});
