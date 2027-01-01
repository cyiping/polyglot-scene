'use strict';

// The wire format is shared by the lesson editor, response checks and server.
// The server supplies the voice catalog from its actual playback adapters.
const Speakers = (() => {
  const defaults = [
    { speakerId: 'A', name: '悠', identity: '情境中提出需求的人', speakingStyle: '自然、簡潔', voiceId: 'shida' },
    { speakerId: 'B', name: '葵', identity: '協助回應需求的人', speakingStyle: '親切、有禮', voiceId: 'harema' },
  ];
  const fields = { name: 40, identity: 120, speakingStyle: 120 };

  function normalize(input, catalog) {
    if (!Array.isArray(input) || input.length !== 2) throw new Error('請設定 A、B 兩位人物。');
    return defaults.map(({ speakerId }) => {
      const role = input.find(s => s?.speakerId === speakerId);
      if (!role) throw new Error('人物 ID 必須是 A、B 各一位。');
      const speaker = { speakerId };
      for (const [field, max] of Object.entries(fields)) {
        const value = role[field];
        if (typeof value !== 'string' || !value.trim() || value.length > max ||
            /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029<>]/u.test(value)) {
          throw new Error('請檢查人物 ' + speakerId + ' 的姓名、身分與說話方式，須為非空白的單行文字。');
        }
        speaker[field] = value.trim();
      }
      const choice = catalog.find(v => v.voiceId === role.voiceId);
      if (!choice || (role.voiceName !== undefined && role.voiceName !== choice.voiceName)) {
        throw new Error('人物 ' + speakerId + ' 的音色不可用或名稱不符，請重新選擇。');
      }
      return { ...speaker, voiceId: choice.voiceId, voiceName: choice.voiceName };
    });
  }

  function forLine(speakers, line) {
    const role = speakers.find(s => s.speakerId === line?.speakerId);
    if (!role) throw new Error('對話的 speakerId 缺漏或無效，無法對應人物。');
    return role;
  }

  function checkDialogue(speakers, lines) {
    if (!Array.isArray(lines)) throw new Error('缺少對話。');
    const used = new Set();
    for (const line of lines) {
      const role = forLine(speakers, line);
      if (line.speaker !== undefined && line.speaker !== role.name) {
        throw new Error('對話的人物名稱與 speakerId 不符。');
      }
      used.add(role.speakerId);
    }
    if (used.size !== 2) throw new Error('對話中必須有 A、B 兩位人物。');
  }

  function isMapped(record) {
    return Object.hasOwn(record, 'speakers') || Object.hasOwn(record, 'recordings') ||
      record.lesson?.dialogue?.some(line => line && Object.hasOwn(line, 'speakerId'));
  }

  // Keep the exact v2 SHA-256 input shared by the browser and the cache reader.
  // Callers supply the resolved target. A legacy line has no fixed voice, so test
  // this target against every line in this lesson, including locally switched ones.
  function legacyCacheInput({ provider, model, voice, language, gender, text }) {
    return 'v2-pcm24-1' + JSON.stringify({ provider, model, voice, language, gender, text: text.trim() });
  }

  function legacyCandidates(record, spec) {
    const input = legacyCacheInput(spec);
    const matches = [];
    for (const [i, line] of record.lesson.dialogue.entries()) {
      if (typeof line?.ja === 'string' && legacyCacheInput({ ...spec, text: line.ja }) === input) matches.push(i);
    }
    return matches;
  }

  return { defaults, fields, normalize, forLine, checkDialogue, isMapped, legacyCacheInput, legacyCandidates };
})();
if (typeof module !== 'undefined') module.exports = Speakers;
