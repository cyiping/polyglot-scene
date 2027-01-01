'use strict';

const { execFile } = require('node:child_process');

class VoiceError extends Error {
  constructor(code, message, status = 422) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function upstreamError(status, code) {
  if (status === 401 || status === 403 || /authentication|permission|invalid_api_key|access_denied|model_not_found/.test(code)) {
    return new VoiceError('permission', '金鑰無效或沒有此語音模型的使用權限。', 403);
  }
  if (status === 429 || status === 402 || /quota|rate_limit|billing|usage_limit/.test(code)) {
    return new VoiceError('quota', '語音服務的用量、費用或速率已達限制。', 429);
  }
  return new VoiceError('rejected', '語音服務拒絕請求，未改用其他模型或音色。', 502);
}

const RATE = 24000;
const MAX_BYTES = RATE * 2 * 30;

function wavHeader(length) {
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(36 + length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(length, 40);
  return header;
}

function wav(pcm) {
  return Buffer.concat([wavHeader(pcm.length), pcm]);
}

function decodeWav(buf) {
  if (buf.length < 46 || buf.length > MAX_BYTES + 44 ||
      !buf.subarray(0, 44).equals(wavHeader(buf.length - 44))) {
    throw new VoiceError('wav', 'WAV 音檔格式或長度不符。');
  }
  return buf.subarray(44);
}

// Use 10 ms windows so silence and DC offsets do not count as speech.
function measure(pcm) {
  if (!pcm.length || pcm.length % 2 || pcm.length > MAX_BYTES) {
    throw new VoiceError('pcm', 'PCM 音訊不完整或超過上限。');
  }
  if (/^(RIFF|ID3|OggS|fLaC)/.test(pcm.toString('latin1', 0, 4))) {
    throw new VoiceError('pcm', '收到的音訊含有非 PCM 檔頭。');
  }
  let first = -1, last = 0, active = 0, peak = 0, energy = 0, crossings = 0, prev = 0;
  const samples = pcm.length / 2;
  const step = RATE / 100;
  for (let i = 0; i < samples; i += step) {
    const n = Math.min(samples - i, step);
    let sum = 0, squares = 0;
    for (let j = i; j < i + n; j++) {
      const v = pcm.readInt16LE(j * 2);
      peak = Math.max(peak, Math.abs(v));
      if ((v > 0) !== (prev > 0) && Math.abs(v - prev) > 500) crossings++;
      prev = v;
      sum += v;
      squares += v * v;
    }
    energy += squares;
    if (squares / n - (sum / n) ** 2 >= 120 ** 2) {
      if (first < 0) first = i;
      last = i + n;
      active += n;
    }
  }
  const ms = count => Math.round(count * 1000 / RATE);
  return {
    durationMs: ms(samples), peak, rms: Math.round(Math.sqrt(energy / samples)),
    crossingsPerSecond: Math.round(crossings * RATE / (active || 1)),
    activeMs: ms(active), spanMs: first < 0 ? 0 : ms(last - first),
    firstMs: first < 0 ? null : ms(first), endMs: ms(last), tailMs: ms(samples - last),
  };
}

function checkSpeech(stats, characters) {
  if (!stats.activeMs || stats.peak < 300) throw new VoiceError('silent', '音檔無聲或訊號過低。');
  if (stats.crossingsPerSecond > 9000 || stats.rms > 16000) {
    throw new VoiceError('noise', '音訊疑似損壞或雜訊過大。');
  }
  if (stats.activeMs < Math.max(120, characters * 22) || stats.spanMs < Math.max(200, characters * 45)) {
    throw new VoiceError('short', '語音太短，無法確認已完整朗讀。');
  }
}

function invalidMp3() {
  throw new VoiceError('mp3', 'MP3 標籤或音框損壞，無法確認錄音完整。');
}

function skipId3v2(buf) {
  let pos = 0;
  while (buf.toString('latin1', pos, pos + 3) === 'ID3') {
    const header = buf.subarray(pos, pos + 10);
    const size = header.subarray(6);
    if (header.length !== 10 || ![2, 3, 4].includes(header[3]) || size.some(x => x >= 128)) invalidMp3();
    pos += 10 + size.reduce((n, v) => n * 128 + v, 0);
    if (header[3] === 4 && (header[5] & 16)) {
      if (buf.toString('latin1', pos, pos + 3) !== '3DI' ||
          !buf.subarray(pos + 3, pos + 10).equals(header.subarray(3))) invalidMp3();
      pos += 10;
    }
    if (pos > buf.length) invalidMp3();
  }
  return pos;
}

// Info/Xing lives after the first Layer III header and side information.
// Never scan arbitrary tag/audio bytes for these strings. Each flag selects
// one optional field, in order, within this single frame.
function xingTotals(frame, version) {
  const mono = (frame[3] >> 6) === 3;
  const side = version === 3 ? (mono ? 17 : 32) : (mono ? 9 : 17);
  const hasCrc = !(frame[1] & 1);
  const offsets = hasCrc ? [6 + side, 4 + side] : [4 + side];
  // Some encoders retain the fixed Xing offset even on CRC-protected streams.
  const offset = offsets.find(i => ['Info', 'Xing'].includes(frame.toString('latin1', i, i + 4)));
  if (offset === undefined) return;
  if (offset + 8 > frame.length) invalidMp3();
  const flags = frame.readUInt32BE(offset + 4);
  if (flags & ~15) invalidMp3();
  let pos = offset + 8;
  function field(flag, length) {
    if (!(flags & flag)) return;
    pos += length;
    if (pos > frame.length) invalidMp3();
    if (length === 4) return frame.readUInt32BE(pos - length);
  }
  const frames = field(1, 4);
  const bytes = field(2, 4);
  field(4, 100); // Seek table
  field(8, 4);   // Quality
  return { frames, bytes };
}

// Used for both new speech responses and explicit playback of old MP3s.
// A frame-aligned prefix may decode cleanly even when the file is incomplete.
function checkLegacyMp3(buf) {
  const start = skipId3v2(buf);
  let pos = start, frames = 0, declared;
  while (pos < buf.length) {
    if (buf.length - pos === 128 && buf.toString('latin1', pos, pos + 3) === 'TAG') break;
    if (pos + 4 > buf.length || buf[pos] !== 255 || (buf[pos + 1] & 0xe6) !== 0xe2) invalidMp3();
    const ver = (buf[pos + 1] >> 3) & 3;
    const rate = [44100, 48000, 32000][(buf[pos + 2] >> 2) & 3] / [4, 0, 2, 1][ver];
    const kbps = (ver === 3
      ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
      : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160])[buf[pos + 2] >> 4];
    if (!Number.isFinite(rate) || !kbps) invalidMp3();
    const length = Math.floor((ver === 3 ? 144000 : 72000) * kbps / rate) + ((buf[pos + 2] >> 1) & 1);
    if (pos + length > buf.length) invalidMp3();
    if (pos === start) declared = xingTotals(buf.subarray(pos, pos + length), ver);
    if (pos !== start || !declared) frames++;
    pos += length;
  }
  if (!frames) invalidMp3();
  // Frame count excludes the information frame. MPEG byte count includes it
  // and excludes both the leading ID3v2 tag(s) and any trailing ID3v1 tag.
  const bytes = pos - start;
  const errors = [];
  if (declared?.frames !== undefined && declared.frames !== frames) {
    errors.push('宣告 ' + declared.frames + ' 個音框，實收 ' + frames + ' 個');
  }
  if (declared?.bytes !== undefined && declared.bytes !== bytes) {
    errors.push('宣告 ' + declared.bytes + ' 個 MPEG 位元組，實收 ' + bytes + ' 個');
  }
  if (errors.length) {
    throw new VoiceError('mp3', 'MP3 長度不符，錄音可能已截斷或損壞（' + errors.join('、') + '）。');
  }
}

// No shell, network protocols, inherited key or user-controlled input path.
// For new Live WAVs the local PCM decoder above is sufficient.
function mp3Decoder(file = 'ffmpeg', buf, signal) {
  if (buf) checkLegacyMp3(buf);
  const options = {
    windowsHide: true, timeout: 7000, maxBuffer: MAX_BYTES, encoding: 'buffer', signal,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP },
  };
  const args = buf ? ['-v', 'error', '-xerror', '-err_detect', 'explode', '-protocol_whitelist', 'pipe',
    '-f', 'mp3', '-i', 'pipe:0', '-vn', '-ar', '24000', '-ac', '1', '-f', 's16le', 'pipe:1']
    : ['-hide_banner', '-decoders'];
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, options, (err, pcm, stderr) => {
      if (signal?.aborted) return reject(new VoiceError('cancelled', '已取消 MP3 檢查。', 499));
      if (err?.code === 'ENOENT' || err?.code === 'EACCES' || (!buf && (err || !/\bmp3(?:float)?\b/.test(pcm)))) {
        return reject(new VoiceError('decoder', '缺少可用的 FFmpeg MP3 解碼器，無法驗證錄音。', 503));
      }
      if (err || stderr.length) return reject(new VoiceError('mp3', 'MP3 無法完整解碼，請檢查錄音。'));
      try {
        if (buf) checkSpeech(measure(pcm), 1);
        resolve(pcm);
      } catch (failure) { reject(failure); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(buf);
  });
}

module.exports = { mp3Decoder, VoiceError, upstreamError, RATE, MAX_BYTES, measure, checkSpeech, wav, decodeWav, checkLegacyMp3 };
