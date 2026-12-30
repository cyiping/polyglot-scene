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

function lineRequest(record, index, choices, legacyVoice) {
  const line = record.lesson.dialogue[index];
  const gender = line.gender === 'male' ? 'male' : 'female';
  return {
    lessonId: record.id, lineIndex: index, text: line.ja, gender, expectedGender: gender,
    voice: legacyVoice || choices[gender], legacy: Boolean(legacyVoice),
  };
}

async function requestAudio(line, generate, signal) {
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
  const live = ['harema', 'shida'].includes(line.voice);
  const expected = line.legacy ? ['legacy', 'unknown', 'audio/mpeg']
    : live ? ['openai-live', 'gpt-live-1.2', 'audio/wav'] : ['openai-speech', 'gpt-4o-mini-tts', 'audio/wav'];
  if (res.headers.get('X-TTS-Voice') !== line.voice ||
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
  }
  return { blob, cache };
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
  let operation, version = 0, switching = false;

  function controls() {
    stopButton.style.display = operation ? 'inline-block' : 'none';
    for (const button of [playAll, fillAll, ...list.querySelectorAll('button')]) {
      button.disabled = Boolean(operation || switching);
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
    switching = false;
    controls();
  }

  function snapshot(index, legacyVoice) {
    const record = getRecord();
    const item = list.children[index];
    const request = lineRequest(record, index, chosenVoices(), legacyVoice);
    const token = version;
    function current() {
      const active = getRecord();
      if (token !== version || record !== active || request.lessonId !== active.id ||
          document.getElementById('jpStatId').textContent !== request.lessonId ||
          list.children[index] !== item || !item.isConnected ||
          item.querySelector('.ja-line').textContent !== request.text ||
          !item.querySelector('.gender-btn').classList.contains(request.gender) ||
          JSON.stringify(lineRequest(active, index, chosenVoices(), legacyVoice)) !== JSON.stringify(request)) {
        throw new Error('教材、句子或音色已變更，請重新選擇。');
      }
    }
    current();
    return { item, request, current };
  }

  async function run(generate, index, legacyVoice) {
    if (operation || switching || !getRecord()?.lesson?.dialogue?.length) return;
    const op = operation = new AbortController();
    controls();
    try {
      const tasks = index == null ? getRecord().lesson.dialogue.map((_, i) => snapshot(i))
        : [snapshot(index, legacyVoice)];
      if (generate) {
        const summary = tasks.map(({ request: r }) => (r.lineIndex + 1) + '. ' + r.voice + '　' + r.text).join('\n');
        if (!confirm('補配教材 ' + getRecord().id + ' 缺少的錄音？已存錄音不重建。\n' +
            '以下最多 ' + tasks.length + ' 句會傳給 OpenAI 並按用量計費。取消不會送出。\n' + summary)) {
          show('info', '已取消補配，未送出。');
          return;
        }
      }
      let created = 0;
      for (const { item, request, current } of tasks) {
        op.signal.throwIfAborted();
        current();
        item.classList.add('playing');
        const label = '第 ' + (request.lineIndex + 1) + ' 句 · ' + voiceName(request.voice);
        show('info', label + (generate ? ' 配音檢查中…' : ' 載入中…'));
        const top = item.getBoundingClientRect().top - list.getBoundingClientRect().top;
        list.scrollTo({ top: list.scrollTop + top - (list.clientHeight - item.clientHeight) / 2, behavior: 'smooth' });
        try {
          const { blob, cache } = await requestAudio(request, generate, op.signal);
          op.signal.throwIfAborted();
          current();
          if (cache === 'MISS') created++;
          if (!generate) {
            show('info', label + (request.legacy ? ' 播放舊錄音' : ' 播放已存錄音'));
            await playBlob(blob, op.signal);
          }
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

  function bind(record, index, item, group, genderButton) {
    const token = version;
    const line = record.lesson.dialogue[index];
    const valid = () => token === version && record === getRecord() && list.children[index] === item;
    function paint() {
      const male = line.gender === 'male';
      genderButton.className = 'gender-btn ' + (male ? 'male' : 'female');
      genderButton.dataset.gender = male ? 'male' : 'female';
      paintVoice(genderButton);
    }
    paint();
    genderButton.title = '點擊切換男聲／女聲';
    genderButton.addEventListener('click', async () => {
      if (!valid() || switching || operation) return;
      switching = true;
      controls();
      try {
        const gender = line.gender === 'male' ? 'female' : 'male';
        const res = await fetch('/api/lessons/' + record.id, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lineIndex: index, gender, expectedText: line.ja }),
        });
        const saved = await res.json();
        if (!valid()) return;
        if (!res.ok || saved.id !== record.id || saved.lesson?.dialogue?.[index]?.gender !== gender ||
            saved.lesson.dialogue[index].ja !== line.ja) throw new Error();
        line.gender = gender;
        paint();
        show('info', '已切換為 ' + chosenVoices()[gender] + '。未生成錄音。');
      } catch {
        if (valid()) show('error', '角色更新未確認，請重新開啟教材。');
      } finally {
        if (valid()) {
          switching = false;
          controls();
        }
      }
    });
    function button(css, label, generate, legacyVoice) {
      const btn = document.createElement('button');
      btn.className = 'secondary small ' + css;
      btn.textContent = label;
      btn.addEventListener('click', () => { if (valid()) run(generate, index, legacyVoice); });
      group.appendChild(btn);
    }
    button('tts-btn', '▶ 播放', false);
    button('fill-btn', '補配本句', true);
    for (const voice of record.legacyVoices?.[index] || []) {
      button('legacy-btn', '舊錄音 · ' + voice, false, voice);
    }
  }

  function paintVoice(button) {
    const gender = button.dataset.gender;
    button.textContent = (gender === 'male' ? '👨 男聲' : '👩 女聲') + ' · ' + voiceName(chosenVoices()[gender]);
  }

  playAll.addEventListener('click', () => run(false));
  fillAll.addEventListener('click', () => run(true));
  stopButton.addEventListener('click', stop);
  for (const id of ['jpMaleVoice', 'jpFemaleVoice']) {
    document.getElementById(id).addEventListener('change', () => {
      stop();
      list.querySelectorAll('.gender-btn').forEach(paintVoice);
    });
  }
  window.addEventListener('pagehide', stop);
  return { reset, stop, bind };
}
