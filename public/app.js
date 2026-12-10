// 서버시간 측정기 - 브라우저 쪽
//
// 서버시각 = 브라우저 단조시계 + offset
//   offset = (중계서버 - 브라우저) + (대상서버 - 중계서버)
// 브라우저 시계는 Date.now() 대신 performance.now()(단조시계)를 쓴다.

const $ = (sel, root = document) => root.querySelector(sel);
const perfNow = () => performance.timeOrigin + performance.now();
const pad = (n, w = 2) => String(n).padStart(w, '0');

// ---------- 설정 저장 ----------
const SETTINGS_KEY = 'server-clock-settings';
const defaults = {
  url: '',
  target: '',
  offsets: [300, 60, 10],
  countdownBeep: true,
  custom: '',
  volume: 0.6,
  autoResync: true,
  hour12: false, // true면 12시간 형식 (오전/오후)
};
function loadSettings() {
  // 저장된 값이 깨져 있어도 앱은 떠야 한다
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch {
    return { ...defaults };
  }
}
const settings = loadSettings();
const save = () => localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));

// ---------- 상태 ----------
const state = {
  offset: null, // 서버시각 - perfNow()
  uncertainty: null,
  host: '',
  syncedAt: 0, // perfNow 기준
  clockGap: 0, // 측정 당시의 (Date.now() - perfNow()). 이 값이 크게 변하면 PC가 절전했다는 뜻
  clockJumped: false, // 절전 등으로 시계가 틀어져 다시 측정이 필요한 상태
  syncing: false,
  progress: null, // 측정 중 진행 상황 (서버가 보내준 것)
  provisional: null, // 측정 중 임시 오프셋 (첫 측정 때 시계를 미리 보여주기 위함)
  target: null, // 목표 시각 (서버 기준 epoch ms)
  alarms: [], // { at, label, kind: 'pre'|'tick'|'zero', fired }
};

const serverNow = () => (state.offset == null ? null : perfNow() + state.offset);

// ---------- 측정 ----------
async function measureRelayOffset() {
  let best = null;
  for (let i = 0; i < 6; i++) {
    const t0 = perfNow();
    const res = await fetch('/api/now', { cache: 'no-store' });
    const { now } = await res.json();
    const t1 = perfNow();
    const rtt = t1 - t0;
    if (!best || rtt < best.rtt) best = { rtt, offset: now - (t0 + t1) / 2 };
  }
  return best;
}

// 측정 API를 스트림으로 읽어 진행 상황을 onProgress로 넘기고 최종 결과를 돌려준다
async function streamMeasure(url, onProgress) {
  const res = await fetch('/api/measure?stream=1&url=' + encodeURIComponent(url), { cache: 'no-store' });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += value;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
      if (msg.type === 'progress') onProgress(msg);
      else if (msg.type === 'result') return msg;
      else if (msg.type === 'error') throw new Error(msg.error);
    }
    if (done) {
      // 마지막 줄에 줄바꿈이 없거나, 진행 상황을 보내지 않는 예전 서버가 응답한 경우
      const rest = buf.trim();
      if (rest) {
        let msg;
        try {
          msg = JSON.parse(rest);
        } catch {
          throw new Error('서버 응답을 읽지 못했습니다');
        }
        if (msg.error) throw new Error(msg.error);
        if (msg.offsetMs != null) return msg;
      }
      throw new Error('측정 도중 연결이 끊겼습니다. 터미널에서 서버(npm start)가 켜져 있는지 확인하고, 껐다 다시 켜 보세요');
    }
  }
}

async function sync({ silent = false } = {}) {
  const url = settings.url.trim();
  if (!url || state.syncing) return;
  state.syncing = true;
  state.progress = { phase: 'connect', samples: 0, maxSamples: 12, progress: 0 };
  state.provisional = null;
  updateButtons();
  renderProgress();
  if (!state.clockJumped) setStatus(silent ? '백그라운드에서 다시 측정 중…' : '');
  try {
    // 내 PC 안의 중계 서버와의 시차는 금방 잰다 (임시 시계를 보여주려고 먼저 잰다)
    const relay = await measureRelayOffset();
    const data = await streamMeasure(url, (p) => {
      state.progress = p;
      if (p.offsetMs != null) state.provisional = relay.offset + p.offsetMs;
      renderProgress();
    });
    state.offset = relay.offset + data.offsetMs;
    state.uncertainty = data.uncertaintyMs + relay.rtt / 2;
    state.host = data.host;
    state.syncedAt = perfNow();
    state.clockGap = Date.now() - perfNow();
    state.clockJumped = false;
    const at = new Date(serverNow());
    setStatus(
      `오차 ±${Math.round(state.uncertainty)}ms · 샘플 ${data.samplesUsed}/${data.samplesTotal}개 · ` +
        `왕복 ${Math.round(data.medianRttMs)}ms · ${fmtClock(at.getTime()).text} 측정`,
    );
    rebuildAlarms();
  } catch (e) {
    setStatus(
      (state.clockJumped ? 'PC가 절전에서 깨어나 시각이 틀렸을 수 있습니다. 다시 측정하세요. ' : '') +
        '측정 실패: ' + e.message,
      true,
    );
  } finally {
    state.syncing = false;
    state.progress = null;
    state.provisional = null;
    updateButtons();
    renderProgress();
  }
}

// 측정 진행 바와 안내 문구
function progressText(p) {
  if (!p) return '';
  if (p.phase === 'connect') return '사이트에 연결하는 중…';
  const unc = p.uncertaintyMs != null ? ` · 현재 오차 ±${Math.round(p.uncertaintyMs)}ms` : '';
  return `서버 시각 맞추는 중 · 샘플 ${p.samples}/${p.maxSamples}${unc}`;
}

function renderProgress() {
  const box = $('#progress');
  const p = state.progress;
  box.hidden = !p;
  if (!p) return;
  $('#progress-bar').style.width = `${Math.round((p.progress || 0) * 100)}%`;
  $('#progress-text').textContent = progressText(p);
}

function setStatus(text, isError = false) {
  const el = $('#status');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

// ---------- 표시 ----------
// 설정(settings.hour12)에 따라 24시간 또는 12시간(오전/오후) 형식으로 만든다
function fmtClock(ms) {
  const d = new Date(ms);
  const h24 = d.getHours();
  const ampm = settings.hour12 ? (h24 < 12 ? '오전' : '오후') : '';
  const h = settings.hour12 ? h24 % 12 || 12 : h24;
  const hms = `${pad(h)}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return {
    ampm,
    hms,
    ms: '.' + pad(d.getMilliseconds(), 3),
    text: ampm ? `${ampm} ${hms}` : hms,
  };
}

function fmtDuration(diff) {
  const a = Math.abs(diff);
  const h = Math.floor(a / 3600000);
  const m = Math.floor((a % 3600000) / 60000);
  const s = Math.floor((a % 60000) / 1000);
  const ms = Math.floor(a % 1000);
  return (h ? `${h}:${pad(m)}` : pad(m)) + `:${pad(s)}.${pad(ms, 3)}`;
}

function pcDiffText(now) {
  const d = Math.round(now - Date.now());
  if (Math.abs(d) < 1) return '내 PC 시계와 같음';
  return `내 PC 시계보다 ${Math.abs(d)}ms ${d > 0 ? '빠름' : '느림'}`;
}

// 메인 화면과 PiP 창이 같은 data-* 속성을 쓰므로 문서만 바꿔 그린다
function render(doc) {
  // 첫 측정 중에는 지금까지의 샘플로 계산한 임시 시각을 흐리게 보여준다
  const provisional = state.offset == null && state.provisional != null;
  const now = provisional ? perfNow() + state.provisional : serverNow();
  $('.clock', doc).classList.toggle('provisional', provisional || (state.offset == null && state.syncing));
  const hostEl = $('[data-host]', doc);
  const hmsEl = $('[data-hms]', doc);
  const ampmEl = $('[data-ampm]', doc);
  const msEl = $('[data-ms]', doc);
  const cdEl = $('[data-countdown]', doc);
  if (now == null) {
    hostEl.textContent = state.syncing ? '측정 중…' : doc === document ? '측정할 사이트를 입력하세요' : '측정 전';
    return;
  }
  const c = fmtClock(now);
  hmsEl.textContent = c.hms;
  msEl.textContent = c.ms;
  ampmEl.textContent = c.ampm;
  if (provisional) {
    hostEl.textContent = doc === document ? '측정 중 · 임시 시각 (점점 정확해집니다)' : '측정 중…';
    cdEl.textContent = '';
    return;
  }
  hostEl.textContent = doc === document ? `${state.host} 서버 시각 · ${pcDiffText(now)}` : state.host;
  if (state.target) {
    const diff = state.target - now;
    cdEl.textContent = diff >= 0 ? `목표까지 ${fmtDuration(diff)}` : `목표 +${fmtDuration(diff)} 지남`;
    cdEl.classList.toggle('past', diff < 0);
  } else {
    cdEl.textContent = '';
  }
}

function mainLoop() {
  render(document);
  requestAnimationFrame(mainLoop);
}

// ---------- 목표 시각과 알림 목록 ----------
function computeTarget() {
  const now = serverNow();
  if (!settings.target || now == null) return null;
  const [h, m, s = 0] = settings.target.split(':').map(Number);
  const d = new Date(now);
  d.setHours(h, m, s, 0);
  // 이미 1분 넘게 지난 시각이면 내일로 본다
  if (d.getTime() < now - 60000) d.setDate(d.getDate() + 1);
  return d.getTime();
}

function enabledOffsets() {
  const custom = settings.custom
    .split(/[,\s]+/)
    .filter(Boolean)
    .map((v) => Math.round(Number(v))) // 소수는 반올림 (1.5초 전 같은 값 방지)
    .filter((n) => Number.isFinite(n) && n > 0 && n <= 86400);
  return [...new Set([...settings.offsets, ...custom])].sort((a, b) => b - a);
}

function offsetLabel(sec) {
  if (sec >= 60 && sec % 60 === 0) return `${sec / 60}분 전`;
  if (sec >= 60) return `${Math.floor(sec / 60)}분 ${sec % 60}초 전`;
  return `${sec}초 전`;
}

function rebuildAlarms() {
  state.target = computeTarget();
  const now = serverNow();
  const alarms = [];
  if (state.target) {
    for (const sec of enabledOffsets()) {
      alarms.push({ at: state.target - sec * 1000, label: offsetLabel(sec), kind: 'pre' });
    }
    if (settings.countdownBeep) {
      const pre = new Set(enabledOffsets());
      for (let k = 5; k >= 1; k--) {
        if (pre.has(k)) continue; // 같은 순간의 'N초 전' 알림과 소리가 겹치지 않게
        alarms.push({ at: state.target - k * 1000, label: `${k}`, kind: 'tick' });
      }
    }
    alarms.push({ at: state.target, label: '목표 시각!', kind: 'zero' });
  }
  alarms.sort((a, b) => a.at - b.at);
  for (const a of alarms) a.fired = a.at <= now;
  state.alarms = alarms;
  renderAlarmList();
  scheduleAudio();
}

function renderAlarmList() {
  const ul = $('#alarm-list');
  ul.innerHTML = '';
  for (const a of state.alarms) {
    if (a.kind === 'tick') continue;
    const li = document.createElement('li');
    li.className = a.fired ? 'done' : '';
    const c = fmtClock(a.at);
    li.innerHTML = `<span></span><span>${c.text}</span>`;
    li.firstChild.textContent = a.label;
    ul.appendChild(li);
  }
  if (!state.alarms.length) {
    const li = document.createElement('li');
    li.textContent = state.offset == null ? '먼저 사이트를 측정하세요' : '목표 시각을 정하면 알림이 예약됩니다';
    ul.appendChild(li);
  }
}

// 백그라운드에서도 동작하도록 워커 타이머로 확인한다 (화면 표시와 PC 알림 담당)
function checkAlarms() {
  const now = serverNow();
  if (now == null) return;
  let changed = false;
  for (const a of state.alarms) {
    if (a.fired || a.at > now) continue;
    a.fired = true;
    changed = true;
    if (now - a.at > 3000) continue; // 오래 전에 지난 것은 조용히 넘김
    if (a.kind === 'tick') continue;
    flash();
    notify(a);
  }
  if (changed) renderAlarmList();
}

function flash() {
  for (const doc of [document, pip.win?.document].filter(Boolean)) {
    doc.body.classList.remove('flash');
    void doc.body.offsetWidth;
    doc.body.classList.add('flash');
  }
}

function notify(alarm) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const t = fmtClock(state.target);
  new Notification(alarm.kind === 'zero' ? '목표 시각입니다' : `목표 ${alarm.label}`, {
    body: `${state.host} 서버 기준 ${t.text}`,
    silent: true, // 소리는 앱이 직접 정확한 시각에 낸다
    tag: 'server-clock',
    renotify: true,
  });
}

// ---------- 소리 ----------
// setTimeout은 백그라운드 탭에서 늦어지므로, 소리는 Web Audio 시간축에 미리 예약해 둔다.
let audioCtx = null;
let master = null;
let scheduled = [];
const AUDIO_HORIZON_MS = 15 * 60 * 1000;

function ensureAudio() {
  if (!audioCtx) {
    audioCtx = new AudioContext();
    master = audioCtx.createGain();
    master.gain.value = settings.volume;
    master.connect(audioCtx.destination);
    // 오디오가 실제로 켜지는 순간 알림음을 다시 예약한다
    audioCtx.addEventListener('statechange', () => {
      if (audioCtx.state === 'running') scheduleAudio();
      updateAudioWarn();
    });
  }
  if (audioCtx.state === 'suspended') audioCtx.resume();
}

const audioReady = () => audioCtx?.state === 'running';

// 알림이 예약돼 있는데 소리가 꺼져 있으면(새로고침 직후 등) 눈에 띄게 알려 준다
function updateAudioWarn() {
  const el = $('#audio-warn');
  const hasAlarms = state.alarms.some((a) => !a.fired);
  el.hidden = !hasAlarms || audioReady();
}

// 서버 시각 → AudioContext 시각
function toAudioTime(serverMs) {
  const perfTarget = serverMs - state.offset - performance.timeOrigin; // performance.now() 기준
  const ts = audioCtx.getOutputTimestamp?.();
  if (ts && ts.performanceTime) {
    // 지금 스피커에서 나오는 소리의 시각 기준이라 출력 지연까지 반영된다
    return ts.contextTime + (perfTarget - ts.performanceTime) / 1000;
  }
  return audioCtx.currentTime + (perfTarget - performance.now()) / 1000;
}

function tone(t, freq, dur, key) {
  const osc = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  osc.type = 'sine';
  osc.frequency.value = freq;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(1, t + 0.005);
  g.gain.setValueAtTime(1, t + dur - 0.02);
  g.gain.linearRampToValueAtTime(0, t + dur);
  osc.connect(g).connect(master);
  osc.start(t);
  osc.stop(t + dur + 0.01);
  const node = { osc, g, startAt: t, key };
  osc.onended = () => {
    g.disconnect();
    scheduled = scheduled.filter((n) => n !== node);
  };
  scheduled.push(node);
}

function playPattern(kind, t, key) {
  if (kind === 'pre') {
    tone(t, 880, 0.12, key);
    tone(t + 0.18, 880, 0.12, key);
  } else if (kind === 'tick') {
    tone(t, 660, 0.08, key);
  } else {
    tone(t, 1320, 0.7, key);
  }
}

const alarmKey = (a) => `${a.kind}@${a.at}`;
const KEEP_AHEAD_SEC = 0.25;

// 예약을 새로 맞춘다. 이미 울리기 시작했거나 곧(0.25초 안에) 울릴 소리는 건드리지 않는다.
// (예전에는 전부 지우고 다시 예약해서, 그 순간이 알림과 겹치면 소리가 끊기거나 빠졌다)
function scheduleAudio() {
  if (!audioCtx || state.offset == null) return;
  const wanted = new Set(state.alarms.map(alarmKey));
  const keepUntil = audioCtx.currentTime + KEEP_AHEAD_SEC;
  // 한 알림의 소리(두 번 삐 등)는 함께 남기거나 함께 지운다
  const keepKeys = new Set(
    scheduled.filter((n) => n.startAt <= keepUntil && wanted.has(n.key)).map((n) => n.key),
  );
  scheduled = scheduled.filter((n) => {
    if (keepKeys.has(n.key)) return true;
    try { n.osc.stop(); } catch { /* 이미 끝남 */ }
    n.g.disconnect();
    return false;
  });
  const now = serverNow();
  for (const a of state.alarms) {
    const key = alarmKey(a);
    if (keepKeys.has(key)) continue;
    if (a.at <= now + 30 || a.at > now + AUDIO_HORIZON_MS) continue;
    playPattern(a.kind, toAudioTime(a.at), key);
  }
}

// ---------- PiP ----------
const pip = { win: null, video: null, canvas: null };

async function openPip() {
  if (pip.win || document.pictureInPictureElement) return closePip();
  ensureAudio();
  if ('documentPictureInPicture' in window) {
    const win = await documentPictureInPicture.requestWindow({ width: 340, height: 150 });
    for (const sheet of document.styleSheets) {
      const style = win.document.createElement('style');
      style.textContent = [...sheet.cssRules].map((r) => r.cssText).join('\n');
      win.document.head.appendChild(style);
    }
    win.document.title = '서버시간';
    win.document.body.className = 'pip-body';
    win.document.body.appendChild($('#pip-template').content.cloneNode(true));
    pip.win = win;
    const loop = () => {
      if (pip.win !== win) return;
      render(win.document);
      win.requestAnimationFrame(loop);
    };
    loop();
    win.addEventListener('pagehide', () => {
      pip.win = null;
      updateButtons();
    });
  } else if (document.pictureInPictureEnabled) {
    // Document PiP가 없는 브라우저: 캔버스를 영상으로 바꿔 영상 PiP로 띄운다
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 240;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = canvas.captureStream(60);
    pip.canvas = canvas;
    pip.video = video;
    drawCanvas();
    await video.play();
    await video.requestPictureInPicture();
    video.addEventListener('leavepictureinpicture', () => {
      pip.video = pip.canvas = null;
      updateButtons();
    });
  } else {
    setStatus('이 브라우저는 PiP를 지원하지 않습니다. Chrome이나 Edge를 써 주세요.', true);
    return;
  }
  updateButtons();
}

function closePip() {
  if (pip.win) pip.win.close();
  if (document.pictureInPictureElement) document.exitPictureInPicture();
}

function drawCanvas() {
  const { canvas } = pip;
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0f1115';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.textAlign = 'center';
  const now = serverNow();
  ctx.fillStyle = '#8b93a7';
  ctx.font = '24px sans-serif';
  ctx.fillText(state.host || '측정 전', 320, 40);
  if (now != null) {
    const c = fmtClock(now);
    ctx.fillStyle = '#e8eaf0';
    ctx.font = `bold ${c.ampm ? 76 : 92}px Consolas, monospace`;
    ctx.fillText((c.ampm ? c.ampm + ' ' : '') + c.hms + c.ms, 320, 140);
    if (state.target) {
      const diff = state.target - now;
      ctx.fillStyle = diff >= 0 ? '#ffb547' : '#8b93a7';
      ctx.font = '36px Consolas, monospace';
      ctx.fillText(diff >= 0 ? `목표까지 ${fmtDuration(diff)}` : `+${fmtDuration(diff)}`, 320, 200);
    }
  }
}

// ---------- 백그라운드 타이머 (워커는 탭이 숨겨져도 덜 느려진다) ----------
const ticker = new Worker(
  URL.createObjectURL(
    new Blob(['let iv;onmessage=e=>{clearInterval(iv);iv=setInterval(()=>postMessage(0),e.data)}'], {
      type: 'text/javascript',
    }),
  ),
);
let lastAudioSchedule = 0;
const CLOCK_JUMP_MS = 1000;

// PC가 절전하면 performance.now()가 멈춰(OS에 따라 다름) 서버 시각이 잠든 시간만큼 뒤처진다.
// Date.now()와의 차이가 측정 당시보다 크게 바뀌었으면 시계가 틀어진 것으로 보고 바로 다시 잰다.
// 목표 직전이라도 틀린 시각보다는 다시 재는 쪽이 낫다.
function checkClockJump() {
  if (state.offset == null || state.syncing) return;
  const drift = Date.now() - perfNow() - state.clockGap;
  if (Math.abs(drift) < CLOCK_JUMP_MS) return;
  state.clockJumped = true;
  state.clockGap = Date.now() - perfNow(); // 측정이 실패해도 같은 경고를 30ms마다 반복하지 않도록
  setStatus(`PC 시계가 ${Math.round(Math.abs(drift) / 1000)}초 틀어졌습니다 (절전 등). 다시 측정 중…`, true);
  sync({ silent: true });
}

ticker.onmessage = () => {
  checkClockJump();
  checkAlarms();
  updateAudioWarn();
  if (pip.canvas) drawCanvas();
  const t = perfNow();
  // 오디오 시계와 단조시계의 미세한 차이를 보정하고, 새로 범위에 든 알림을 예약
  if (t - lastAudioSchedule > 20000) {
    lastAudioSchedule = t;
    scheduleAudio();
  }
  if (settings.autoResync && state.offset != null && !state.syncing && t - state.syncedAt > 10 * 60 * 1000) {
    const untilTarget = state.target ? state.target - serverNow() : Infinity;
    if (untilTarget < 0 || untilTarget > 3 * 60 * 1000) sync({ silent: true });
  }
};
ticker.postMessage(30);

// ---------- UI 연결 ----------
function updateButtons() {
  $('#sync-btn').disabled = state.syncing;
  $('#sync-btn').classList.toggle('busy', state.syncing);
  $('#sync-btn').textContent = state.syncing ? '측정 중' : '측정';
  $('#resync-btn').disabled = state.syncing || !settings.url;
  // 누르면 바뀔 형식을 보여준다
  $('#hour-btn').textContent = settings.hour12 ? '24시간으로 보기' : '12시간으로 보기';
  $('#pip-btn').textContent = pip.win || pip.video ? 'PiP 창 닫기' : 'PiP 창 띄우기';
  const n = $('#notify-btn');
  if (!('Notification' in window)) n.hidden = true;
  else if (Notification.permission === 'granted') {
    n.textContent = 'PC 알림 켜짐';
    n.disabled = true;
  }
}

function initUi() {
  const urlInput = $('#url');
  urlInput.value = settings.url;
  $('#target').value = settings.target;
  $('#custom-offsets').value = settings.custom;
  $('#volume').value = settings.volume;
  $('#countdown-beep').checked = settings.countdownBeep;
  $('#auto-resync').checked = settings.autoResync;
  for (const cb of document.querySelectorAll('#offsets input[value]')) {
    cb.checked = settings.offsets.includes(Number(cb.value));
  }

  $('#sync-form').addEventListener('submit', (e) => {
    e.preventDefault();
    ensureAudio(); // 사용자 클릭 안에서 오디오를 깨워 둬야 나중에 소리가 난다
    settings.url = urlInput.value.trim();
    save();
    state.offset = null;
    state.alarms = [];
    sync();
  });
  $('#presets').addEventListener('click', (e) => {
    const url = e.target.dataset?.url;
    if (!url) return;
    urlInput.value = url;
    $('#sync-form').requestSubmit();
  });
  $('#hour-btn').addEventListener('click', () => {
    settings.hour12 = !settings.hour12;
    save();
    updateButtons();
    renderAlarmList();
  });
  $('#resync-btn').addEventListener('click', () => {
    ensureAudio();
    sync();
  });
  $('#pip-btn').addEventListener('click', () => openPip().catch((e) => setStatus('PiP 실패: ' + e.message, true)));

  $('#target').addEventListener('change', (e) => {
    ensureAudio();
    settings.target = e.target.value;
    save();
    rebuildAlarms();
  });
  $('#target-clear').addEventListener('click', () => {
    settings.target = '';
    $('#target').value = '';
    save();
    rebuildAlarms();
  });
  $('#offsets').addEventListener('change', () => {
    settings.offsets = [...document.querySelectorAll('#offsets input[value]:checked')].map((c) => Number(c.value));
    settings.countdownBeep = $('#countdown-beep').checked;
    save();
    rebuildAlarms();
  });
  $('#custom-offsets').addEventListener('change', (e) => {
    settings.custom = e.target.value;
    save();
    rebuildAlarms();
  });
  $('#volume').addEventListener('input', (e) => {
    settings.volume = Number(e.target.value);
    if (master) master.gain.value = settings.volume;
    save();
  });
  $('#test-sound').addEventListener('click', () => {
    ensureAudio();
    const t = audioCtx.currentTime + 0.05;
    playPattern('pre', t);
    playPattern('tick', t + 0.6);
    playPattern('zero', t + 1.0);
  });
  $('#notify-btn').addEventListener('click', async () => {
    await Notification.requestPermission();
    updateButtons();
  });
  $('#auto-resync').addEventListener('change', (e) => {
    settings.autoResync = e.target.checked;
    save();
  });

  // 브라우저 정책상 소리는 사용자가 페이지를 한 번 누른 뒤부터 난다. 아무 곳이나 눌러도 켜지게 한다
  for (const type of ['pointerdown', 'keydown']) {
    document.addEventListener(type, () => ensureAudio(), { capture: true });
  }
  $('#audio-warn').addEventListener('click', () => ensureAudio());

  updateButtons();
  renderAlarmList();
  requestAnimationFrame(mainLoop);
  // 저장된 사이트가 있으면 바로 측정 (소리는 첫 클릭 후부터 남)
  if (settings.url) sync();
}

initUi();
