// Node 22.4+ 的內建 WebSocket 與本機 Chromium。測試不讀專案環境檔或資料。
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { spawn, fork } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const host = '127.0.0.1';
const prefix = '.pm42-test-';
const temp = fs.realpathSync(require('node:os').tmpdir());

if (require.main === module && process.send) {
  // 只對隔離副本攔截 fetch。未列出的目的地或重新導向一律拒絕。
  assert.equal(fs.realpathSync(process.cwd()), temp);
  assert.ok(path.basename(process.cwd()).startsWith(prefix));
  const port = Number(process.argv[2]);
  assert.ok(Number.isInteger(port) && port > 0);
  // 故障注入只作用在這個子程序的測試索引，下一次寫入就解除。
  const index = path.resolve('data/index.json');
  const write = fs.writeFileSync;
  let failIndex = false;
  process.on('message', (message) => {
    if (message === 'failIndexOnce') {
      failIndex = true;
      process.send('armed');
    }
  });
  fs.writeFileSync = function (file, ...args) {
    if (failIndex && file === index) {
      failIndex = false;
      throw new Error('模擬索引寫入失敗');
    }
    return write.call(this, file, ...args);
  };
  const localFetch = global.fetch;
  global.fetch = (target, init) => {
    const url = new URL(target);
    assert.equal(url.origin, 'https://api.openai.com');
    assert.ok(['/v1/chat/completions', '/v1/images/generations', '/v1/audio/speech'].includes(url.pathname));
    return localFetch(`http://${host}:${port}${url.pathname}`, { ...init, redirect: 'error' });
  };
  const listen = http.Server.prototype.listen;
  http.Server.prototype.listen = function (requested, address, callback) {
    assert.equal(requested, 0);
    assert.equal(address, host);
    this.once('listening', () => process.send(this.address().port));
    return listen.call(this, requested, address, callback);
  };
  // Simulate the Live socket at the transport boundary. Account for each
  // spoken line through the same loopback queue as the lesson requests.
  const { fakeLive, tone, caption, delta } = require('../test/support');
  const { liveOptions } = fakeLive({ async output(c) {
    try {
      const res = await localFetch(`http://${host}:${port}/v1/live/sessions`, {
        method: 'POST', redirect: 'error', headers: { authorization: 'Bearer offline' },
        body: JSON.stringify({ model: c.session.model, voice: c.session.audio.output.voice, input: c.text }),
      });
      if (!res.ok) return c.emit({ type: 'error', error: { code: 'permission_denied' } });
      const result = await res.json();
      const ms = Math.max(620, [...c.text].length * 50);
      c.emit(caption(result.mismatch ? '別の文。' : c.text, 0, ms));
      c.emit(delta(tone(ms)));
    } catch (error) { c.fail(error); }
  } });
  const { createApp } = require(path.resolve('server.js'));
  const { server } = createApp({ getApiKey: () => 'offline', liveOptions: { ...liveOptions, sessionMs: 5000 } });
  server.listen(0, host);
}

async function until(probe, message) {
  const end = Date.now() + 15000;
  do {
    if (await probe()) return;
    await delay(30);
  } while (Date.now() < end);
  throw new Error(`逾時：${message}`);
}

async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const done = once(child, 'exit', { signal: AbortSignal.timeout(10000) });
  child.kill();
  await done;
}

async function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(temp, prefix));
  const downloads = path.join(dir, 'downloads');
  // A separate browser home keeps Chromium's default profile distinct from
  // both the app sandbox and the profile explicitly used for this run.
  const parent = fs.realpathSync(process.env.TEST_PROFILE || require('node:os').tmpdir());
  const home = fs.mkdtempSync(path.join(parent, 'jp-browser-'));
  const local = path.join(home, 'AppData', 'Local');
  const env = {
    SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
    TEMP: dir, TMP: dir, TMPDIR: dir, HOME: home, USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: local, XDG_CONFIG_HOME: dir, XDG_CACHE_HOME: dir,
    // Windows 下載快取會展開 %SystemDrive%\ProgramData，確保也落在隔離目錄。
    SystemDrive: dir, ProgramData: path.join(dir, 'ProgramData'),
  };
  let app, browser, ws;
  const calls = [];
  const replies = [];
  const unexpected = [];
  const fake = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || !req.url.startsWith('/v1/')) return res.writeHead(403).end();
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) raw += chunk;
    calls.push({ url: req.url, body: JSON.parse(raw) });
    const next = replies.shift();
    if (!next || req.headers.authorization !== 'Bearer offline') {
      unexpected.push(req.url);
      return res.writeHead(500).end('{}');
    }
    if (next.gate) await next.gate;
    if (next.error) return res.writeHead(503).end('{"error":{"message":"離線失敗"}}');
    if (req.url === '/v1/live/sessions') return res.end(JSON.stringify({ mismatch: next.mismatch }));
    if (req.url === '/v1/audio/speech') return res.end('offline-audio');
    if (req.url === '/v1/images/generations') return res.end('{"data":[{"b64_json":"dGVzdA=="}]}');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(next.value) } }] }));
  });
  t.after(async () => {
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ id: 0, method: 'Browser.close' }));
      await Promise.race([once(browser, 'exit'), delay(1500)]);
    }
    await stop(browser);
    await stop(app);
    fake.closeAllConnections();
    fake.close();
    const resolved = fs.realpathSync(dir);
    assert.equal(path.dirname(resolved), temp);
    assert.equal(path.basename(resolved), path.basename(dir));
    assert.ok(path.basename(resolved).startsWith(prefix));
    // 等候瀏覽器子程序放開 Windows 快取檔，最終若仍無法清理就讓測試失敗。
    await fs.promises.rm(resolved, { recursive: true, maxRetries: 10, retryDelay: 200 });
    assert.equal(path.dirname(fs.realpathSync(home)), parent);
    assert.ok(path.basename(home).startsWith('jp-browser-'));
    await fs.promises.rm(home, { recursive: true, maxRetries: 10, retryDelay: 200 });
    assert.deepEqual(unexpected, []);
    assert.equal(replies.length, 0, '假上游仍有未取用回應');
  });

  fs.mkdirSync(downloads);
  fs.mkdirSync(path.join(dir, 'public'));
  fs.mkdirSync(path.join(dir, 'lib'));
  for (const file of ['server.js', 'public/index.html', 'public/narration.js',
                      'public/speakers.js', 'public/speaker-editor.js',
                      'lib/tts.js', 'lib/audio.js', 'lib/live.js', 'lib/live-socket.js']) {
    fs.copyFileSync(path.join(root, file), path.join(dir, file));
  }
  fake.listen(0, host);
  await once(fake, 'listening');
  const port = fake.address().port;
  let base;
  async function restart() {
    await stop(app);
    app = fork(__filename, [String(port)], {
      cwd: dir, env, windowsHide: true, execArgv: [],
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    const [bound] = await once(app, 'message', { signal: AbortSignal.timeout(10000) });
    base = `http://${host}:${bound}`;
    console.log(`隔離服務 ${base}，假上游 http://${host}:${port}`);
  }

  async function chrome() {
    const exe = [
      process.env.CHROME_PATH,
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      '/usr/bin/chromium', '/usr/bin/google-chrome',
    ].find((p) => p && fs.existsSync(p));
    assert.ok(exe, '請以 CHROME_PATH 指定已安裝的 Chromium');
    const profile = path.join(dir, 'profile');
    fs.mkdirSync(path.join(local, 'Google', 'Chrome', 'User Data'), { recursive: true });
    browser = spawn(exe, [
      '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
      '--enable-automation', '--mute-audio', '--disable-audio-output',
      '--disable-background-networking', '--disable-sync', '--disable-component-update', '--disable-default-apps',
      '--disable-gpu', '--remote-debugging-address=127.0.0.1', '--disable-quic', '--disable-breakpad', '--disable-crash-reporter', '--remote-debugging-port=0',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      `--proxy-server=http://${host}:${port}`, '--proxy-bypass-list=127.0.0.1',
      `--user-data-dir=${profile}`, `--disk-cache-dir=${path.join(dir, 'cache')}`, 'about:blank',
    ], { cwd: dir, windowsHide: true, env, stdio: 'ignore' });
    const active = path.join(profile, 'DevToolsActivePort');
    await until(() => {
      assert.equal(browser.exitCode, null, `瀏覽器提前結束 ${browser.exitCode}`);
      return fs.existsSync(active) && fs.readFileSync(active, 'utf8').includes('/devtools/browser/');
    }, '隔離瀏覽器');
    const [debug, endpoint] = fs.readFileSync(active, 'utf8').split(/\r?\n/);
    ws = new WebSocket(`ws://${host}:${debug}${endpoint}`);
    await once(ws, 'open');
    let id = 0;
    let sessionId;
    const pending = new Map();
    ws.onmessage = ({ data }) => {
      const msg = JSON.parse(data);
      const callback = pending.get(msg.id);
      if (callback) {
        pending.delete(msg.id);
        callback(msg);
      }
    };
    function send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(method)), 15000);
        pending.set(++id, ({ result, error }) => {
          clearTimeout(timer);
          if (error || result.exceptionDetails) reject(new Error(JSON.stringify(error || result.exceptionDetails)));
          else resolve(result);
        });
        ws.send(JSON.stringify({ id, method, params, sessionId }));
      });
    }
    const flags = (await send('Browser.getBrowserCommandLine')).arguments;
    for (const flag of ['--mute-audio', '--disable-audio-output', `--user-data-dir=${profile}`]) {
      assert.ok(flags.includes(flag), flag);
    }
    console.log('隔離瀏覽器', (await send('Browser.getVersion')).product, flags.filter((arg) => arg.includes('audio') || arg.startsWith('--user-data-dir=')));
    await send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: downloads });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }));
    await send('Page.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: "window.confirm = message => message.startsWith('啟用本批付費配音？')",
    });
    const run = async (expression) => (await send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true, userGesture: true,
    })).result.value;
    const wait = (expr) => until(() => run(expr), expr);
    async function open() {
      await send('Page.navigate', { url: 'about:blank' });
      await wait('location.href === "about:blank"');
      await send('Page.navigate', { url: base + '/' });
      await wait('document.readyState === "complete" && document.getElementById("keyBadge")?.classList.contains("ok")');
      await run('speakerEditor.ready');
    }
    async function download() {
      const seen = fs.readdirSync(downloads);
      await run('btnDownloadMd.click()');
      const file = () => fs.readdirSync(downloads).find((name) => !seen.includes(name) && !name.endsWith('.crdownload'));
      await until(file, '下載 Markdown');
      return fs.readFileSync(path.join(downloads, file()), 'utf8');
    }
    await open();
    return { run, wait, open, download };
  }

  async function api(route, body, status = 200, method = body ? 'POST' : 'GET') {
    const res = await fetch(base + route, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), redirect: 'error',
    });
    const result = await res.json();
    assert.equal(res.status, status, route + ' ' + JSON.stringify(result.error));
    return result;
  }
  await restart();
  async function failIndexOnce() {
    const ack = once(app, 'message', { signal: AbortSignal.timeout(5000) });
    app.send('failIndexOnce');
    const [message] = await ack;
    assert.equal(message, 'armed');
  }
  return { dir, calls, replies, restart, chrome, api, failIndexOnce };
}

module.exports = { sandbox, until };
