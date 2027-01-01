'use strict';
// Minimal in-memory document. Execute the real dialogue render loop, listener closures
// and guard checks. Intercept immediately before any network/media implementation.
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
class Element {
  constructor(tag) {
    this.tag = tag;
    this.dataset = {};
    this.style = {};
    this.events = {};
    this.children = [];
    this.value = this.textContent = this.className = this.title = '';
    this.isConnected = true;
    this.classList = {
      contains: x => this.className.split(' ').includes(x),
      add: x => this.className += ' ' + x,
      remove: x => this.className = this.className.split(' ').filter(c => c !== x).join(' '),
    };
  }
  appendChild(child) { this.children.push(child); child.parent = this; }
  append(...children) { children.forEach(c => this.appendChild(c)); }
  after(el) {
    el.parent = this.parent;
    this.parent.children.splice(this.parent.children.indexOf(this) + 1, 0, el);
  }
  querySelectorAll(s) {
    return this.children.flatMap(c => [
      ...((s[0] === '.' ? c.classList.contains(s.slice(1)) : c.tag === s) ? [c] : []),
      ...c.querySelectorAll(s),
    ]);
  }
  querySelector(s) { return this.querySelectorAll(s)[0]; }
  addEventListener(event, callback) { this.events[event] = callback; }
  getBoundingClientRect() { return { top: 0 }; }
  scrollTo() {}
}
module.exports = function page(root, record, response) {
  const read = file => fs.readFileSync(path.join(root, 'public', file), 'utf8');
  const html = read('index.html');
  const start = html.indexOf('(lesson.dialogue || []).forEach((line, idx) => {', html.indexOf('function renderRecord('));
  const end = html.indexOf('jpVocabGrid.innerHTML',start);
  assert(start > 0 && end > start);
  const ui = {}, calls = [], messages = [];
  const document = { createElement: t => new Element(t), getElementById: id => ui[id] ??= new Element('div') };
  for (const id of ['jpMaleVoice','jpFemaleVoice']) {
    const el = document.getElementById(id);
    el.value = html.split('id="' + id + '" data-voice="')[1].split('"')[0];
  }
  document.getElementById('jpStatId').textContent = record.id;
  const jpDialogueList = document.getElementById('jpDialogueList');
  const Speakers = require(path.join(root, 'public/speakers'));
  const { voiceCatalog } = require(path.join(root, 'lib/tts'));
  const result = { calls, ui, items: jpDialogueList.children, messages, played: [], network: 0 };
  const context = vm.createContext({
    document, window: new Element('window'), Speakers, speakerEditor: { catalog: () => voiceCatalog },
    record, lesson: record.lesson, jpDialogueList, AbortController,
    show: (...args) => messages.push(args),
    fetch() { result.network++; throw Error('network disabled'); },
    intercept(request, generate) {
      assert.equal(generate, false);
      calls.push(request);
      if (!response) throw Error('offline stop');
      return response(request);
    },
    pretendPlay(blob) { result.played.push(blob); },
  });
  vm.runInContext(read('narration.js') + '\nrequestAudio = intercept; playBlob = pretendPlay;\nconst narration = createNarration(() => record, show);\n' +
    html.slice(start, end), context);
  // Isolate just the open routine. Do not execute the editor's catalog fetch.
  const editor = read('speaker-editor.js');
  const open = editor.slice(editor.indexOf('function open(record,'), editor.indexOf('const ready ='));
  vm.runInNewContext(open + '\nopen(record)', {
    document, record, Speakers, voices: voiceCatalog, forms: [{}], restore() {},
  });
  result.note = ui.recordVoiceNote.textContent;
  result.click = el => {
    const n = calls.length;
    el.events.click();
    assert.equal(calls.length, n + 1);
    return calls[n];
  };
  result.request = index => vm.runInContext('lineRequest(record,' + index + ')', context);
  return result;
};
