#!/usr/bin/env node
// 카드뉴스 렌더러: <작업폴더>/cards.json → cards.html → 01.png ~ 08.png
//
// 사용법: node render.mjs <작업폴더> [--html-only]
//
// 설치할 패키지는 없다. Node 22 이상과 Chrome(또는 Chromium)만 있으면 된다.
// Chrome 위치를 못 찾으면 환경변수 CHROME_PATH로 알려 준다.
// 종료 코드: 0 성공 / 1 입력 오류(cards.json) / 2 글이 카드를 넘침 / 3 실행 환경 오류

import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SIZE = 1080;
const COUNT = 8;
const THEMES = ['indigo', 'emerald', 'coral', 'slate'];
const HERE = dirname(fileURLToPath(import.meta.url));
const TEMPLATE = join(HERE, '..', 'assets', 'template.html');

function fail(code, msg) {
  console.error(`오류: ${msg}`);
  process.exit(code);
}

// ---------- 1. 입력 읽기와 검사 ----------

const args = process.argv.slice(2);
const htmlOnly = args.includes('--html-only');
const dirArg = args.find((a) => !a.startsWith('--'));
if (!dirArg) fail(1, '작업 폴더를 지정하세요. 예: node render.mjs 카드뉴스/2026-01-01-주제');
const dir = resolve(dirArg);
const jsonPath = join(dir, 'cards.json');
if (!existsSync(jsonPath)) fail(1, `${jsonPath} 파일이 없습니다.`);

let data;
try {
  data = JSON.parse(readFileSync(jsonPath, 'utf8'));
} catch (e) {
  fail(1, `cards.json을 읽을 수 없습니다: ${e.message}`);
}

const problems = [];
const cards = Array.isArray(data.cards) ? data.cards : [];
if (cards.length !== COUNT) problems.push(`cards는 정확히 ${COUNT}장이어야 합니다 (지금 ${cards.length}장).`);
if (data.theme && !THEMES.includes(data.theme)) problems.push(`theme은 ${THEMES.join(', ')} 중 하나여야 합니다.`);
const need = (c, i, keys) => keys.forEach((k) => {
  const v = c[k];
  if (v == null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length)) {
    problems.push(`${i + 1}번 카드(${c.type}): "${k}"가 비어 있습니다.`);
  }
});
cards.forEach((c, i) => {
  if (c.type === 'cover') need(c, i, ['title']);
  else if (c.type === 'point') need(c, i, ['title', 'body']);
  else if (c.type === 'list') need(c, i, ['title', 'items']);
  else if (c.type === 'sources') need(c, i, ['items']);
  else problems.push(`${i + 1}번 카드: type "${c.type}"은 쓸 수 없습니다 (cover, point, list, sources).`);
});
if (cards.length === COUNT) {
  if (cards[0].type !== 'cover') problems.push('1번 카드는 cover여야 합니다.');
  if (cards[COUNT - 1].type !== 'sources') problems.push(`${COUNT}번 카드는 sources여야 합니다.`);
}
if (problems.length) fail(1, 'cards.json을 고쳐 주세요.\n- ' + problems.join('\n- '));

// ---------- 2. HTML 만들기 ----------

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// **강조** → <em>, 줄바꿈 → <br>
const rich = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<em>$1</em>').replace(/\n/g, '<br>');

function inner(c) {
  if (c.type === 'cover') {
    return [
      c.kicker ? `<div class="kicker">${rich(c.kicker)}</div>` : '',
      `<h1>${rich(c.title)}</h1>`,
      c.subtitle ? `<p class="subtitle">${rich(c.subtitle)}</p>` : '',
    ].join('');
  }
  if (c.type === 'point') {
    return [
      c.number ? `<div class="num">${esc(c.number)}</div>` : '',
      `<h2>${rich(c.title)}</h2>`,
      c.stat ? `<div class="stat"><div class="value">${esc(c.stat.value)}</div><div class="caption">${rich(c.stat.label)}</div></div>` : '',
      `<p class="body">${rich(c.body)}</p>`,
    ].join('');
  }
  if (c.type === 'list') {
    const items = c.items.map((t, i) => `<li><span class="idx">${i + 1}</span><span>${rich(t)}</span></li>`).join('');
    return `<h2>${rich(c.title)}</h2><ol>${items}</ol>`;
  }
  // sources
  const items = c.items.map((s) => (typeof s === 'string'
    ? `<li>${rich(s)}</li>`
    : `<li><b>${esc(s.name)}</b><span>${esc(s.detail)}</span></li>`)).join('');
  const note = c.note ?? (data.date ? `${data.date} 기준으로 확인한 자료입니다.` : '');
  return `<h2>${rich(c.title || '출처')}</h2><ul>${items}</ul>${note ? `<p class="note">${rich(note)}</p>` : ''}`;
}

const label = data.label || data.topic || '';
const sections = cards.map((c, i) => {
  const dots = Array.from({ length: COUNT }, (_, d) => `<i${d === i ? ' class="on"' : ''}></i>`).join('');
  const cls = `card card--${c.type}${c.stat ? ' has-stat' : ''}`;
  const hint = c.type === 'cover' ? '넘겨서 보기 →' : esc(data.brand || '');
  return `<section class="${cls}" data-n="${i + 1}">
  <header class="top"><span class="label">${esc(label)}</span><span class="page">${i + 1} / ${COUNT}</span></header>
  <div class="content">${inner(c)}</div>
  <footer class="bottom"><span class="brand">${hint}</span><span class="dots">${dots}</span></footer>
</section>`;
}).join('\n');

const html = readFileSync(TEMPLATE, 'utf8')
  .replace('{{TITLE}}', esc(data.topic || '카드뉴스'))
  .replace('{{THEME}}', THEMES.includes(data.theme) ? data.theme : 'indigo')
  .replace('<!--CARDS-->', () => sections); // 함수로 넘겨야 문구 속 "$"가 치환 기호로 해석되지 않는다
const htmlPath = join(dir, 'cards.html');
writeFileSync(htmlPath, html);
console.log(`HTML: ${htmlPath}`);
if (htmlOnly) process.exit(0);

// ---------- 3. Chrome으로 카드별 PNG 찍기 ----------

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean);
  for (const p of candidates) if (existsSync(p)) return p;
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    const r = spawnSync('which', [name], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return null;
}

const chromePath = findChrome();
if (!chromePath) fail(3, 'Chrome을 찾지 못했습니다. Chrome을 설치하거나 CHROME_PATH 환경변수에 실행 파일 경로를 넣으세요.');
if (typeof WebSocket === 'undefined') fail(3, `Node 22 이상이 필요합니다 (지금 ${process.version}).`);

const profile = mkdtempSync(join(tmpdir(), 'cardnew-'));
const chromeArgs = [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
  '--force-device-scale-factor=1', '--disable-gpu', 'about:blank',
];
// GitHub Actions 같은 리눅스 실행 환경에서는 샌드박스를 켤 수 없다. 여는 파일은 방금 만든 로컬 HTML뿐이다.
if (process.platform === 'linux') chromeArgs.unshift('--no-sandbox');
const chrome = spawn(chromePath, chromeArgs, { stdio: ['ignore', 'ignore', 'pipe'] });

let finished = false;
function cleanup() {
  if (finished) return;
  finished = true;
  try { chrome.kill(); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
process.on('exit', cleanup);

const wsUrl = await new Promise((ok, no) => {
  let buf = '';
  const timer = setTimeout(() => no(new Error('Chrome이 30초 안에 시작되지 않았습니다.')), 30000);
  chrome.stderr.on('data', (d) => {
    buf += d;
    const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
    if (m) { clearTimeout(timer); ok(m[1]); }
  });
  chrome.on('exit', (code) => { clearTimeout(timer); no(new Error(`Chrome이 바로 종료됐습니다 (코드 ${code}).\n${buf}`)); });
  chrome.on('error', (e) => { clearTimeout(timer); no(e); });
}).catch((e) => { cleanup(); fail(3, e.message); });

const ws = new WebSocket(wsUrl);
await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('Chrome에 연결하지 못했습니다.')); })
  .catch((e) => { cleanup(); fail(3, e.message); });

let seq = 0;
const pending = new Map();
const waiters = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { ok, no } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? no(new Error(msg.error.message)) : ok(msg.result);
  } else if (msg.method && waiters.has(msg.method)) {
    waiters.get(msg.method)(msg.params);
    waiters.delete(msg.method);
  }
};
const send = (method, params = {}, sessionId) => new Promise((ok, no) => {
  const id = ++seq;
  pending.set(id, { ok, no });
  ws.send(JSON.stringify({ id, method, params, sessionId }));
});
const once = (method) => new Promise((ok) => waiters.set(method, ok));

try {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Emulation.setDeviceMetricsOverride',
    { width: SIZE * 2 + 120, height: SIZE + 80, deviceScaleFactor: 1, mobile: false }, sessionId);
  const loaded = once('Page.loadEventFired');
  await send('Page.navigate', { url: pathToFileURL(htmlPath).href }, sessionId);
  await loaded;

  // 폰트가 준비된 뒤 카드 위치와 넘침 여부를 잰다.
  const probe = await send('Runtime.evaluate', {
    awaitPromise: true, returnByValue: true,
    expression: `document.fonts.ready.then(() => [...document.querySelectorAll('.card')].map((el) => {
      const r = el.getBoundingClientRect();
      const c = el.querySelector('.content');
      return { n: Number(el.dataset.n), x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height,
               over: Math.max(0, c.scrollHeight - c.clientHeight, c.scrollWidth - c.clientWidth) };
    }))`,
  }, sessionId);
  const rects = probe.result.value;
  if (!Array.isArray(rects) || rects.length !== COUNT) throw new Error('카드 영역을 찾지 못했습니다.');

  for (const r of rects) {
    const shot = await send('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true,
      clip: { x: r.x, y: r.y, width: SIZE, height: SIZE, scale: 1 },
    }, sessionId);
    const out = join(dir, `${String(r.n).padStart(2, '0')}.png`);
    const png = Buffer.from(shot.data, 'base64');
    // PNG 머리말의 가로·세로 값을 읽어 크기를 확인한다.
    const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
    if (w !== SIZE || h !== SIZE) throw new Error(`${r.n}번 카드가 ${w}×${h}로 찍혔습니다 (${SIZE}×${SIZE}이어야 함).`);
    writeFileSync(out, png);
    console.log(`PNG: ${out}`);
  }

  const over = rects.filter((r) => r.over > 1);
  ws.close();
  cleanup();
  if (over.length) {
    console.error('글이 카드 밖으로 넘칩니다. 아래 카드의 문구를 줄인 뒤 다시 실행하세요.');
    over.forEach((r) => console.error(`- ${r.n}번 카드: ${Math.round(r.over)}px 넘침`));
    process.exit(2);
  }
  console.log(`완료: ${COUNT}장 저장 (${SIZE}×${SIZE})`);
  process.exit(0);
} catch (e) {
  cleanup();
  fail(3, e.message);
}
