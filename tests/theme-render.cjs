// Run from the repository root. Writes evidence even when a visual assertion fails.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const { chromium } = require('playwright-core');
const { PNG } = require('playwright-core/lib/utilsBundle');

if (!process.argv[2]) throw Error('Pass a new output directory');
const out = path.resolve(process.argv[2]);
const screens = { desktop: [1536, 960], mobile: [390, 896] };
const colors = { earth: '#f5f1e8', pink: '#fdeef3', blue: '#edf3fa' };
const report = { start: new Date(), requests: {}, errors: [], paint: [], early: [], boxes: [], focus: [], header: [] };
const write = (name, bytes) => fs.writeFileSync(path.join(out, name), bytes, { flag: 'wx' });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const html = Buffer.from(fs.readFileSync('public/index.html', 'utf8').replace(/\r\n/g, '\n'));
const split = 32874;
const fixtures = {
  '/': ['text/html', html],
  '/seed': ['text/html', '<!doctype html><title>test</title>'],
  '/themes.js': ['text/javascript', fs.readFileSync('public/themes.js')],
  '/themes.css': ['text/css', fs.readFileSync('public/themes.css')],
  '/ramen.svg': ['image/svg+xml', fs.readFileSync('tests/ramen.svg')],
  '/api/status': ['application/json', '{"configured":false}'],
};
for (const [name, fill] of [['light', '#fff'], ['dark', '#111']]) {
  fixtures['/' + name + '.svg'] = ['image/svg+xml',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 780 540"><rect width="780" height="540" fill="' + fill + '"/></svg>'];
}
let origin, picture = 'ramen';
const server = http.createServer((req, res) => {
  const { pathname, search } = new URL(req.url, origin);
  const coverImage = '/' + picture + '.svg';
  const item = { id: 'demo-ramen', title_ja: 'ラーメン屋で順番待ち', title_zh: '在拉麵店候位', levelCode: 'N4', coverImage };
  const response = {
    '/api/lessons': ['application/json', JSON.stringify({ lessons: [item] })],
    '/api/lessons/demo-ramen': ['application/json', JSON.stringify({ ...item, images: [{ url: coverImage }], lesson: item })],
    ...fixtures,
  }[pathname];
  if (req.method !== 'GET' || !response) {
    report.errors.push('Unexpected method or path');
    return res.writeHead(404).end();
  }
  report.requests[pathname] = (report.requests[pathname] || 0) + 1;
  const [type, bytes] = response;
  res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
  if (pathname === '/' && search === '?stream') {
    res.write(bytes.subarray(0, split));
    setTimeout(() => res.end(bytes.subarray(split)), 1800);
  } else if (req.headers.referer === origin + '/?slow' && pathname.startsWith('/themes.')) {
    setTimeout(() => res.end(bytes), pathname.endsWith('.js') ? 220 : 380);
  } else res.end(bytes);
});

function pixel(image, x, y) {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) throw Error('Sample outside image');
  const start = (image.width * y + x) * 4;
  return '#' + image.data.toString('hex', start, start + 3);
}
function contrast(a, b) {
  const luminance = color => color.slice(1).match(/../g).reduce((sum, part, i) => {
    const c = parseInt(part, 16) / 255;
    return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0);
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
const rect = el => {
  const { x, y, width, height } = el.getBoundingClientRect();
  return { x, y, width, height };
};
async function crop(page, file, clip) {
  const bytes = await page.screenshot({ clip });
  write(file, bytes);
  return PNG.sync.read(bytes);
}

async function state(page) {
  return page.evaluate(() => {
    const bg = getComputedStyle(document.body).backgroundColor;
    return { ms: performance.now(), ready: document.readyState,
      root: document.documentElement.dataset.theme, selected: document.querySelector('.theme-picker :checked')?.value || null,
      saved: localStorage.getItem('ui_theme'), bg: '#' + bg.match(/\d+/g).map(n => (+n).toString(16).padStart(2, '0')).join('') };
  });
}
function matches(value, theme, saved = theme) {
  return value.root === theme && value.selected === theme && value.bg === colors[theme] && value.saved === saved;
}

// Count the actual white check inside each 16px swatch, independently of the DOM state.
function painted(image, centers, background) {
  const marked = [];
  const white = centers.map(({ value, x, y }) => {
    let count = 0;
    for (let i = x - 5; i < x + 5; i++) for (let j = y - 5; j < y + 5; j++) {
      const k = (j * image.width + i) * 4;
      if (Math.min(...image.data.subarray(k, k + 3)) >= 230) count++;
    }
    if (count >= 5) marked.push(value);
    return count;
  });
  const bg = pixel(image, background.x, background.y);
  return { white, marked, bg, consistent: marked.length === 1 && colors[marked[0]] === bg };
}

async function firstPaint(context, screen, mode, expected, action = '', denied = false) {
  const id = [screen, mode, expected, action, denied ? 'denied' : ''].filter(Boolean).join('-');
  const seed = await context.newPage();
  await seed.goto(origin + '/seed');
  await seed.evaluate(theme => localStorage.setItem('ui_theme', theme), expected);
  await seed.close();
  const page = await context.newPage();
  if (denied) await page.addInitScript(() => {
    window.writeAttempts = 0;
    Storage.prototype.setItem = key => {
      if (key === 'ui_theme') window.writeAttempts++;
      throw new DOMException('simulated', 'SecurityError');
    };
  });
  const cdp = await context.newCDPSession(page);
  const frames = [];
  cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
    frames.push(Buffer.from(data, 'base64'));
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  await page.goto(origin + '/?' + mode, { waitUntil: 'commit' });
  await page.waitForFunction(() => document.querySelector('#btnTestConn')?.offsetWidth &&
    performance.getEntriesByName('first-contentful-paint').length);
  const points = await page.evaluate(() => {
    const tabs = document.querySelector('.tabs').getBoundingClientRect();
    const header = document.querySelector('header').getBoundingClientRect();
    return { centers: [...document.querySelectorAll('.theme-picker input')].map(input => {
      const box = input.getBoundingClientRect();
      return { value: input.value, x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    }), background: innerWidth > 960
      ? { x: innerWidth - 24, y: Math.ceil(header.bottom) + 4 }
      : { x: Math.round(tabs.x + tabs.width / 2), y: Math.round(tabs.y) + 2 },
      fcp: performance.getEntriesByName('first-contentful-paint')[0].startTime };
  });
  const captureHeader = async suffix => {
    const shot = await cdp.send('Page.captureScreenshot', {
      format: 'png',
    });
    const bytes = Buffer.from(shot.data, 'base64');
    write(id + suffix + '.png', bytes);
    return painted(PNG.sync.read(bytes), points.centers, points.background);
  };
  const initial = await state(page);
  let early;
  if (action) {
    const start = await page.evaluate(() => performance.getEntriesByType('resource').length);
    if (action === 'mouse') {
      const point = points.centers.find(p => p.value === 'blue');
      await page.mouse.click(point.x, point.y);
    } else {
      await page.keyboard.press('Tab');
      // If no radio was selected (the regression), Tab starts on earth.
      if (await page.evaluate(() => document.activeElement.value === 'earth')) await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
    }
    const during = await state(page);
    const loading = await captureHeader('-loading');
    const stillLoading = await page.evaluate(() => document.readyState === 'loading');
    const added = await page.evaluate(() => performance.getEntriesByType('resource').length) - start;
    await page.waitForLoadState('load');
    const complete = await state(page);
    const final = await captureHeader('-complete');
    const timings = await page.evaluate(() => ({
      dom: performance.getEntriesByType('navigation')[0].domContentLoadedEventStart, denied: window.writeAttempts || 0,
    }));
    const saved = denied ? 'pink' : 'blue';
    early = { id, initial, during, complete, loading, stillLoading, final, added, timings, saved };
  } else await page.waitForLoadState('load');
  await page.waitForTimeout(100);
  await cdp.send('Page.stopScreencast');
  const images = [], blank = [];
  for (const bytes of frames) {
    const png = PNG.sync.read(bytes);
    // A completely uniform canvas has no content yet. A missing check is never a reason to skip a frame.
    const rgba = new Uint32Array(png.data.buffer, png.data.byteOffset, png.width * png.height);
    if (rgba.every(value => value === rgba[0])) {
      blank.push(pixel(png, 0, 0));
      continue;
    }
    if (png.width !== screens[screen][0] || png.height !== screens[screen][1]) {
      write(id + '-unexpected.png', bytes);
      throw Error('Unexpected frame size ' + png.width + 'x' + png.height);
    }
    if (!images.length) write(id + '-first.png', bytes);
    images.push(painted(png, points.centers, points.background));
  }
  const sequence = images.map(img => img.marked.join('+')).filter((value, i, all) => i === 0 || value !== all[i - 1]);
  const ok = blank.every(bg => bg === '#ffffff' || bg === colors[expected]) &&
    images.length > 0 && images.every(img => img.consistent) && matches(initial, expected) &&
    sequence.join('/') === (action ? 'pink/blue' : expected);
  report.paint.push({ id, expected, initial, points, frameCount: frames.length, blank, images, sequence, ok });
  await page.close();
  if (early) {
    const reopened = await context.newPage();
    await reopened.goto(origin);
    early.reopened = await state(reopened);
    await reopened.close();
    early.ok = ok && initial.ready === 'loading' && early.during.ready === 'loading' && early.timings.dom >= 1800 &&
      early.stillLoading && early.added === 0 && (!denied || early.timings.denied > 0) && matches(early.during, 'blue', early.saved) &&
      matches(early.complete, 'blue', early.saved) && matches(early.reopened, early.saved) &&
      [early.loading, early.final].every(p => p.consistent && p.marked[0] === 'blue');
    report.early.push(early);
  }
}

async function choose(page, theme) {
  await page.locator('.theme-picker [value="' + theme + '"]').click();
  await page.mouse.move(0, 0);
  await page.evaluate(() => Promise.all(document.getAnimations().map(a => a.finished)));
  if (!matches(await state(page), theme)) throw Error('Theme not applied');
}

async function checkBox(page, width, scale, theme) {
  const id = ['box', width, scale, theme].join('-');
  await choose(page, theme);
  const audio = page.locator('#batchGenAudio');
  const label = page.locator('label:has(#batchGenAudio)');
  await label.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await page.locator('#batchGenImage').focus();
  await page.keyboard.press('Tab');
  const metrics = await audio.evaluate(el => {
    const label = el.parentElement, row = label.parentElement, box = el.getBoundingClientRect();
    const text = document.createRange();
    text.selectNodeContents(label.lastChild);
    const right = label.getBoundingClientRect().right;
    return { tab: document.activeElement === el && el.matches(':focus-visible'), off: !el.checked,
      page: [innerWidth, document.documentElement.scrollWidth], textInside: [...text.getClientRects()].every(r =>
        r.right <= right + 1 && r.left >= box.right), lineCount: text.getClientRects().length,
      hit: document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === el,
      sizes: [el, label, row, row.parentElement, document.querySelector('.view.active')].map(e => [e.clientWidth, e.scrollWidth]) };
  });
  const box = await audio.evaluate(rect);
  const reference = await page.locator('#batchGenImage').evaluate(rect);
  const bounds = await label.evaluate(rect);
  const clip = { x: Math.floor(bounds.x) - 6, y: Math.floor(bounds.y) - 6,
    width: Math.ceil(bounds.width) + 12, height: Math.ceil(bounds.height) + 12 };
  const off = await crop(page, id + '-off.png', clip);
  await page.keyboard.press('Space');
  const checked = await audio.isChecked();
  const checkedBox = await audio.evaluate(rect);
  const on = await crop(page, id + '-on.png', clip);
  await label.click({ position: { x: 34, y: bounds.height / 2 } });
  const reset = !await audio.isChecked();
  let changed = 0;
  for (let x = Math.round(box.x); x < Math.round(box.x + box.width); x++) {
    for (let y = Math.round(box.y); y < Math.round(box.y + box.height); y++) {
      if (pixel(off, x - clip.x, y - clip.y) !== pixel(on, x - clip.x, y - clip.y)) changed++;
    }
  }
  const ok = [box, checkedBox].every(b => b.width === reference.width && b.height === reference.height &&
    b.width >= 13 && b.height >= 13) && metrics.tab && metrics.off && metrics.hit && checked && reset &&
    metrics.page.every(n => n === width) && metrics.textInside && metrics.sizes.every(([a, b]) => a === b) && changed >= 100;
  report.boxes.push({ id, width, scale, theme, box, checkedBox, reference, checked, reset, metrics, clip, changed, ok });
}

// Use CSS to locate the expected ring only. All three comparisons use real PNG pixels.
function edges(before, after, bounds, clip, outline, header) {
  const x = Math.round(bounds.x) - clip.x, y = Math.round(bounds.y) - clip.y;
  const left = x - outline.offset - outline.width, top = y - outline.offset - outline.width;
  const right = Math.round(bounds.x + bounds.width) - clip.x + outline.offset + outline.width - 1;
  const bottom = Math.round(bounds.y + bounds.height) - clip.y + outline.offset + outline.width - 1;
  const result = {};
  for (const side of ['top', 'right', 'bottom', 'left']) {
    const horizontal = side === 'top' || side === 'bottom';
    const length = horizontal ? right - left + 1 : bottom - top + 1;
    const corner = header ? 22 : Math.max(0, outline.radius + outline.offset + outline.width);
    const sample = (img, i, depth) => {
      const col = horizontal ? left + i : side === 'left' ? left + depth : right - depth;
      const row = !horizontal ? top + i : side === 'top' ? top + depth : bottom - depth;
      return pixel(img, col, row);
    };
    const ratios = { change: [], outside: [], inside: [] };
    let expectedPixels = 0, seen = 0, middle;
    for (let i = corner; i < length - corner; i++) {
      const outside = sample(after, i, -1);
      const inside = sample(after, i, outline.width);
      for (let d = 0; d < outline.width; d++) {
        const a = sample(before, i, d), b = sample(after, i, d);
        expectedPixels++;
        if (b === outline.color) seen++;
        ratios.change.push(contrast(a, b));
        ratios.outside.push(contrast(b, outside));
        // At the corners the next side of the same ring is not an adjacent background.
        if (i >= outline.width && i < length - outline.width) ratios.inside.push(contrast(b, inside));
        if (i === Math.floor(length / 2) && d === Math.floor(outline.width / 2)) {
          middle = { a, b, outside, inside, change: contrast(a, b), outer: contrast(b, outside), inner: contrast(b, inside) };
        }
      }
    }
    const min = Object.fromEntries(Object.entries(ratios).map(([k, v]) => [k, Math.min(...v)]));
    result[side] = { expectedPixels, seen, min, middle, ok: seen > 0 && (header || seen === expectedPixels) &&
      Object.values(min).every(n => Number.isFinite(n) && n >= 3) };
  }
  return result;
}

async function focus(page, screen, theme, header) {
  const id = [header ? 'header' : 'delete', screen, theme, header ? '' : picture].filter(Boolean).join('-');
  await choose(page, theme);
  const target = page.locator(header ? '.theme-picker label:has(:checked)' : '.thumb-del');
  if (!header) await target.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await page.locator(header ? '[data-tab="jp"]' : '#btnRegenImg').focus();
  const bounds = await target.evaluate(rect);
  const clip = { x: Math.floor(bounds.x) - 9, y: Math.floor(bounds.y) - 9,
    width: Math.ceil(bounds.width) + 18, height: Math.ceil(bounds.height) + 18 };
  if (!header) { clip.x -= 64; clip.width += 64; clip.height += 38; }
  const before = await crop(page, id + '-before.png', clip);
  await page.keyboard.press(header ? 'Shift+Tab' : 'Tab');
  const outline = await target.evaluate(el => {
    const s = getComputedStyle(el);
    return { offset: parseFloat(s.outlineOffset), width: parseFloat(s.outlineWidth), radius: parseFloat(s.borderRadius),
      color: '#' + s.outlineColor.match(/\d+/g).map(n => (+n).toString(16).padStart(2, '0')).join(''),
      focused: el.contains(document.activeElement) && document.activeElement.matches(':focus-visible') };
  });
  const after = await crop(page, id + '-after.png', clip);
  const stable = JSON.stringify(bounds) === JSON.stringify(await target.evaluate(rect));
  const sides = edges(before, after, bounds, clip, outline, header);
  const ok = stable && outline.focused && Object.values(sides).every(s => s.ok);
  report[header ? 'header' : 'focus'].push({ id, bounds, clip, outline, stable, sides, ok });
}

async function runScreen(browser, screen) {
  const [width, height] = screens[screen];
  const context = await browser.newContext({ viewport: { width, height }, isMobile: screen === 'mobile',
    hasTouch: screen === 'mobile', deviceScaleFactor: 1, locale: 'zh-TW', serviceWorkers: 'block' });
  context.on('page', page => page.on('pageerror', error => report.errors.push(error.message)));
  await context.route('**/*', route => {
    if (route.request().url().startsWith(origin + '/')) return route.continue();
    report.errors.push('Non-test URL blocked');
    return route.abort();
  });
  for (const action of ['mouse', 'keyboard']) for (const denied of [false, true]) {
    await firstPaint(context, screen, 'stream', 'pink', action, denied);
  }
  for (const mode of ['full', 'slow']) for (const theme of Object.keys(colors)) {
    await firstPaint(context, screen, mode, theme);
  }
  const page = await context.newPage();
  await page.goto(origin);
  await page.locator('[data-tab="batch"]').click();
  for (const scale of [115, 160]) {
    if (scale === 160) for (let i = 0; i < 5; i++) await page.locator('#btnFontInc').click();
    if (await page.locator('#fontScaleLabel').innerText() !== scale + '%') throw Error('Unexpected scale');
    for (const w of screen === 'desktop' ? [1536, 801, 768] : [390, 320]) {
      await page.setViewportSize({ width: w, height });
      for (const theme of Object.keys(colors)) await checkBox(page, w, scale, theme);
    }
  }
  await page.evaluate(() => localStorage.removeItem('ui_font_scale'));
  await page.setViewportSize({ width, height });
  for (picture of ['ramen', 'light', 'dark']) {
    await page.goto(origin);
    await page.locator('[data-tab="library"]').click();
    await page.getByRole('button', { name: '開啟學習' }).click();
    await page.waitForFunction(src => {
      const img = document.querySelector('.thumb-item img');
      return img?.naturalWidth > 0 && img.src.endsWith(src) && getComputedStyle(img).filter === 'none';
    }, '/' + picture + '.svg');
    for (const theme of Object.keys(colors)) {
      if (picture === 'ramen') await focus(page, screen, theme, true);
      await focus(page, screen, theme, false);
    }
  }
  await context.close();
}

async function main() {
  fs.mkdirSync(out);
  report.input = { sha256: sha(html), length: html.length, split, delay: 1800,
    script: sha(fixtures['/themes.js'][1]), css: sha(fixtures['/themes.css'][1]),
    image: sha(fixtures['/ramen.svg'][1]), runner: sha(fs.readFileSync(__filename)) };
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  report.origin = origin;
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.PM44_CHROMIUM || undefined, headless: true,
      args: ['--mute-audio', '--disable-background-networking', '--disable-component-update', '--disable-sync',
        '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    report.chromium = browser.version();
    for (const screen of Object.keys(screens)) await runScreen(browser, screen);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    report.end = new Date();
    for (const [key, count] of Object.entries({ paint: 20, early: 8, boxes: 30, focus: 18, header: 6 })) {
      const pass = report[key].filter(row => row.ok).length;
      console.log(key, { pass, failed: report[key].length - pass, skipped: count - report[key].length });
      if (pass !== count || report[key].length !== count) process.exitCode = 1;
    }
    if (report.errors.length) process.exitCode = 1;
    write('results.json', JSON.stringify(report, null, 2) + '\n');
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
