'use strict';

const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { scratch, dispose } = require('./support');

// Only a newly spawned headless browser with a private profile is controlled.
// Block all external name resolution. The app and DevTools bind to loopback.
async function browser(t, origin) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Loopback only');
  const dir = scratch(t, process.env.TEST_PROFILE || require('node:os').tmpdir());
  const exe = process.env.TEST_CHROME || [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/chromium', '/usr/bin/google-chrome',
  ].find(s => fs.existsSync(s));
  if (!exe) throw new Error('Set TEST_CHROME to a locally installed Chromium executable');
  const home = path.join(dir, 'home');
  const local = path.join(home, 'AppData', 'Local');
  fs.mkdirSync(path.join(local, 'Google', 'Chrome', 'User Data'), { recursive: true });
  const child = spawn(exe, [
    '--headless=new', '--user-data-dir=' + path.resolve(dir, 'profile'), '--disk-cache-dir=' + path.join(dir, 'cache'),
    '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-component-update',
    '--disable-extensions', '--disable-background-networking', '--disable-default-apps',
    '--disable-crash-reporter', '--disable-gpu', '--disable-breakpad', '--disable-domain-reliability',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--proxy-server=' + origin, '--proxy-bypass-list=127.0.0.1', '--disable-quic',
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--disable-audio-output', 'about:blank',
  ], {
    cwd: dir, windowsHide: true, stdio: 'ignore',
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: dir, TMP: dir,
      SystemDrive: dir, ProgramData: path.join(dir, 'ProgramData'),
      USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: local,
      HOME: home, TMPDIR: dir, XDG_CONFIG_HOME: dir, XDG_CACHE_HOME: dir },
  });
  let socket, id = 0;
  const exit = once(child, 'exit');
  dispose(t, async () => {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ id: ++id, method: 'Browser.close' }));
    }
    const timer = setTimeout(() => child.kill(), 3000);
    try { await exit; } finally { clearTimeout(timer); socket?.close(); }
  });
  const file = path.join(dir, 'profile', 'DevToolsActivePort');
  for (let i = 0; i < 160 && !fs.existsSync(file); i++) await wait(40);
  const [port, endpoint] = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
  socket = new WebSocket('ws://127.0.0.1:' + port + endpoint);
  await once(socket, 'open');
  const pending = new Map();
  socket.onmessage = e => {
    const msg = JSON.parse(e.data);
    pending.get(msg.id)?.(msg);
  };
  function call(method, params, sessionId) {
    const n = ++id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(n); reject(new Error(method + ' timed out')); }, 15000);
      pending.set(n, msg => {
        pending.delete(n);
        clearTimeout(timer);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      });
      socket.send(JSON.stringify({ id: n, method, params, sessionId }));
    });
  }
  const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
  const run = async expression => {
    const { result, exceptionDetails } = await call('Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (exceptionDetails) throw new Error(result.description || exceptionDetails.text);
    return result.value;
  };
  await call('Page.navigate', { url: origin }, sessionId);
  for (let i = 0; i < 200; i++) {
    if (await run("typeof openLessonById === 'function' && document.readyState === 'complete'")) break;
    await wait(30);
  }
  await run('speakerEditor.ready');
  await run('(' + install.toString() + ')()');
  run.downloadMarkdown = async () => {
    const downloads = path.join(dir, 'downloads');
    fs.mkdirSync(downloads, { recursive: true });
    await call('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: downloads });
    const existing = new Set(fs.readdirSync(downloads));
    await run('btnDownloadMd.click()');
    for (let i = 0; i < 200; i++) {
      const name = fs.readdirSync(downloads).find(n => !existing.has(n) && /^[a-f0-9-]{36}$/i.test(n));
      if (name) return fs.readFileSync(path.join(downloads, name));
      await wait(30);
    }
    throw new Error('Markdown download timed out');
  };
  run.closePage = async () => (await call('Target.closeTarget', { targetId })).success;
  run.size = (width, height) => call('Emulation.setDeviceMetricsOverride',
    { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
  run.capture = async () => Buffer.from((await call('Page.captureScreenshot', { format: 'png' }, sessionId)).data, 'base64');
  return run;
}

function install() {
  window.log = { api: [], requests: [], played: 0, errors: 0, confirms: [], urls: 0 };
  window.allow = false;
  window.confirm = text => { log.confirms.push(text); return window.allow; };
  window.until = async (fn, name) => {
    for (let i = 0; i < 400; i++) {
      if (fn()) return true;
      await new Promise(r => setTimeout(r, 25));
    }
    throw new Error('Timeout ' + name + ' ' + document.getElementById('jpStatusBanner').textContent);
  };
  window.press = async selector => {
    const button = document.querySelector(selector);
    if (!button || button.disabled) throw new Error('Unavailable button ' + selector);
    button.click();
    await until(() => !button.disabled, selector);
  };
  const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
  URL.createObjectURL = obj => { log.urls++; return create(obj); };
  URL.revokeObjectURL = url => { log.urls--; revoke(url); };
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    this.addEventListener('ended', () => log.played++);
    this.addEventListener('error', () => log.errors++);
    return play.call(this);
  };
  const actual = window.fetch;
  window.fetch = async (url, options) => {
    if (!String(url).startsWith('/api/')) throw new Error('Nonlocal test request blocked');
    log.api.push([options?.method || 'GET', url]);
    const body = JSON.parse(options?.body || '{}');
    const res = await actual(url, options);
    if (body.favorite != null && window.holdSave) {
      await new Promise(r => { window.releaseSave = r; });
      window.holdSave = false;
    }
    if (url === '/api/tts') {
      log.requests.push({ ...body, status: res.status, used: res.headers.get('X-TTS-Voice'),
        cache: res.headers.get('X-TTS-Cache'), providerUsed: res.headers.get('X-TTS-Provider'),
        modelUsed: res.headers.get('X-TTS-Model') });
    }
    return res;
  };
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

module.exports = { browser, watchPlayer };
