'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { createHash, randomUUID } = require('node:crypto');
const { createApp } = require('../server');

const root = path.resolve(__dirname, '..', '.voice-test');
const cleanups = new WeakMap();
function dispose(t, fn) {
  if (!cleanups.has(t)) {
    const stack = [];
    cleanups.set(t, stack);
    t.after(async () => {
      const errors = [];
      for (const callback of stack.reverse()) {
        try { await callback(); } catch (err) { errors.push(err); }
      }
      if (errors.length) throw errors[0];
    });
  }
  cleanups.get(t).push(fn);
}
function scratch(t, base = root) {
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, 'offline-'));
  dispose(t, () => {
    if (path.dirname(fs.realpathSync(dir)) !== fs.realpathSync(base)) throw new Error('Invalid test directory');
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
  });
  return dir;
}

function tone(duration = 620, tail = 480) {
  const buf = Buffer.alloc((duration + tail) * 48);
  for (let i = 0; i < 24 * duration; i++) buf.writeInt16LE(Math.round(3600 * Math.sin(i * 0.1)), i * 2);
  return buf;
}

function mp3(pcm = tone()) {
  return execFileSync('ffmpeg', ['-v', 'error', '-f', 's16le', '-ar', '24000', '-ac', '1',
    '-i', 'pipe:0', '-f', 'mp3', '-b:a', '96k', 'pipe:1'], {
    input: pcm, windowsHide: true, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
  });
}

// A pipe is not seekable, so FFmpeg omits the Info frame. Prefix the real
// MPEG-2 mono 96 kbps audio with a known ID3v2 tag and a matching Info frame.
function indexedMp3() {
  const buf = mp3(tone(1460, 500));
  const skip = buf.toString('latin1', 0, 3) === 'ID3'
    ? 10 + buf.subarray(6, 10).reduce((n, v) => n * 128 + v, 0) : 0;
  const frames = buf.subarray(skip);
  const tag = Buffer.alloc(44);
  tag.write('ID3');
  tag[3] = 4;
  tag[9] = 34;
  const info = Buffer.alloc(288);
  frames.copy(info, 0, 0, 4);
  info.write('Info', 13);
  info.writeUInt32BE(3, 17);
  info.writeUInt32BE(frames.length / 288, 21);
  info.writeUInt32BE(frames.length + 288, 25);
  const full = Buffer.concat([tag, info, frames]);
  return { full, short: full.subarray(0, 44 + 288 * 26) };
}

function save(dataDir, id = 'B', lines = ['あした。', 'はい。', 'いいえ。']) {
  const dir = path.join(dataDir, 'lessons', id);
  fs.mkdirSync(path.join(dir, 'audio'), { recursive: true });
  const record = { id, lesson: { title_ja: id, dialogue: lines.map((ja, i) => ({
    ja, gender: i % 2 ? 'male' : 'female', speaker: 'test',
  })) } };
  fs.writeFileSync(path.join(dir, 'lesson.json'), JSON.stringify(record));
  return record;
}

function legacyPath(dataDir, id, text, voice = 'shimmer', index = 0) {
  const md5 = createHash('md5').update(voice + ':' + text).digest('hex').slice(0, 8);
  return path.join(dataDir, 'lessons', id, 'audio', 'line_' + String(index + 1).padStart(2, '0') + '_' + voice + '_' + md5 + '.mp3');
}

const delta = buf => ({ type: 'session.output_audio.delta', delta: buf.toString('base64') });
const caption = (text, start_ms = 200, end_ms = 800) =>
  ({ type: 'session.output_transcript.delta', delta: text, start_ms, end_ms });

function fakeLive(options = {}) {
  const calls = [], audits = [];
  function connect({ onOpen, onEvent, onFailure }) {
    const call = { events: [], destroyed: 0, emit: onEvent, fail: onFailure };
    calls.push(call);
    const later = fn => queueMicrotask(() => { if (!call.destroyed) fn(); });
    later(onOpen);
    return {
      send(event) {
        call.events.push(event);
        if (event.type === 'session.start') {
          call.session = structuredClone({ ...event.session, id: 'offline' });
          later(() => {
            if (options.start) options.start(call);
            else onEvent({ type: 'session.started', session: call.session });
          });
        }
        if (event.type === 'session.instructions.append') {
          call.text = event.content.match(/<say>(.*)<\/say>/u)[1];
          later(() => {
            onEvent({ type: 'session.instructions.appended', client_event_id: event.event_id });
            if (options.output) return options.output(call);
            const duration = Math.max(620, [...call.text].length * 50);
            onEvent(caption(call.text, 200, 200 + duration));
            onEvent(delta(tone(duration)));
          });
        }
        if (event.type === 'session.close') {
          const closed = { type: 'session.closed', session: call.session, reason: 'close_requested', usage: { seconds: 2 } };
          later(() => options.close ? options.close(call, closed) : onEvent(closed));
        }
      },
      destroy() { call.destroyed++; },
    };
  }
  return { calls, audits, liveOptions: { connect, onAudit: a => audits.push(a), sessionMs: 160, closeMs: 60 } };
}

const intent = extra => ({ text: 'あした。', generate: true, requestId: randomUUID(), ...extra });
async function bind(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  dispose(t, async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  return 'http://127.0.0.1:' + server.address().port;
}

async function fixture(t, opts = {}) {
  const dataDir = scratch(t);
  const fake = fakeLive(opts.events);
  const calls = [];
  const state = { key: 'offline-test-only' };
  const app = createApp({
    dataDir, getApiKey: () => state.key, liveOptions: fake.liveOptions, decoder: opts.decoder,
    fetch: async (url, req) => {
      const data = JSON.parse(req.body);
      calls.push({ url, data });
      if (!opts.fetch) throw new Error('Unexpected offline request');
      return opts.fetch(url, data);
    },
  });
  const origin = await bind(t, app.server);
  const post = (body, opts = {}) => fetch(origin + '/api/tts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...opts,
  });
  return { ...app, dataDir, post, origin, state, live: fake, calls };
}

module.exports = { dispose, scratch, tone, mp3, indexedMp3, save, legacyPath, delta, caption, fakeLive, intent, fixture, bind };
