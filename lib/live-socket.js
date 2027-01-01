'use strict';

// Node 18+ has HTTPS Upgrade but no portable WebSocket constructor with both
// Authorization headers and cancellable handshake/transport. Only JSON text
// messages are used. No compression, redirect, proxy, retry or reconnect.
const https = require('node:https');
const { createHash, randomBytes } = require('node:crypto');
const { VoiceError, upstreamError } = require('./audio');

const ENDPOINT = new URL('wss://api.openai.com/v1/live/sessions');
const MAX_MESSAGE = 2 * 1024 * 1024;
const broken = () => new VoiceError('disconnected', 'Live 連線已中斷，未確認完成。', 502);
const protocol = () => new VoiceError('protocol', 'Live WebSocket 資料格式不符。', 502);

function frame(op, payload) {
  if (payload.length > 65535) throw protocol();
  const wide = payload.length >= 126;
  const start = wide ? 4 : 2;
  const out = Buffer.alloc(start + 4 + payload.length);
  out[0] = 0x80 | op;
  out[1] = 0x80 | (wide ? 126 : payload.length);
  if (wide) out.writeUInt16BE(payload.length, 2);
  const mask = randomBytes(4);
  mask.copy(out, start);
  for (let i = 0; i < payload.length; i++) out[start + 4 + i] = payload[i] ^ mask[i % 4];
  return out;
}

function openLiveSocket({ key, onOpen, onEvent, onFailure }) {
  const nonce = randomBytes(16).toString('base64');
  const accept = createHash('sha1').update(nonce + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  let socket, stopped = false, pending = Buffer.alloc(0), fragments = [], size = 0;
  const req = https.request({
    hostname: ENDPOINT.hostname, port: 443, path: ENDPOINT.pathname, method: 'GET',
    rejectUnauthorized: true, agent: false,
    headers: {
      Authorization: 'Bearer ' + key, Upgrade: 'websocket', Connection: 'Upgrade',
      'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': nonce,
    },
  });
  const fail = err => { if (!stopped) onFailure(err instanceof VoiceError ? err : broken()); };

  function receive(chunk) {
    try {
      pending = Buffer.concat([pending, chunk]);
      while (!stopped && pending.length >= 2) {
        const fin = pending[0] & 128, op = pending[0] & 15;
        if ((pending[0] & 0x70) || (pending[1] & 128)) throw protocol();
        let length = pending[1], start = 2;
        if (length >= 126) {
          start = length === 126 ? 4 : 10;
          if (pending.length < start) return;
          length = start === 4 ? pending.readUInt16BE(2) : Number(pending.readBigUInt64BE(2));
          if (length > MAX_MESSAGE || (start === 4 ? length < 126 : length < 65536)) throw protocol();
        }
        if (pending.length < start + length) return;
        const body = pending.subarray(start, start + length);
        pending = pending.subarray(start + length);
        if (op >= 8) {
          if (!fin || length > 125 || op > 10) throw protocol();
          if (op === 8) throw broken();
          if (op === 9) socket.write(frame(10, body));
          continue;
        }
        if (op !== (fragments.length ? 0 : 1) || (size += length) > MAX_MESSAGE ||
            fragments.length > 1024) throw protocol();
        fragments.push(body);
        if (fin) {
          const json = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(fragments));
          fragments = [];
          size = 0;
          onEvent(JSON.parse(json));
        }
      }
    } catch (err) { fail(err instanceof VoiceError ? err : protocol()); }
  }

  req.once('response', res => {
    res.destroy();
    const err = upstreamError(res.statusCode);
    err.httpStatus = res.statusCode;
    fail(err);
  });
  req.once('error', err => {
    const codes = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_HAS_EXPIRED',
      'SELF_SIGNED_CERT_IN_CHAIN', 'ERR_TLS_CERT_ALTNAME_INVALID'];
    const failure = broken();
    if (codes.includes(err.code)) failure.networkCode = err.code;
    fail(failure);
  });
  req.once('upgrade', (res, conn, head) => {
    if (stopped) return conn.destroy();
    socket = conn;
    socket.once('error', fail);
    socket.once('close', () => fail(broken()));
    if (!socket.authorized || res.statusCode !== 101 || res.headers.upgrade?.toLowerCase() !== 'websocket' ||
        res.headers['sec-websocket-accept'] !== accept || res.headers['sec-websocket-extensions'] ||
        res.headers['sec-websocket-protocol']) return fail(protocol());
    socket.on('data', receive);
    onOpen();
    if (head.length && !stopped) receive(head);
  });
  req.end();
  return {
    send(event) {
      if (stopped || !socket?.writable || socket.writableLength > MAX_MESSAGE) throw broken();
      socket.write(frame(1, Buffer.from(JSON.stringify(event))));
    },
    destroy() {
      stopped = true;
      if (socket?.writable) {
        try { socket.write(frame(8, Buffer.from([3, 232]))); } catch {}
      }
      socket?.destroy();
      req.destroy();
    },
  };
}

module.exports = { openLiveSocket };
