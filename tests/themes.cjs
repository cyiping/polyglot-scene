// node tests/themes.cjs [new-output-directory] — no app server, API key or data directory.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

const themes = {
  earth: ['大地色', '#f5f1e8', '#a5462c', '#fffdf9', '#87371f'],
  pink: ['粉紅色', '#fdeef3', '#a02d59', '#fffbfc', '#802046'],
  blue: ['專業藍', '#edf3fa', '#1f4f85', '#fcfdff', '#143b69'],
};
const screens = { desktop: [1536, 960], mobile: [390, 896] };
const record = {
  id: 'demo-ramen', levelCode: 'N4', createdAt: '2026-01-01', favorite: false,
  scenario: '在拉麵店門口候位，詢問兩個人還要等多久，並確認叫號方式。',
  coverImage: '/ramen.svg', images: [{ url: '/ramen.svg' }],
  lesson: {
    title_ja: 'ラーメン屋で順番待ち', title_zh: '在拉麵店候位',
    setting_zh: '午餐時間，店裡已經客滿。你和朋友想知道還要等多久。',
    image_prompt: 'A bowl of ramen on a wooden counter in a small Japanese noodle shop.',
    dialogue: [
      { speaker: '客人', gender: 'female', ja: '二人ですが、どのくらい待ちますか。', reading: 'ふたりですが、どのくらいまちますか。', romaji: 'Futari desu ga, dono kurai machimasu ka.', zh: '我們有兩位，請問要等多久？' },
      { speaker: '店員', gender: 'male', ja: '十分ほどです。', reading: 'じゅっぷんほどです。', romaji: 'Juppun hodo desu.', zh: '大約十分鐘。' },
      { speaker: '客人', gender: 'female', ja: 'ここで待てばいいですか。', reading: 'ここでまてばいいですか。', romaji: 'Koko de mateba ii desu ka.', zh: '在這裡等就可以了嗎？' },
      { speaker: '店員', gender: 'male', ja: 'はい、番号をお呼びします。', reading: 'はい、ばんごうをおよびします。', romaji: 'Hai, bangō o oyobi shimasu.', zh: '是的，我們會叫號。' },
    ],
    vocab: [{ word: '順番', reading: 'じゅんばん', meaning_zh: '順序' }],
    grammar_tips: ['「ほど」放在時間之後，表示大約。'],
  },
};

// A real eight-second PCM stream, silent even on a machine with speakers enabled.
function silentWav() {
  const wav = Buffer.alloc(44 + 8000 * 8, 128);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34);
  wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
  return wav;
}

const assets = {
  '/': ['text/html', '../public/index.html'],
  '/themes.css': ['text/css', '../public/themes.css'],
  '/themes.js': ['text/javascript', '../public/themes.js'],
  '/ramen.svg': ['image/svg+xml', 'ramen.svg'],
};
const routes = new Map(Object.entries(assets).map(([name, [type, file]]) =>
  ['GET ' + name, [type, fs.readFileSync(path.join(__dirname, file))]]));
routes.set('GET /api/status', ['application/json', '{"configured":false}']);
routes.set('GET /api/lessons', ['application/json', JSON.stringify({
  lessons: [{ ...record, ...record.lesson }], counts: { total: 1, N4: 1 },
})]);
routes.set('GET /api/lessons/demo-ramen', ['application/json', JSON.stringify(record)]);
routes.set('POST /api/tts', ['audio/wav', silentWav()]);
routes.set('GET /favicon.ico', ['image/x-icon', '']);

const results = { started: new Date(), screens, requests: {}, firstPaint: [], keyboard: [], checks: [], audio: [], screenshots: [], errors: [] };
const server = http.createServer((req, res) => {
  const key = req.method + ' ' + req.url;
  if (!routes.has(key)) {
    results.errors.push('Unexpected loopback request');
    return res.writeHead(404).end();
  }
  results.requests[key] = (results.requests[key] || 0) + 1;
  const [type, body] = routes.get(key);
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(body);
});

let origin;
async function startBrowser(profile, screen = 'desktop') {
  const browser = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.PM44_CHROMIUM || undefined,
    viewport: { width: screens[screen][0], height: screens[screen][1] },
    isMobile: screen === 'mobile', hasTouch: screen === 'mobile',
    headless: true, serviceWorkers: 'block', locale: 'zh-TW', deviceScaleFactor: 1,
    args: ['--mute-audio', '--disable-background-networking', '--disable-component-update', '--disable-sync',
      '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  browser.setDefaultTimeout(6000);
  results.chromium = browser.browser().version();
  await browser.route('**/*', route => {
    if (route.request().url().startsWith(origin + '/')) return route.continue();
    results.errors.push('Blocked non-test URL');
    return route.abort();
  });
  await browser.addInitScript(() => {
    const observer = new MutationObserver(() => {
      if (!document.body) return;
      window.atBody = { theme: document.documentElement.dataset.theme, ms: performance.now() };
      observer.disconnect();
      requestAnimationFrame(() => {
        window.firstFrame = getComputedStyle(document.body).backgroundColor;
      });
    });
    observer.observe(document, { subtree: true, childList: true });
  });
  return browser;
}

const hex = rgb => '#' + rgb.match(/\d+/g).slice(0, 3).map(x => Number(x).toString(16).padStart(2, '0')).join('');
function contrast(a, b) {
  function luminance(value) {
    return value.slice(1).match(/../g).reduce((sum, x, i) => {
      const c = parseInt(x, 16) / 255;
      return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    }, 0);
  }
  const [x, y] = [luminance(a), luminance(b)].sort((a, b) => b - a);
  return +((x + 0.05) / (y + 0.05)).toFixed(2);
}

async function openPage(context, expected, mode = 'default') {
  const page = await context.newPage();
  page.on('pageerror', error => results.errors.push(error.name + ': ' + error.message));
  if (mode === 'invalid') await page.addInitScript(() => localStorage.setItem('ui_theme', '__proto__'));
  if (['blocked', 'read', 'write', 'quota'].includes(mode)) {
    await page.addInitScript(mode => {
      // Each failure starts with a known, valid preference in the test profile.
      localStorage.setItem('ui_theme', 'pink');
      localStorage.removeItem('ui_font_scale');
      window.denied = 0;
      const fail = () => {
        window.denied++;
        throw new DOMException('simulated', mode === 'quota' ? 'QuotaExceededError' : 'SecurityError');
      };
      if (mode === 'blocked') Object.defineProperty(window, 'localStorage', { get: fail });
      else Storage.prototype[mode === 'read' ? 'getItem' : 'setItem'] = fail;
    }, mode);
  }
  await page.goto(origin);
  await page.waitForFunction(() => window.firstFrame && performance.getEntriesByName('first-contentful-paint').length);
  const paint = await page.evaluate(() => ({
    ...window.atBody, firstFrame: window.firstFrame, fcp: performance.getEntriesByName('first-contentful-paint')[0].startTime,
    selected: document.querySelector('.theme-picker :checked')?.value,
  }));
  results.firstPaint.push({ mode, ...paint });
  assert.equal(paint.theme, expected);
  assert.equal(paint.selected, expected);
  assert.equal(hex(paint.firstFrame), themes[expected][1]);
  assert.ok(paint.ms <= paint.fcp, JSON.stringify(paint));
  return page;
}

const radio = (page, value) => page.getByRole('radio', { name: themes[value][0], exact: true });
async function choose(page, value) {
  await radio(page, value).click();
  await page.mouse.move(0, 0);
  assert.equal(await page.locator('.theme-picker :checked').inputValue(), value);
  assert.equal(await page.locator('html').getAttribute('data-theme'), value);
}
async function openLesson(page) {
  await page.locator('[data-tab="library"]').click();
  await page.getByRole('button', { name: '開啟學習' }).click();
  await page.locator('.dialogue-card').waitFor();
  await page.waitForFunction(() => document.querySelector('#jpImageFrame img').naturalWidth > 0);
}

async function exerciseKeyboard(page) {
  assert.equal(await page.getByRole('radiogroup', { name: '主題' }).count(), 1);
  await page.keyboard.press('Tab');
  for (const theme of Object.keys(themes)) {
    if (theme !== 'earth') await page.keyboard.press('ArrowRight');
    const state = await radio(page, theme).evaluate(input => {
      const label = getComputedStyle(input.parentNode);
      const mark = getComputedStyle(input, '::after');
      return { checked: input.checked, focus: input.matches(':focus-visible'), outline: label.outlineColor,
        width: label.outlineWidth, style: label.outlineStyle, swatch: getComputedStyle(input).backgroundColor,
        mark: mark.borderBottomColor, markWidth: mark.borderBottomWidth, panel: getComputedStyle(document.querySelector('header')).backgroundColor };
    });
    assert.ok(state.checked && state.focus);
    assert.equal(state.width, '3px');
    assert.equal(state.style, 'solid');
    assert.equal(hex(state.outline), themes[theme][2]);
    assert.equal(hex(state.swatch), themes[theme][2]);
    assert.equal(state.markWidth, '2px');
    assert.equal(hex(state.mark), '#ffffff');
    const focusContrast = contrast(hex(state.outline), hex(state.panel));
    assert.ok(focusContrast >= 3);
    results.keyboard.push({ theme, ...state, focusContrast });
  }
  await page.keyboard.press('ArrowLeft');
  assert.ok(await radio(page, 'pink').isChecked());
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.tab), 'jp');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.evaluate(() => document.activeElement.value), 'pink');
  await radio(page, 'earth').focus();
  await page.keyboard.press('Space');
  assert.ok(await radio(page, 'earth').isChecked());
  assert.equal(await page.evaluate(() => localStorage.getItem('ui_theme')), 'earth');
}

async function measure(page, theme, tab) {
  await page.evaluate(async () => {
    await Promise.all(document.getAnimations().map(a => a.finished));
  });
  const data = await page.evaluate(tab => {
    const style = sel => getComputedStyle(document.querySelector(sel));
    const button = { jp: '#btnPlayAll', chat: '#btnSend', library: '.lib-actions button', batch: '#btnStartBatch' }[tab];
    const field = { jp: '#jpScenario', chat: '#promptInput', library: '#libSearch', batch: '#batchCount' }[tab];
    const panel = { jp: '.dialogue-card', chat: '.composer', library: '.lib-card', batch: '#view-batch .card' }[tab];
    const pair = (fg, bg = fg) => [style(fg).color, style(bg).backgroundColor];
    const wide = [...document.querySelectorAll('*')].filter(el =>
      el.clientWidth && el.scrollWidth > el.clientWidth + 1).map(el => [el.id || el.className || el.tagName, el.clientWidth, el.scrollWidth]);
    const labels = [...document.querySelectorAll('.theme-picker label')];
    const labelBoxes = labels.map(el => el.getBoundingClientRect());
    const labelsFit = labelBoxes.every((box, i) => box.left >= 0 && box.right <= innerWidth &&
      box.y >= 0 && box.bottom <= innerHeight && (!i || box.left >= labelBoxes[i - 1].right));
    const view = document.querySelector('.view.active');
    const image = document.querySelector('#jpImageFrame img');
    const controlsVisible = [button, field, panel].every(sel => {
      const element = document.querySelector(sel);
      return view.contains(element) && element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    });
    return {
      controlsVisible,
      viewport: [innerWidth, innerHeight], pageWidth: document.documentElement.scrollWidth,
      viewWidth: [view.clientWidth, view.scrollWidth], wide, labelsFit, view: view.id,
      selected: document.querySelector('.theme-picker :checked').value,
      filter: getComputedStyle(image).filter, panel: style(panel).backgroundColor,
      body: pair('body'), hint: pair('.tab-btn:not(.active)', '.tabs'), primary: pair(button),
      selectedTab: pair('.tab-btn.active'), field: pair(field), choice: pair('.theme-picker label:has(:checked)'),
      japanese: pair('.ja-line', '.dialogue-item'), reading: pair('.reading-line', '.dialogue-item'),
      translation: pair('.zh-line', '.dialogue-item'), info: pair('#jpStatusBanner'),
      accent: style('#toggleReading').accentColor, saved: localStorage.getItem('ui_theme'),
    };
  }, tab);
  const [, bg, accent, panel] = themes[theme];
  assert.equal(data.view, 'view-' + tab);
  assert.ok(data.controlsVisible);
  assert.equal(data.pageWidth, data.viewport[0]);
  assert.equal(data.viewWidth[0], data.viewWidth[1]);
  assert.ok(data.labelsFit);
  assert.deepEqual(data.wide, [], JSON.stringify({ tab, theme, data }));
  assert.equal(data.filter, 'none');
  assert.equal(data.selected, theme);
  assert.equal(data.saved, theme);
  assert.equal(hex(data.panel), panel);
  assert.equal(hex(data.accent), accent);
  const ratios = {};
  for (const key of ['body', 'hint', 'primary', 'selectedTab', 'choice', 'field', 'japanese', 'reading', 'translation', 'info']) {
    data[key] = data[key].map(hex);
    ratios[key] = contrast(...data[key]);
    assert.ok(ratios[key] >= 4.5, JSON.stringify({ theme, key, data }));
  }
  assert.deepEqual(data.body, ['#25262b', bg]);
  assert.deepEqual(data.hint, ['#555861', bg]);
  assert.deepEqual(data.primary, ['#ffffff', accent]);
  assert.deepEqual(data.selectedTab, data.primary);
  assert.deepEqual(data.choice, [accent, bg]);
  assert.deepEqual(data.field, ['#25262b', panel]);
  return { theme, tab, ...data, ratios };
}

async function checkLiveState(page, screen) {
  await page.locator('#jpScenario').fill('未儲存的情境草稿');
  await page.locator('#jpImagePrompt').fill('A test draft');
  await page.locator('#jpTurns').selectOption('8');
  await page.locator('#jpFemaleVoice').selectOption('coral');
  await page.locator('#toggleRomaji').uncheck();
  await page.locator('#btnPlayAll').click();
  await page.waitForFunction(() => activeAudio && !activeAudio.paused && activeAudio.currentTime > 0.05);
  const before = await page.evaluate(() => {
    window.testAudio = activeAudio;
    window.interruptions = [];
    for (const ev of ['pause', 'ended', 'error', 'seeking', 'emptied']) {
      activeAudio.addEventListener(ev, () => window.interruptions.push(ev));
    }
    window.testLesson = currentRecord;
    window.testLine = document.querySelector('.dialogue-item.playing');
    return activeAudio.currentTime;
  });
  for (const theme of ['pink', 'earth', 'blue']) await choose(page, theme);
  await page.waitForFunction(t => activeAudio.currentTime > t + 0.2, before);
  const after = await page.evaluate(() => ({
    time: activeAudio.currentTime, sameAudio: activeAudio === window.testAudio, paused: activeAudio.paused,
    sameLesson: currentRecord === window.testLesson, sameLine: document.querySelector('.dialogue-item.playing') === window.testLine,
    interruptions: window.interruptions.slice(), playing: btnPlayAll.disabled && btnStopAudio.offsetWidth > 0,
    drafts: [jpScenario.value, jpImagePrompt.value, jpTurns.value, jpFemaleVoice.value, toggleRomaji.checked],
  }));
  assert.ok(after.sameAudio && after.sameLesson && after.sameLine && !after.paused && after.playing);
  assert.deepEqual(after.interruptions, []);
  assert.deepEqual(after.drafts, ['未儲存的情境草稿', 'A test draft', '8', 'coral', false]);
  results.audio.push({ screen, before, ...after });
  await page.locator('#btnStopAudio').click();
}

async function exerciseTabs(page, screen, dir) {
  // Start on blue so each of the 24 checks changes the preference.
  await choose(page, 'blue');
  await openLesson(page);
  for (const tab of ['jp', 'chat', 'library', 'batch']) {
    if (tab !== 'jp') await page.locator('[data-tab="' + tab + '"]').click();
    if (tab === 'chat') await page.locator('#promptInput').fill('不送出的草稿');
    if (tab === 'library') {
      await page.locator('.lib-card').waitFor();
      await page.locator('#libSearch').fill('拉麵');
      await page.locator('#libLevelFilter').selectOption('N4');
    }
    if (tab === 'batch') {
      await page.locator('#batchCount').selectOption('25');
      await page.locator('#batchGenAudio').check();
    }
    const state = () => page.evaluate(() => [...document.querySelectorAll('.view input, .view select, .view textarea')]
      .map(e => [e.id, e.value, e.checked, e.disabled]));
    const initial = await state();
    await page.waitForFunction(() => [...document.images].every(img => img.complete));
    const content = await page.evaluateHandle(() => ({
      lesson: currentRecord, line: document.querySelector('.dialogue-item'),
      image: document.querySelector('#jpImageFrame img'), view: document.querySelector('.view.active'),
    }));
    for (const theme of Object.keys(themes)) {
      const from = await page.locator('html').getAttribute('data-theme');
      assert.notEqual(from, theme);
      const requests = [];
      const observe = req => requests.push(req.resourceType());
      page.on('request', observe);
      await choose(page, theme);
      const measurement = await measure(page, theme, tab);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      page.off('request', observe);
      assert.deepEqual(requests, []);
      const sameContent = await content.evaluate(({ lesson, line, image, view }) =>
        lesson === currentRecord && line.isConnected && image.isConnected && view.matches('.view.active'));
      assert.ok(sameContent);
      results.checks.push({ ...measurement, from, sameContent, addedRequests: requests.length });
      assert.deepEqual(await state(), initial);
      if (tab === 'jp') {
        await capture(page, dir, screen, theme);
        const button = page.locator('#btnPlayAll');
        await button.hover();
        await page.evaluate(() => Promise.all(document.getAnimations().map(a => a.finished)));
        assert.equal(hex(await button.evaluate(el => getComputedStyle(el).backgroundColor)), themes[theme][4]);
      }
    }
    await content.dispose();
  }
  await page.locator('[data-tab="jp"]').click();
  await checkLiveState(page, screen);
}

async function capture(page, dir, screen, theme) {
  await page.evaluate(async mobile => {
    await document.fonts.ready;
    if (mobile) {
      document.querySelector('.dialogue-card').scrollIntoView({ block: 'start' });
      document.getElementById('view-jp').scrollTop -= 12;
    }
    await Promise.all(document.getAnimations().map(a => a.finished));
  }, screen === 'mobile');
  const positions = await page.evaluate(() => Object.fromEntries([
    '.theme-picker', '#btnPlayAll', '.gender-btn', '.tts-btn', '.ja-line', '.reading-line', '.zh-line',
  ].map(sel => {
    const { x, y, width, height } = document.querySelector(sel).getBoundingClientRect();
    return [sel, [x, y, width, height]];
  })));
  for (const [selector, [x, y, w, h]] of Object.entries(positions)) {
    assert.ok(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= screens[screen][0] && y + h <= screens[screen][1],
      selector + ' outside viewport ' + JSON.stringify(positions));
  }
  const previous = results.screenshots.find(item => item.screen === screen);
  if (previous) assert.deepEqual(positions, previous.positions);
  const file = screen + '-' + theme + '.png';
  const data = await page.screenshot({ animations: 'disabled', fullPage: false });
  assert.deepEqual([data.readUInt32BE(16), data.readUInt32BE(20)], screens[screen]);
  fs.writeFileSync(path.join(dir, file), data, { flag: 'wx' });
  results.screenshots.push({ screen, file, positions, sha256: createHash('sha256').update(data).digest('hex') });
}

async function checkWidths(page) {
  results.widths = [];
  for (const scale of ['115%', '160%']) {
    if (scale === '160%') {
      for (let i = 0; i < 5; i++) await page.locator('#btnFontInc').click();
    }
    assert.equal(await page.locator('#fontScaleLabel').innerText(), scale);
    for (const tab of ['jp', 'chat', 'library', 'batch']) {
      await page.locator('[data-tab="' + tab + '"]').click();
      if (tab === 'library') await page.locator('.lib-card').waitFor();
      for (const width of [320, 360, 375, 390, 414, 768, 800, 801, 960, 961, 1024, 1121, 1280, 1536]) {
        await page.setViewportSize({ width, height: 844 });
        const sizes = await page.evaluate(() => {
          const view = document.querySelector('.view.active');
          const wide = [...document.querySelectorAll('*')].filter(el =>
            el.clientWidth && el.scrollWidth > el.clientWidth + 1).map(el => el.id || el.className || el.tagName);
          return { page: document.documentElement.scrollWidth, view: view.scrollWidth, wide };
        });
        assert.deepEqual(sizes, { page: width, view: width, wide: [] }, JSON.stringify({ tab, scale, width, sizes }));
        results.widths.push({ tab, scale, width, ...sizes });
      }
    }
  }
}

async function checkFailures(context) {
  for (const mode of ['invalid', 'blocked', 'read', 'write', 'quota']) {
    const canRead = mode === 'write' || mode === 'quota';
    const page = await openPage(context, canRead ? 'pink' : 'earth', mode);
    if (mode === 'invalid') assert.equal(await page.evaluate(() => localStorage.getItem('ui_theme')), 'earth');
    await choose(page, canRead ? 'earth' : 'pink');
    await page.locator('[data-tab="chat"]').click();
    await page.locator('#btnFontInc').click();
    await choose(page, 'blue');
    assert.equal(await page.locator('#fontScaleLabel').innerText(), '125%');
    assert.ok(await page.locator('#view-chat').isVisible());
    assert.equal(hex(await page.locator('body').evaluate(el => getComputedStyle(el).backgroundColor)), themes.blue[1]);
    if (mode !== 'invalid') assert.ok(await page.evaluate(() => window.denied > 0));
    if (canRead) assert.equal(await page.evaluate(() => localStorage.getItem('ui_theme')), 'pink');
    if (mode === 'invalid') assert.equal(await page.evaluate(() => localStorage.getItem('ui_theme')), 'blue');
    await page.close();
  }
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-test-'));
  const dir = process.argv[2] ? path.resolve(process.argv[2]) : tmp;
  let context;
  try {
    if (dir !== tmp) fs.mkdirSync(dir);
    server.listen(0, '127.0.0.1');
    await require('node:events').once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
    for (const screen of Object.keys(screens)) {
      const profile = path.join(tmp, screen);
      context = await startBrowser(profile, screen);
      const page = await openPage(context, 'earth');
      await exerciseKeyboard(page);
      await exerciseTabs(page, screen, dir);
      assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).sort()), ['ui_font_scale', 'ui_theme']);
      if (screen === 'desktop') await checkWidths(page);
      await context.close();
      context = await startBrowser(profile, screen);
      const reopened = await openPage(context, 'blue', 'restart-' + screen);
      await choose(reopened, 'pink');
      await reopened.close();
      await openPage(context, 'pink', 'new-tab-' + screen);
      await context.close();
      context = null;
      console.log(screen, 'OK');
    }
    context = await startBrowser(path.join(tmp, 'faults'));
    await checkFailures(context);
    await context.close();
    context = null;
    assert.deepEqual(results.errors, []);
    results.finished = new Date();
    fs.writeFileSync(path.join(dir, 'measurements.json'), JSON.stringify(results, null, 2) + '\n', { flag: 'wx' });
    console.log('PASS', results.checks.length, 'theme / tab / screen combinations,', results.screenshots.length, 'screenshots,', results.firstPaint.length, 'first paints');
  } finally {
    if (context) await context.close();
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
