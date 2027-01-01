'use strict';

// Both lesson views and the batch runner use this request contract.
function chosenVoices() {
  return {
    male: document.getElementById('jpMaleVoice').value || 'shida',
    female: document.getElementById('jpFemaleVoice').value || 'harema',
  };
}

function voiceName(voice) {
  return voice === 'shida' ? 'Shida' : voice === 'harema' ? 'Harema' : voice;
}

const originalGender = new WeakMap();

function lineRequest(record, index, legacyVoice) {
  const line = record.lesson.dialogue[index];
  if (Speakers.isMapped(record)) {
    const speakers = Speakers.normalize(record.speakers, speakerEditor.catalog());
    Speakers.checkDialogue(speakers, record.lesson.dialogue);
    const role = Speakers.forLine(speakers, line);
    return {
      lessonId: record.id, lineIndex: index, text: line.ja,
      speakerId: role.speakerId, voice: role.voiceId, expectedSpeakers: speakers,
    };
  }
  const gender = line.gender === 'male' ? 'male' : 'female';
  return {
    lessonId: record.id, lineIndex: index, text: line.ja, gender, expectedGender: originalGender.get(line) || gender,
    voice: legacyVoice || chosenVoices()[gender], legacy: Boolean(legacyVoice),
  };
}

// Lookup observations expire with the open record. Never mutate the saved
// choices or reuse a result from another library with the same lesson ID.
const legacyObservations = new WeakMap();

function legacySpec({ voice, gender, text, model, provider, language = 'ja' }) {
  const option = speakerEditor.catalog().find(v => v.voiceId === voice);
  return { provider: provider ?? option?.provider, model: model ?? option?.model, voice, language, gender, text };
}

function legacyTarget(record, index, request) {
  const hint = record.recordingHints?.[index];
  if (hint?.unreadable) return { review: true, label: '快取目錄待查 · 原選音色未知' };
  const spec = legacySpec(request);
  const owners = Speakers.legacyCandidates(record, spec);
  const unique = owners.length === 1 && owners[0] === index;
  const entries = new Map();
  for (const c of hint?.cache || []) {
    entries.set(Speakers.legacyCacheInput(legacySpec({ ...c, text: request.text })), c);
  }
  for (const [key, c] of legacyObservations.get(record) || []) {
    if (Speakers.legacyCacheInput({ ...c, text: request.text }) === key) entries.set(key, c);
  }
  const match = entries.get(Speakers.legacyCacheInput(spec));
  const cache = [...entries.values()];
  // An empty listing still permits a read-only lookup. A miss is not evidence
  // of a recording and must not prevent checking a restored file later.
  const review = Boolean(match && !match.missing && (!match.verified || !unique));
  const notes = [];
  if (review) notes.push('查找目標的快取有疑義，待查');
  else if (match?.missing) notes.push('目前查無相符的 v2 快取');
  else if (match?.verified) notes.push('已核對 v2 快取參數 · ' + voiceName(match.voice));
  else if (cache.length || record.legacyVoices?.[index]?.length) notes.push('開課時未核到相符的 v2 快取');
  const other = cache.filter(c => c !== match && c.verified);
  if (other.length) {
    const labels = other.map(c => voiceName(c.voice) + '（' + (c.gender === 'male' ? '男聲' : '女聲') + '查找，' + c.model + '）');
    notes.push('其他查找參數有快取 · ' + labels.join('、'));
  }
  if (cache.some(c => c !== match && !c.verified && !c.missing)) notes.push('另有快取待查');
  if (record.legacyVoices?.[index]?.length) notes.push('舊錄音按鈕僅標示 MP3 檔名');
  notes.push('原選音色未知');
  return { review, unique, label: notes.join(' · ') };
}

function matchesRecording(saved, role, option) {
  return saved?.speakerId === role.speakerId && saved.voiceId === role.voiceId &&
    saved.voiceName === role.voiceName && saved.provider === option.provider && saved.model === option.model &&
    saved.evidence === (option.provider === 'openai-live' ? 'live-session' : 'speech-request') &&
    /^[a-f0-9]{64}$/.test(saved.sha256) && /^audio\/v3\/[a-f0-9]{64}\.[a-f0-9]{64}\.wav$/.test(saved.file);
}

async function verifyRecording(line, saved, option, bytes, signal) {
  // Never derive the expected hash from the TTS response. A newly saved or
  // relinked WAV needs a separate read of this lesson's published registration.
  if (!saved) {
    const res = await fetch('/api/lessons/' + encodeURIComponent(line.lessonId), { cache: 'no-store', signal });
    const fresh = res.ok && await res.json();
    if (!fresh || fresh.id !== line.lessonId || fresh.unavailableRecordings?.includes(line.lineIndex) ||
        JSON.stringify(lineRequest(fresh, line.lineIndex)) !== JSON.stringify(line)) {
      throw new Error('無法核對本課的錄音登錄，請重新開啟教材。');
    }
    saved = fresh.recordings?.[line.lineIndex];
  }
  if (!matchesRecording(saved, Speakers.forLine(line.expectedSpeakers, line), option)) {
    throw new Error('本句缺少可核對的錄音登錄或來源不符，請核對原檔與教材。');
  }
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const actual = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  if (actual !== saved.sha256) {
    throw new Error('第 ' + (line.lineIndex + 1) + ' 句錄音內容與本課登錄的 SHA-256 不符，請核對原錄音。');
  }
  return saved;
}

async function requestAudio(line, generate, signal, saved) {
  signal.throwIfAborted();
  const body = generate ? { ...line, generate: true, requestId: crypto.randomUUID() } : line;
  const res = await fetch('/api/tts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal,
  });
  if (!res.ok) {
    const payload = await res.json().catch(() => ({}));
    const err = new Error(payload.error || '取得錄音失敗。');
    err.code = payload.code;
    throw err;
  }
  const cache = res.headers.get('X-TTS-Cache');
  const option = speakerEditor.catalog().find(v => v.voiceId === line.voice);
  const expected = line.legacy ? ['legacy', 'unknown', 'audio/mpeg']
    : [option?.provider, option?.model, 'audio/wav'];
  if (res.headers.get('X-TTS-Speaker') !== (line.speakerId || null) ||
      (line.speakerId && (res.headers.get('X-TTS-Lesson') !== line.lessonId ||
        res.headers.get('X-TTS-Line') !== String(line.lineIndex))) ||
      res.headers.get('X-TTS-Voice') !== line.voice ||
      res.headers.get('X-TTS-Provider') !== expected[0] ||
      res.headers.get('X-TTS-Model') !== expected[1] ||
      res.headers.get('Content-Type') !== expected[2] ||
      (line.legacy ? cache !== 'LEGACY' : !(cache === 'HIT' || (generate && cache === 'MISS')))) {
    throw new Error('錄音的來源、音色、模型或格式與選擇不符。');
  }
  const blob = await res.blob();
  signal.throwIfAborted();
  if (blob.size < 44 || blob.size !== Number(res.headers.get('Content-Length'))) {
    throw new Error('收到的音檔不完整。');
  }
  let recording;
  if (!line.legacy) {
    const data = new DataView(await blob.arrayBuffer());
    if (data.getUint32(0) !== 0x52494646 || data.getUint32(8) !== 0x57415645 ||
        data.getUint32(4, true) !== data.byteLength - 8 || data.getUint32(40, true) !== data.byteLength - 44 ||
        data.getUint32(24, true) !== 24000 || data.byteLength % 2 || data.byteLength < 9644) {
      throw new Error('收到的 WAV 音檔格式或長度異常。');
    }
    let peak = 0;
    for (let i = 44; i < data.byteLength; i += 2) peak = Math.max(peak, Math.abs(data.getInt16(i, true)));
    if (peak < 300) throw new Error('收到的錄音無聲。');
    if (line.speakerId) recording = await verifyRecording(line, saved, option, data.buffer, signal);
  }
  signal.throwIfAborted();
  return { blob, cache, provider: expected[0], recording };
}

async function playBlob(blob, signal) {
  signal.throwIfAborted();
  const url = URL.createObjectURL(blob);
  const audio = new Audio();
  let cancel;
  try {
    await new Promise((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
      audio.onended = resolve;
      audio.onerror = () => reject(new Error('錄音無法解碼或播放，已停止。'));
      audio.src = url;
      audio.play().catch(() => reject(new Error('無法播放錄音，請檢查音檔或瀏覽器播放權限。')));
    });
  } finally {
    signal.removeEventListener('abort', cancel);
    audio.onended = audio.onerror = null;
    audio.pause();
    audio.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

function createNarration(getRecord, show) {
  const list = document.getElementById('jpDialogueList');
  const playAll = document.getElementById('btnPlayAll');
  const fillAll = document.getElementById('btnFillAll');
  const stopButton = document.getElementById('btnStopAudio');
  let operation, version = 0;
  const repaint = new WeakMap();

  function controls() {
    stopButton.style.display = operation ? 'inline-block' : 'none';
    for (const button of [playAll, fillAll, ...list.querySelectorAll('button')]) {
      button.disabled = Boolean(operation);
    }
  }

  function stop() {
    if (!operation) return;
    operation.abort();
    operation = null;
    controls();
    show('info', '已停止。已送出的配音仍可能計費，請先檢查已存錄音。');
  }

  function reset() {
    stop();
    version++;
    controls();
  }

  function observeLegacy(record, request, outcome) {
    const spec = legacySpec(request);
    const owners = Speakers.legacyCandidates(record, spec);
    const verified = outcome === 'verified' && owners.length === 1 && owners[0] === request.lineIndex;
    if (!legacyObservations.has(record)) legacyObservations.set(record, new Map());
    legacyObservations.get(record).set(Speakers.legacyCacheInput(spec),
      { ...spec, verified, missing: outcome === 'missing' });
    for (const i of owners) {
      const button = list.children[i]?.querySelector('.gender-btn');
      repaint.get(button)?.();
    }
    return verified;
  }

  function snapshot(index, legacyVoice, generate) {
    const record = getRecord();
    const item = list.children[index];
    const request = lineRequest(record, index, legacyVoice);
    if (!request.speakerId && !legacyVoice) {
      const target = legacyTarget(record, index, request);
      if (target.review || (generate && !target.unique)) {
        if (target.unique === false) observeLegacy(record, request, 'ambiguous');
        throw new Error('本句快取無法唯一核對，請先確認原錄音。');
      }
    }
    const token = version;
    function current() {
      const active = getRecord();
      if (token !== version || record !== active || request.lessonId !== active.id ||
          document.getElementById('jpStatId').textContent !== request.lessonId ||
          list.children[index] !== item || !item.isConnected ||
          item.querySelector('.ja-line').textContent !== request.text ||
          (request.speakerId ? item.dataset.speakerId !== request.speakerId :
            !item.querySelector('.gender-btn').classList.contains(request.gender)) ||
          JSON.stringify(lineRequest(active, index, legacyVoice)) !== JSON.stringify(request)) {
        throw new Error('教材、句子或音色已變更，請重新選擇。');
      }
    }
    current();
    return { item, request, current };
  }

  async function run(generate, index, legacyVoice) {
    if (operation || !getRecord()?.lesson?.dialogue?.length) return;
    const op = operation = new AbortController();
    controls();
    try {
      const tasks = index == null ? getRecord().lesson.dialogue.map((_, i) => snapshot(i, undefined, generate))
        : [snapshot(index, legacyVoice, generate)];
      if (generate) {
        const summary = tasks.map(({ request: r }) => {
          const role = r.expectedSpeakers?.find(s => s.speakerId === r.speakerId);
          return (r.lineIndex + 1) + '. ' + (role ? role.speakerId + ' · ' + role.name + ' · ' : '') + r.voice + '　' + r.text;
        }).join('\n');
        if (!confirm('補配教材 ' + getRecord().id + ' 缺少的錄音？已存錄音不重建。\n' +
            '以下最多 ' + tasks.length + ' 句會傳給 OpenAI 並按用量計費。取消不會送出。\n' + summary)) {
          show('info', '已取消補配，未送出。');
          return;
        }
      }
      let created = 0;
      const workspace = list.closest('.jp-workspace');
      const card = list.closest('.dialogue-card');
      if (workspace && card) {
        const cardTop = card.getBoundingClientRect().top - workspace.getBoundingClientRect().top;
        workspace.scrollTo({ top: Math.max(0, workspace.scrollTop + cardTop - 12), behavior: 'smooth' });
      }
      for (const { item, request, current } of tasks) {
        op.signal.throwIfAborted();
        current();
        item.classList.add('playing');
        const label = '第 ' + (request.lineIndex + 1) + ' 句 · ' + voiceName(request.voice);
        show('info', label + (generate ? ' 配音檢查中…' : ' 載入中…'));
        const top = item.getBoundingClientRect().top - list.getBoundingClientRect().top;
        list.scrollTo({ top: Math.max(0, list.scrollTop + top - 2), behavior: 'smooth' });
        const record = getRecord();
        try {
          const { blob, cache, recording } = await requestAudio(
            request, generate, op.signal, record.recordings?.[request.lineIndex]);
          op.signal.throwIfAborted();
          current();
          if (cache === 'MISS') created++;
          const info = item.querySelector('.recording-info');
          if (request.speakerId) {
            const role = Speakers.forLine(request.expectedSpeakers, request);
            (record.recordings ??= {})[request.lineIndex] = recording;
            if (record.unavailableRecordings) {
              record.unavailableRecordings = record.unavailableRecordings.filter(i => i !== request.lineIndex);
            }
            info.textContent = recordingLabel(role, recording.provider);
          } else if (request.legacy) {
            const primary = lineRequest(record, request.lineIndex);
            const review = legacyTarget(record, request.lineIndex, primary).review;
            info.textContent = 'MP3 舊檔名 · ' + voiceName(request.voice) + ' · 原選音色未知' +
              (review ? ' · v2 快取待查' : '');
          } else if (!observeLegacy(record, request, 'verified')) {
            throw new Error('本句快取無法唯一核對，請先確認原錄音。');
          }
          if (!generate) {
            show('info', label + (request.legacy ? ' 播放舊錄音' : ' 播放已存錄音'));
            await playBlob(blob, op.signal);
          }
        } catch (err) {
          if (!op.signal.aborted && !request.speakerId && !request.legacy &&
              ['ambiguous', 'corrupt', 'missing'].includes(err.code)) {
            current();
            observeLegacy(record, request, err.code);
          }
          if (!op.signal.aborted && request.speakerId && err.code === 'corrupt' && record.recordings?.[request.lineIndex]) {
            const unavailable = record.unavailableRecordings ??= [];
            if (!unavailable.includes(request.lineIndex)) unavailable.push(request.lineIndex);
            item.querySelector('.recording-info').textContent = unavailableLabel;
          }
          throw err;
        } finally {
          item.classList.remove('playing');
        }
      }
      if (!op.signal.aborted) show('success', generate
        ? '已補配 ' + created + ' 句，沿用 ' + (tasks.length - created) + ' 句。'
        : tasks.length === 1 ? '已播放' + (legacyVoice ? '舊錄音' : '已存錄音') +
          ' · ' + voiceName(tasks[0].request.voice) + '。' : '已播放 ' + tasks.length + ' 句。');
    } catch (err) {
      if (!op.signal.aborted) show('error', '已停止。' + err.message);
    } finally {
      if (operation === op) {
        operation = null;
        controls();
      }
    }
  }

  const unavailableLabel = '待查 · 已登錄但缺檔或不符，目前無法播放，請核對或還原原錄音。';

  function bind(record, index, item, group, genderButton) {
    const token = version;
    const line = record.lesson.dialogue[index];
    const valid = () => token === version && record === getRecord() && list.children[index] === item;
    let playHint;
    if (Speakers.isMapped(record)) {
      item.dataset.speakerId = line.speakerId || '';
      genderButton.className = 'recording-info';
      try {
        const request = lineRequest(record, index);
        const role = Speakers.forLine(request.expectedSpeakers, line);
        const saved = record.recordings?.[index];
        const option = speakerEditor.catalog().find(v => v.voiceId === role.voiceId);
        playHint = '只查找本課第 ' + (index + 1) + ' 句 · ' + role.speakerId + ' · ' + role.voiceName;
        const selection = '指定 ' + role.voiceName + ' · ';
        let label;
        if (record.unavailableRecordings?.includes(index)) label = selection + unavailableLabel;
        else if (matchesRecording(saved, role, option)) label = recordingLabel(role, saved.provider);
        else if (saved) label = selection + '錄音資料不符，音色未知，待查';
        else label = selection + (record.recordingHints?.[index]?.unlinked ? '有未登錄的快取，待查' : '未登錄錄音');
        genderButton.textContent = label;
      } catch (err) {
        genderButton.textContent = '音色未知，待查 · ' + err.message;
        return;
      }
    } else {
      const info = document.createElement('span');
      info.className = 'recording-info';
      genderButton.after(info);
      function paint() {
        const gender = line.gender === 'male' ? 'male' : 'female';
        genderButton.className = 'gender-btn ' + gender;
        genderButton.dataset.gender = gender;
        const request = lineRequest(record, index);
        genderButton.textContent = '查找 ' + (gender === 'male' ? '男聲' : '女聲') + ' · ' + voiceName(request.voice);
        const target = legacyTarget(record, index, request);
        info.textContent = target.label;
        play.title = target.review ? '待查，暫停播放' : '只查找本句的 v2 快取 · ' + voiceName(request.voice);
      }
      repaint.set(genderButton, paint);
      genderButton.title = '只切換這一句的查找目標，不改檔';
      genderButton.addEventListener('click', () => {
        if (!valid() || operation) return;
        if (!originalGender.has(line)) originalGender.set(line, genderButton.dataset.gender);
        line.gender = genderButton.dataset.gender === 'male' ? 'female' : 'male';
        paint();
        show('info', '已切換查找目標，未改動原課與錄音。');
      });
    }
    function button(css, label, generate, legacyVoice) {
      const btn = document.createElement('button');
      btn.className = 'secondary small ' + css;
      btn.textContent = label;
      btn.addEventListener('click', () => { if (valid()) run(generate, index, legacyVoice); });
      group.appendChild(btn);
      return btn;
    }
    const play = button('tts-btn', '▶ 播放', false);
    if (playHint) play.title = playHint;
    else repaint.get(genderButton)();
    button('fill-btn', '補配本句', true);
    for (const voice of Speakers.isMapped(record) ? [] : record.legacyVoices?.[index] || []) {
      button('legacy-btn', '舊錄音 · ' + voice, false, voice).title = '只播放本句的舊 MP3，檔名不能證明實際音色';
    }
  }

  function recordingLabel(role, provider) {
    return '已登錄 ' + role.voiceName + (provider === 'openai-live' ? ' · Live 會話紀錄' : ' · Speech 請求音色');
  }

  playAll.addEventListener('click', () => run(false));
  fillAll.addEventListener('click', () => run(true));
  stopButton.addEventListener('click', stop);
  for (const id of ['jpMaleVoice', 'jpFemaleVoice']) {
    document.getElementById(id).addEventListener('change', () => {
      stop();
      list.querySelectorAll('.gender-btn').forEach(button => repaint.get(button)?.());
    });
  }
  window.addEventListener('pagehide', stop);
  return { reset, stop, bind };
}
