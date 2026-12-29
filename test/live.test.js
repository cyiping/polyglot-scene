'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { readLive } = require('../lib/live');
const { tone, fakeLive, caption, delta } = require('./support');

const request = (fake, extra) => readLive({
  ...fake.liveOptions, key: 'offline', text: 'あした。', voice: 'harema', ...extra,
});
function released(fake) {
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].destroyed, 1);
  assert.equal(fake.audits.length, 1);
  assert.equal(fake.audits[0].released, true);
  assert.ok(fake.calls[0].events.filter(e => e.type === 'session.close').length <= 1);
}

test('explicit startup, paced silence, split captions, tail drain and verified close', async () => {
  const fake = fakeLive({
    output(c) {
      setTimeout(() => {
        c.emit(caption('あし', 200, 500));
        c.emit(delta(tone(620, 0)));
        c.emit(caption('た', 500, 800));
        c.emit(delta(Buffer.alloc(480 * 48)));
      }, 105);
    },
    close(c, end) {
      c.emit(delta(Buffer.alloc(40 * 48)));
      c.emit(caption('。', 800, 800));
      c.emit(end);
    },
  });
  const pcm = await request(fake, { sessionMs: 1000 });
  const [call] = fake.calls;
  assert.equal(call.events[0].type, 'session.start');
  assert.equal(call.session.model, 'gpt-live-1.2');
  assert.deepEqual(call.session.audio, { output: { voice: 'harema' }, format: { type: 'audio/pcm', rate: 24000 } });
  assert.equal(call.session.store, false);
  assert.deepEqual(call.session.delegation, { type: 'client' });
  assert.equal(call.events[1].type, 'session.instructions.append');
  assert.equal(call.events[1].delegation_id, null);
  assert.match(call.events[1].content, /<say>あした。<\/say>$/);
  const input = call.events.slice(2, -1);
  assert.ok(input.length >= 1 && input.length <= 3);
  for (const e of input) {
    assert.equal(e.type, 'session.input_audio.append');
    assert.deepEqual(Buffer.from(e.audio, 'base64'), Buffer.alloc(1920));
  }
  assert.equal(call.events.at(-1).type, 'session.close');
  assert.deepEqual(pcm, tone(620, 520));
  assert.equal(fake.audits[0].transcript, 'あした。');
  assert.equal(fake.audits[0].usage.seconds, 2);
  assert.equal(fake.audits[0].final.voice, 'harema');
  const count = call.events.length;
  await wait(75);
  assert.equal(call.events.length, count);
  released(fake);
});

const change = patch => c => {
  patch(c.session);
  c.emit({ type: 'session.started', session: c.session });
};

for (const event of ['session.started', 'session.closed']) {
  for (const [state, settings] of [
    ['missing', {}],
    ['null', { store: null, delegation: null }],
    ['match', { store: false, delegation: { type: 'client' } }],
    ['conflict', { store: true, delegation: { type: 'responses' } }],
    ['invalid', { store: 'false', delegation: 'client' }],
  ]) {
    test(event + ' records ' + state + ' settings independently of the request and other event', async () => {
      function send(c, message) {
        const session = { ...message.session };
        if (message.type === event) {
          delete session.store;
          delete session.delegation;
          Object.assign(session, settings);
        }
        c.emit({ ...message, session });
      }
      const fake = fakeLive({
        start: c => send(c, { type: 'session.started', session: c.session }),
        close: send,
      });
      if (state === 'conflict' || state === 'invalid') await assert.rejects(request(fake), { code: 'config' });
      else await request(fake);
      released(fake);
      const { requested, started, final } = JSON.parse(JSON.stringify(fake.audits[0]));
      const [observed, other] = event === 'session.started' ? [started, final] : [final, started];
      for (const [name, expected] of [['store', false], ['delegation', 'client']]) {
        assert.equal(requested[name], expected);
        assert.equal(other[name], expected);
        assert.deepEqual(other.fields[name], { present: true, state: 'match', verified: true });
        assert.deepEqual(observed.fields[name], { present: state !== 'missing', state, verified: state === 'match' });
        if (state === 'missing' || state === 'invalid') assert.ok(!Object.hasOwn(observed, name));
        else assert.equal(observed[name], name === 'store' ? settings.store : settings.delegation?.type ?? null);
      }
    });
  }
}

const media = (buf, text = 'あした。') => c => { c.emit(caption(text)); c.emit(delta(buf)); };
for (const [name, options, code] of [
  ['wrong model', { start: change(s => { s.model = 'gpt-live-1.1'; }) }, 'config'],
  ['wrong voice', { start: change(s => { s.audio.output.voice = 'shida'; }) }, 'config'],
  ['wrong format', { start: change(s => { s.audio.format.rate = 16000; }) }, 'config'],
  ['storage enabled', { start: change(s => { s.store = true; }) }, 'config'],
  ['unwanted delegation', { output: c => c.emit({ type: 'session.delegation.created' }) }, 'unexpected'],
  ['missing text', { output: media(tone(), 'あし') }, 'transcript'],
  ['extra text', { output: media(tone(), 'あした。はい。') }, 'transcript'],
  ['repeat', { output: media(tone(), 'あしたあした。') }, 'transcript'],
  ['identical extra speech', { close: (c, end) => { c.emit(delta(tone())); c.emit(end); } }, 'duplicate'],
  ['late extra speech', { close: (c, end) => { c.emit(delta(tone(550))); c.emit(end); } }, 'late_audio'],
  ['late transcript', { close: (c, end) => { c.emit(caption('はい。')); c.emit(end); } }, 'transcript'],
  ['wrong final voice', { close: (c, end) => { end.session.audio.output.voice = 'shida'; c.emit(end); } }, 'config'],
  ['wrong final id', { close: (c, end) => { end.session.id = 'other'; c.emit(end); } }, 'incomplete'],
  ['unconfirmed usage', { close: (c, end) => c.emit({ ...end, usage: {} }) }, 'incomplete'],
  ['content blocked', { close: (c, end) => c.emit({ ...end, reason: 'content' }) }, 'incomplete'],
  ['corrupt base64', { output: c => c.emit({ ...delta(tone()), delta: '!!!' }) }, 'pcm'],
  ['odd PCM', { output: media(Buffer.alloc(3)) }, 'pcm'],
  ['ID3 as PCM', { output: media(Buffer.from('ID3 truncated data')) }, 'pcm'],
  ['empty', { output: media(Buffer.alloc(0)) }, 'incomplete'],
  ['silence', { output: media(Buffer.alloc(60000)) }, 'silent'],
  ['too short', { output: media(tone(100, 900)) }, 'short'],
  ['no acoustic tail', { output: media(tone(620, 40)) }, 'tail'],
  ['damaged PCM', { output: media(Buffer.concat([Buffer.alloc(30000, Buffer.from([0, 100, 0, 156])), Buffer.alloc(26000)])) }, 'noise'],
  ['timeout', { output() {} }, 'timeout'],
  ['close timeout', { close() {} }, 'close_timeout'],
  ['disconnect', { output: c => c.fail(new Error('do not echo')) }, 'incomplete'],
  ['lost close', { close: c => c.fail(new Error('do not echo')) }, 'incomplete'],
  ['quota', { start: c => c.emit({ type: 'error', error: { code: 'insufficient_quota' } }) }, 'quota'],
  ['permission', { start: c => c.emit({ type: 'error', error: { code: 'permission_denied', message: 'do not echo' } }) }, 'permission'],
]) {
  test('Live rejects ' + name + ' and releases transport', async () => {
    const fake = fakeLive(options);
    await assert.rejects(request(fake), { code });
    assert.doesNotMatch(JSON.stringify(fake.audits), /do not echo/);
    released(fake);
  });
}

test('cancel active session requests close and abort never resolves successfully', async () => {
  const ctrl = new AbortController();
  const fake = fakeLive({ output() { ctrl.abort(); } });
  await assert.rejects(request(fake, { signal: ctrl.signal }), { code: 'cancelled' });
  assert.equal(fake.audits[0].closed, true);
  assert.equal(fake.audits[0].reason, 'close_requested');
  released(fake);
  const idle = fakeLive();
  await assert.rejects(request(idle, { signal: ctrl.signal }), { code: 'cancelled' });
  assert.equal(idle.calls.length, 0);
});

test('pre-start deadline destroys an unfinished handshake', async () => {
  const fake = fakeLive({ start() {} });
  await assert.rejects(request(fake), { code: 'timeout' });
  assert.equal(fake.calls[0].events.length, 1);
  released(fake);
});
