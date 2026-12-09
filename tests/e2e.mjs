import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const deck = process.env.DECK || '/home/ubuntu/.cursor/projects/workspace/uploads/deck_96f6.pdf';
const art = '/opt/cursor/artifacts';
mkdirSync(art, { recursive: true });

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}

const port = 4173;
const srv = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let srvLog = '';
srv.stderr.on('data', (buf) => { srvLog += buf.toString(); });
await delay(250);

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext();
const base = `http://127.0.0.1:${port}`;
const errors = [];
function watch(page, name) {
  page.on('pageerror', (err) => errors.push(name + ' ' + err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(name + ' console ' + msg.text());
  });
}

try {
  const presenter = await context.newPage();
  watch(presenter, 'presenter');
  await presenter.setViewportSize({ width: 1920, height: 1080 });
  await presenter.goto(base + '/index.html');
  await presenter.evaluate(() => localStorage.clear());
  await presenter.goto(base + '/index.html?transport=local&rateMs=0&autostart=1#room=t1room&key=k1234567890k1234567890');
  await presenter.waitForFunction(() => window.__liveDeck?.ready, null, { timeout: 10000 });
  await presenter.setInputFiles('#file', deck);
  await presenter.waitForSelector('#stage:not([hidden])', { timeout: 20000 });
  await presenter.waitForFunction(() => {
    const canvas = document.querySelector('#pdf');
    return window.__liveDeck.pdfReady && window.__liveDeck.pollSlide() === 4 && canvas && canvas.width > 200;
  }, null, { timeout: 20000 });
  const light = await presenter.evaluate(() => {
    const c = document.querySelector('#pdf');
    const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < data.length; i += 64) if (data[i] > 210 && data[i + 1] > 210 && data[i + 2] > 210) n++;
    return n;
  });
  assert(light > 20, 'pdf canvas looks blank ' + light);
  const prompt = await presenter.locator('#big-prompt').innerText();
  assert(prompt.includes('口頭禪'), prompt);
  assert(await presenter.locator('#big-qr svg').count() === 1, 'missing QR');

  const room = await presenter.getAttribute('#room-code', 'data-room');
  assert(room === 't1room', room);
  const phone = await context.newPage();
  const phone2 = await context.newPage();
  watch(phone, 'phone');
  watch(phone2, 'phone2');
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone2.setViewportSize({ width: 390, height: 844 });
  const join = (device) => `${base}/join.html?room=${room}&transport=local&rateMs=0&device=${device}`;
  await phone.goto(join('phoneone'));
  await phone2.goto(join('phonetwo'));
  await phone.waitForSelector('#view-danmaku:not([hidden])');
  await phone2.waitForSelector('[data-react="naruhodo"]');
  await phone.fill('#d-input', 'わしが知っておるんじゃ');
  await phone.click('#d-form button');
  await phone2.click('[data-react="naruhodo"]');
  await presenter.waitForSelector('.danmaku-item');
  await delay(1800);
  await presenter.screenshot({ path: path.join(art, 'presenter-slide1-danmaku.png') });
  await phone.screenshot({ path: path.join(art, 'audience-phone.png') });

  await presenter.bringToFront();
  await presenter.keyboard.press('ArrowRight');
  await presenter.waitForFunction(() => {
    const opening = document.querySelector('#opening');
    const items = [...document.querySelectorAll('.danmaku-item')];
    return opening.hidden && (items.length === 0 || items.every((el) => el.classList.contains('out')));
  });
  await phone.waitForSelector('#view-ask:not([hidden])');
  assert((await phone.locator('#view-ask h1').innerText()).includes('簡報進行中'));
  const mid = await presenter.locator('#stage').innerText();
  assert(!mid.includes('問題乙'), 'question leaked onto slide: ' + mid);

  await phone.fill('#q-input', '問題甲為什麼');
  await phone.click('#q-form button');
  await phone2.fill('#q-input', '問題乙比較重要');
  await phone2.click('#q-form button');
  await phone.waitForFunction(() => document.querySelectorAll('#q-list li').length >= 2);
  await phone2.waitForFunction(() => document.querySelectorAll('#q-list li').length >= 2);
  const upvote = (page, text) => page.evaluate((t) => {
    const li = [...document.querySelectorAll('#q-list li')].find((el) => el.textContent.includes(t));
    li.querySelector('[data-up]').click();
  }, text);
  await upvote(phone, '問題乙');
  await upvote(phone2, '問題乙');
  await upvote(phone2, '問題甲');
  await presenter.waitForFunction(() => {
    const qs = window.__liveDeck.getState().questions;
    const b = qs.find((q) => q.text.includes('問題乙'));
    const a = qs.find((q) => q.text.includes('問題甲'));
    return b?.votes === 2 && a?.votes === 1;
  });

  await presenter.evaluate(() => window.__liveDeck.goto(4));
  await phone.waitForSelector('[data-opt="b"]');
  assert(!(await phone.locator('#view-poll').innerText()).includes('44.2'), 'answer leaked before reveal');
  await phone.click('[data-opt="b"]');
  await phone2.click('[data-opt="a"]');
  await presenter.waitForFunction(() => window.__liveDeck.voteTotal() === 2);
  await presenter.keyboard.press('v');
  await presenter.waitForSelector('#poll-card:not([hidden]) .correct');
  const note = await presenter.locator('#poll-note').innerText();
  assert(note.includes('44.2'), note);
  await delay(500);
  await presenter.screenshot({ path: path.join(art, 'presenter-poll-reveal.png') });
  assert((await phone.locator('#view-poll').innerText()).includes('44.2'));

  await presenter.keyboard.press('q');
  await presenter.waitForSelector('#qa:not([hidden]) .qa-item');
  const first = await presenter.locator('.qa-item').first().innerText();
  assert(first.includes('問題乙'), first);
  await presenter.screenshot({ path: path.join(art, 'presenter-qa-wall.png') });
  await presenter.keyboard.press('Enter');
  await presenter.waitForSelector('.qa-item.answered');
  const kept = await presenter.evaluate(() => {
    const id = window.__liveDeck.getState().questions[0].id;
    const before = window.__liveDeck.getState().questions.length;
    window.__liveDeck.inject({ type: 'control', action: 'delete', id });
    return window.__liveDeck.getState().questions.length === before;
  });
  assert(kept, 'control without presenter key changed questions');
  if (errors.length) throw new Error(errors.join('\n'));
  console.log('e2e ok');
} finally {
  await browser.close();
  srv.kill();
  if (srvLog.includes('Address already in use')) console.error(srvLog);
}
