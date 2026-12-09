import { loadConfig, detectMode } from './config.js';
import { moderate, tooSoon, randomId } from './moderation.js';
import { cleanRoom, topicsFor, audienceLink, emptyLedger } from './protocol.js';
import { createTransport } from './transport.js';
import { renderQr } from './qr.js';
import { createDanmaku } from './danmaku.js';

const cfg = loadConfig();
const mode = detectMode();
const pdfjsLib = globalThis.pdfjsLib;

const $ = (id) => document.getElementById(id);
const setup = $('setup');
const stage = $('stage');
const canvas = $('pdf');
const opening = $('opening');
const pollCard = $('poll-card');
const pollLive = $('poll-live');
const qa = $('qa');
const help = $('help');
const danmaku = createDanmaku($('danmaku'), cfg.limits.maxOnScreen);

let session = initSession();
if (!session) throw new Error('reloading');

let { room, key } = session;
const topics = topicsFor(cfg.topicPrefix, room);
const transport = createTransport(mode, cfg.brokers);
const correctId = cfg.poll.options.find((o) => o.correct)?.id || 'b';

let pdfDoc = null;
let pageCount = 0;
let slide = 1;
let view = 'slide';
let pollSlide = cfg.poll.slide;
let danmakuMode = 'auto';
let qrOn = true;
let poll = { phase: 'idle', openedAt: 0 };
let pollPinned = false;
let pollTimer = 0;
let questions = [];
let ledger = emptyLedger();
let selectedId = null;
let rev = 0;
let lastPublic = null;
let ready = false;
let conn = 'connecting';
let renderToken = 0;
let renderTask = null;
let paintedSlide = -1;
let danmakuWasOn = false;

function initSession() {
  const params = new URLSearchParams(location.search);
  if (params.get('new') === '1') {
    const fresh = { room: randomId(6), key: randomId(22) };
    localStorage.setItem('livedeck:session', JSON.stringify(fresh));
    params.delete('new');
    const search = params.toString();
    location.replace(location.pathname + (search ? '?' + search : '') + `#room=${fresh.room}&key=${fresh.key}`);
    return null;
  }
  const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
  let roomId = cleanRoom(hash.get('room'));
  let secret = hash.get('key') || '';
  if (!roomId || secret.length < 8) {
    try {
      const saved = JSON.parse(localStorage.getItem('livedeck:session') || 'null');
      if (!hash.get('room') && saved?.room && saved?.key) {
        roomId = cleanRoom(saved.room);
        secret = saved.key;
      }
    } catch { /* ignore */ }
  }
  if (!roomId || secret.length < 8) {
    roomId = randomId(6);
    secret = randomId(22);
  }
  localStorage.setItem('livedeck:session', JSON.stringify({ room: roomId, key: secret }));
  const want = `room=${roomId}&key=${secret}`;
  if (location.hash !== '#' + want) {
    history.replaceState(null, '', location.pathname + location.search + '#' + want);
  }
  return { room: roomId, key: secret };
}

function toast(message) {
  const el = $('toast');
  el.hidden = false;
  el.textContent = message;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { el.hidden = true; }, 1600);
}

function joinUrl() {
  return audienceLink(room);
}

function showRoom() {
  $('room-code').textContent = room;
  $('room-code').dataset.room = room;
  const url = joinUrl();
  $('setup-url').textContent = url;
  renderQr($('setup-qr'), url);
  renderQr($('big-qr'), url);
  renderQr($('mini-qr'), url);
  $('big-url').textContent = url;
  $('big-prompt').textContent = cfg.openingPrompt;
}

function voteCounts() {
  const counts = {};
  for (const opt of cfg.poll.options) counts[opt.id] = 0;
  for (const opt of Object.values(ledger.pollVotes)) {
    if (counts[opt] != null) counts[opt] += 1;
  }
  return counts;
}

function syncQuestionVotes() {
  for (const q of questions) {
    const prefix = q.id + ':';
    let n = 0;
    for (const k of Object.keys(ledger.upvotes)) {
      if (k.startsWith(prefix) && ledger.upvotes[k]) n += 1;
    }
    q.votes = n;
  }
}

function sortedQuestions() {
  return [...questions].sort((a, b) => {
    if (a.answered !== b.answered) return a.answered ? 1 : -1;
    if (b.votes !== a.votes) return b.votes - a.votes;
    return a.ts - b.ts;
  });
}

function danmakuActive() {
  if (view !== 'slide') return false;
  if (danmakuMode === 'on') return true;
  if (danmakuMode === 'off') return false;
  return slide === cfg.openingSlide;
}

function buildPublic() {
  const show = poll.phase === 'revealed' || poll.phase === 'hidden';
  const counts = voteCounts();
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  return {
    type: 'state',
    rev,
    slide,
    pageCount,
    view,
    danmaku: danmakuActive(),
    danmakuMode,
    qr: qrOn,
    prompt: cfg.openingPrompt,
    poll: {
      phase: poll.phase,
      question: cfg.poll.question,
      options: cfg.poll.options.map((o) => ({ id: o.id, label: o.label })),
      counts: show ? counts : null,
      total: show ? total : null,
      correctId: show ? correctId : null,
      note: show ? cfg.poll.answerNote : '',
      openedAt: poll.openedAt || null,
    },
    questions: sortedQuestions().map((q) => ({
      id: q.id, text: q.text, votes: q.votes, answered: !!q.answered, ts: q.ts,
    })),
  };
}

function publish() {
  rev += 1;
  lastPublic = buildPublic();
  transport.publish(topics.state, lastPublic, { retain: true });
  transport.publish(topics.ledger, ledger, { retain: true });
  render();
}

function retain() {
  if (!lastPublic) return;
  transport.publish(topics.state, lastPublic, { retain: true });
  transport.publish(topics.ledger, ledger, { retain: true });
}

function clearPollTimer() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = 0;
}

function armPollTimer() {
  clearPollTimer();
  const left = Math.max(0, cfg.poll.autoCloseMs - (Date.now() - (poll.openedAt || Date.now())));
  pollTimer = setTimeout(() => {
    if (poll.phase !== 'open') return;
    poll.phase = 'revealed';
    publish();
  }, left);
}

function openPoll(pinned) {
  if (pinned) pollPinned = true;
  if (poll.phase === 'open') return;
  poll.phase = 'open';
  poll.openedAt = Date.now();
  armPollTimer();
}

function viewerCount() {
  const now = Date.now();
  return Object.values(ledger.seen).filter((ts) => now - ts < 70000).length;
}

function onInbox(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'control' || msg.type === 'state') {
    if (msg.key !== key) return;
    if (msg.action === 'delete') deleteQuestion(msg.id);
    else if (msg.action === 'answered') toggleAnswered(msg.id);
    else if (msg.action === 'reveal' && poll.phase === 'open') {
      clearPollTimer();
      poll.phase = 'revealed';
      publish();
    }
    return;
  }
  const device = String(msg.deviceId || '');
  if (!/^d[a-z0-9]{8,40}$/.test(device)) return;
  const now = Date.now();
  ledger.seen[device] = now;
  if (msg.type === 'hello') {
    renderChrome();
    return;
  }
  const limits = { maxChars: cfg.limits.maxChars, badWords: cfg.badWords };
  if (msg.type === 'danmaku') {
    if (!danmakuActive()) return;
    if (tooSoon(ledger.msgAt[device], now, cfg.limits.messageGapMs)) return;
    const checked = moderate(msg.text, limits);
    if (!checked.ok) return;
    ledger.msgAt[device] = now;
    danmaku.push({ text: checked.text, kind: 'msg' });
    return;
  }
  if (msg.type === 'reaction') {
    if (!danmakuActive()) return;
    const reaction = cfg.reactions.find((item) => item.id === msg.kind);
    if (!reaction) return;
    if (tooSoon(ledger.reactAt[device], now, cfg.limits.reactionGapMs)) return;
    ledger.reactAt[device] = now;
    danmaku.push({ text: reaction.label, kind: 'reaction', burst: reaction.burst });
    return;
  }
  if (msg.type === 'question') {
    if (tooSoon(ledger.msgAt[device], now, cfg.limits.messageGapMs)) return;
    if (typeof msg.text === 'string' && msg.text.length > 200) return;
    const checked = moderate(msg.text, limits);
    if (!checked.ok) return;
    ledger.msgAt[device] = now;
    questions.push({ id: 'q' + randomId(8), text: checked.text, votes: 0, answered: false, ts: now });
    publish();
    return;
  }
  if (msg.type === 'upvote') {
    const q = questions.find((item) => item.id === msg.questionId);
    if (!q) return;
    const mark = q.id + ':' + device;
    if (ledger.upvotes[mark]) return;
    ledger.upvotes[mark] = 1;
    syncQuestionVotes();
    publish();
    return;
  }
  if (msg.type === 'vote') {
    if (poll.phase !== 'open') return;
    if (ledger.pollVotes[device]) return;
    if (!cfg.poll.options.some((o) => o.id === msg.optionId)) return;
    ledger.pollVotes[device] = msg.optionId;
    publish();
  }
}

function deleteQuestion(id) {
  const before = questions.length;
  questions = questions.filter((q) => q.id !== id);
  if (questions.length === before) return;
  for (const mark of Object.keys(ledger.upvotes)) {
    if (mark.startsWith(id + ':')) delete ledger.upvotes[mark];
  }
  if (selectedId === id) selectedId = sortedQuestions()[0]?.id || null;
  publish();
}

function toggleAnswered(id) {
  const q = questions.find((item) => item.id === id);
  if (!q) return;
  q.answered = !q.answered;
  publish();
}

function goTo(n) {
  if (!pageCount) return;
  const prev = slide;
  slide = Math.max(1, Math.min(pageCount, n));
  view = 'slide';
  const entered = prev !== slide;
  if (poll.phase === 'revealed') poll.phase = 'hidden';
  if (entered && poll.phase === 'open' && slide !== pollSlide && !pollPinned) {
    clearPollTimer();
    poll.phase = 'idle';
  }
  if (entered && slide === pollSlide) {
    if (poll.phase === 'idle') openPoll(false);
    else if (poll.phase === 'hidden') poll.phase = 'revealed';
  }
  publish();
}

function next() {
  if (view === 'qa') return;
  if (!pageCount) return;
  if (slide >= pageCount) {
    view = 'qa';
    if (poll.phase === 'revealed') poll.phase = 'hidden';
    publish();
    return;
  }
  goTo(slide + 1);
}

function prev() {
  if (view === 'qa') {
    view = 'slide';
    publish();
    return;
  }
  if (slide > 1) goTo(slide - 1);
}

function toggleQa() {
  if (view === 'qa') view = 'slide';
  else {
    view = 'qa';
    if (poll.phase === 'revealed') poll.phase = 'hidden';
  }
  publish();
}

function onV() {
  if (poll.phase === 'open') {
    clearPollTimer();
    poll.phase = 'revealed';
  } else if (poll.phase === 'revealed') poll.phase = 'hidden';
  else if (poll.phase === 'hidden') poll.phase = 'revealed';
  else openPoll(true);
  publish();
}

function toggleDanmaku() {
  danmakuMode = danmakuActive() ? 'off' : 'on';
  publish();
}

async function renderPage(force = false) {
  if (!pdfDoc || stage.hidden || view !== 'slide') return;
  if (!force && paintedSlide === slide && canvas.width > 10) return;
  const token = ++renderToken;
  const page = await pdfDoc.getPage(slide);
  if (token !== renderToken) return;
  if (renderTask) {
    try { renderTask.cancel(); } catch { /* already finished */ }
    renderTask = null;
  }
  const base = page.getViewport({ scale: 1 });
  const fit = Math.min(stage.clientWidth / base.width, stage.clientHeight / base.height);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const viewport = page.getViewport({ scale: Math.max(0.1, fit) * dpr });
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  canvas.style.width = (viewport.width / dpr) + 'px';
  canvas.style.height = (viewport.height / dpr) + 'px';
  try {
    renderTask = page.render({ canvasContext: canvas.getContext('2d'), viewport });
    await renderTask.promise;
    if (token === renderToken) paintedSlide = slide;
  } catch (err) {
    if (err?.name !== 'RenderingCancelledException') console.error(err);
  }
}

function renderChrome() {
  const label = view === 'qa' ? `問答 · ${pageCount}` : (pageCount ? `${slide} / ${pageCount}` : '–');
  $('slide-label').textContent = label;
  const connEl = $('conn');
  connEl.textContent = conn === 'online' ? '已連線' : conn === 'offline' ? '離線' : '連線中…';
  connEl.className = conn;
  $('viewers').textContent = '觀眾 ' + viewerCount();
  $('offline').hidden = conn !== 'offline';
}

function renderPoll() {
  const showCard = poll.phase === 'revealed' && view === 'slide';
  pollCard.hidden = !showCard;
  pollLive.hidden = !(poll.phase === 'open' && view === 'slide');
  if (poll.phase === 'open') {
    const total = Object.values(voteCounts()).reduce((sum, n) => sum + n, 0);
    $('poll-total').textContent = String(total);
    const left = Math.max(0, cfg.poll.autoCloseMs - (Date.now() - (poll.openedAt || Date.now())));
    const secs = Math.ceil(left / 1000);
    $('poll-timer').textContent = `0:${String(secs).padStart(2, '0')}`;
  }
  if (!showCard) return;
  $('poll-q').textContent = cfg.poll.question;
  $('poll-note').textContent = cfg.poll.answerNote;
  const counts = voteCounts();
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const max = Math.max(1, ...Object.values(counts));
  const bars = $('poll-bars');
  bars.replaceChildren();
  for (const opt of cfg.poll.options) {
    const n = counts[opt.id] || 0;
    const row = document.createElement('div');
    row.className = 'bar-row' + (opt.id === correctId ? ' correct' : '');
    const label = document.createElement('div');
    label.className = 'bar-label';
    label.textContent = opt.label + (opt.id === correctId ? ' · 正解' : '');
    const track = document.createElement('div');
    track.className = 'bar-track';
    const fill = document.createElement('div');
    fill.className = 'bar-fill';
    track.appendChild(fill);
    const num = document.createElement('div');
    num.className = 'bar-n';
    num.textContent = total ? `${n}（${Math.round((n / total) * 100)}%）` : '0';
    row.append(label, track, num);
    bars.appendChild(row);
    const width = Math.round((n / max) * 100);
    requestAnimationFrame(() => { fill.style.width = width + '%'; });
  }
}

function renderQa() {
  qa.hidden = view !== 'qa';
  if (view !== 'qa') return;
  const list = sortedQuestions();
  if (!list.some((q) => q.id === selectedId)) selectedId = list[0]?.id || null;
  const ol = $('qa-list');
  ol.replaceChildren();
  if (!list.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = '還沒有問題。觀眾可以從手機送出。';
    ol.appendChild(li);
    return;
  }
  list.forEach((q, index) => {
    const li = document.createElement('li');
    li.className = 'qa-item' + (q.answered ? ' answered' : '') + (q.id === selectedId ? ' selected' : '');
    const rank = document.createElement('span');
    rank.className = 'rank';
    rank.textContent = String(index + 1);
    const text = document.createElement('span');
    text.className = 'qtext';
    text.textContent = q.text;
    const votes = document.createElement('span');
    votes.className = 'votes';
    votes.textContent = '▲ ' + q.votes;
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = q.answered ? '已回答' : '';
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'del';
    del.textContent = '刪除';
    del.addEventListener('click', (event) => {
      event.stopPropagation();
      deleteQuestion(q.id);
    });
    li.addEventListener('click', () => {
      selectedId = q.id;
      toggleAnswered(q.id);
    });
    li.append(rank, text, votes, badge, del);
    ol.appendChild(li);
  });
}

function render() {
  const onOpening = view === 'slide' && slide === cfg.openingSlide && !!pdfDoc;
  opening.hidden = !onOpening;
  $('big-qr').hidden = !qrOn;
  $('big-url').hidden = !qrOn;
  const mini = $('mini-qr');
  mini.hidden = !(qrOn && pdfDoc && !onOpening);
  renderPoll();
  renderQa();
  renderChrome();
  const active = danmakuActive();
  if (danmakuWasOn && !active) danmaku.fadeAll();
  danmakuWasOn = active;
  if (!stage.hidden && pdfDoc && view === 'slide') renderPage();
}

async function detectPollSlide(pdf) {
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const text = content.items.map((item) => item.str).join('');
      if (text.includes('正答率') && (text.includes('鄭') || text.includes('2007'))) return i;
    }
  } catch (err) {
    console.error(err);
  }
  return cfg.poll.slide;
}

async function loadFile(file) {
  if (!file) return;
  if (file.size > 40 * 1024 * 1024) {
    toast('PDF 太大');
    return;
  }
  if (file.type && file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
    toast('請選擇 PDF');
    return;
  }
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    pdfDoc = await pdfjsLib.getDocument({ data }).promise;
    pageCount = pdfDoc.numPages;
    pollSlide = await detectPollSlide(pdfDoc);
    slide = 1;
    view = 'slide';
    $('file-name').textContent = `${file.name} · ${pageCount} 頁 · 投票在第 ${pollSlide} 頁`;
    $('start').disabled = false;
    if (new URLSearchParams(location.search).get('autostart') === '1') startShow();
    else publish();
  } catch (err) {
    console.error(err);
    toast('無法讀取 PDF');
  }
}

async function startShow() {
  try {
    await Promise.race([
      document.documentElement.requestFullscreen(),
      new Promise((resolve) => setTimeout(resolve, 400)),
    ]);
  } catch { /* fullscreen is optional */ }
  setup.hidden = true;
  stage.hidden = false;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  publish();
}

function moveSelection(delta) {
  const list = sortedQuestions();
  if (!list.length) return;
  let index = list.findIndex((q) => q.id === selectedId);
  if (index < 0) index = 0;
  index = Math.max(0, Math.min(list.length - 1, index + delta));
  selectedId = list[index].id;
  renderQa();
  document.querySelector('.qa-item.selected')?.scrollIntoView({ block: 'nearest' });
}

function onKey(event) {
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  const k = event.key;
  if (k === '?' || (k === '/' && event.shiftKey)) {
    event.preventDefault();
    help.hidden = !help.hidden;
    return;
  }
  if (k === 'Escape') {
    event.preventDefault();
    if (!help.hidden) { help.hidden = true; return; }
    if (view === 'qa') { view = 'slide'; publish(); return; }
    if (poll.phase === 'revealed') { poll.phase = 'hidden'; publish(); }
    return;
  }
  if (!setup.hidden) {
    if (k === 'f' || k === 'F') document.documentElement.requestFullscreen?.().catch(() => {});
    return;
  }
  if (view === 'qa' && k !== 'q' && k !== 'Q' && k !== 'h' && k !== 'H' && k !== 'f' && k !== 'F') {
    if (k === 'ArrowDown') { event.preventDefault(); moveSelection(1); return; }
    if (k === 'ArrowUp') { event.preventDefault(); moveSelection(-1); return; }
    if (k === 'Enter') { event.preventDefault(); if (selectedId) toggleAnswered(selectedId); return; }
    if (k === 'Delete' || k === 'Backspace') {
      event.preventDefault();
      if (selectedId) deleteQuestion(selectedId);
      return;
    }
    if (k === 'ArrowLeft') { event.preventDefault(); view = 'slide'; publish(); return; }
    if (k === 'ArrowRight' || k === ' ') return;
  }
  if (k === 'ArrowRight' || k === 'ArrowDown' || k === 'PageDown' || k === ' ') {
    event.preventDefault();
    next();
  } else if (k === 'ArrowLeft' || k === 'ArrowUp' || k === 'PageUp') {
    event.preventDefault();
    prev();
  } else if (k === 'Home') {
    event.preventDefault();
    goTo(1);
  } else if (k === 'End') {
    event.preventDefault();
    goTo(pageCount);
  } else if (k === 'd' || k === 'D') toggleDanmaku();
  else if (k === 'v' || k === 'V') onV();
  else if (k === 'q' || k === 'Q') toggleQa();
  else if (k === 'h' || k === 'H') { qrOn = !qrOn; publish(); }
  else if (k === 'c' || k === 'C') danmaku.clear();
  else if (k === 'f' || k === 'F') document.documentElement.requestFullscreen?.().catch(() => {});
}

function waitRetained(topic, timeout) {
  return new Promise((resolve) => {
    let done = false;
    let off = () => {};
    const finish = (msg) => {
      if (done) return;
      done = true;
      off();
      resolve(msg && msg.rev ? msg : (msg && topic === topics.ledger ? msg : msg));
    };
    off = transport.subscribe(topic, (msg) => finish(msg));
    setTimeout(() => {
      if (done) return;
      done = true;
      off();
      resolve(null);
    }, timeout);
  });
}

async function boot() {
  showRoom();
  transport.onStatus((status) => {
    conn = status;
    renderChrome();
    if (status === 'online') retain();
  });
  try {
    await transport.connect();
  } catch { /* slides still work */ }
  const wait = mode === 'local' ? 60 : 1200;
  const [state, savedLedger] = await Promise.all([
    waitRetained(topics.state, wait),
    waitRetained(topics.ledger, wait),
  ]);
  if (state?.type === 'state') {
    if (Array.isArray(state.questions)) questions = state.questions;
    if (state.poll?.phase) poll.phase = state.poll.phase;
    if (state.poll?.openedAt) poll.openedAt = state.poll.openedAt;
    if (state.danmakuMode) danmakuMode = state.danmakuMode;
    if (typeof state.qr === 'boolean') qrOn = state.qr;
    if (state.view === 'qa' || state.view === 'slide') view = state.view;
    if (state.slide) slide = state.slide;
    rev = state.rev || 0;
  }
  if (savedLedger?.pollVotes) ledger = { ...emptyLedger(), ...savedLedger };
  syncQuestionVotes();
  if (poll.phase === 'open') armPollTimer();
  transport.subscribe(topics.inbox, onInbox);
  ready = true;
  publish();
  setInterval(retain, 4000);
  setInterval(renderChrome, 2000);
  setInterval(() => { if (poll.phase === 'open') renderPoll(); }, 400);
}

$('file').addEventListener('change', () => loadFile($('file').files?.[0]));
const drop = $('drop');
drop.addEventListener('dragover', (event) => { event.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (event) => {
  event.preventDefault();
  drop.classList.remove('over');
  loadFile(event.dataTransfer?.files?.[0]);
});
$('start').addEventListener('click', startShow);
$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(joinUrl());
    toast('已複製觀眾連結');
  } catch {
    toast(joinUrl());
  }
});
$('new-room').addEventListener('click', () => {
  const params = new URLSearchParams(location.search);
  params.set('new', '1');
  location.href = location.pathname + '?' + params.toString();
});
stage.addEventListener('click', (event) => {
  if (view !== 'slide' || !pdfDoc) return;
  if (event.target.closest('button, a, input, #opening, #poll-card, #help, #qa')) return;
  const rect = stage.getBoundingClientRect();
  const x = event.clientX - rect.left;
  if (x > rect.width * 0.62) next();
  else if (x < rect.width * 0.38) prev();
});
window.addEventListener('keydown', onKey);
window.addEventListener('resize', () => { if (!stage.hidden) renderPage(true); });

if (pdfjsLib) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.js', import.meta.url).href;
} else {
  toast('pdf.js 沒有載入');
}

if (mode === 'local') {
  window.__liveDeck = {
    get ready() { return ready; },
    get pdfReady() { return !!pdfDoc; },
    room,
    pollSlide: () => pollSlide,
    voteTotal: () => Object.keys(ledger.pollVotes).length,
    getState: () => buildPublic(),
    goto: (n) => goTo(n),
    inject: (msg) => onInbox(msg),
  };
}

boot().catch((err) => {
  console.error(err);
  toast('啟動失敗，簡報仍可在 PDF 載入後翻頁');
});
