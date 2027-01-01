'use strict';

const fs = require('node:fs');
const { isDeepStrictEqual } = require('node:util');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { VoiceError, upstreamError, MAX_BYTES, measure, checkSpeech, wav, decodeWav, mp3Decoder } = require('./audio');
const live = require('./live');
const Speakers = require('../public/speakers');

const SPEECH = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'onyx', 'nova', 'sage', 'shimmer', 'verse', 'marin', 'cedar'];
const MODELS = ['gpt-4o-mini-tts', 'gpt-4o-mini-tts-2025-12-15', 'tts-1', 'tts-1-hd'];
const voiceCatalog = [...live.VOICES, ...SPEECH].map(voiceId => ({
  voiceId, voiceName: voiceId[0].toUpperCase() + voiceId.slice(1),
  provider: live.VOICES.includes(voiceId) ? 'openai-live' : 'openai-speech',
  model: live.VOICES.includes(voiceId) ? live.MODEL : MODELS[0],
}));
const digest = (...values) => values.reduce((h, v) => h.update(v), createHash('sha256')).digest('hex');
const invalid = () => new VoiceError('request', '請檢查朗讀文字、教材、語種、角色與音色設定。', 400);
const corrupt = () => new VoiceError('corrupt', '已存音檔損壞或驗證失敗，請先將壞檔移出快取目錄，再明確補配。', 409);
const registeredUnavailable = () => new VoiceError('corrupt',
  '已登錄的錄音缺檔或不符，目前無法播放。請核對或還原原錄音，不會重新生成。', 409);
const busy = () => new VoiceError('busy', '同一段配音正在處理或前次未正常結束，請先確認結果。', 409);
const missing = () => new VoiceError('missing', '沒有這個音色的已存錄音。若要付費生成，請按「補配」。', 404);

function field(value) {
  if (value == null) return '';
  if (typeof value !== 'string') throw invalid();
  return value.trim().toLowerCase();
}

function resolveVoice(body, line) {
  const text = body.text ?? line?.ja;
  if (typeof text !== 'string' || !text.trim() || text.length > 4096) throw invalid();
  const gender = field(body.gender) || (line?.gender === 'male' ? 'male' : 'female');
  if (!['male', 'female'].includes(gender)) throw invalid();
  const language = field(body.language) || field(body.lang) || 'ja';
  const japanese = /^(?:ja|jp)(?:[-_]jp)?$|^(?:日文|日語|japanese)$/.test(language);
  const male = gender === 'male';
  // Older Japanese clients included both defaults on every play. A manual
  // selection from the current UI is always an explicit per-line voice.
  const explicit = field(body.voice);
  const oldPair = japanese && !explicit &&
    field(body.maleVoice) === 'onyx' && field(body.femaleVoice) === 'shimmer';
  const voice = explicit || (!oldPair && field(male ? body.maleVoice : body.femaleVoice)) ||
    (japanese ? (male ? 'shida' : 'harema') : (male ? 'onyx' : 'shimmer'));
  const isLive = live.VOICES.includes(voice);
  const provider = isLive ? 'openai-live' : 'openai-speech';
  const model = field(body.model) || (isLive ? live.MODEL : MODELS[0]);
  if (isLive) {
    if (!japanese || model !== live.MODEL) throw invalid();
    live.validateLine(text.trim(), voice);
  } else if (!SPEECH.includes(voice) || !MODELS.includes(model)) throw invalid();
  if (field(body.provider) && field(body.provider) !== provider) throw invalid();
  return { provider, model, voice, language: japanese ? 'ja' : language, gender, text: text.trim() };
}

function mappedVoice(record, body) {
  const { lessonId, lineIndex, speakerId } = body;
  if (record.id !== lessonId || body.legacy || body.gender != null || body.expectedGender != null ||
      body.maleVoice != null || body.femaleVoice != null || body.lang != null ||
      (body.language != null && body.language !== 'ja')) throw invalid();
  const lines = record.lesson.dialogue;
  let speakers;
  try {
    speakers = Speakers.normalize(record.speakers, voiceCatalog);
    Speakers.checkDialogue(speakers, lines);
  } catch (err) {
    throw new VoiceError('speaker', err.message, 409);
  }
  const line = lines[lineIndex];
  const role = Speakers.forLine(speakers, line);
  const choice = voiceCatalog.find(v => v.voiceId === role.voiceId);
  if (role.speakerId !== speakerId || (body.voice !== undefined && body.voice !== role.voiceId) ||
      (body.voiceId !== undefined && body.voiceId !== role.voiceId) ||
      (body.provider !== undefined && body.provider !== choice.provider) ||
      (body.model !== undefined && body.model !== choice.model) ||
      (body.expectedSpeakers !== undefined && !isDeepStrictEqual(body.expectedSpeakers, speakers))) {
    throw new VoiceError('changed', '教材的人物或音色不符，請重新開啟。', 409);
  }
  const text = line.ja.trim();
  if (!text || text.length > 4096) throw invalid();
  if (choice.provider === 'openai-live') live.validateLine(text, choice.voiceId);
  return {
    provider: choice.provider, model: choice.model, voice: role.voiceId, language: 'ja',
    text, lessonId, lineIndex, speakerId, speakers,
  };
}

function oldName(i, voice, text) {
  // This is the original local filename convention, never a v2 cache key.
  const hash = createHash('md5').update(voice + ':' + text.trim()).digest('hex').slice(0, 8);
  return 'line_' + String(i + 1).padStart(2, '0') + '_' + voice + '_' + hash + '.mp3';
}

function legacyVoices(lessonsDir, record) {
  if (!/^[\w-]+$/.test(record.id)) return [];
  const dir = path.join(lessonsDir, record.id, 'audio');
  return (record.lesson?.dialogue || []).map((line, i) => typeof line?.ja === 'string'
    ? SPEECH.filter(v => fs.existsSync(path.join(dir, oldName(i, v, line.ja)))) : []);
}

function verifyAudio(buf, spec) {
  const pcm = decodeWav(buf);
  const stats = measure(pcm);
  checkSpeech(stats, spec.language === 'ja' ? [...live.normalize(spec.text)].length : 1);
  if (spec.provider === 'openai-live' && stats.tailMs < 400) throw corrupt();
}

// The single committed WAV binds the identity and audio together. No partial
// audio/manifest pair is visible. A different filename or damaged file fails closed.
function findCached(dir, id, spec, checkOwner) {
  if (!fs.existsSync(dir)) return;
  const files = fs.readdirSync(dir).filter(f => f.startsWith(id + '.'));
  if (!files.length) return;
  checkOwner?.();
  if (files.length !== 1) throw corrupt();
  const file = path.join(dir, files[0]);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > MAX_BYTES + 44) throw corrupt();
  const buf = fs.readFileSync(file);
  if (files[0] !== id + '.' + digest(id, buf) + '.wav') throw corrupt();
  try { verifyAudio(buf, spec); } catch { throw corrupt(); }
  return buf;
}

function commitAudio(dir, id, spec, buf) {
  verifyAudio(buf, spec);
  const file = path.join(dir, id + '.' + digest(id, buf) + '.wav');
  const temp = path.join(dir, randomUUID() + '.part');
  try {
    fs.writeFileSync(temp, buf, { flag: 'wx', mode: 0o600 });
    if (!fs.readFileSync(temp).equals(buf)) throw corrupt();
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

async function speech(spec, key, fetch, signal, decoder) {
  const { model, voice, gender, text, language } = spec;
  if (!SPEECH.includes(voice) || !MODELS.includes(model)) throw invalid();
  const body = { model, voice, input: text, response_format: 'mp3' };
  if (model.startsWith('gpt-4o-mini-tts') && language === 'ja') {
    const role = spec.speakers?.find(s => s.speakerId === spec.speakerId);
    body.instructions = role
      ? 'Read only the given Japanese text, clearly and naturally. Delivery style: ' + JSON.stringify(role.speakingStyle)
      : gender === 'male'
      ? 'Speak in clear, natural Japanese with a polite, friendly adult male voice at a learner-friendly pace.'
      : 'Speak in clear, natural Japanese with a warm, bright adult female voice at a learner-friendly pace.';
  }
  const ctrl = new AbortController();
  const cancel = () => ctrl.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, 30000);
  try {
    const res = await fetch('https://api.openai.com/v1/audio/speech', {
      method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: ctrl.signal, redirect: 'error',
    });
    if (!res.ok) throw upstreamError(res.status);
    if (!/^(?:audio\/(?:mpeg|mp3)|application\/octet-stream)(?:;|$)/i.test(res.headers.get('content-type'))) {
      throw new VoiceError('type', '語音服務未傳回 MP3 音訊。');
    }
    const chunks = [];
    let length = 0;
    for await (const chunk of res.body) {
      if ((length += chunk.length) > MAX_BYTES) throw new VoiceError('size', '語音超過長度上限。');
      chunks.push(chunk);
    }
    if (ctrl.signal.aborted) throw new VoiceError('cancelled', '配音已取消或逾時。');
    if (res.headers.has('content-length') && Number(res.headers.get('content-length')) !== length) throw corrupt();
    return await mp3Decoder(decoder, Buffer.concat(chunks), ctrl.signal);
  } catch (err) {
    if (err instanceof VoiceError) throw err;
    throw new VoiceError('speech', '語音服務中斷、取消或逾時，未儲存。', 502);
  } finally {
    cancel();
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

// Bind one recording to the lesson, exact cast, line and verified bytes.
// Speech only confirms the requested parameters. Live verifies both session events.
function describeRecording(spec, id, buf) {
  return {
    speakerId: spec.speakerId, voiceId: spec.voice,
    voiceName: spec.speakers.find(s => s.speakerId === spec.speakerId).voiceName,
    provider: spec.provider, model: spec.model,
    evidence: spec.provider === 'openai-live' ? 'live-session' : 'speech-request',
    file: 'audio/v3/' + id + '.' + digest(id, buf) + '.wav',
    sha256: digest(buf),
  };
}

function cacheId(mapped, spec) {
  return mapped ? digest('v3-speakers-1', JSON.stringify(spec)) : digest(Speakers.legacyCacheInput(spec));
}

function requireUniqueLegacy(record, lineIndex, spec) {
  const matches = Speakers.legacyCandidates(record, spec);
  if (matches.length !== 1 || matches[0] !== lineIndex) {
    throw new VoiceError('ambiguous', '查找目標待查，無法唯一核對本課句次，請確認原錄音。', 409);
  }
}

// A file can appear after recordingView was built. Decide from the same listing
// used for the read, before opening a file. An empty lookup remains a miss.
function readLegacyCache(dir, record, lineIndex, spec) {
  try {
    return findCached(dir, cacheId(false, spec), spec, () => requireUniqueLegacy(record, lineIndex, spec));
  } catch (err) {
    if (err.code === 'ENOENT') throw missing();
    throw err;
  }
}

// Read-only hints for reopening a lesson. An old cache key identifies parameters,
// not a saved choice, a session, a human operator or an acoustic voice match.
function recordingView(lessonsDir, record) {
  const lines = record.lesson?.dialogue || [];
  const mapped = Speakers.isMapped(record);
  const recordingHints = lines.map(() => ({ cache: [] }));
  const unavailableRecordings = [];
  const view = { recordingHints, unavailableRecordings, unmatchedAudio: false };
  if (!/^[\w-]+$/.test(record.id)) return view;
  const course = path.join(lessonsDir, record.id);
  const audio = path.join(course, 'audio');
  const dir = path.join(audio, mapped ? 'v3' : 'v2');
  let keys;
  try {
    // A redirected parent could otherwise lend another lesson's files to this one.
    for (const parent of [course, audio, dir]) {
      const stat = fs.lstatSync(parent, { throwIfNoEntry: false });
      if (!stat) break;
      if (!stat.isDirectory()) throw corrupt();
    }
    const names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    keys = new Set(names.filter(name => name.endsWith('.wav')).map(name => name.split('.')[0]));
  } catch {
    view.unmatchedAudio = true;
    if (!mapped) for (const hint of recordingHints) hint.unreadable = true;
    if (mapped) unavailableRecordings.push(...Object.keys(record.recordings || {}).map(Number));
    return view;
  }

  if (mapped) {
    for (const [lineIndex, line] of lines.entries()) {
      const saved = record.recordings?.[lineIndex];
      if (!saved && !keys.size) continue;
      try {
        const spec = mappedVoice(record, { lessonId: record.id, lineIndex, speakerId: line.speakerId });
        const id = cacheId(true, spec);
        const present = keys.delete(id);
        if (saved) {
          const buf = present && findCached(dir, id, spec);
          if (!buf || !isDeepStrictEqual(saved, describeRecording(spec, id, buf))) {
            unavailableRecordings.push(lineIndex);
          }
        } else if (present) {
          // Never publish a registration while reading, even if its key is expected.
          recordingHints[lineIndex].unlinked = true;
        }
      } catch {
        if (saved) unavailableRecordings.push(lineIndex);
      }
    }
    view.unmatchedAudio = keys.size > 0;
    return view;
  }

  if (!keys.size) return view;
  // v2 omits the lesson and line IDs. Match within this directory only, and
  // enumerate both values even when the current lookup target says otherwise.
  const candidates = new Map();
  for (const [i, line] of lines.entries()) {
    for (const option of voiceCatalog) {
      const models = option.provider === 'openai-live' ? [option.model] : MODELS;
      for (const model of models) for (const gender of ['male', 'female']) {
        let spec;
        try { spec = resolveVoice({ voice: option.voiceId, gender, model, language: 'ja' }, line); }
        catch { continue; }
        const id = cacheId(false, spec);
        if (!keys.has(id)) continue;
        if (!candidates.has(id)) candidates.set(id, []);
        candidates.get(id).push({ i, spec });
      }
    }
  }
  for (const [id, matches] of candidates) {
    keys.delete(id);
    let verified = false;
    if (matches.length === 1) {
      try { verified = Boolean(findCached(dir, id, matches[0].spec)); }
      catch { /* Conflicting or unreadable files stay in place for review. */ }
    }
    for (const { i, spec } of matches) {
      const { voice, model, gender } = spec;
      recordingHints[i].cache.push({ voice, model, gender, verified });
    }
  }
  view.unmatchedAudio = keys.size > 0;
  return view;
}

function createTts({ dataDir, loadLessonRecord, saveRecording, getApiKey, fetch, liveOptions, decoder }) {
  const journal = path.join(dataDir, '.voice-requests');

  async function run(body, signal) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid();
    const { lessonId, lineIndex, generate, requestId, legacy } = body;
    if ((generate != null && typeof generate !== 'boolean') ||
        (legacy != null && typeof legacy !== 'boolean') || (legacy && generate)) throw invalid();
    function getRecord() {
      if (lessonId == null) return;
      if (typeof lessonId !== 'string' || !/^[\w-]+$/.test(lessonId) ||
          !Number.isSafeInteger(lineIndex) || lineIndex < 0) throw invalid();
      const record = loadLessonRecord(lessonId);
      const line = record?.lesson?.dialogue?.[lineIndex];
      if (typeof line?.ja !== 'string' || (body.text != null &&
          (typeof body.text !== 'string' || line.ja.trim() !== body.text.trim()))) {
        throw new VoiceError('changed', '教材已變更或找不到該句，請重新開啟。', 409);
      }
      if (body.expectedGender != null && (line.gender === 'male' ? 'male' : 'female') !== body.expectedGender) {
        throw new VoiceError('changed', '角色已變更，請重新開啟教材。', 409);
      }
      return record;
    }
    const record = getRecord();
    const line = record?.lesson.dialogue[lineIndex];
    const mapped = record && Speakers.isMapped(record);
    if (!mapped && (body.speakerId !== undefined || body.expectedSpeakers !== undefined ||
        body.voiceId !== undefined)) throw invalid();
    const spec = mapped ? mappedVoice(record, body) : resolveVoice(body, line);
    function ensureCurrent() {
      const latest = getRecord();
      const current = latest?.lesson.dialogue[lineIndex];
      if (line && (line.ja !== current.ja || line.gender !== current.gender ||
          mapped !== Speakers.isMapped(latest) ||
          (mapped && JSON.stringify(mappedVoice(latest, body)) !== JSON.stringify(spec)))) {
        throw new VoiceError('changed', '配音期間教材或角色已變更，未儲存。', 409);
      }
      if (line && !mapped) requireUniqueLegacy(latest, lineIndex, spec);
      return latest;
    }
    const { voice, provider, model, text } = spec;
    const audio = lessonId ? path.join(dataDir, 'lessons', lessonId, 'audio') : path.join(dataDir, 'audio');
    if (legacy) {
      if (!line || !field(body.voice) || !SPEECH.includes(voice) || body.model || body.provider) throw invalid();
      const file = path.join(audio, oldName(lineIndex, voice, text));
      if (!fs.existsSync(file)) throw new VoiceError('legacy_missing', '找不到指定的舊錄音。', 404);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw corrupt();
      const buf = fs.readFileSync(file);
      await mp3Decoder(decoder, buf, signal);
      return { buf, voice, provider: 'legacy', model: 'unknown', cache: 'LEGACY', mime: 'audio/mpeg' };
    }
    const dir = path.join(audio, mapped ? 'v3' : 'v2');
    const id = cacheId(mapped, spec);
    const result = (buf, cache) => ({
      buf, voice, provider, model, cache, mime: 'audio/wav',
      ...(mapped ? { speakerId: spec.speakerId, lessonId, lineIndex } : {}),
    });
    function lookup(current) {
      const saved = mapped && current.recordings?.[lineIndex];
      let buf;
      try {
        buf = !mapped && current
          ? readLegacyCache(dir, current, lineIndex, spec)
          : findCached(dir, id, spec);
      } catch (err) {
        // A registered v3 recording cannot be replaced by removing a damaged file.
        if (saved && ['corrupt', 'ENOENT'].includes(err.code)) throw registeredUnavailable();
        throw err;
      }
      if (mapped) {
        if (saved && (!buf || !isDeepStrictEqual(saved, describeRecording(spec, id, buf)))) {
          throw registeredUnavailable();
        }
        // A failed metadata publication must never cause another paid request.
        if (buf && !saved) {
          if (!generate) throw new VoiceError('unlinked', '錄音尚未登錄，請確認後按補配重新連結。', 409);
          saveRecording(current, lineIndex, describeRecording(spec, id, buf));
        }
      }
      return buf && result(buf, 'HIT');
    }
    const cached = lookup(record);
    if (cached) return cached;
    if (!generate) throw missing();
    if (!mapped && record) requireUniqueLegacy(record, lineIndex, spec);
    if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(requestId)) {
      throw new VoiceError('intent', '付費配音需要唯一的 requestId。', 400);
    }
    const key = getApiKey();
    if (!key) throw new VoiceError('key', '尚未設定有效的 API 金鑰，只能播放本機錄音。', 401);
    const checkAbort = () => {
      if (signal?.aborted) throw new VoiceError('cancelled', '已取消配音。', 499);
    };
    checkAbort();
    fs.mkdirSync(journal, { recursive: true });
    const lock = path.join(journal, digest(dir, id) + '.lock');
    try { fs.mkdirSync(lock); } catch (err) {
      if (err.code === 'EEXIST') throw busy();
      throw err;
    }
    try {
      const previous = lookup(ensureCurrent());
      if (previous) return previous;
      fs.mkdirSync(dir, { recursive: true });
      if (provider === 'openai-speech') await mp3Decoder(decoder, null, signal);
      checkAbort();
      ensureCurrent();
      const probe = path.join(dir, randomUUID() + '.part');
      fs.writeFileSync(probe, '', { flag: 'wx', mode: 0o600 });
      fs.unlinkSync(probe);
      // Consume the intent BEFORE reaching either provider, even on timeout.
      try {
        fs.writeFileSync(path.join(journal, digest(requestId)), id, { flag: 'wx', mode: 0o600 });
      } catch (err) {
        if (err.code === 'EEXIST') throw new VoiceError('replay', '這次配音已送出過，請先確認結果。', 409);
        throw err;
      }
      const pcm = provider === 'openai-live'
        ? await live.readLive({ ...liveOptions, key, text, voice, signal })
        : await speech(spec, key, fetch, signal, decoder);
      checkAbort();
      const latest = ensureCurrent();
      const buf = wav(pcm);
      if (mapped && latest.recordings?.[lineIndex]) throw busy();
      commitAudio(dir, id, spec, buf);
      if (mapped) saveRecording(latest, lineIndex, describeRecording(spec, id, buf));
      return result(buf, 'MISS');
    } finally {
      fs.rmdirSync(lock);
    }
  }
  return async (body, signal) => {
    try { return await run(body, signal); } catch (err) {
      if (err instanceof VoiceError) throw err;
      throw new VoiceError('storage', '無法讀寫本機錄音或配音紀錄，請檢查目錄權限與空間。', 500);
    }
  };
}

module.exports = { createTts, resolveVoice, legacyVoices, voiceCatalog, recordingView, readLegacyCache };
