import { loadConfig, detectMode } from './config.js';
import { moderate, tooSoon, reasonText } from './moderation.js';
import { cleanRoom, topicsFor, deviceId } from './protocol.js';
import { createTransport } from './transport.js';

const cfg = loadConfig();
const mode = detectMode();
const params = new URLSearchParams(location.search);
const room = cleanRoom(params.get('room'));
const device = deviceId();
const transport = createTransport(mode, cfg.brokers);
const $ = (id) => document.getElementById(id);

let lastRev = -1;
let lastSent = 0;
let lastReact = 0;
let pollChoice = '';
let upvoted = new Set();
let conn = 'connecting';

function storeKeys() {
  return {
    poll: `livedeck:poll:${room}:${device}`,
    ups: `livedeck:ups:${room}:${device}`,
  };
}

function loadLocal() {
  if (!room) return;
  pollChoice = localStorage.getItem(storeKeys().poll) || '';
  try { upvoted = new Set(JSON.parse(localStorage.getItem(storeKeys().ups) || '[]')); }
  catch { upvoted = new Set(); }
}

function saveUps() {
  localStorage.setItem(storeKeys().ups, JSON.stringify([...upvoted]));
}

function setConn(status) {
  conn = status;
  const el = $('conn');
  el.textContent = status === 'online' ? '已連線' : status === 'offline' ? '離線' : '連線中…';
  el.className = status;
  $('offline').hidden = status === 'online';
}

function show(which) {
  for (const id of ['view-danmaku', 'view-ask', 'view-poll', 'view-wait', 'gate']) {
    $(id).hidden = id !== which;
  }
  $('app').hidden = which === 'gate';
}

function modeOf(state) {
  if (!state) return 'view-wait';
  const phase = state.poll?.phase;
  if ((phase === 'open' || phase === 'revealed') && state.view !== 'qa') return 'view-poll';
  if (state.danmaku) return 'view-danmaku';
  return 'view-ask';
}

function send(message) {
  transport.publish(topicsFor(cfg.topicPrefix, room).inbox, { ...message, deviceId: device, ts: Date.now() });
}

function say(el, text) {
  el.textContent = text || '';
}

function renderQuestions(list) {
  const ul = $('q-list');
  ul.replaceChildren();
  if (!list?.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = '還沒有問題';
    ul.appendChild(li);
    return;
  }
  for (const q of list) {
    const li = document.createElement('li');
    const text = document.createElement('span');
    text.className = 'qtext';
    text.textContent = q.text;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.up = q.id;
    btn.className = 'up' + (upvoted.has(q.id) ? ' on' : '');
    btn.textContent = '▲ ' + q.votes;
    btn.disabled = upvoted.has(q.id);
    if (q.answered) {
      const badge = document.createElement('em');
      badge.textContent = '已回答';
      li.append(text, badge, btn);
      li.className = 'answered';
    } else {
      li.append(text, btn);
    }
    btn.addEventListener('click', () => {
      if (upvoted.has(q.id)) return;
      upvoted.add(q.id);
      saveUps();
      btn.disabled = true;
      btn.classList.add('on');
      send({ type: 'upvote', questionId: q.id });
    });
    ul.appendChild(li);
  }
}

function renderPoll(state) {
  const poll = state.poll || {};
  $('poll-q-au').textContent = poll.question || cfg.poll.question;
  const opts = $('poll-opts');
  const result = $('poll-result');
  if (poll.phase === 'revealed') {
    opts.hidden = true;
    result.hidden = false;
    result.replaceChildren();
    const counts = poll.counts || {};
    const total = poll.total || 0;
    const max = Math.max(1, ...cfg.poll.options.map((o) => counts[o.id] || 0));
    for (const opt of poll.options || []) {
      const n = counts[opt.id] || 0;
      const row = document.createElement('div');
      row.className = 'bar-row' + (opt.id === poll.correctId ? ' correct' : '');
      const label = document.createElement('div');
      label.className = 'bar-label';
      label.textContent = opt.label + (opt.id === poll.correctId ? ' · 正解' : '');
      const track = document.createElement('div');
      track.className = 'bar-track';
      const fill = document.createElement('div');
      fill.className = 'bar-fill';
      fill.style.width = Math.round((n / max) * 100) + '%';
      track.appendChild(fill);
      const num = document.createElement('div');
      num.className = 'bar-n';
      num.textContent = total ? `${n}（${Math.round((n / total) * 100)}%）` : '0';
      row.append(label, track, num);
      result.appendChild(row);
    }
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = poll.note || '';
    result.appendChild(note);
    say($('poll-msg'), '投票已揭曉');
    return;
  }
  result.hidden = true;
  opts.hidden = false;
  if (opts.dataset.phase !== 'open') {
    opts.dataset.phase = 'open';
    opts.replaceChildren();
    for (const opt of poll.options || cfg.poll.options) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.opt = opt.id;
      btn.textContent = opt.label;
      if (pollChoice === opt.id) btn.classList.add('chosen');
      btn.addEventListener('click', () => {
        if (pollChoice) return;
        pollChoice = opt.id;
        localStorage.setItem(storeKeys().poll, opt.id);
        opts.querySelectorAll('button').forEach((el) => {
          el.classList.toggle('chosen', el.dataset.opt === opt.id);
          el.disabled = true;
        });
        send({ type: 'vote', optionId: opt.id });
        say($('poll-msg'), '已送出，等待揭曉');
      });
      opts.appendChild(btn);
    }
  }
  if (pollChoice) {
    opts.querySelectorAll('button').forEach((el) => {
      el.disabled = true;
      el.classList.toggle('chosen', el.dataset.opt === pollChoice);
    });
    say($('poll-msg'), '已送出，等待揭曉');
  } else {
    say($('poll-msg'), '選一個答案');
  }
}

function render(state) {
  if (!state || typeof state.rev !== 'number' || state.rev < lastRev) return;
  lastRev = state.rev;
  const which = modeOf(state);
  show(which);
  if (which === 'view-danmaku') {
    $('prompt').textContent = state.prompt || cfg.openingPrompt;
  } else if (which === 'view-ask') {
    renderQuestions(state.questions || []);
  } else if (which === 'view-poll') {
    renderPoll(state);
  }
}

function guardText(raw, gap, last) {
  const now = Date.now();
  if (tooSoon(last, now, gap)) {
    const secs = Math.ceil((gap - (now - last)) / 1000);
    return { ok: false, reason: 'rate', secs };
  }
  return moderate(raw, { maxChars: cfg.limits.maxChars, badWords: cfg.badWords });
}

function bootAudience() {
  loadLocal();
  $('room-label').textContent = '房間 ' + room;
  show('view-wait');
  const reacts = $('reacts');
  for (const reaction of cfg.reactions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.react = reaction.id;
    btn.textContent = reaction.burst + ' ' + reaction.label;
    btn.addEventListener('click', () => {
      const now = Date.now();
      if (tooSoon(lastReact, now, cfg.limits.reactionGapMs)) return;
      lastReact = now;
      send({ type: 'reaction', kind: reaction.id });
    });
    reacts.appendChild(btn);
  }
  $('d-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const input = $('d-input');
    const checked = guardText(input.value, cfg.limits.messageGapMs, lastSent);
    if (!checked.ok) {
      say($('d-msg'), checked.reason === 'rate' ? `請稍候 ${checked.secs || 1} 秒` : reasonText(checked.reason));
      return;
    }
    lastSent = Date.now();
    input.value = '';
    say($('d-msg'), '已送出，會飛到螢幕上');
    send({ type: 'danmaku', text: checked.text });
  });
  $('q-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const input = $('q-input');
    const checked = guardText(input.value, cfg.limits.messageGapMs, lastSent);
    if (!checked.ok) {
      say($('q-msg'), checked.reason === 'rate' ? `請稍候 ${checked.secs || 1} 秒` : reasonText(checked.reason));
      return;
    }
    lastSent = Date.now();
    input.value = '';
    say($('q-msg'), '已排進佇列');
    send({ type: 'question', text: checked.text });
  });
  transport.onStatus(setConn);
  transport.connect().then(() => {
    transport.subscribe(topicsFor(cfg.topicPrefix, room).state, render);
    const hello = () => send({ type: 'hello' });
    hello();
    setInterval(hello, 20000);
  });
}

function bootGate() {
  show('gate');
  $('conn').textContent = '';
  $('join-btn').addEventListener('click', () => {
    const id = cleanRoom($('room-input').value);
    if (id.length < 4) {
      say($('gate-msg'), '請輸入房間代碼');
      return;
    }
    const url = new URL(location.href);
    url.searchParams.set('room', id);
    location.href = url.toString();
  });
}

if (!room) bootGate();
else bootAudience();
