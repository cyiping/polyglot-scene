'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { createHash } = require('node:crypto');
const { readLive } = require('../lib/live');
const { tone, caption, delta } = require('./support');

function packet(op, data, final = true) {
  const header = Buffer.alloc(data.length < 126 ? 2 : data.length <= 65535 ? 4 : 10);
  header[0] = (final ? 128 : 0) | op;
  if (header.length === 2) header[1] = data.length;
  if (header.length === 4) { header[1] = 126; header.writeUInt16BE(data.length, 2); }
  if (header.length === 10) { header[1] = 127; header.writeBigUInt64BE(BigInt(data.length), 2); }
  return Buffer.concat([header, data]);
}
const json = obj => packet(1, Buffer.from(JSON.stringify(obj)));

function mockUpgrade(t, options = {}) {
  const state = { attempts: 0, output: [], ops: [], requestsDestroyed: 0, socketsDestroyed: 0 };
  t.mock.method(https, 'request', opts => {
    state.attempts++;
    state.target = [opts.hostname, opts.path, opts.port, opts.rejectUnauthorized, opts.agent];
    state.auth = opts.headers.Authorization === 'Bearer offline';
    const req = new EventEmitter();
    req.destroy = () => state.requestsDestroyed++;
    req.end = () => queueMicrotask(() => {
      if (options.status) return req.emit('response', { statusCode: options.status, destroy() {} });
      const socket = Object.assign(new EventEmitter(), { authorized: true, writable: true });
      socket.destroy = () => state.socketsDestroyed++;
      socket.write = frame => {
        const op = frame[0] & 15;
        state.ops.push(op);
        const start = (frame[1] & 127) === 126 ? 4 : 2;
        assert.ok(frame[1] & 128);
        if (op !== 1) return;
        const payload = Buffer.from(frame.subarray(start + 4));
        for (let i = 0; i < payload.length; i++) payload[i] ^= frame[start + i % 4];
        const event = JSON.parse(payload);
        state.output.push(event.type);
        queueMicrotask(() => {
          if (event.type === 'session.start') {
            state.config = { ...event.session, id: 'synthetic' };
            const data = Buffer.from(JSON.stringify({ type: 'session.started', session: state.config }));
            const frames = Buffer.concat([
              packet(1, data.subarray(0, 75), false), packet(9, Buffer.from('ping')), packet(0, data.subarray(75)),
            ]);
            socket.emit('data', frames.subarray(0, 1));
            socket.emit('data', frames.subarray(1));
          } else if (event.type === 'session.instructions.append') {
            const media = Buffer.concat([json(caption('あした。')), json(delta(tone()))]);
            socket.emit('data', media.subarray(0, 212));
            socket.emit('data', media.subarray(212));
          } else if (event.type === 'session.close') {
            socket.emit('data', json({ type: 'session.closed', session: state.config,
              reason: 'close_requested', usage: { seconds: 2 } }));
          }
        });
      };
      const accept = createHash('sha1').update(opts.headers['Sec-WebSocket-Key'] +
        '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      req.emit('upgrade', { statusCode: 101, headers: {
        upgrade: 'websocket', 'sec-websocket-accept': options.bad ? 'invalid' : accept,
      } }, socket, Buffer.alloc(0));
    });
    return req;
  });
  return state;
}

const read = () => readLive({ key: 'offline', voice: 'shida', text: 'あした。', sessionMs: 500, closeMs: 100 });

test('HTTPS Upgrade, masked frames, fragmentation, ping, 64-bit body, no reconnect', async t => {
  const mock = mockUpgrade(t);
  assert.deepEqual(await read(), tone());
  assert.deepEqual(mock.target, ['api.openai.com', '/v1/live/sessions', 443, true, false]);
  assert.equal(mock.auth, true);
  assert.equal(mock.attempts, 1);
  assert.equal(mock.requestsDestroyed, 1);
  assert.equal(mock.socketsDestroyed, 1);
  assert.deepEqual(mock.ops, [1,10,1,1,8]);
  assert.deepEqual(mock.output, ['session.start','session.instructions.append','session.close']);
});

for (const [options, code] of [
  [{ bad: true }, 'protocol'], [{ status: 403 }, 'permission'], [{ status: 429 }, 'quota'], [{ status: 307 }, 'rejected'],
]) {
  test('Upgrade rejected without retry: ' + code, async t => {
    const mock = mockUpgrade(t, options);
    await assert.rejects(read(), { code });
    assert.equal(mock.attempts, 1);
    assert.equal(mock.requestsDestroyed, 1);
    assert.equal(mock.socketsDestroyed, options.bad ? 1 : 0);
  });
}
