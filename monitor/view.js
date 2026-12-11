'use strict';

const $ = id => document.getElementById(id);
const MAX_AGE = 30_000;
const pagesOrigins = ['https://tricgrizen.com', 'https://www.tricgrizen.com'];
const progressEndpoint = pagesOrigins.includes(location.origin)
  ? 'https://study-watch-k7n4q.headypike9.chatgpt.site/api/progress' : './api/progress';
const COLORS = { empty: '#27394e', old: '#48dac4', today: '#ffbf60' };
const beijing = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});
let request, snapshot, overviewKey, stopped, disconnected, lastDuration;
let serverOffset = 0;

function put(id, value) {
  if ($(id).textContent !== value) $(id).textContent = value;
}

function connection(message, online = false) {
  put('status', message);
  $('status').classList.toggle('online', online);
}

function message(title, detail) {
  snapshot = null;
  overviewKey = undefined;
  lastDuration = 0;
  $('dashboard').hidden = true;
  $('groups').replaceChildren();
  put('section', '');
  put('duration', '');
  put('done', '—');
  put('total', '');
  put('added', '—');
  put('updated', '');
  connection(title);
  put('notice', detail);
  $('notice').hidden = false;
}

function canvasContext(canvas, width, height) {
  const scale = Math.min(3, window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  return ctx;
}

function paint() {
  if (!snapshot || $('dashboard').hidden) return;
  const summary = snapshot.overview;
  const track = $('track');
  const { width, height } = track.getBoundingClientRect();
  if (!width) return;
  const pen = canvasContext(track, width, height);
  pen.fillStyle = COLORS.empty;
  pen.fillRect(0, 0, width, height);
  if (!summary) return;
  const oldWidth = width * (summary.done - summary.added) / summary.total;
  pen.fillStyle = COLORS.old;
  pen.fillRect(0, 0, oldWidth, height);
  pen.fillStyle = COLORS.today;
  pen.fillRect(oldWidth, 0, width * summary.added / summary.total, height);

  document.querySelectorAll('.grid').forEach((canvas, index) => {
    const group = summary.groups[index];
    const boardWidth = canvas.getBoundingClientRect().width;
    const gap = 2;
    const columns = Math.max(1, Math.floor((boardWidth + gap) / 9));
    const size = (boardWidth + gap) / columns - gap;
    const rows = Math.ceil(group.total / columns);
    const gridHeight = Math.max(1, rows * (size + gap) - gap);
    canvas.style.height = gridHeight + 'px';
    const ctx = canvasContext(canvas, boardWidth, gridHeight);
    const prior = group.done - group.added;
    for (let n = 0; n < group.total; n++) {
      ctx.fillStyle = n < prior ? COLORS.old : n < group.done ? COLORS.today : COLORS.empty;
      ctx.fillRect((n % columns) * (size + gap), Math.floor(n / columns) * (size + gap), size, size);
    }
  });
}

function renderOverview() {
  const summary = snapshot.overview;
  const key = JSON.stringify(summary);
  if (key === overviewKey) return;
  overviewKey = key;
  put('done', summary ? String(summary.done) : '—');
  put('total', summary ? '/ ' + summary.total : '');
  put('added', summary ? '+' + summary.added : '—');
  $('groups').replaceChildren();
  $('breakdown').hidden = !summary;
  for (const group of summary?.groups || []) {
    const row = $('group-template').content.cloneNode(true);
    row.querySelector('h3').textContent = group.name;
    row.querySelector('.group-count').textContent = group.done + ' / ' + group.total;
    row.querySelector('.gain').textContent = '+' + group.added;
    $('groups').append(row);
  }
  paint();
}

function clock(ms) {
  const seconds = Math.floor(ms / 1000);
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60];
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600));
  return parts.map(n => String(n).padStart(2, '0')).join(':');
}

function renderTime() {
  if (!snapshot || document.hidden) return;
  const now = Date.now() + serverOffset;
  const fresh = !disconnected && now - snapshot.asOf <= MAX_AGE;
  connection(disconnected ? '连接中断' : fresh ? '实时同步' : '同步已中断', fresh);
  const sameDay = Math.floor(now / 86_400_000) === Math.floor(snapshot.asOf / 86_400_000);
  const label = sameDay ? '今日新增' : '当日新增';
  put('today-label', label);
  put('legend-today', label);
  put('duration-label', sameDay ? '本节今日用时' : '本节当日用时');
  const live = snapshot.live;
  $('time-block').hidden = !live;
  if (!live) {
    put('live-label', '当前小节');
    put('section', '等待学习位置');
    return;
  }
  const ticking = live.running && fresh && sameDay && now - live.at <= MAX_AGE;
  put('live-label', ticking ? '正在学习' : '最近学习');
  put('section', [live.subject, live.title].filter(Boolean).join(' · '));
  if (ticking) lastDuration = live.elapsedMs + Math.max(0, now - live.at);
  else lastDuration = Math.max(live.elapsedMs, lastDuration || 0);
  put('duration', clock(lastDuration));
}

function accept(data) {
  const prior = snapshot?.live;
  if (data.live?.at !== prior?.at || data.live?.subject !== prior?.subject ||
      data.live?.title !== prior?.title || data.live?.running !== prior?.running) lastDuration = 0;
  snapshot = data;
  disconnected = false;
  $('notice').hidden = true;
  $('dashboard').hidden = false;
  put('updated', '最近同步 ' + beijing.format(snapshot.asOf) + '（北京时间）');
  renderOverview();
  renderTime();
}

async function poll() {
  if (stopped || document.hidden || request) return;
  const active = new AbortController();
  request = active;
  const timeout = setTimeout(() => active.abort(), 8500);
  try {
    const response = await fetch(progressEndpoint, {
      cache: 'no-store', credentials: 'omit', redirect: 'manual',
      referrerPolicy: 'no-referrer', signal: active.signal
    });
    if (active !== request) return;
    const serverTime = Date.parse(response.headers.get('Date'));
    if (Number.isFinite(serverTime)) serverOffset = serverTime - Date.now();
    if (response.status === 401 || response.status === 403 || response.type === 'opaqueredirect') {
      stopped = true;
      message('暂时无法观看', '请确认观看链接有效后重新打开。');
      return;
    }
    if (response.status === 204 || response.status === 404) {
      message('等待同步', '等待指挥屏首次同步。');
      return;
    }
    if (!response.ok) throw Error('read failed');
    const data = await response.json();
    if (active !== request) return;
    if (!data?.asOf) {
      message('等待同步', '等待指挥屏首次同步。');
      return;
    }
    accept(data);
  } catch {
    if (active !== request) return;
    disconnected = true;
    if (snapshot) renderTime();
    else message('连接中断', '暂时连不上指挥屏，正在重试。');
  } finally {
    clearTimeout(timeout);
    if (active === request) request = null;
  }
}

function cancelRequest() {
  request?.abort();
  request = null;
}
function openPage() {
  cancelRequest();
  stopped = false;
  message('正在连接', '正在读取学习进度…');
  poll();
}
window.addEventListener('resize', paint);
document.addEventListener('visibilitychange', () => document.hidden ? cancelRequest() : poll());
window.addEventListener('online', poll);
window.addEventListener('offline', () => {
  disconnected = true;
  if (snapshot) renderTime();
});
window.addEventListener('pageshow', event => { if (event.persisted) openPage(); });
setInterval(poll, 10_000);
setInterval(renderTime, 1000);
openPage();
