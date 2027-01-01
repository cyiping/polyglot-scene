'use strict';

// A form is a draft for a new lesson. Audio controls only read the saved cast.
const speakerEditor = (() => {
  const labels = { name: '姓名', identity: '身分', speakingStyle: '說話方式', voiceId: '音色' };
  const forms = ['jp', 'batch'].map(id => document.getElementById(id + 'Speakers'));
  let voices = [];
  function optionList(select) {
    for (const { voiceId, voiceName, provider } of voices) {
      const source = provider === 'openai-live' ? 'Live' : 'Speech';
      select.add(new Option(voiceName + ' · ' + voiceId + '  /  ' + source, voiceId));
    }
  }

  function build(form) {
    const grid = document.createElement('div');
    grid.className = 'role-grid';
    for (const { speakerId } of Speakers.defaults) {
      const group = document.createElement('fieldset');
      group.dataset.speakerId = speakerId;
      const legend = document.createElement('legend');
      legend.textContent = '人物 ' + speakerId;
      group.append(legend);
      for (const [field, label] of Object.entries(labels)) {
        const row = document.createElement('label');
        const input = document.createElement(field === 'voiceId' ? 'select' : 'input');
        input.name = field;
        input.id = form.id + speakerId + field[0].toUpperCase() + field.slice(1);
        input.autocomplete = 'off';
        input.required = true;
        if (field === 'voiceId') optionList(input);
        else input.maxLength = Speakers.fields[field];
        row.append(label, input);
        group.append(row);
      }
      grid.append(group);
    }
    const swap = document.createElement('button');
    swap.type = 'button';
    swap.className = 'secondary small swap-voices';
    swap.textContent = '交換兩人音色';
    swap.addEventListener('click', () => {
      const [a, b] = grid.querySelectorAll('select');
      [a.value, b.value] = [b.value, a.value];
    });
    form.replaceChildren(grid, swap);
    restore(form, Speakers.defaults);
  }

  function restore(form, speakers) {
    for (const group of form.querySelectorAll('fieldset')) {
      const role = speakers.find(s => s?.speakerId === group.dataset.speakerId);
      for (const field of Object.keys(labels)) {
        const input = group.elements.namedItem(field);
        input.value = role?.[field] ?? '';
      }
    }
  }

  function read(batch = false) {
    if (!voices.length) throw new Error('無法取得本機音色清單，請重新載入頁面。');
    const form = forms[batch ? 1 : 0];
    const values = [...form.querySelectorAll('fieldset')].map(group => {
      const role = { speakerId: group.dataset.speakerId };
      for (const field of Object.keys(labels)) role[field] = group.elements.namedItem(field).value;
      return role;
    });
    return Speakers.normalize(values, voices);
  }

  function open(record, { restoreDraft = true } = {}) {
    const mapped = Speakers.isMapped(record);
    document.getElementById('legacySettings').hidden = mapped;
    const note = document.getElementById('recordVoiceNote');
    const notice = record.unmatchedAudio ? ' 本課有未對應音檔，待查。' : '';
    if (!mapped) {
      restore(forms[0], Speakers.defaults);
      note.textContent = '舊課沒有逐人音色設定。下方選擇用於查找或明確補配。快取參數與舊檔名無法證明原選或實際音色。' + notice;
      return;
    }
    if (restoreDraft) restore(forms[0], Array.isArray(record.speakers) ? record.speakers : []);
    try {
      const roles = Speakers.normalize(record.speakers, voices);
      Speakers.checkDialogue(roles, record.lesson.dialogue);
      note.textContent = '播放與補配依本課已存人物。指定音色不代表已有錄音。編輯區的變更只用於下次生成新課。' + notice;
    } catch (err) {
      note.textContent = '人物或音色未知，已停止配音。' + err.message;
    }
  }

  const ready = (async () => {
    try {
      const res = await fetch('/api/voices');
      if (!res.ok) throw new Error();
      voices = await res.json();
      Speakers.normalize(Speakers.defaults, voices);
      for (const form of forms) build(form);
      for (const select of document.querySelectorAll('#legacySettings select')) {
        optionList(select);
        select.value = select.dataset.voice;
      }
    } catch {
      voices = [];
      for (const form of forms) form.textContent = '無法取得本機音色清單，請重新載入頁面。';
    }
  })();

  return { ready, read, open, catalog: () => voices };
})();
