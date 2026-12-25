// Picturd frontend: no build step, plain ES modules.
import { normalizeEdits, isIdentity, applyColor, applySharpen, applyVignette, sharpenRadius, straightenScale, autoAdjust, rotatedSize, FILTERS, ADJUSTMENTS, MAX_STRAIGHTEN } from './editmath.mjs';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const view = $('#view');
const ICON = {
  check: '<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg>',
  heart: '<svg viewBox="0 0 24 24"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  cal: '<svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/></svg>',
  img: '<svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 15l4-4 4 4 3-3 5 5"/></svg>',
  film: '<svg viewBox="0 0 24 24"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10l5-3v10l-5-3"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 4.5v15l13-7.5z"/></svg>',
  cam: '<svg viewBox="0 0 24 24"><path d="M4 8h4l2-3h4l2 3h4v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  pin: '<svg viewBox="0 0 24 24"><path d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11z"/><circle cx="12" cy="10" r="2"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3 7h7l2 2h9v10H3z"/></svg>',
  drive: '<svg viewBox="0 0 24 24"><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M5 13l2.5-8h9L19 13M7 16.5h.01M11 16.5h6"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/></svg>',
  gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/></svg>',
  server: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="7" rx="2"/><rect x="4" y="13" width="16" height="7" rx="2"/><path d="M8 7.5h.01M8 16.5h.01"/></svg>',
  restore: '<svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4"/></svg>',
  users: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 19c1-3.4 3.6-5 6.5-5s5.5 1.6 6.5 5M16 4.5a3.5 3.5 0 0 1 0 7M18 14c2 .6 3.2 2.2 3.7 5"/></svg>',
  user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 20c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>',
  palette: '<svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.6-.8 1.6-1.6 0-1.2-1-1.4-1-2.4 0-.9.7-1.5 1.6-1.5H17a4 4 0 0 0 4-4c0-4.7-4-8.5-9-8.5z"/><path d="M7.5 11h.01M10 7.5h.01M14.5 7.5h.01"/></svg>',
  lock: '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
  stop: '<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
  scan: '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4"/></svg>',
};
const COLORS = ['#1f7a78', '#c2453d', '#e07a2f', '#7a5cc2', '#2f6fd6', '#3f8f4a', '#b8407e', '#5d6b73'];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const plural = (n, w, many) => `${n.toLocaleString()} ${n === 1 ? w : many || w + 's'}`;

async function api(url, opts = {}) {
  const json = opts.body && !(opts.body instanceof FormData);
  const res = await fetch(url, { ...opts, headers: json ? { 'Content-Type': 'application/json' } : undefined, body: json ? JSON.stringify(opts.body) : opts.body });
  if (res.status === 401 && !url.startsWith('/api/auth/')) { showAuth('login'); throw new Error('Please sign in again'); }
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
  return res.json();
}

// ---------- Dates & formatting ----------
const parseLocal = (s) => { const [d, t = '00:00:00'] = s.split('T'); const [y, m, dd] = d.split('-').map(Number); const [h, mi, se] = t.split(':').map(Number); return new Date(y, m - 1, dd || 1, h || 0, mi || 0, se || 0); };
const fmtMonth = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
const fmtMonthShort = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' });
const fmtDay = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const fmtDayYear = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const fmtLong = new Intl.DateTimeFormat(undefined, { dateStyle: 'long' });
const fmtTime = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const fmtViewer = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
// Phones: the viewer's top bar is full of buttons, so show just the date (the time is under Info).
const fmtViewerShort = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
function dayLabel(s) {
  const d = parseLocal(s), now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((today - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.getFullYear() === now.getFullYear() ? fmtDay.format(d) : fmtDayYear.format(d);
}
const fmtSize = (b) => !b ? '0 KB' : b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`;
function fmtDur(s) {
  s = Math.round(s || 0);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

// ---------- State ----------
const state = {
  user: null,
  route: null,
  photos: [], byId: new Map(), next: null, loading: false, params: {},
  selected: new Set(), lastClicked: null,
  album: null, groupCursor: null, monthCounts: null,
};

function toast(msg, action) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  if (action) {
    const b = document.createElement('button'); b.className = 'toast-act'; b.textContent = action.label;
    b.onclick = () => { t.hidden = true; action.run(); };
    t.append(b);
  }
  t.style.animation = 'none'; t.offsetHeight; t.style.animation = '';
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), action ? 7000 : 2800);
}

// ---------- Auth ----------
async function boot() {
  try {
    const s = await api('/api/auth/state');
    if (s.user) return startApp(s.user);
    showAuth(s.setupNeeded ? 'setup' : 'login');
  } catch (e) { showAuth('login'); }
}

// Inside the Android app, which adds window.PicturdApp: it has its own sign-in screen and backup settings.
const phoneApp = window.PicturdApp || null;
if (phoneApp) {
  $('#phoneBackupBtn').hidden = false;
  $('#phoneBackupBtn').onclick = () => phoneApp.openBackup();
  // Android app 1.0.N with the built-in updater.
  if (phoneApp.checkForUpdate) { $('#appUpdateBtn').hidden = false; $('#appUpdateBtn').onclick = () => phoneApp.checkForUpdate(); }
  $('#shortcutsBtn').hidden = true;
}

function showAuth(mode) {
  if (phoneApp) return phoneApp.signedOut();
  state.user = null;
  document.documentElement.dataset.theme = 'system';
  document.documentElement.style.removeProperty('--tile-h');
  $('#toast').hidden = true;
  document.body.classList.remove('booting');
  document.body.classList.add('signed-out');
  closeViewer(true);
  $('#auth').hidden = false;
  const setup = mode === 'setup';
  $('#authTitle').textContent = setup ? 'Set up Picturd' : 'Welcome back';
  $('#authSub').textContent = setup ? 'Create the first account. It becomes the admin, and can add accounts for everyone else.' : 'Sign in to your library.';
  $('#displayNameField').hidden = !setup;
  $('#authSubmit').textContent = setup ? 'Create account' : 'Sign in';
  $('#authFoot').textContent = setup ? 'Each person gets their own private library.' : 'Ask the person who runs this server if you need an account.';
  const pw = $('#authForm [name=password]');
  pw.autocomplete = setup ? 'new-password' : 'current-password';
  pw.minLength = setup ? 8 : 1;
  $('#authError').hidden = true;
  $('#authForm').dataset.mode = mode;
  setTimeout(() => $(setup ? '#authForm [name=display_name]' : '#authForm [name=username]').focus(), 50);
}

$('#authForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target, mode = f.dataset.mode;
  const body = Object.fromEntries(new FormData(f));
  const btn = $('#authSubmit'); btn.disabled = true;
  try {
    const r = await api(mode === 'setup' ? '/api/auth/setup' : '/api/auth/login', { method: 'POST', body });
    f.reset();
    startApp(r.user);
  } catch (err) {
    $('#authError').textContent = err.message; $('#authError').hidden = false;
  } finally { btn.disabled = false; }
};

function startApp(user) {
  state.user = user;
  $('#auth').hidden = true;
  document.body.classList.remove('booting', 'signed-out');
  renderAccount();
  applySettings();
  loadStats();
  loadDriveNav();
  setTimeout(announceUpdate, 3000);
  const start = user.settings?.startPage;
  if (start && start !== 'timeline' && (!location.hash || location.hash === '#/')) { location.hash = `#/${start}`; return; }
  route();
}
async function loadDriveNav() {
  try {
    const { drives } = await api('/api/me/drives');
    state.myDrives = drives;
    $('#driveNav').hidden = !drives.length;
    $('#driveLinks').innerHTML = drives.map((d) => `<a href="#/drive/${d.id}" data-nav="drive-${d.id}">${ICON.drive}<span>${esc(d.name)}</span><span class="count">${d.count.toLocaleString()}</span></a>`).join('');
    markNav();
    loadStats();
  } catch {}
}
function markNav() {
  const { path, query } = parseHash();
  const parts = path.split('/').filter(Boolean);
  const nav = parts[0] === 'album' ? 'albums' : parts[0] === 'drive' ? `drive-${parts[1]}` : parts[0] || 'timeline';
  $$('#accountMenu [href]').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === location.hash));
  $$('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === nav && !query.q));
}

function renderAccount() {
  const u = state.user;
  const av = $('#avatar');
  av.textContent = (u.display_name || u.username).trim()[0] || '?';
  av.style.background = u.color;
  $('#whoName').textContent = u.display_name;
  $('#whoUser').textContent = '@' + u.username;
  for (const id of ['#usersLink', '#drivesLink', '#serverLink', '#adminLabel']) $(id).hidden = !u.is_admin;
  const mav = $('#menuAvatar'); mav.textContent = av.textContent; mav.style.background = u.color;
  $('#menuName').textContent = u.display_name;
  $('#menuUser').textContent = '@' + u.username + (u.is_admin ? ' · admin' : '');
  markTheme();
}
function markTheme() {
  const t = state.user?.settings?.theme || 'system';
  $$('[data-theme]').forEach((b) => b.classList.toggle('on', b.dataset.theme === t));
}
$('#menuTheme').addEventListener('click', (e) => {
  e.stopPropagation();
  const b = e.target.closest('[data-theme]'); if (!b) return;
  saveSettings({ theme: b.dataset.theme }); markTheme();
});
const avatarHtml = (u, cls = '') => `<span class="avatar ${cls}" style="background:${esc(u.color)}">${esc((u.display_name || u.username).trim()[0] || '?')}</span>`;

$('#accountBtn').onclick = (e) => { e.stopPropagation(); $('#accountMenu').hidden = !$('#accountMenu').hidden; };
document.addEventListener('click', (e) => {
  if (!e.target.closest('#account')) $('#accountMenu').hidden = true;
  if (!e.target.closest('#datePop') && !e.target.closest('#dateFilterBtn')) $('#datePop').hidden = true;
});
$('#accountMenu').addEventListener('click', () => { $('#accountMenu').hidden = true; });
$('#logoutBtn').onclick = async () => {
  await fetch('/api/auth/logout', { method: 'POST' });
  location.hash = '#/';
  showAuth('login');
};
$('#shortcutsBtn').onclick = showShortcuts;

// ---------- Settings (stored on the profile) ----------
function applySettings() {
  const s = state.user?.settings || {};
  document.documentElement.dataset.theme = s.theme || 'system';
  // The installed app's title bar follows a theme picked in Settings, not only the system's.
  for (const m of $$('meta[name="theme-color"]')) {
    m.dataset.media ??= m.media;
    m.media = s.theme === 'light' || s.theme === 'dark' ? '' : m.dataset.media;
    if (s.theme === 'light' || s.theme === 'dark') m.content = s.theme === 'dark' ? '#121719' : '#f6f3ee';
    else m.content = m.dataset.media.includes('dark') ? '#121719' : '#f6f3ee';
  }
  const size = s.tileSize || 200;
  // Phones get a proportionally smaller row height so a desktop zoom level doesn't give one photo per row.
  const px = matchMedia('(max-width: 760px)').matches ? Math.round(size * 0.6) : size;
  if (s.tileSize) document.documentElement.style.setProperty('--tile-h', `${px}px`);
  else document.documentElement.style.removeProperty('--tile-h');
  $('#zoom').value = size;
  relayoutAll();
}
let settingsTimer;
function saveSettings(patch) {
  state.user.settings = { ...state.user.settings, ...patch };
  applySettings();
  clearTimeout(settingsTimer);
  settingsTimer = setTimeout(() => api('/api/me', { method: 'PATCH', body: { settings: patch } }).catch((e) => toast(e.message)), 400);
}
$('#zoom').oninput = (e) => {
  document.documentElement.style.setProperty('--tile-h', `${e.target.value}px`);
  relayoutAll();
  saveSettings({ tileSize: +e.target.value });
};

// ---------- Router ----------
function parseHash() {
  const [path, qs] = location.hash.slice(1).split('?');
  return { path: path || '/', query: Object.fromEntries(new URLSearchParams(qs || '')) };
}
window.addEventListener('hashchange', () => state.user && route());

async function route() {
  state.place = history.state?.place || null;
  closeViewer(true);
  clearSelection();
  document.body.classList.remove('nav-open');
  window.scrollTo(0, 0);
  const { path, query } = parseHash();
  const parts = path.split('/').filter(Boolean);
  markNav();
  $('#searchInput').value = query.q || '';
  $('#fromDate').value = query.from || ''; $('#toDate').value = query.to || '';
  $('#dateFilterBtn').classList.toggle('on', !!(query.from || query.to));
  state.album = null;
  $('#selRemove').hidden = true;
  setTrashMode(parts[0] === 'trash');
  hideScrubber();

  if (parts[0] === 'albums') return renderAlbums();
  if (parts[0] === 'album' && parts[1]) return renderAlbum(+parts[1]);
  // Old links still work.
  if (parts[0] === 'profile') return (location.hash = '#/settings/profile');
  if (parts[0] === 'users' || parts[0] === 'drives') return (location.hash = `#/settings/${parts[0]}`);
  if (parts[0] === 'settings') return renderSettings(parts[1] || 'profile');
  if (parts[0] === 'trash') return renderTrash();
  if (parts[0] === 'duplicates') return renderDuplicates();
  if (parts[0] === 'drive' && parts[1]) {
    const d = (state.myDrives || []).find((x) => x.id === +parts[1]);
    return renderMediaView({ source: parts[1] }, { title: d?.name || 'Drive', sub: d?.uploads ? 'Drive · uploads go into its "Picturd uploads" folder' : 'Drive · read-only', emptyTitle: 'Nothing here yet', emptyText: 'This drive has no photos or videos indexed yet. If it was just added, the first scan may still be running.' });
  }
  if (parts[0] === 'favorites') return renderMediaView({ favorite: '1' }, { title: 'Favorites', emptyTitle: 'No favorites yet', emptyText: 'Tap the heart on any photo or video to keep it here.' });
  if (parts[0] === 'videos') return renderMediaView({ type: 'video' }, { title: 'Videos', emptyTitle: 'No videos yet', emptyText: 'Upload MP4, MOV, WebM or MKV files and they will show up here and in your timeline.', upload: true });
  if (query.q || query.from || query.to) {
    const bits = [query.q && `"${query.q}"`, query.from && `from ${query.from}`, query.to && `to ${query.to}`].filter(Boolean).join(' ');
    return renderMediaView({ q: query.q || '', from: query.from || '', to: query.to || '' }, { title: 'Search results', sub: bits, emptyTitle: 'No matches', emptyText: 'Try a year (2023), a month (june 2024), a date (2024-06-15), "videos", or part of a filename.' });
  }
  return renderMediaView(state.user.settings?.timelineDrives === false ? { source: 'uploads' } : {}, { timeline: true, emptyTitle: `Welcome, ${state.user.display_name}`, emptyText: 'Your library is empty. Drop photos or videos anywhere on this page, or use Upload. Picturd reads the capture date from each file and builds your timeline.', upload: true });
}

// ---------- Media grid views ----------
async function renderMediaView(params, opts = {}) {
  state.params = params; state.photos = []; state.byId.clear(); state.next = null; state.groupCursor = null; state.monthCounts = null;
  const token = (state.route = Symbol());
  const head = opts.title || opts.head ? `<div class="page-head">${opts.head || `<h1>${esc(opts.title)}</h1>`}<div class="sub" id="subline">${esc(opts.sub || '')}</div></div>` : '';
  view.innerHTML = `${head}<div id="groups"><div class="skeleton">${'<i style="width:calc(var(--tile-h)*1.4)"></i><i style="width:calc(var(--tile-h)*.8)"></i><i style="width:var(--tile-h)"></i>'.repeat(3)}</div></div>
    <div class="loading" id="loadingMsg" hidden>Loading…</div><div class="sentinel" id="sentinel"></div>`;
  const timeline = opts.timeline ? api(`/api/timeline${params.source ? `?source=${params.source}` : ''}`).catch(() => null) : null;
  const place = state.place; state.place = null;
  await loadMore(token, place ? Math.min(2000, Math.max(240, place.n)) : 240);
  if (token !== state.route) return;
  $('.skeleton')?.remove();
  if (!state.photos.length) {
    $('#groups').innerHTML = `<div class="empty"><div class="art">${emptyArt()}</div><h2>${esc(opts.emptyTitle)}</h2><div>${esc(opts.emptyText)}</div>
      ${opts.upload ? `<button class="btn primary" onclick="pickUpload()">${ICON.plus}Upload</button>` : ''}</div>`;
    return;
  }
  const sub = $('#subline');
  if (sub && !opts.sub && !state.next) sub.textContent = plural(state.photos.length, 'item');
  observeSentinel(token);
  if (timeline) {
    const t = await timeline;
    if (t && token === state.route) {
      state.monthCounts = new Map(t.months.map((m) => [m.month, m.count]));
      $$('.month-h').forEach((h) => addMonthCount(h));
      if (t.months.length > 1) renderScrubber(t.months);
    }
  }
  // Last: the scrubber narrows the page, which reflows the grid.
  if (place && token === state.route) await restorePlace(place, token);
}

let observer;
function observeSentinel(token) {
  observer?.disconnect();
  observer = new IntersectionObserver((entries) => {
    if (entries[0].isIntersecting && state.next && !state.loading && token === state.route) loadMore(token);
  }, { rootMargin: '1500px' });
  observer.observe($('#sentinel'));
}

async function loadMore(token = state.route, limit = 240) {
  if (state.loading) return;
  state.loading = true;
  try {
    const qs = new URLSearchParams({ ...state.params, limit });
    if (state.next) qs.set('before', state.next);
    for (const [k, v] of [...qs]) if (!v) qs.delete(k);
    const data = await api(`/api/photos?${qs}`);
    if (token !== state.route) return;
    state.next = data.next;
    $('.skeleton')?.remove();
    appendPhotos(data.photos);
    const lm = $('#loadingMsg'); if (lm) lm.hidden = !state.next;
  } catch (e) { toast(e.message); } finally { state.loading = false; }
}

function addMonthCount(h) {
  const n = state.monthCounts?.get(h.dataset.month);
  if (n && !h.querySelector('small')) h.insertAdjacentHTML('beforeend', `<small>${plural(n, 'item')}</small>`);
}

function appendPhotos(photos) {
  const groups = $('#groups');
  const touched = new Set();
  for (const p of photos) {
    state.photos.push(p); state.byId.set(p.id, p);
    const month = p.taken_at.slice(0, 7);
    let c = state.groupCursor;
    if (!c || c.month !== month) {
      const h = document.createElement('h2'); h.className = 'month-h'; h.dataset.month = month;
      h.textContent = fmtMonth.format(parseLocal(month + '-01'));
      addMonthCount(h);
      const days = document.createElement('div'); days.className = 'month-days';
      groups.append(h, days);
      c = state.groupCursor = { month, days };
    }
    c.days.append(tileEl(p));
    touched.add(c.days);
  }
  touched.forEach((box) => layoutMonth(box));
}

// ---------- Full-width rows ----------
// Each month is laid out in rows that fill the width: a day's photos stay together, days sit
// side by side, and a long day carries on into the next row. Each row's height stretches or
// shrinks a little around the chosen tile size so the row ends flush. The layout reads the tiles
// straight from the page, so after removing or replacing one, lay out its month again.
const TILE_GAP = 4, DAY_GAP = 16;
const DAYSEL = () => ICON.check.replace('<svg', '<svg style="width:12px;height:12px;stroke:#fff;stroke-width:3"');
const tileHeight = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tile-h')) || 200;
function layoutMonth(box, W = box.clientWidth, H = tileHeight()) {
  const tiles = [...box.getElementsByClassName('tile')];
  if (!tiles.length) {
    const h = box.previousElementSibling;
    if (h?.classList.contains('month-h')) h.remove();
    box.remove();
    return;
  }
  if (!W) return;
  // Close a row before or after the tile that overflows it, whichever keeps the row's height
  // closer to the tile size.
  const rows = [];
  let row = [], sum = 0, gaps = 0;
  for (const t of tiles) {
    const it = { t, day: t.dataset.day, w: (+t.style.getPropertyValue('--r') || 1) * H };
    const gap = row.length ? (row[row.length - 1].day === it.day ? TILE_GAP : DAY_GAP) : 0;
    if (row.length && sum + gaps + gap + it.w > W) {
      const before = (W - gaps) / sum, withIt = (W - gaps - gap) / (sum + it.w);
      if (Math.abs(Math.log(withIt)) < Math.abs(Math.log(before))) {
        row.push(it); rows.push({ row, s: withIt, gaps: gaps + gap });
        row = []; sum = gaps = 0;
      } else {
        rows.push({ row, s: before, gaps });
        row = [it]; sum = it.w; gaps = 0;
      }
      continue;
    }
    row.push(it); sum += it.w; gaps += gap;
  }
  if (row.length) {
    // The month's last row fills the width only when that barely changes its height.
    const s = (W - gaps) / sum;
    rows.push({ row, s: s <= 1.3 ? s : 1, gaps, last: s > 1.3 });
  }
  const frag = document.createDocumentFragment(), seen = new Set();
  for (const { row: items, s, gaps: g, last } of rows) {
    const r = document.createElement('div'); r.className = 'jrow';
    const h = Math.round(H * Math.min(s, 2));
    const widths = items.map((it) => Math.floor(it.w * s));
    // Rounding down leaves a few pixels over: the last tile takes them so the row ends flush.
    if (!last) widths[widths.length - 1] += Math.max(0, Math.floor(W - g - widths.reduce((a, b) => a + b, 0) - 0.5));
    let seg = null;
    items.forEach((it, i) => {
      if (!seg || seg.day !== it.day) {
        const first = !seen.has(it.day); seen.add(it.day);
        const p = state.byId.get(+it.t.dataset.id);
        const label = first && p ? dayLabel(p.taken_at) : '';
        const el = document.createElement('section'); el.className = 'day-group'; el.dataset.day = it.day;
        // Only a day's first part has its date; where a day carries on into the next row, that part has none.
        el.innerHTML = first ? `<div class="day-h" title="${esc(label)}"><button class="daysel" title="Select this day">${DAYSEL()}</button><span>${esc(label)}</span></div><div class="grid"></div>`
          : '<div class="day-h"></div><div class="grid"></div>';
        r.append(el);
        seg = { day: it.day, el, grid: el.lastChild, w: 0 };
      } else seg.w += TILE_GAP;
      it.t.style.width = `${widths[i]}px`; it.t.style.height = `${h}px`;
      seg.grid.append(it.t); seg.w += widths[i];
      seg.el.style.width = `${seg.w}px`;
    });
    // A row that only carries on earlier days needs no date line: it sits close under the row above.
    if (!r.querySelector('.day-h span')) r.classList.add('cont');
    frag.append(r);
  }
  box.replaceChildren(frag);
  syncDays(new Set(tiles.map((t) => t.dataset.day)));
}
// Lay out every month again, at most once a frame: after a resize or a tile size change.
var relayoutQueued = false; // var: applySettings can run before this line
function relayoutAll() {
  if (relayoutQueued) return;
  relayoutQueued = true;
  requestAnimationFrame(() => { relayoutQueued = false; $$('.month-days', view).forEach((b) => layoutMonth(b)); });
}
let lastViewWidth = 0;
new ResizeObserver(([e]) => {
  const w = Math.round(e.contentRect.width);
  if (w !== lastViewWidth) { lastViewWidth = w; relayoutAll(); }
}).observe(view);
// Take a tile off the page and close the gap it leaves.
function removeTile(id) {
  const t = view.querySelector(`.tile[data-id="${id}"]`);
  const box = t?.closest('.month-days');
  t?.remove();
  if (box) layoutMonth(box);
}

const tileRatio = (p) => (p.width && p.height ? Math.max(0.5, Math.min(2.6, p.width / p.height)) : 1);
function tileEl(p) {
  const el = document.createElement('div');
  el.className = 'tile' + (state.selected.has(p.id) ? ' selected' : '');
  el.dataset.id = p.id; el.dataset.day = p.taken_at.slice(0, 10);
  el.style.setProperty('--r', tileRatio(p).toFixed(3));
  const badges = [p.favorite ? `<span class="fav">${ICON.heart}</span>` : '', p.read_only ? `<span class="drv" title="On drive: ${esc(p.source_name || '')}">${ICON.drive}</span>` : '', p.media_type === 'video' ? `<span class="dur">${ICON.play}${fmtDur(p.duration)}</span>` : ''].join('');
  el.innerHTML = `<img loading="lazy" decoding="async" alt="${esc(p.original_name)}" src="/media/thumb/${p.id}?v=${p.v || ''}" onload="this.classList.add('loaded')" onerror="this.classList.add('loaded')">
    <button class="check" aria-label="Select">${ICON.check}</button>${badges ? `<div class="badges">${badges}</div>` : ''}`;
  return el;
}
function refreshTile(p) {
  const old = view.querySelector(`.tile[data-id="${p.id}"]`); if (!old) return;
  const el = tileEl(p); el.style.width = old.style.width; el.style.height = old.style.height; old.replaceWith(el);
}

view.addEventListener('click', (e) => {
  const daysel = e.target.closest('.daysel');
  if (daysel) {
    const ids = $$(`.tile[data-day="${daysel.closest('.day-group').dataset.day}"]`, view).map((t) => +t.dataset.id);
    const all = ids.every((id) => state.selected.has(id));
    ids.forEach((id) => (all ? state.selected.delete(id) : state.selected.add(id)));
    syncSelection(); return;
  }
  const tile = e.target.closest('.tile');
  if (!tile) return;
  const id = +tile.dataset.id;
  if (e.target.closest('.check') || state.selected.size) {
    if (e.shiftKey && state.lastClicked != null) selectRange(state.lastClicked, id);
    else state.selected.has(id) ? state.selected.delete(id) : state.selected.add(id);
    state.lastClicked = id;
    syncSelection();
  } else openViewer(id);
});
// Touch screens have no hover, so the select circle never shows: press and hold a tile to start selecting.
let pressTimer = null, pressStart = null, suppressClick = false;
view.addEventListener('touchstart', (e) => {
  const tile = e.target.closest('.tile'); if (!tile || e.touches.length > 1) return;
  pressStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  pressTimer = setTimeout(() => {
    const id = +tile.dataset.id;
    state.selected.has(id) ? state.selected.delete(id) : state.selected.add(id);
    state.lastClicked = id; suppressClick = true;
    navigator.vibrate?.(15);
    syncSelection();
  }, 450);
}, { passive: true });
view.addEventListener('touchmove', (e) => {
  if (pressTimer && pressStart && Math.hypot(e.touches[0].clientX - pressStart.x, e.touches[0].clientY - pressStart.y) > 10) { clearTimeout(pressTimer); pressTimer = null; }
}, { passive: true });
view.addEventListener('touchend', () => { clearTimeout(pressTimer); pressTimer = null; }, { passive: true });
view.addEventListener('contextmenu', (e) => { if (e.target.closest('.tile') && matchMedia('(pointer: coarse)').matches) e.preventDefault(); });
view.addEventListener('click', (e) => { if (suppressClick) { suppressClick = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
function selectRange(a, b) {
  const ia = state.photos.findIndex((p) => p.id === a), ib = state.photos.findIndex((p) => p.id === b);
  const [s, e] = ia < ib ? [ia, ib] : [ib, ia];
  for (let i = s; i <= e; i++) state.selected.add(state.photos[i].id);
}

// ---------- Timeline scrubber ----------
function hideScrubber() { $('#scrubber').hidden = true; document.body.classList.remove('has-scrubber'); }
function renderScrubber(months) {
  const years = new Map();
  for (const m of months) { const y = m.month.slice(0, 4); if (!years.has(y)) years.set(y, []); years.get(y).push(m); }
  const total = months.reduce((s, m) => s + m.count, 0);
  $('#scrubber').innerHTML = [...years].map(([y, ms]) => {
    const yc = ms.reduce((s, m) => s + m.count, 0);
    return `<div class="yr" style="flex-grow:${Math.max(yc / total, 0.04)}"><b>${y}</b>${ms.map((m) =>
      `<a class="mo" data-month="${m.month}" style="flex-grow:${Math.max(m.count, 1)}"><span>${fmtMonthShort.format(parseLocal(m.month + '-01'))} · ${m.count}</span></a>`).join('')}</div>`;
  }).join('');
  $('#scrubber').hidden = false;
  document.body.classList.add('has-scrubber');
  updateScrubberCurrent();
}
$('#scrubber').addEventListener('click', async (e) => {
  const mo = e.target.closest('.mo'); if (!mo) return;
  const month = mo.dataset.month, token = state.route;
  // Load forward until that month is in the DOM. Larger pages make long jumps quick.
  while (!view.querySelector(`.month-h[data-month="${month}"]`) && state.next && token === state.route) {
    if (state.loading) { await new Promise((r) => setTimeout(r, 60)); continue; }
    await loadMore(token, 1000);
  }
  const h = view.querySelector(`.month-h[data-month="${month}"]`);
  if (!h) return;
  const top = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--top')) - 1;
  const off = () => h.getBoundingClientRect().top - top;
  // Months out of view only have an estimated height until they're drawn (content-visibility), so
  // a long jump lands, lets the months around it draw, and corrects until the heading holds still.
  if (Math.abs(off()) < innerHeight * 2) return window.scrollTo({ top: scrollY + off(), behavior: 'smooth' });
  await settle(off, token);
});
// Scroll until off() is 0 and stays there: months out of view only have an estimated height until
// they're drawn (content-visibility), so the target can move as the months around it draw.
async function settle(off, token) {
  for (let i = 0, still = 0; i < 30 && still < 4 && token === state.route; i++) {
    if (Math.abs(off()) > 1) { window.scrollTo({ top: scrollY + off(), behavior: 'instant' }); still = 0; } else still++;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  }
}

// ---------- Keeping your place ----------
// While you scroll a photo list, its history entry remembers the item at the top of the screen.
// Going Back to it (from an album, settings, search...) reloads that far and puts it back in place.
let placeTimer;
window.addEventListener('scroll', () => {
  clearTimeout(placeTimer);
  placeTimer = setTimeout(() => {
    if (!$('#groups') || !viewer.hidden || state.restoring || history.state?.viewer) return;
    const top = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--top'));
    const r = view.getBoundingClientRect();
    const tile = document.elementFromPoint(r.left + 40, top + 40)?.closest('.tile')
      || [...view.getElementsByClassName('tile')].find((t) => t.getBoundingClientRect().bottom > top);
    const place = tile && scrollY > 0 ? { id: +tile.dataset.id, off: tile.getBoundingClientRect().top, n: state.photos.length } : null;
    history.replaceState(place ? { place } : null, '');
  }, 200);
}, { passive: true });
async function restorePlace(place, token) {
  const tile = view.querySelector(`.tile[data-id="${place.id}"]`);
  if (!tile) return;
  state.restoring = true;
  try { await settle(() => tile.getBoundingClientRect().top - place.off, token); } finally { state.restoring = false; }
}
let scrollRaf;
window.addEventListener('scroll', () => { cancelAnimationFrame(scrollRaf); scrollRaf = requestAnimationFrame(updateScrubberCurrent); }, { passive: true });
function updateScrubberCurrent() {
  if ($('#scrubber').hidden) return;
  // Month headings are in date order, so find the last one above the fold by halving instead of
  // measuring every heading on each scroll frame.
  const hs = view.getElementsByClassName('month-h');
  let lo = 0, hi = hs.length - 1, at = 0;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (hs[mid].getBoundingClientRect().top <= 120) { at = mid; lo = mid + 1; } else hi = mid - 1; }
  const cur = hs[at]?.dataset.month, mark = $('#scrubber .mo.cur');
  if (mark?.dataset.month === cur) return;
  mark?.classList.toggle('cur', false);
  $(`#scrubber .mo[data-month="${cur}"]`)?.classList.add('cur');
}

// ---------- Selection ----------
function syncSelection() {
  const n = state.selected.size;
  document.body.classList.toggle('selecting', n > 0);
  $('#selbar').hidden = n === 0;
  $('#selCount').textContent = `${n} selected`;
  // Only touch the tiles that changed, and recheck only their days: a long scroll holds thousands
  // of tiles, and every tap used to restyle all of them.
  const changed = new Set();
  for (const t of view.getElementsByClassName('tile')) {
    const on = state.selected.has(+t.dataset.id);
    if (on !== t.classList.contains('selected')) { t.classList.toggle('selected', on); changed.add(t.dataset.day); }
  }
  syncDays(changed);
  const ids = [...state.selected];
  $('#selFav').textContent = ids.length && ids.every((id) => state.byId.get(id)?.favorite) ? 'Unfavorite' : 'Favorite';
}
// A day's select circle is filled when every one of its tiles is selected (a day can span rows).
function syncDays(days) {
  for (const day of days) {
    if (!day) continue;
    const tiles = $$(`.tile[data-day="${day}"]`, view);
    const all = tiles.length > 0 && tiles.every((t) => t.classList.contains('selected'));
    $$(`.day-group[data-day="${day}"]`, view).forEach((g) => g.classList.toggle('allsel', all));
  }
}
function clearSelection() { state.selected.clear(); syncSelection(); }
$('#selClear').onclick = clearSelection;
$('#selFav').onclick = async () => {
  const ids = [...state.selected];
  const fav = !ids.every((id) => state.byId.get(id)?.favorite);
  await api('/api/photos/bulk', { method: 'POST', body: { ids, action: fav ? 'favorite' : 'unfavorite' } });
  ids.forEach((id) => { const p = state.byId.get(id); if (p) { p.favorite = fav; refreshTile(p); } });
  toast(`${fav ? 'Added' : 'Removed'} ${ids.length} ${fav ? 'to' : 'from'} favorites`);
  clearSelection();
  if (state.params.favorite && !fav) route();
};
$('#selAlbum').onclick = () => pickAlbum([...state.selected], clearSelection);
$('#selRemove').onclick = async () => {
  const ids = [...state.selected];
  const r = await api(`/api/albums/${state.album.id}/photos/remove`, { method: 'POST', body: { photoIds: ids } });
  toast(r.count < ids.length ? `Took ${r.count} out of ${state.album.name}. You can only take out what you added.` : `Took ${r.count} out of ${state.album.name}`);
  route();
};
// Download originals: one item directly, several as a zip. The zip is a real download
// (a form post, or a link for the Android app's download manager), so it streams to disk
// however big it gets; the page follows along by asking the server how much it has sent.
function downloadItems(ids) {
  if (!ids.length) return;
  if (ids.length === 1) { const a = document.createElement('a'); a.href = `/media/original/${ids[0]}?download=1`; a.click(); return; }
  const token = newToken();
  // The Android app hands downloads to the phone's download manager, which can only fetch a link.
  if (phoneApp) phoneApp.download(`${location.origin}/api/photos/zip?ids=${ids.join(',')}&progress=${token}`);
  else {
    const f = document.createElement('form');
    f.method = 'POST'; f.action = '/api/photos/zip'; f.hidden = true;
    f.innerHTML = `<input type="hidden" name="ids" value="${ids.join(',')}"><input type="hidden" name="progress" value="${token}">`;
    document.body.append(f); f.submit(); f.remove();
  }
  trackDownload(token, `Zip of ${plural(ids.length, 'item')}`);
}
function downloadAlbum(album) {
  const token = newToken();
  const url = `/api/albums/${album.id}/zip?progress=${token}`;
  if (phoneApp) phoneApp.download(location.origin + url);
  else { const a = document.createElement('a'); a.href = url; a.download = ''; a.click(); }
  trackDownload(token, album.name);
}
$('#selDownload').onclick = () => downloadItems([...state.selected]);
$('#selDelete').onclick = async () => {
  const ids = [...state.selected];
  if (state.trashMode) {
    if (!(await confirmModal(`Delete ${plural(ids.length, 'item')} forever?`, 'The original files and thumbnails are removed, including files on drives. This cannot be undone.', 'Delete forever'))) return;
    const r = await api('/api/photos/bulk', { method: 'POST', body: { ids, action: 'purge' } });
    toast(`Deleted ${plural(r.count, 'item')} forever${r.kept ? `. ${r.kept} couldn't be deleted from ${r.kept === 1 ? 'its drive' : 'their drives'} and stayed in the trash.` : ''}`);
    return (route(), loadStats());
  }
  const onDrive = ids.filter((id) => !canDelete(state.byId.get(id))).length;
  const driveFiles = ids.filter((id) => state.byId.get(id)?.read_only && canDelete(state.byId.get(id))).length;
  const othersUploads = ids.some((id) => { const p = state.byId.get(id); return p && !p.read_only && !canDelete(p); });
  if (onDrive === ids.length) return toast(othersUploads ? 'Only the person who uploaded these can delete them.' : state.user.is_admin ? 'Those drives are mounted read-only, so their files can\'t be deleted here.' : 'Only an admin can delete files on drives.');
  if (onDrive || driveFiles || state.user.settings?.confirmDelete) {
    if (!(await confirmModal(`Move ${plural(ids.length - onDrive, 'item')} to the trash?`, `You can restore ${ids.length - onDrive === 1 ? 'it' : 'them'} from Trash for ${state.trashDays || 30} days.${driveFiles ? ` ${driveFiles === 1 ? 'One is a file' : `${driveFiles} are files`} on a drive: it disappears for everyone now, and the file is deleted from the drive when the trash is emptied.` : ''}${onDrive ? ` ${plural(onDrive, 'item')} you can't delete ${onDrive === 1 ? 'is' : 'are'} skipped.` : ''}`, 'Move to trash'))) return;
  }
  await trashItems(ids.filter((id) => canDelete(state.byId.get(id))));
};
$('#selRestore').onclick = async () => {
  const ids = [...state.selected];
  const r = await api('/api/photos/bulk', { method: 'POST', body: { ids, action: 'restore' } });
  toast(`Restored ${plural(r.count, 'item')}`); route(); loadStats();
};
// Your own uploads (not someone else's in a shared album), and for admins, files on drives mounted writable.
const isMine = (p) => !!p && !p.read_only && (p.owner_id == null || p.owner_id === state.user.id);
const canDelete = (p) => !!p && (p.read_only ? !!(state.user.is_admin && p.drive_writable) : isMine(p));
// Move to trash with an Undo button on the toast.
async function trashItems(ids, after = () => { route(); }) {
  const r = await api('/api/photos/bulk', { method: 'POST', body: { ids, action: 'delete' } });
  state.trashDays = r.trash_days;
  loadStats(); after();
  toast(`Moved ${plural(r.count, 'item')} to the trash`, { label: 'Undo', run: async () => {
    await api('/api/photos/bulk', { method: 'POST', body: { ids, action: 'restore' } });
    toast(`Restored ${plural(ids.length, 'item')}`); loadStats(); route();
  } });
}
function setTrashMode(on) {
  state.trashMode = on;
  document.body.classList.toggle('trash-mode', on);
  $('#selFav').hidden = $('#selAlbum').hidden = $('#selDownload').hidden = on;
  $('#selRestore').hidden = !on;
  $('#selDelete').textContent = on ? 'Delete forever' : 'Delete';
}
async function renderTrash() {
  const me = await api('/api/me').catch(() => null);
  const days = state.trashDays || 30;
  await renderMediaView({ trash: '1' }, {
    head: `<h1>Trash</h1><div class="sub" id="subline"></div><div class="actions"><button class="btn danger-ghost" id="emptyTrash" ${me?.stats.trash ? '' : 'disabled'}>${ICON.trash}Empty trash</button></div>`,
    emptyTitle: 'Trash is empty', emptyText: `Deleted photos and videos stay here for ${days} days, so you can restore them. After that they're removed for good.`,
  });
  const sub = $('#subline');
  if (sub && me?.stats.trash) sub.textContent = `${plural(me.stats.trash, 'item')} · ${fmtSize(me.stats.trash_bytes)} · removed for good after ${days} days`;
  const btn = $('#emptyTrash');
  if (btn) btn.onclick = async () => {
    if (!(await confirmModal('Empty the trash?', `${plural(me.stats.trash, 'item')} will be removed from the server for good. This cannot be undone.`, 'Empty trash'))) return;
    const r = await api('/api/trash/empty', { method: 'POST' });
    toast(`Deleted ${plural(r.count, 'item')} forever`); loadStats(); route();
  };
}

// ---------- Duplicates ----------
// Exact copies and look-alikes, a group per card. The suggested copy to keep is first; "Keep
// this" picks another. Only your own uploads can go to the trash; drive copies stay on the drive.
async function renderDuplicates() {
  const token = (state.route = Symbol()); state.photos = []; state.byId.clear(); state.next = null;
  let d;
  try { d = await api('/api/duplicates'); } catch (e) { view.innerHTML = `<div class="empty"><h2>Couldn't load duplicates</h2><p>${esc(e.message)}</p></div>`; return; }
  if (token !== state.route) return;
  const groups = d.groups;
  groups.forEach((g) => g.photos.forEach((p) => { state.photos.push(p); state.byId.set(p.id, p); }));
  const where = (p) => (p.source_id ? `${ICON.drive}<span>${esc(p.source_name || 'Drive')}${p.rel_path && p.rel_path.includes('/') ? ` · ${esc(p.rel_path.slice(0, p.rel_path.lastIndexOf('/')))}` : ''}</span>` : `${ICON.img}<span>My library</span>`);
  const card = (g) => {
    const keep = g.keep;
    const others = g.photos.filter((p) => p.id !== keep && p.mine).length;
    const drives = g.photos.filter((p) => p.id !== keep && !p.mine).length;
    return `<section class="dupe-group" data-key="${g.key}">
      <div class="dupe-head"><span class="pill ${g.kind}">${g.kind === 'exact' ? 'Exact copies' : 'Look alike'}</span>
        <span class="muted small">${plural(g.photos.length, 'item')}${g.reclaim ? ` · ${fmtSize(g.reclaim)} to free` : ''}</span>
        <div class="spacer"></div>
        <button class="btn ghost small" data-dismiss>Not duplicates</button>
        <button class="btn small ${others ? 'primary' : ''}" data-clean ${others ? '' : 'disabled'} title="${others ? '' : 'Only your own uploads can be moved to the trash. Copies on drives stay on the drive.'}">${others ? `Move ${plural(others, 'other')} to trash` : 'Nothing to remove'}</button></div>
      <div class="dupe-items">${g.photos.map((p) => `<figure class="dupe ${p.id === keep ? 'keep' : ''}" data-id="${p.id}">
          <button class="thumb" data-open title="Open">${p.media_type === 'video' ? '<span class="vid">▶</span>' : ''}<img loading="lazy" src="/media/thumb/${p.id}?v=${p.v || ''}" alt=""></button>
          <figcaption>${p.id === keep ? '<b class="keep-tag">Keep</b>' : `<button class="link" data-keep>Keep this</button>`}
            <div class="name" title="${esc(p.original_name)}">${esc(p.original_name)}</div>
            <div class="meta">${p.width && p.height ? `${p.width}×${p.height} · ` : ''}${fmtSize(p.size)}</div>
            <div class="meta">${fmtDayYear.format(parseLocal(p.taken_at))}</div>
            <div class="where">${where(p)}</div></figcaption></figure>`).join('')}</div>
      ${drives && !others ? '<p class="muted small" style="margin:8px 0 0">The other copies are on drives, which are read-only here. Delete them on the drive if you don\'t need them.</p>' : ''}
    </section>`;
  };
  const removable = d.exact.removable + d.similar.removable;
  const nothingToDelete = `The extra copies in these sets are on drives or belong to someone else, so there is nothing of yours to move to the trash. ${state.user.is_admin ? 'Drives mounted read-only (:ro) can\'t have files deleted here.' : 'Only an admin can delete files on a drive.'}`;
  const checking = (d.total && !removable ? `<div class="notice">${ICON.drive}<span>${esc(nothingToDelete)}</span></div>` : '') + (d.checking ? `<div class="notice">${ICON.scan}<span>Checking older photos and videos for duplicates: ${d.checking.done.toLocaleString()} of ${d.checking.total.toLocaleString()}. This page updates as it goes.</span></div>` : '');
  view.innerHTML = `<div id="dupes"><div class="page-head"><h1>Duplicates</h1>
      <div class="sub">${[d.exact.groups && `${plural(d.exact.groups, 'set')} of exact copies`, d.similar.groups && `${plural(d.similar.groups, 'set')} that look alike`].filter(Boolean).join(' · ')}</div>
      <div class="actions">${removable ? `<button class="btn primary" id="cleanEverything">${ICON.trash}Delete all duplicates (${plural(removable, 'item')}, ${fmtSize(d.exact.bytes + d.similar.bytes)})</button>` : d.total ? `<button class="btn" disabled title="${esc(nothingToDelete)}">${ICON.trash}Delete all duplicates</button>` : ''}${d.exact.removable && d.similar.removable ? `<button class="btn ghost" id="cleanAll">Exact copies only (${fmtSize(d.exact.bytes)})</button>` : ''}</div></div>
    ${checking}
    ${groups.length ? groups.map(card).join('') : `<div class="empty"><h2>No duplicates found</h2><p>Picturd compares everything in your library and on your drives: exact copies of the same file, and photos that look the same after resizing or re-saving.</p></div>`}
    ${d.total > groups.length ? `<p class="muted small">Showing the first ${groups.length} of ${d.total} sets. Clean these up to see more.</p>` : ''}
    <p class="muted small" style="margin-top:24px"><button class="link" id="resetDismissed">Show sets I marked as not duplicates</button></p></div>`;
  if (d.checking) setTimeout(() => { if (token === state.route) renderDuplicates(); }, 4000);
  const byKey = new Map(groups.map((g) => [g.key, g]));
  $('#dupes').onclick = async (e) => {
    const sec = e.target.closest('.dupe-group'), g = sec && byKey.get(sec.dataset.key);
    const fig = e.target.closest('.dupe');
    if (e.target.closest('[data-open]') && fig) return openViewer(+fig.dataset.id);
    if (!g) return;
    if (e.target.closest('[data-keep]')) {
      g.keep = +fig.dataset.id;
      g.reclaim = g.photos.filter((p) => p.id !== g.keep && p.mine).reduce((n, p) => n + (p.size || 0), 0);
      return (sec.outerHTML = card(g));
    }
    if (e.target.closest('[data-dismiss]')) {
      await api('/api/duplicates/dismiss', { method: 'POST', body: { key: g.key } });
      toast('Got it. This set won\'t be shown again.'); return renderDuplicates();
    }
    if (e.target.closest('[data-clean]')) return trashItems(g.photos.filter((p) => p.id !== g.keep && p.mine).map((p) => p.id), () => renderDuplicates());
  };
  // Everything but the copy marked Keep in each set (your "Keep this" picks count), including sets past the first page.
  const toTrash = (kinds) => [
    ...groups.filter((g) => kinds.includes(g.kind)).flatMap((g) => g.photos.filter((p) => p.id !== g.keep && p.mine).map((p) => p.id)),
    ...(d.more || []).filter((g) => kinds.includes(g.kind)).flatMap((g) => g.removable),
  ];
  const driveNote = d.drive_only ? ` ${plural(d.drive_only, 'set')} with nothing of yours to remove (copies on drives or someone else's) ${d.drive_only === 1 ? 'is' : 'are'} left alone.` : '';
  const all = $('#cleanAll');
  if (all) all.onclick = async () => {
    const ids = toTrash(['exact']);
    if (!(await confirmModal(`Move ${plural(ids.length, 'exact copy', 'exact copies')} to the trash?`, `One copy of each is kept: the one marked Keep. You can restore them from Trash for ${state.trashDays || 30} days.`, 'Move to trash'))) return;
    trashItems(ids, () => renderDuplicates());
  };
  const every = $('#cleanEverything');
  if (every) every.onclick = async () => {
    const ids = toTrash(['exact', 'similar']);
    const similar = d.similar.removable ? ` Look-alikes are included, so glance over those sets first: two shots taken a second apart can look the same.` : '';
    if (!(await confirmModal(`Delete all ${plural(ids.length, 'duplicate')}?`, `In each set the copy marked Keep stays and the rest of your uploads move to the trash.${similar}${driveNote} You can restore them from Trash for ${state.trashDays || 30} days.`, 'Move to trash'))) return;
    trashItems(ids, () => renderDuplicates());
  };
  $('#resetDismissed').onclick = async () => { const r = await api('/api/duplicates/reset-dismissed', { method: 'POST' }); toast(r.count ? `Showing ${plural(r.count, 'set')} again` : 'Nothing was hidden'); renderDuplicates(); };
}

// ---------- Albums ----------
function rangeLabel(a, b) {
  const x = fmtMonthShort.format(parseLocal(a)), y = fmtMonthShort.format(parseLocal(b));
  return x === y ? x : `${x} – ${y}`;
}
async function renderAlbums() {
  const token = (state.route = Symbol()); state.photos = [];
  const { albums } = await api('/api/albums');
  if (token !== state.route) return;
  const mine = albums.filter((a) => a.role === 'owner'), shared = albums.filter((a) => a.role !== 'owner');
  const cardHtml = (a) => `<a class="album-card" href="#/album/${a.id}">
        <div class="cover">${a.cover_id ? `<img loading="lazy" src="/media/thumb/${a.cover_id}" alt="">` : ICON.folder}${a.role === 'owner' && a.share_count ? `<span class="shared-tag" title="Shared with ${plural(a.share_count, 'person', 'people')}">${ICON.users}${a.share_count}</span>` : ''}</div>
        <div class="name">${esc(a.name)}</div><div class="meta">${a.role !== 'owner' ? `${esc(a.owner_name || 'Someone')} · ` : ''}${plural(a.count, 'item')}${a.first_taken ? ' · ' + rangeLabel(a.first_taken, a.last_taken) : ''}</div></a>`;
  view.innerHTML = `<div class="page-head"><h1>Albums</h1><div class="sub">${plural(mine.length, 'album')}${shared.length ? ` · ${shared.length} shared with you` : ''}</div></div>
    <div class="albums">
      <a class="album-card new" href="#" id="newAlbum"><div class="cover">${ICON.plus}</div><div class="name">New album</div><div class="meta">Collect photos and videos together</div></a>
      ${mine.map(cardHtml).join('')}
    </div>
    ${shared.length ? `<h2 class="section-title">Shared with you</h2><div class="albums">${shared.map(cardHtml).join('')}</div>` : ''}`;
  $('#newAlbum').onclick = async (e) => {
    e.preventDefault();
    const name = await promptModal('New album', 'Album name'); if (!name) return;
    const a = await api('/api/albums', { method: 'POST', body: { name } });
    location.hash = `#/album/${a.id}`;
  };
}

async function renderAlbum(id) {
  let album;
  try { album = await api(`/api/albums/${id}`); } catch { view.innerHTML = '<div class="empty"><h2>Album not found</h2></div>'; return; }
  state.album = album;
  const owner = album.role === 'owner', canAdd = album.role !== 'viewer';
  $('#selRemove').hidden = !canAdd;
  const who = owner ? (album.share_count ? ` · <button class="link" id="albumMembers">Shared with ${plural(album.share_count, 'person', 'people')}</button>` : '')
    : ` · Shared by ${esc(album.owner_name || 'someone')} · ${canAdd ? 'you can add photos' : 'view only'}`;
  const head = `<h1 id="albumTitle" ${owner ? 'title="Click to rename" style="cursor:text"' : ''}>${esc(album.name)}</h1>
    <div class="sub">${plural(album.count, 'item')}${album.first_taken ? ' · ' + rangeLabel(album.first_taken, album.last_taken) : ''}${who}</div>
    ${album.description ? `<p class="album-desc" id="albumDesc" ${owner ? 'title="Click to edit" tabindex="0"' : ''}>${esc(album.description)}</p>`
      : owner ? '<button class="link album-desc-add" id="albumDesc">Add a description</button>' : ''}
    <div class="actions">${canAdd ? `<button class="btn" id="albumAdd">${ICON.plus}Upload to album</button>` : ''}${owner ? `<button class="btn ghost" id="albumShare">${ICON.users}Share</button>` : ''}${album.count ? `<button class="btn ghost" id="albumZip">Download</button>` : ''}${owner ? '<button class="btn ghost danger-text" id="albumDel">Delete album</button>' : '<button class="btn ghost" id="albumLeave">Leave album</button>'}</div>`;
  await renderMediaView({ album: id }, { head, sub: ' ', emptyTitle: 'This album is empty', emptyText: canAdd ? 'Select items in your timeline and choose "Add to album", or drop files here to upload straight into this album.' : 'Nothing has been added yet.' });
  $('#subline')?.remove();
  if (owner) $('#albumTitle').onclick = $('#albumDesc').onclick = (e) => albumDetailsModal(album, e.currentTarget.id === 'albumDesc');
  if (owner) $('#albumDesc').onkeydown = (e) => { if (e.key === 'Enter') albumDetailsModal(album, true); };
  if (canAdd) $('#albumAdd').onclick = () => pickUpload(album.id);
  if ($('#albumZip')) $('#albumZip').onclick = () => downloadAlbum(album);
  if (owner) $('#albumShare').onclick = () => shareModal(album);
  if ($('#albumMembers')) $('#albumMembers').onclick = () => shareModal(album);
  if (!owner) $('#albumLeave').onclick = async () => {
    if (!(await confirmModal(`Leave "${album.name}"?`, `It disappears from your albums.${canAdd ? ' Anything you added to it is taken out of the album (it stays in your library).' : ''} ${album.owner_name || 'The owner'} can share it with you again.`, 'Leave album'))) return;
    await api(`/api/albums/${id}/leave`, { method: 'POST' });
    toast(`You left ${album.name}`); location.hash = '#/albums';
  };
  if (owner) $('#albumDel').onclick = async () => {
    if (!(await confirmModal(`Delete "${album.name}"?`, `The album is removed${album.share_count ? ` for everyone it's shared with` : ''}. Its photos and videos stay in your library.`, 'Delete album'))) return;
    await api(`/api/albums/${id}`, { method: 'DELETE' });
    location.hash = '#/albums';
  };
}

// The album's name and description, edited together.
function albumDetailsModal(album, focusDescription = false) {
  const body = $('#modalBody');
  body.innerHTML = `<h2>Album details</h2><form>
    <label class="field"><span>Name</span><input name="name" maxlength="200" required value="${esc(album.name)}"></label>
    <label class="field"><span>Description</span><textarea name="description" rows="4" maxlength="2000" placeholder="What's this album about? Where and when, who was there…">${esc(album.description || '')}</textarea></label>
    <div class="form-error" hidden></div>
    <div class="row"><button class="btn ghost" type="button" data-cancel>Cancel</button><button class="btn primary">Save</button></div></form>`;
  openModal();
  const form = $('form', body), field = focusDescription ? form.description : form.name;
  field.focus(); if (!focusDescription) field.select();
  $('[data-cancel]', body).onclick = closeModal;
  modalEscape = closeModal;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const name = form.name.value.trim(), description = form.description.value.trim();
    if (!name) return;
    try {
      if (name !== album.name || description !== (album.description || '')) await api(`/api/albums/${album.id}`, { method: 'PATCH', body: { name, description } });
      closeModal(); route();
    } catch (ex) { const err = $('.form-error', body); err.textContent = ex.message; err.hidden = false; }
  };
}

// Share an album: for each person, not shared / can view / can add.
async function shareModal(album) {
  const [{ people }, { members }] = await Promise.all([api('/api/people'), api(`/api/albums/${album.id}/shares`)]);
  const level = new Map(members.map((m) => [m.id, m.can_add ? 'add' : 'view']));
  const body = $('#modalBody');
  body.innerHTML = `<h2>Share "${esc(album.name)}"</h2>
    <p class="hint" style="margin:0 0 14px">People you share with see this album under Albums. <b>Can add</b> also lets them add their own photos and videos; they can take out only what they added.</p>
    ${people.length ? `<div class="share-list">${people.map((u) => `<div class="share-row">${avatarHtml(u)}<span class="who">${esc(u.display_name)} <small class="muted">@${esc(u.username)}</small></span>
      <select data-user="${u.id}" aria-label="Access for ${esc(u.display_name)}">
        <option value="">Not shared</option><option value="view" ${level.get(u.id) === 'view' ? 'selected' : ''}>Can view</option><option value="add" ${level.get(u.id) === 'add' ? 'selected' : ''}>Can add</option>
      </select></div>`).join('')}</div>` : `<p class="muted">There's nobody else on this server yet. ${state.user.is_admin ? 'Add people under Settings, Users.' : 'Ask an admin to add accounts.'}</p>`}
    <div class="form-error" hidden></div>
    <div class="row"><button class="btn ghost" data-cancel>Cancel</button>${people.length ? '<button class="btn primary" data-save>Save</button>' : ''}</div>`;
  openModal();
  body.onclick = async (e) => {
    if (e.target.closest('[data-cancel]')) return closeModal();
    if (!e.target.closest('[data-save]')) return;
    const shares = $$('select[data-user]', body).filter((x) => x.value).map((x) => ({ user_id: +x.dataset.user, can_add: x.value === 'add' }));
    const dropped = members.filter((m) => !shares.some((x) => x.user_id === m.id));
    if (dropped.length && !(await confirmModal(`Stop sharing with ${dropped.map((m) => m.display_name).join(', ')}?`, 'They lose access to the album, and anything they added is taken out of it (it stays in their own library).', 'Stop sharing'))) return shareModal(album);
    try {
      const a = await api(`/api/albums/${album.id}/shares`, { method: 'PUT', body: { shares } });
      closeModal(); toast(a.share_count ? `Shared with ${plural(a.share_count, 'person', 'people')}` : 'No longer shared'); route();
    } catch (ex) { const err = $('.form-error', body); err.textContent = ex.message; err.hidden = false; }
  };
}

async function pickAlbum(photoIds, done) {
  const albums = (await api('/api/albums')).albums.filter((a) => a.role !== 'viewer');
  const body = $('#modalBody');
  body.innerHTML = `<h2>Add ${plural(photoIds.length, 'item')} to album</h2><div class="list">
    <button data-new="1"><span class="ph">${ICON.plus}</span><span>New album…</span></button>
    ${albums.map((a) => `<button data-id="${a.id}">${a.cover_id ? `<img src="/media/thumb/${a.cover_id}" alt="">` : `<span class="ph">${ICON.folder}</span>`}<span><b>${esc(a.name)}</b><br><small class="muted">${a.role === 'contributor' ? `Shared by ${esc(a.owner_name || 'someone')} · ` : ''}${plural(a.count, 'item')}</small></span></button>`).join('')}
    </div><div class="row"><button class="btn ghost" data-cancel="1">Cancel</button></div>`;
  openModal();
  body.onclick = async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.cancel) return closeModal();
    closeModal();
    if (b.dataset.new) {
      const name = await promptModal('New album', 'Album name'); if (!name) return;
      const a = await api('/api/albums', { method: 'POST', body: { name, photoIds } });
      toast(`Added to ${a.name}`); done?.(); return;
    }
    const albumId = +b.dataset.id;
    await api(`/api/albums/${albumId}/photos`, { method: 'POST', body: { photoIds } });
    toast(`Added ${plural(photoIds.length, 'item')} to ${albums.find((a) => a.id === albumId)?.name}`); done?.();
  };
}

// ---------- Profile ----------
// ---------- Settings ----------
const SETTINGS_NAV = [
  { id: 'profile', label: 'Profile', icon: 'user' },
  { id: 'appearance', label: 'Appearance', icon: 'palette' },
  { id: 'library', label: 'Library', icon: 'img' },
  { id: 'security', label: 'Sign-in & devices', icon: 'lock' },
  { id: 'users', label: 'Users', icon: 'users', admin: true },
  { id: 'drives', label: 'Drives', icon: 'drive', admin: true },
  { id: 'server', label: 'Server', icon: 'server', admin: true },
];
// Wrap whatever a settings section rendered into the settings layout (side menu + content).
function inSettings(section) {
  const items = SETTINGS_NAV.filter((n) => !n.admin || state.user.is_admin);
  const link = (n) => `<a href="#/settings/${n.id}" class="${n.id === section ? 'on' : ''}">${ICON[n.icon]}<span>${n.label}</span></a>`;
  const wrap = document.createElement('div'); wrap.className = 'settings';
  wrap.innerHTML = `<nav class="set-nav" aria-label="Settings"><h1>Settings</h1>${items.filter((n) => !n.admin).map(link).join('')}
    ${state.user.is_admin ? `<div class="side-label">Admin</div>${items.filter((n) => n.admin).map(link).join('')}` : ''}</nav><div class="set-body"></div>`;
  wrap.lastChild.append(...view.childNodes);
  view.replaceChildren(wrap);
}
const toggleHtml = (key, label, hint, on) => `<label class="toggle"><span><b>${label}</b><small>${hint}</small></span>
  <input type="checkbox" role="switch" data-setting="${key}" ${on ? 'checked' : ''}><i></i></label>`;
function deviceName(ua) {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /curl|node|python/i.test(ua) ? 'Script' : 'Browser';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

async function renderSettings(section) {
  const admin = SETTINGS_NAV.find((n) => n.id === section)?.admin;
  if (!SETTINGS_NAV.some((n) => n.id === section) || (admin && !state.user.is_admin)) return (location.hash = '#/settings/profile');
  if (section === 'users') return renderUsers();
  if (section === 'drives') return renderDrives();
  const token = (state.route = Symbol());
  const me = await api('/api/me');
  if (token !== state.route) return;
  // Keep local settings: a change saved a moment ago may still be on its way to the server.
  state.user = { ...state.user, ...me, settings: state.user.settings }; renderAccount();
  const s = state.user.settings || {};

  if (section === 'profile') {
    view.innerHTML = `<div class="cards">
      <div class="card">
        <div class="profile-head">${avatarHtml(me, 'lg')}<div><h1>${esc(me.display_name)}</h1><div class="muted">@${esc(me.username)}${me.is_admin ? '<span class="tag">Admin</span>' : ''} · joined ${fmtLong.format(new Date(me.created_at))}</div></div></div>
        <div class="stat-row">
          <div class="stat"><b>${me.stats.photos.toLocaleString()}</b><small>Photos</small></div>
          <div class="stat"><b>${me.stats.videos.toLocaleString()}</b><small>Videos</small></div>
          <div class="stat"><b>${me.stats.albums.toLocaleString()}</b><small>Albums</small></div>
          <div class="stat"><b>${fmtSize(me.stats.bytes)}</b><small>Uploaded</small></div>
        </div>
        ${me.stats.drive_items ? `<p class="muted small">You can also see ${plural(me.stats.drive_items, 'item')} on shared drives.</p>` : ''}
      </div>
      <form class="card" id="profileForm">
        <h2>Your profile</h2>
        <label class="field"><span>Display name</span><input name="display_name" value="${esc(me.display_name)}" maxlength="60" required></label>
        <div class="field"><span>Color</span><small class="muted">Used for your avatar and around the app.</small></div>
        <div class="swatches">${COLORS.map((c) => `<button type="button" data-color="${c}" class="${c === me.color ? 'on' : ''}" style="background:${c}" aria-label="Color ${c}"></button>`).join('')}</div>
        <div class="row"><button class="btn primary">Save profile</button></div>
      </form></div>`;
    inSettings(section);
    let color = me.color;
    $('.swatches').onclick = (e) => {
      const b = e.target.closest('[data-color]'); if (!b) return;
      color = b.dataset.color; $$('.swatches button').forEach((x) => x.classList.toggle('on', x === b));
    };
    $('#profileForm').onsubmit = async (e) => {
      e.preventDefault();
      const u = await api('/api/me', { method: 'PATCH', body: { display_name: e.target.display_name.value, color } });
      state.user = { ...state.user, ...u, settings: state.user.settings }; toast('Profile saved'); renderSettings('profile');
    };
    return;
  }

  if (section === 'appearance') {
    view.innerHTML = `<div class="cards">
      <div class="card">
        <h2>Theme</h2>
        <div class="theme-cards" id="themeSeg">${[['system', 'Match system', 'Follows your device'], ['light', 'Light', 'Bright and airy'], ['dark', 'Dark', 'Easy on the eyes at night']].map(([t, l, h]) =>
          `<button type="button" data-theme="${t}" class="theme-card ${(s.theme || 'system') === t ? 'on' : ''}"><span class="swatch-${t}"><i></i><i></i><i></i></span><b>${l}</b><small>${h}</small></button>`).join('')}</div>
      </div>
      <div class="card">
        <h2>Thumbnail size</h2>
        <div class="size-row"><small>Smaller</small><input type="range" id="profileZoom" min="110" max="360" step="10" value="${s.tileSize || 200}"><small>Larger</small></div>
        <p class="muted small">You can also change this with the slider in the top bar. On phones, thumbnails are shown a bit smaller.</p>
      </div></div>`;
    inSettings(section);
    $('#themeSeg').onclick = (e) => {
      const b = e.target.closest('[data-theme]'); if (!b) return;
      saveSettings({ theme: b.dataset.theme }); markTheme();
    };
    $('#profileZoom').oninput = (e) => saveSettings({ tileSize: +e.target.value });
    return;
  }

  if (section === 'library') {
    const days = state.trashDays || 30;
    view.innerHTML = `<div class="cards">
      <div class="card">
        <h2>Browsing</h2>
        <label class="field"><span>Open Picturd on</span><select id="startPage">${[['timeline', 'Timeline'], ['albums', 'Albums'], ['favorites', 'Favorites'], ['videos', 'Videos']].map(([v, l]) => `<option value="${v}" ${(s.startPage || 'timeline') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        ${toggleHtml('timelineDrives', 'Show drive items in the timeline', 'Off: the timeline only shows your uploads. Drives stay in the sidebar.', s.timelineDrives !== false)}
        ${toggleHtml('autoplay', 'Play videos automatically', 'Start playing when you open a video.', s.autoplay !== false)}
      </div>
      <div class="card">
        <h2>Deleting</h2>
        ${toggleHtml('confirmDelete', 'Ask before moving to the trash', 'Off: delete right away and use Undo if you change your mind.', !!s.confirmDelete)}
        <div class="trash-row">${ICON.trash}<div><b>${me.stats.trash ? plural(me.stats.trash, 'item') : 'Nothing'} in the trash</b><small>${me.stats.trash ? `${fmtSize(me.stats.trash_bytes)} · ` : ''}Items are removed for good after ${days} days.</small></div><a class="btn" href="#/trash">Open trash</a></div>
      </div></div>`;
    inSettings(section);
    $('#startPage').onchange = (e) => { saveSettings({ startPage: e.target.value }); toast('Saved'); };
    $$('[data-setting]').forEach((i) => (i.onchange = () => { saveSettings({ [i.dataset.setting]: i.checked }); toast('Saved'); }));
    return;
  }

  if (section === 'security') {
    const { sessions } = await api('/api/me/sessions');
    if (token !== state.route) return;
    const others = sessions.filter((x) => !x.current).length;
    view.innerHTML = `<div class="cards">
      <form class="card" id="pwForm">
        <h2>Change password</h2>
        <label class="field"><span>Current password</span><input name="current_password" type="password" autocomplete="current-password" required></label>
        <div class="two">
          <label class="field"><span>New password</span><input name="new_password" type="password" autocomplete="new-password" minlength="8" required></label>
          <label class="field"><span>Repeat new password</span><input name="repeat" type="password" autocomplete="new-password" minlength="8" required></label>
        </div>
        <p class="muted small">At least 8 characters. Changing it signs you out on your other devices.</p>
        <div class="form-error" id="pwError" hidden></div>
        <div class="row"><button class="btn primary">Update password</button></div>
      </form>
      <div class="card">
        <div class="card-head"><h2>Signed-in devices</h2>${others ? `<button class="btn ghost" id="signOutOthers">Sign out ${others === 1 ? 'the other device' : `all ${others} others`}</button>` : ''}</div>
        <div class="devices">${sessions.map((x) => `<div class="device" data-id="${x.id}"><div class="dev-icon">${/iPhone|Android/.test(x.user_agent || '') ? '📱' : '💻'}</div>
          <div class="info"><b>${esc(deviceName(x.user_agent))}${x.current ? '<span class="tag">This device</span>' : ''}</b><small>Signed in ${timeAgo(x.created_at)} · stays signed in until ${fmtLong.format(new Date(x.expires_at))}</small></div>
          ${x.current ? '' : '<button class="btn danger-ghost" data-act="end">Sign out</button>'}</div>`).join('')}</div>
      </div></div>`;
    inSettings(section);
    $('#pwForm').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target, err = $('#pwError');
      err.hidden = true;
      if (f.new_password.value !== f.repeat.value) { err.textContent = 'The new passwords don\'t match'; err.hidden = false; return; }
      try {
        await api('/api/me', { method: 'PATCH', body: { current_password: f.current_password.value, new_password: f.new_password.value } });
        toast('Password updated. Other devices were signed out.'); renderSettings('security');
      } catch (ex) { err.textContent = ex.message; err.hidden = false; }
    };
    const so = $('#signOutOthers');
    if (so) so.onclick = async () => { await api('/api/me/sessions/sign-out-others', { method: 'POST' }); toast('Signed out other devices'); renderSettings('security'); };
    $('.devices').onclick = async (e) => {
      const b = e.target.closest('[data-act="end"]'); if (!b) return;
      await api(`/api/me/sessions/${b.closest('.device').dataset.id}`, { method: 'DELETE' });
      toast('Device signed out'); renderSettings('security');
    };
    return;
  }

  if (section === 'server') {
    const srv = await api('/api/server');
    if (token !== state.route) return;
    const used = srv.disk ? srv.disk.total - srv.disk.free : 0;
    const pct = srv.disk ? Math.round((used / srv.disk.total) * 100) : 0;
    const row = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
    // Proxy headers from an address Picturd doesn't trust, or HTTPS in the browser that the server
    // doesn't see: sign-ins share one rate limit and cookies aren't Secure.
    const px = srv.proxy || {};
    const proxyIssue = px.untrusted || (location.protocol === 'https:' && !px.secure);
    const proxyText = proxyIssue
      ? `<span class="warn-text">Not trusted${px.untrusted ? ` (requests come through ${esc(px.untrusted.from)})` : ''}</span>`
      : px.trusted_at ? 'Trusted' + (px.setting ? '' : ' <small class="muted">(local network, the default)</small>') : (px.setting ? 'Set' : 'None seen') ;
    view.innerHTML = `<div class="cards">
      ${proxyIssue ? `<div class="card proxy-warn"><h2>Your reverse proxy isn't trusted</h2>
        <p>Picturd is reached through a proxy${px.untrusted ? ` at <code>${esc(px.untrusted.from)}</code>` : ''} that it doesn't trust, so it can't see who is signing in or that the connection is HTTPS. Everyone shares one sign-in limit (10 wrong passwords from anyone lock everybody out for 15 minutes), and the sign-in cookie isn't marked secure.</p>
        <p class="muted small">Fix: set <code>TRUST_PROXY</code> in your Portainer stack to the proxy's address${px.untrusted ? ` (<code>${esc(String(px.untrusted.from).replace(/^::ffff:/, ''))}</code>)` : ''} or to <code>1</code> if Picturd is only reachable through it, then update the stack.${px.setting ? ` It is set to <code>${esc(px.setting)}</code> now.` : ''}</p></div>` : ''}
      <div class="card">
        <div class="card-head"><h2>Picturd ${esc(srv.version)}</h2><a class="btn ghost" href="https://github.com/zacadieux/Picturd/blob/main/CHANGELOG.md" target="_blank" rel="noopener">What's new</a></div>
        <div id="updateBox" class="update-box"><p class="muted small">Checking for updates…</p></div>
        <div class="stat-row">
          <div class="stat"><b>${srv.users.toLocaleString()}</b><small>Users</small></div>
          <div class="stat"><b>${srv.uploads.toLocaleString()}</b><small>Uploaded items</small></div>
          <div class="stat"><b>${srv.drive_items.toLocaleString()}</b><small>Drive items</small></div>
          <div class="stat"><b>${fmtSize(srv.upload_bytes)}</b><small>Uploads size</small></div>
        </div>
      </div>
      ${srv.disk ? `<div class="card"><h2>Storage</h2>
        <div class="disk"><i style="width:${pct}%" class="${pct > 90 ? 'full' : ''}"></i></div>
        <p class="muted small">${fmtSize(srv.disk.free)} free of ${fmtSize(srv.disk.total)} on the data volume (${pct}% used). The database is ${fmtSize(srv.db_bytes || 0)}.</p></div>` : ''}
      <div class="card"><h2>Configuration</h2><dl class="kv">
        ${row('Data folder', `<code>${esc(srv.data_dir)}</code>`)}
        ${row('Drives folder', srv.drive_roots.map((r) => `<code>${esc(r)}</code>`).join(' '))}
        ${row('Trash kept for', `${srv.trash_days} days <small class="muted">(TRASH_DAYS)</small>`)}
        ${row('Largest upload', `${(srv.max_upload_mb / 1024).toFixed(srv.max_upload_mb % 1024 ? 1 : 0)} GB <small class="muted">(MAX_UPLOAD_MB)</small>`)}
        ${row('Reverse proxy', `${proxyText} <small class="muted">(TRUST_PROXY${px.setting ? `=${esc(px.setting)}` : ''})</small>`)}
        ${row('Node.js', esc(srv.node))}
      </dl><p class="muted small">These come from the container's environment variables. Change them in your Portainer stack, then update the stack.</p></div>
      <div class="card" id="backupCard"><h2>Database backups</h2><p class="muted small">Loading…</p></div>
      <div class="card" id="checkCard"><h2>Check library</h2><p class="muted small">Loading…</p></div>
      </div>`;
    inSettings(section);
    loadUpdateBox(token);
    loadBackups(token);
    loadLibraryCheck(token);
  }
}

// ---------- Database backups (Settings > Server) ----------
async function loadBackups(token, st) {
  try { st ??= await api('/api/backups'); } catch (e) { st = { error: e.message }; }
  const card = $('#backupCard'); if (token !== state.route || !card) return;
  if (st.error) { card.innerHTML = `<h2>Database backups</h2><p class="form-error">${esc(st.error)}</p>`; return; }
  const last = st.last, newest = st.files[0];
  const files = st.files.map((f) => `<li><a href="/api/backups/${encodeURIComponent(f.name)}" download>${esc(fmtViewerShort.format(parseLocal(f.date)))}</a><small class="muted">${fmtSize(f.size)}</small></li>`).join('');
  card.innerHTML = `<div class="card-head"><h2>Database backups</h2><button class="btn ghost" id="backupNow" ${st.running ? 'disabled' : ''}>${st.running ? 'Backing up…' : 'Back up now'}</button></div>
    <p>${!st.enabled ? 'Nightly backups are off (PICTURD_BACKUPS=off).'
      : newest ? `Last backup ${timeAgo(newest.at)}. A new one is made every night at ${String(st.hour).padStart(2, '0')}:00 and the newest ${st.keep} are kept.`
      : `The first backup runs within a few minutes, then every night at ${String(st.hour).padStart(2, '0')}:00.`}</p>
    ${last?.error ? `<p class="form-error">The last backup didn't work: ${esc(last.error)}</p>` : ''}
    ${files ? `<ul class="backup-list">${files}</ul>` : ''}
    <p class="muted small">Backups hold accounts, albums, favorites, shares and what's indexed where, not the photos and videos themselves: back those up with your disks. They are saved in <code>${esc(st.dir)}</code> (PICTURD_BACKUP_DIR; another disk is safer). To restore one, stop Picturd, replace <code>picturd.db</code> in the data folder with the backup, delete <code>picturd.db-wal</code> and <code>picturd.db-shm</code>, and start it again.</p>`;
  $('#backupNow').onclick = async (e) => {
    e.target.disabled = true; e.target.textContent = 'Backing up…';
    try { const r = await api('/api/backups', { method: 'POST' }); toast('Backup saved'); loadBackups(token, r); }
    catch (ex) { toast(ex.message); loadBackups(token); }
  };
}

// ---------- Check library (Settings > Server) ----------
let checkPoll = null;
async function loadLibraryCheck(token, j) {
  clearTimeout(checkPoll);
  try { j ??= await api('/api/library-check'); } catch (e) { j = { state: 'failed', error: e.message }; }
  const card = $('#checkCard'); if (token !== state.route || !card) return;
  const running = j.state === 'running';
  const pct = j.total ? Math.round((j.checked / j.total) * 100) : 0;
  let html = `<div class="card-head"><h2>Check library</h2><button class="btn ghost" id="checkNow" ${running ? 'disabled' : ''}>${running ? 'Checking…' : j.state === 'idle' ? 'Check library' : 'Check again'}</button></div>`;
  if (j.state === 'idle') html += '<p class="muted small">Looks at every photo and video: makes missing thumbnails again, and lists uploads whose original file is gone (after moving disks or restoring a backup, say). Safe to run any time.</p>';
  else if (running) html += `<p>Checked ${j.checked.toLocaleString()} of ${j.total.toLocaleString()} items${j.rebuilt ? `, ${plural(j.rebuilt, 'thumbnail')} made again` : ''}…</p><div class="disk"><i style="width:${pct}%"></i></div>`;
  else if (j.state === 'failed') html += `<p class="form-error">The check stopped: ${esc(j.error || 'unknown error')}</p>`;
  else {
    const ok = !j.missing_count && !j.rebuild_failed && !j.drive_missing && !j.drives_offline.length;
    html += `<p>${ok && !j.rebuilt ? `<b>All ${plural(j.checked, 'item')} are fine.</b>` : `Checked ${plural(j.checked, 'item')} ${timeAgo(j.finished_at)}.`}</p><ul class="check-list">
      ${j.rebuilt ? `<li class="ok">Made ${plural(j.rebuilt, 'missing thumbnail')} again.</li>` : ''}
      ${j.rebuild_failed ? `<li class="warn-text">${plural(j.rebuild_failed, 'thumbnail')} couldn't be made (the file may be damaged; the server log names them).</li>` : ''}
      ${j.missing_count ? `<li class="warn-text">${plural(j.missing_count, 'upload')} ${j.missing_count === 1 ? 'has' : 'have'} lost ${j.missing_count === 1 ? 'its' : 'their'} original file.</li>` : ''}
      ${j.drive_missing ? `<li>${plural(j.drive_missing, 'item')} on drives ${j.drive_missing === 1 ? 'is' : 'are'} gone from the drive. The drive's next scan takes ${j.drive_missing === 1 ? 'it' : 'them'} out.</li>` : ''}
      ${j.drives_offline.map((d) => `<li class="warn-text">The drive "${esc(d.name)}" isn't mounted (<code>${esc(d.path)}</code>), so its ${plural(d.items, 'item')} weren't checked.</li>`).join('')}
    </ul>`;
    if (j.missing_count) {
      const open = j.missing.filter((m) => !m.in_trash).length;
      html += `<details class="missing"><summary>Show ${j.missing_count > j.missing.length ? `the first ${j.missing.length}` : 'them'}</summary><ul>${j.missing.map((m) => `<li>${esc(m.name)} <small class="muted">${esc(m.owner || '')} · ${esc(fmtViewerShort.format(parseLocal(m.taken_at)))}${m.in_trash ? ' · in the trash' : ''}</small></li>`).join('')}</ul></details>
        ${open ? `<div class="row"><button class="btn ghost" id="checkTrash">Move ${j.missing_count === j.missing.length ? 'them' : 'all'} to the trash</button></div><p class="muted small">If the files are only on a disk that isn't mounted right now, mount it and check again instead. In the trash they can still be restored for ${state.trashDays || 30} days.</p>` : ''}`;
    }
  }
  card.innerHTML = html;
  $('#checkNow').onclick = async () => { try { loadLibraryCheck(token, await api('/api/library-check', { method: 'POST' })); } catch (e) { toast(e.message); } };
  const tr = $('#checkTrash');
  if (tr) tr.onclick = async () => {
    if (!(await confirmModal(`Move ${plural(j.missing_count, 'item')} to the trash?`, "Their original files are already gone, so they can't be shown or downloaded. Each goes to its owner's trash, where it can be restored until the trash is emptied.", 'Move to trash'))) return;
    try { const r = await api('/api/library-check/trash', { method: 'POST' }); state.trashDays = r.trash_days; toast(`Moved ${plural(r.count, 'item')} to the trash`); loadStats(); loadLibraryCheck(token, r.check); }
    catch (e) { toast(e.message); }
  };
  if (running) checkPoll = setTimeout(() => loadLibraryCheck(token), 1000);
}

// ---------- Built-in updater (Settings > Server) ----------
// The server checks a small latest.json every few hours. When a newer version is out, admins see
// it here with its notes and can install it with one click; the page reloads on the new version.
let updatePoll = null;
async function loadUpdateBox(token, force) {
  clearTimeout(updatePoll);
  let u;
  try { u = await api(force ? '/api/update/check' : '/api/update', force ? { method: 'POST' } : {}); }
  catch (e) { if (token === state.route && $('#updateBox')) $('#updateBox').innerHTML = `<p class="muted small">Couldn't check for updates: ${esc(e.message)}</p>`; return; }
  if (token !== state.route || !$('#updateBox')) return;
  if (!force && u.enabled && !u.checked_at) return loadUpdateBox(token, true); // the server hasn't checked yet since it started
  renderUpdateBox(u, token);
}

function renderUpdateBox(u, token) {
  const box = $('#updateBox'); if (!box) return;
  const job = u.job || { state: 'idle' };
  const v = u.latest?.version;
  const busy = job.state === 'pulling' || job.state === 'restarting';
  const notes = u.latest?.notes ? `<div class="update-notes">${esc(u.latest.notes)}</div>` : '';
  const how = {
    'no-docker': `To update with one click, give Picturd access to Docker: add <code>- /var/run/docker.sock:/var/run/docker.sock</code> under <code>volumes:</code> in your Portainer stack and update the stack once. This lets Picturd admins manage Docker on this machine. Until then, update in Portainer: open the stack, then <b>Update the stack</b> with <b>Re-pull image</b> turned on.`,
  }[u.apply?.reason] || esc(u.apply?.detail || 'Update the stack in Portainer with Re-pull image turned on.');
  let html = '';
  if (job.state === 'pulling') {
    const pct = job.total ? Math.min(100, Math.round((job.current / job.total) * 100)) : 0;
    html = `<p><b>Downloading Picturd ${esc(v || '')}…</b> ${job.total ? `${fmtSize(job.current)} of ${fmtSize(job.total)}` : ''}</p><div class="disk"><i style="width:${pct}%"></i></div>`;
  } else if (job.state === 'restarting') {
    html = `<p><b>Restarting on the new version…</b></p><p class="muted small">This page reloads by itself when Picturd is back, usually within a minute.</p>`;
  } else if (!u.enabled) {
    html = `<p class="muted small">Update checks are off (PICTURD_UPDATE_URL).</p>`;
  } else if (u.available) {
    html = `<div class="update-head"><span class="tag">New</span><b>Picturd ${esc(v)} is available</b></div>${notes}
      ${u.apply?.method ? '' : `<p class="muted small">${how}</p>`}
      <div class="row">${u.apply?.method ? '<button class="btn primary" id="updateNow">Update now</button>' : ''}<button class="btn ghost" id="updateCheck">Check again</button></div>`;
  } else {
    html = `<div class="row update-row"><span class="muted small">${u.error ? `Couldn't check for updates: ${esc(u.error)}` : `You're on the newest version. Checked ${timeAgo(u.checked_at)}.`}</span><button class="btn ghost" id="updateCheck">Check for updates</button></div>`;
  }
  if (job.state === 'failed') html += `<p class="form-error">The update didn't work: ${esc(job.message)}</p>`;
  if (job.state === 'current') html += `<p class="muted small">${esc(job.message)}</p>`;
  const last = u.last;
  if (!busy && last?.state === 'failed') html += `<p class="form-error">The last update didn't work, so Picturd went back to ${esc(last.from || u.current)}: ${esc(last.error || 'unknown error')}</p>`;
  else if (!busy && ['done', 'running'].includes(last?.state) && last.from && last.from !== u.current) html += `<p class="muted small">Updated from ${esc(last.from)} ${timeAgo(last.at)}.</p>`;
  box.innerHTML = html;

  const check = $('#updateCheck');
  if (check) check.onclick = () => { check.disabled = true; check.textContent = 'Checking…'; loadUpdateBox(token, true); };
  const now = $('#updateNow');
  if (now) now.onclick = async () => {
    if (!(await confirmModal(`Update to Picturd ${v}?`, 'Picturd downloads the new version, then restarts on it. Uploads and scans in progress stop for about a minute. If the new version doesn\'t start, Picturd goes back to this one.', 'Update now'))) return;
    now.disabled = true;
    try { renderUpdateBox(await api('/api/update/apply', { method: 'POST' }), token); }
    catch (e) { toast(e.message); now.disabled = false; return; }
    followUpdate(u.current, token);
  };
  if (busy) followUpdate(u.current, token);
}

// Polls while an update downloads and restarts the server. Reloads once a new version answers.
let updateFollowing = false;
function followUpdate(fromVersion, token) {
  if (updateFollowing) return;
  updateFollowing = true;
  let sawDown = false;
  const started = Date.now();
  const tick = async () => {
    let u = null;
    try { u = await api('/api/update'); } catch { sawDown = true; }
    if (u && u.current !== fromVersion) { location.reload(); return; }
    if (u && token === state.route) renderUpdateBox(u, Symbol('quiet'));
    const busy = !u || ['pulling', 'restarting'].includes(u.job?.state);
    if ((u && sawDown) || (!busy && u) || Date.now() - started > 5 * 60e3) {
      updateFollowing = false;
      if (u && token === state.route) renderUpdateBox(u, token);
      else if (!u && $('#updateBox')) $('#updateBox').innerHTML = '<p class="form-error">Picturd hasn\'t come back yet. Check the stack in Portainer.</p>';
      return;
    }
    updatePoll = setTimeout(tick, 2000);
  };
  updatePoll = setTimeout(tick, 1500);
}

// Admins hear about a new version once, wherever they are in the app.
async function announceUpdate() {
  if (!state.user?.is_admin) return;
  try {
    const u = await api('/api/update');
    $('#serverLink').classList.toggle('has-update', !!u.available);
    if (!u.available || localStorage.getItem('picturd.updateSeen') === u.latest.version) return;
    localStorage.setItem('picturd.updateSeen', u.latest.version);
    if (!/^#\/settings\/server/.test(location.hash)) toast(`Picturd ${u.latest.version} is available`, { label: 'See', run: () => (location.hash = '#/settings/server') });
  } catch {}
}

// ---------- Users (admin) ----------
async function renderUsers() {
  const token = (state.route = Symbol());
  const [{ users }, { drives }] = await Promise.all([api('/api/users'), api('/api/drives')]);
  if (token !== state.route) return;
  const driveName = new Map(drives.map((d) => [d.id, d.name]));
  view.innerHTML = `<div class="page-head"><h1>Users</h1><div class="sub">${plural(users.length, 'account')} · each has a private library</div>
      <div class="actions"><button class="btn primary" id="addUser">${ICON.plus}Add user</button></div></div>
    <div class="cards"><div class="card user-list">
      ${users.map((u) => `<div class="user-row" data-id="${u.id}">${avatarHtml(u)}
        <div class="info"><b>${esc(u.display_name)}</b>${u.is_admin ? '<span class="tag">Admin</span>' : ''}${u.id === state.user.id ? '<span class="tag" style="background:var(--panel-2);color:var(--muted)">You</span>' : ''}
          <small>@${esc(u.username)} · ${plural(u.stats.photos, 'photo')}, ${plural(u.stats.videos, 'video')} · ${fmtSize(u.stats.bytes)}</small>
          <small>${ICON.drive.replace('<svg', '<svg style="width:13px;height:13px;vertical-align:-2px"')} ${u.drive_ids.length ? u.drive_ids.map((id) => esc(driveName.get(id))).join(', ') : 'No drives'}</small></div>
        ${drives.length ? '<button class="btn ghost" data-act="drives">Drive access</button>' : ''}
        <button class="btn ghost" data-act="password">Reset password</button>
        ${u.id === state.user.id ? '' : `<button class="btn ghost" data-act="admin">${u.is_admin ? 'Remove admin' : 'Make admin'}</button><button class="btn danger-ghost" data-act="delete">Delete</button>`}
      </div>`).join('')}
    </div></div>`;
  inSettings('users');
  $('#addUser').onclick = addUserModal;
  $('.user-list').onclick = async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const u = users.find((x) => x.id === +b.closest('.user-row').dataset.id);
    try {
      if (b.dataset.act === 'drives') {
        const picked = await checklistModal(`Drives ${u.display_name} can see`, drives.map((d) => ({ id: d.id, label: d.name, sub: d.path, checked: u.drive_ids.includes(d.id) })), 'Items on these drives appear in their timeline, search and albums. They can view and favorite them, but not delete or edit them.');
        if (!picked) return;
        await api(`/api/users/${u.id}/drives`, { method: 'PUT', body: { source_ids: picked } });
        toast('Drive access updated'); renderUsers();
        if (u.id === state.user.id) loadDriveNav();
      } else if (b.dataset.act === 'password') {
        const pw = await promptModal(`New password for ${u.display_name}`, 'At least 8 characters', '', 'password');
        if (!pw) return;
        await api(`/api/users/${u.id}`, { method: 'PATCH', body: { password: pw } });
        toast(`Password changed${u.id === state.user.id ? '' : `. ${u.display_name} was signed out everywhere`}`);
      } else if (b.dataset.act === 'admin') {
        await api(`/api/users/${u.id}`, { method: 'PATCH', body: { is_admin: !u.is_admin } });
        renderUsers();
      } else if (b.dataset.act === 'delete') {
        if (!(await confirmModal(`Delete ${u.display_name}'s account?`, `This permanently deletes their ${plural(u.stats.photos + u.stats.videos, 'item')} (${fmtSize(u.stats.bytes)}) and albums from the server.`, 'Delete account'))) return;
        await api(`/api/users/${u.id}`, { method: 'DELETE' });
        toast('Account deleted'); renderUsers();
      }
    } catch (ex) { toast(ex.message); }
  };
}
async function addUserModal() {
  const { drives } = await api('/api/drives').catch(() => ({ drives: [] }));
  const body = $('#modalBody');
  body.innerHTML = `<h2>Add user</h2><form>
    <label class="field"><span>Name</span><input name="display_name" maxlength="60" required></label>
    <label class="field"><span>Username</span><input name="username" required autocapitalize="none" spellcheck="false" pattern="[A-Za-z0-9][A-Za-z0-9._\\-]{1,31}" title="2 to 32 letters, numbers, dots, dashes or underscores"></label>
    <label class="field"><span>Password</span><input name="password" type="password" autocomplete="new-password" minlength="8" required></label>
    <label class="check-field"><input type="checkbox" name="is_admin"> Admin (can manage users and drives)</label>
    ${drives.length ? `<div class="field"><span>Drive access</span></div><div class="checks">${drives.map((d) => `<label><input type="checkbox" name="drive" value="${d.id}">${ICON.drive}<span>${esc(d.name)}</span></label>`).join('')}</div>` : ''}
    <div class="form-error" hidden></div>
    <div class="row"><button class="btn ghost" type="button" data-cancel>Cancel</button><button class="btn primary">Create account</button></div></form>`;
  openModal(); $('input', body).focus();
  $('[data-cancel]', body).onclick = closeModal;
  $('form', body).onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      const nu = await api('/api/users', { method: 'POST', body: { display_name: f.display_name.value, username: f.username.value, password: f.password.value, is_admin: f.is_admin.checked } });
      const driveIds = $$('input[name=drive]:checked', body).map((c) => +c.value);
      if (driveIds.length) await api(`/api/users/${nu.id}/drives`, { method: 'PUT', body: { source_ids: driveIds } });
      closeModal(); toast(`Created ${f.display_name.value}'s account`); renderUsers();
    } catch (ex) { const er = $('.form-error', body); er.textContent = ex.message; er.hidden = false; }
  };
}

// ---------- Drives (admin) ----------
const INTERVAL_LABELS = [[0, 'Manual only'], [15, 'Every 15 minutes'], [60, 'Every hour'], [360, 'Every 6 hours'], [1440, 'Daily'], [10080, 'Weekly']];
const AUTO_ALBUM_LABELS = [['', "Don't add to albums"], ['drive', 'One album for the whole drive'], ['folders', 'One album per top-level folder']];
const AUTO_ALBUM_HINTS = { '': 'Photos still show in Photos and under the drive in the sidebar.', drive: 'Everyone who can see the drive gets an album named after it. New files join it after each scan.', folders: 'Each top-level folder becomes its own album, for everyone who can see the drive. New files join after each scan.' };
const intervalLabel = (m) => (INTERVAL_LABELS.find(([v]) => v === m) || [0, `Every ${m} min`])[1];
function timeAgo(iso) {
  if (!iso) return 'never';
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}
let drivesPoll;
async function renderDrives() {
  const token = (state.route = Symbol());
  clearTimeout(drivesPoll);
  const [{ drives, roots }, { users }] = await Promise.all([api('/api/drives'), api('/api/users')]);
  if (token !== state.route) return;
  const userById = new Map(users.map((u) => [u.id, u]));
  const statusClass = (st) => (!st ? '' : st.startsWith('error') ? 'err' : st.startsWith('warning') || st.startsWith('stopped') ? 'warn' : '');
  view.innerHTML = `<div class="page-head"><h1>Drives</h1><div class="sub">Folders Picturd indexes in place. Files stay where they are. Admins can delete drive files through the trash on drives mounted writable.</div>
      <div class="actions"><button class="btn primary" id="addDrive">${ICON.plus}Add drive</button></div></div>
    <div class="cards">
      ${drives.map((d) => {
        const busy = d.scan;
        const dot = busy ? 'busy' : !d.enabled ? '' : d.online ? 'on' : 'off';
        const state_ = busy ? (busy.state === 'queued' ? 'Waiting to scan…' : busy.state === 'stopping' ? 'Stopping… keeping what was indexed so far' : `Scanning… ${busy.found.toLocaleString()} found, ${busy.added} new${busy.updated ? `, ${busy.updated} updated` : ''}${busy.current ? ` · ${esc(busy.current)}` : ''}`)
          : !d.enabled ? 'Disabled: hidden from everyone and not scanned' : !d.online ? 'Folder not found. Check that the drive is mounted into the container.' : '';
        return `<div class="card drive-card" data-id="${d.id}">
          <div class="drive-top"><div class="drive-icon">${ICON.drive}</div>
            <div class="info"><b>${esc(d.name)}</b><code>${esc(d.path)}</code></div>
            <div class="drive-actions">
              ${busy ? `<button class="btn danger-ghost" data-act="stop" ${busy.state === 'stopping' ? 'disabled' : ''}>${ICON.stop}${busy.state === 'queued' ? 'Cancel' : 'Stop scan'}</button>`
                : `<button class="btn" data-act="scan" ${!d.enabled ? 'disabled' : ''}>${ICON.scan}Scan now</button>`}
              <button class="btn ghost" data-act="edit">Edit</button>
            </div></div>
          <div class="drive-meta"><span><i class="dot ${dot}"></i>${busy ? 'Scanning' : !d.enabled ? 'Disabled' : d.online ? 'Online' : 'Offline'}</span>
            <span>${plural(d.photos, 'photo')} · ${plural(d.videos, 'video')} · ${fmtSize(d.bytes)}</span>
            <span>Rescan: ${intervalLabel(d.scan_interval_min)}</span>${d.auto_album ? `<span>Albums: ${d.auto_album === 'drive' ? 'one for the drive' : 'one per folder'}</span>` : ''}${d.allow_uploads ? `<span${d.online && !d.writable ? ' style="color:var(--danger)" title="Mounted read-only: remove :ro in the stack"' : ''}>Uploads: ${d.online && !d.writable ? 'read-only mount' : 'on'}</span>` : ''}<span>Last scan: ${timeAgo(d.last_scan_at)}</span></div>
          ${state_ ? `<div class="drive-status ${busy ? '' : 'warn'}">${state_}</div>` : d.last_scan_status ? `<div class="drive-status ${statusClass(d.last_scan_status)}">${esc(d.last_scan_status.replace(/^(ok|stopped): /, ''))}</div>` : ''}
          <div class="chips"><span class="muted small" style="margin-right:4px">Access:</span>${d.user_ids.length ? d.user_ids.map((id) => userById.get(id)).filter(Boolean).map((u) => `<span class="chip-user">${avatarHtml(u)}${esc(u.display_name)}</span>`).join('') : '<span class="muted small">Nobody yet</span>'}</div>
        </div>`;
      }).join('') || `<div class="card help-box"><h2>No drives yet</h2>
        Mount a folder or disk into the container under <code>${esc(roots[0])}</code>, for example <code>/mnt/photos:${esc(roots[0])}/photos</code> in your stack or compose file. Then click <b>Add drive</b>, pick the folder and choose who can see it.
        Picturd reads the files where they are, makes thumbnails, and rescans on a schedule to pick up new, changed and deleted files.</div>`}
    </div>`;
  inSettings('drives');
  $('#addDrive').onclick = () => driveModal(null, users, roots);
  view.querySelector('.cards').onclick = async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const d = drives.find((x) => x.id === +b.closest('.drive-card').dataset.id);
    try {
      if (b.dataset.act === 'scan') { await api(`/api/drives/${d.id}/scan`, { method: 'POST' }); renderDrives(); }
      if (b.dataset.act === 'stop') { b.disabled = true; await api(`/api/drives/${d.id}/scan/stop`, { method: 'POST' }); toast('Stopping the scan. Everything indexed so far is kept.'); renderDrives(); loadDriveNav(); }
      if (b.dataset.act === 'edit') driveModal(d, users, roots);
    } catch (ex) { toast(ex.message); }
  };
  // Refresh while a scan runs.
  if (drives.some((d) => d.scan)) drivesPoll = setTimeout(() => { if (token === state.route) { renderDrives(); loadDriveNav(); } }, 2000);
}

async function driveModal(d, users, roots) {
  const body = $('#modalBody');
  let folder = d?.path || '';
  body.innerHTML = `<h2>${d ? 'Edit drive' : 'Add drive'}</h2><form>
    ${d ? `<div class="field"><span>Folder</span><code class="muted small">${esc(d.path)}</code></div>` : `<div class="field"><span>Folder</span></div><div class="picker" id="picker"></div>`}
    <label class="field"><span>Name</span><input name="name" maxlength="80" value="${esc(d?.name || '')}" placeholder="e.g. Family photos" required></label>
    <label class="field"><span>Rescan</span><select name="interval">${INTERVAL_LABELS.map(([v, l]) => `<option value="${v}" ${(d ? d.scan_interval_min : 360) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="field"><span>Albums</span><select name="auto_album">${AUTO_ALBUM_LABELS.map(([v, l]) => `<option value="${v}" ${(d?.auto_album || '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <p class="hint" id="autoAlbumHint">${AUTO_ALBUM_HINTS[d?.auto_album || '']}</p>
    <label class="check-field" style="margin-bottom:4px"><input type="checkbox" name="allow_uploads" ${d?.allow_uploads ? 'checked' : ''}> Allow uploads to this drive</label>
    <p class="hint" style="margin:0 0 14px 28px">${d && d.online && !d.writable ? `<span style="color:var(--danger)">This folder is mounted read-only, so uploads will fail.</span> In the stack, remove <code>:ro</code> from its line under <code>volumes:</code> (for example <code>- /mnt:/drives/mnt</code>) and click <b>Update the stack</b>.` : 'People who can see the drive can upload into its "Picturd uploads" folder. The folder must not be mounted read-only (<code>:ro</code>).'}</p>
    <div class="field"><span>Who can see it</span></div>
    <div class="checks">${users.map((u) => `<label><input type="checkbox" name="user" value="${u.id}" ${d ? (d.user_ids.includes(u.id) ? 'checked' : '') : 'checked'}>${avatarHtml(u)}<span>${esc(u.display_name)} <small class="muted">@${esc(u.username)}</small></span></label>`).join('')}</div>
    ${d ? `<label class="check-field"><input type="checkbox" name="enabled" ${d.enabled ? 'checked' : ''}> Enabled (uncheck to hide it from everyone and stop scanning)</label>` : ''}
    <div class="form-error" hidden></div>
    <div class="row">${d ? '<button class="btn danger-ghost" type="button" data-remove style="margin-right:auto">Remove</button>' : ''}<button class="btn ghost" type="button" data-cancel>Cancel</button><button class="btn primary">${d ? 'Save' : 'Add and scan'}</button></div></form>`;
  openModal();
  const form = $('form', body), err = $('.form-error', body);
  const showErr = (m) => { err.textContent = m; err.hidden = false; };
  $('[data-cancel]', body).onclick = closeModal;
  form.auto_album.onchange = () => {
    let h = AUTO_ALBUM_HINTS[form.auto_album.value];
    if (d && d.auto_album && form.auto_album.value !== d.auto_album) h += ' Albums it already made are kept.';
    $('#autoAlbumHint', body).textContent = h;
  };

  // Folder picker: breadcrumbs, the folders inside, and the folder that will be added.
  async function browse(p) {
    const picker = $('#picker', body);
    try {
      const r = await api(`/api/drives/folders?path=${encodeURIComponent(p || '')}`);
      folder = r.path && !r.missing ? r.path : '';
      if (!form.name.dataset.touched) form.name.value = !folder || r.root ? '' : folder.split('/').filter(Boolean).pop() || '';
      const root = (r.roots || roots).find((x) => r.path && (r.path === x || r.path.startsWith(x + '/'))) || '';
      const parts = r.path ? r.path.slice(root.length).split('/').filter(Boolean) : [];
      const crumbs = r.path ? [`<button type="button" data-go="${esc(root)}">${ICON.drive}${esc(root)}</button>`,
        ...parts.map((name, i) => `<span class="sep">/</span>${i === parts.length - 1 ? `<b>${esc(name)}</b>` : `<button type="button" data-go="${esc(root + '/' + parts.slice(0, i + 1).join('/'))}">${esc(name)}</button>`}`)].join('')
        : '<span>Choose where to look</span>';
      const nothingMounted = r.missing || (r.root && !r.folders.length && !r.media);
      picker.innerHTML = `<div class="crumb">${r.parent != null ? `<button type="button" class="up" data-go="${esc(r.parent)}" title="Up one folder">←</button>` : ''}${crumbs}</div>
        ${nothingMounted ? mountHelp(root || roots[0]) : `<div class="list">${r.folders.map((f) => `<button type="button" data-go="${esc(f.path)}" ${f.exists === false ? 'disabled' : ''}>${ICON.folder}<span>${esc(f.name)}</span>${f.exists === false ? '<small class="muted">not mounted</small>' : '<small class="chev">›</small>'}</button>`).join('')
          || '<div class="empty-f">No folders inside. You can add this folder itself.</div>'}</div>`}
        ${folder && !nothingMounted ? `<div class="chosen">${ICON.check}<div><b>Add <code>${esc(folder)}</code></b><small>${r.media ? `${plural(r.media, 'photo or video', 'photos and videos')} directly in this folder, ` : ''}${r.folders.length ? `${plural(r.folders.length, 'sub-folder')}, all included. To add just one of them, open it above.` : 'No sub-folders.'}</small></div></div>` : ''}
        <div class="typed"><input type="text" placeholder="Or type a path, e.g. ${esc((roots[0] || '/drives') + '/nas/photos')}" spellcheck="false" autocapitalize="none"><button type="button" class="btn ghost" data-typed>Go</button></div>`;
      const cr = $('.crumb', picker); cr.scrollLeft = cr.scrollWidth; // keep the current folder in view
      err.hidden = true;
    } catch (ex) { showErr(ex.message); }
  }
  // Shown when the drives folder in the container is empty: Docker only exposes what's mounted.
  function mountHelp(root) {
    return `<div class="mount-help"><b>No drives are mounted yet</b>
      <p>Picturd runs in Docker, so it can only see folders you mount into the container under <code>${esc(root)}</code>. In Portainer, open the Picturd stack, add your folders under <code>volumes:</code>, and click <b>Update the stack</b>:</p>
      <pre>volumes:
  - picturd-data:/data
  - /mnt:${esc(root)}/mnt          # disks and NAS shares
  - /media:${esc(root)}/media      # USB drives
  # - /volume1/photo:${esc(root)}/photo   (Synology)</pre>
      <p class="muted small">The new stack file already includes the <code>/mnt</code> and <code>/media</code> lines. Then come back here and pick a folder.</p>
      <button type="button" class="btn" data-go="${esc(root)}">${ICON.scan}Check again</button></div>`;
  }
  if (!d) {
    $('#picker', body).onclick = (e) => {
      if (e.target.closest('[data-typed]')) { const v = $('.typed input', body).value.trim(); if (v) browse(v); return; }
      const b = e.target.closest('[data-go]'); if (b) browse(b.dataset.go);
    };
    $('#picker', body).addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.matches('.typed input')) { e.preventDefault(); const v = e.target.value.trim(); if (v) browse(v); }
    });
    form.name.addEventListener('input', () => (form.name.dataset.touched = '1'));
    browse(roots.length === 1 ? roots[0] : '');
  }
  const remove = $('[data-remove]', body);
  if (remove) remove.onclick = async () => {
    closeModal();
    if (!(await confirmModal(`Remove "${d.name}"?`, `Picturd forgets the ${plural(d.photos + d.videos, 'item')} it indexed and deletes their thumbnails. Favorites and album entries for them go too${d.auto_album ? ', along with the albums the drive made' : ''}. The files on the drive are not touched.`, 'Remove drive'))) return;
    try { await api(`/api/drives/${d.id}`, { method: 'DELETE' }); toast('Drive removed'); renderDrives(); loadDriveNav(); } catch (ex) { toast(ex.message); }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const body_ = { name: form.name.value, scan_interval_min: +form.interval.value, auto_album: form.auto_album.value || null, allow_uploads: form.allow_uploads.checked, user_ids: $$('input[name=user]:checked', form).map((c) => +c.value) };
    try {
      if (d) await api(`/api/drives/${d.id}`, { method: 'PATCH', body: { ...body_, enabled: form.enabled.checked } });
      else {
        if (!folder) return showErr('Pick a folder first: open it in the list above.');
        await api('/api/drives', { method: 'POST', body: { ...body_, path: folder } });
      }
      closeModal(); toast(d ? 'Drive saved' : 'Drive added. Scanning now.'); renderDrives(); loadDriveNav();
    } catch (ex) { showErr(ex.message); }
  };
}

function checklistModal(title, items, hint) {
  return new Promise((resolve) => {
    const body = $('#modalBody');
    body.innerHTML = `<h2>${esc(title)}</h2>${hint ? `<p class="hint" style="margin:0 0 14px">${esc(hint)}</p>` : ''}
      <div class="checks">${items.map((it) => `<label><input type="checkbox" value="${it.id}" ${it.checked ? 'checked' : ''}>${ICON.drive}<span>${esc(it.label)}${it.sub ? `<br><small class="muted">${esc(it.sub)}</small>` : ''}</span></label>`).join('')}</div>
      <div class="row"><button class="btn ghost" data-v="0">Cancel</button><button class="btn primary" data-v="1">Save</button></div>`;
    openModal();
    body.onclick = (e) => {
      const b = e.target.closest('[data-v]'); if (!b) return;
      const picked = $$('.checks input:checked', body).map((c) => +c.value);
      closeModal(); resolve(b.dataset.v === '1' ? picked : null);
    };
    modalEscape = () => { closeModal(); resolve(null); };
  });
}

// ---------- Modals ----------
let modalEscape = null;
function openModal() { $('#modal').hidden = false; }
function closeModal() { $('#modal').hidden = true; $('#modalBody').onclick = null; modalEscape = null; }
$('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') (modalEscape || closeModal)(); });
function confirmModal(title, text, okLabel = 'OK', cancelLabel = 'Cancel') {
  return new Promise((resolve) => {
    const body = $('#modalBody');
    body.innerHTML = `<h2>${esc(title)}</h2><p>${esc(text)}</p><div class="row"><button class="btn ghost" data-v="0">${esc(cancelLabel)}</button><button class="btn danger" data-v="1">${esc(okLabel)}</button></div>`;
    openModal(); $('[data-v="1"]', body).focus();
    body.onclick = (e) => { const b = e.target.closest('[data-v]'); if (b) { closeModal(); resolve(b.dataset.v === '1'); } };
    modalEscape = () => { closeModal(); resolve(false); };
  });
}
function promptModal(title, placeholder, value = '', type = 'text') {
  return new Promise((resolve) => {
    const body = $('#modalBody');
    body.innerHTML = `<h2>${esc(title)}</h2><form><label class="field"><input type="${type}" placeholder="${esc(placeholder)}" value="${esc(value)}" maxlength="200" ${type === 'password' ? 'minlength="8" autocomplete="new-password"' : ''} required></label>
      <div class="row"><button class="btn ghost" type="button" data-cancel>Cancel</button><button class="btn primary">Save</button></div></form>`;
    openModal();
    const input = $('input', body); input.focus(); input.select?.();
    $('form', body).onsubmit = (e) => { e.preventDefault(); closeModal(); resolve(input.value.trim()); };
    $('[data-cancel]', body).onclick = () => { closeModal(); resolve(null); };
    modalEscape = () => { closeModal(); resolve(null); };
  });
}
function showShortcuts() {
  $('#modalBody').innerHTML = `<h2>Keyboard shortcuts</h2><div class="keys">
    <kbd>/</kbd><span>Search</span><kbd>u</kbd><span>Upload</span><kbd>Shift</kbd><span>+ click to select a range</span><kbd>Esc</kbd><span>Close viewer or clear selection</span>
    <kbd>← →</kbd><span>Previous / next in viewer</span><kbd>Space</kbd><span>Play / pause video</span><kbd>i</kbd><span>Info panel</span><kbd>z</kbd><span>Zoom (or double-click, scroll, pinch)</span><kbd>s</kbd><span>Slideshow</span><kbd>Ctrl A</kbd><span>Select everything loaded</span><kbd>e</kbd><span>Edit photo</span><kbd>f</kbd><span>Favorite</span><kbd>Del</kbd><span>Move to trash</span><kbd>?</kbd><span>This list</span></div>
    <div class="row"><button class="btn primary" data-close>Done</button></div>`;
  openModal();
  $('[data-close]', $('#modalBody')).onclick = closeModal;
}

// ---------- Viewer ----------
const viewer = $('#viewer'), vImg = $('#viewerImg'), vVideo = $('#viewerVideo');
let vIndex = -1, vDirty = false;
function openViewer(id) {
  vIndex = state.photos.findIndex((p) => p.id === id);
  if (vIndex < 0) return;
  viewer.hidden = false; vDirty = false;
  document.body.style.overflow = 'hidden';
  if (localStorage.getItem('picturd.info') === '1') toggleInfo(true);
  history.pushState({ viewer: id }, '');
  showItem(); poke();
}
function stopVideo() { vVideo.pause(); vVideo.removeAttribute('src'); vVideo.load(); }
function closeViewer(fromRoute) {
  if (viewer.hidden) return;
  stopSlideshow(); resetZoom();
  viewer.hidden = true; vImg.removeAttribute('src'); stopVideo();
  document.body.style.overflow = '';
  if (!fromRoute && history.state?.viewer) history.back();
  if (vDirty && !fromRoute) { vDirty = false; route(); }
}
// Back button (or swipe back on a phone) closes the viewer. Stop the slideshow too, or it keeps running hidden.
window.addEventListener('popstate', () => {
  if (editorPop()) return;
  if (viewer.hidden || history.state?.viewer) return; // back from the editor to the viewer
  const dirty = vDirty; closeViewer(true);
  if (dirty) { vDirty = false; route(); }
});

function showItem() {
  const p = state.photos[vIndex]; if (!p) return;
  resetZoom();
  $('#vZoom').hidden = p.media_type === 'video';
  $('#vEdit').hidden = !editable(p);
  const isVideo = p.media_type === 'video';
  viewer.classList.toggle('video', isVideo);
  $('#vUnsupported').hidden = true;
  stopVideo();
  if (isVideo) {
    vImg.hidden = true; vVideo.hidden = false;
    vVideo.poster = `/media/preview/${p.id}?v=${p.v || ''}`;
    vVideo.src = `/media/original/${p.id}?v=${p.v || ''}`;
    if (state.user.settings?.autoplay !== false) vVideo.play().catch(() => {});
  } else {
    vVideo.hidden = true; vImg.hidden = false;
    vImg.src = `/media/thumb/${p.id}?v=${p.v || ''}`; // instant low-res, then the sharp preview
    const hi = new Image(); hi.src = `/media/preview/${p.id}?v=${p.v || ''}`;
    hi.onload = () => { if (state.photos[vIndex]?.id === p.id) vImg.src = hi.src; };
  }
  $('#vTitle').textContent = p.original_name;
  $('#vSub').textContent = (matchMedia('(max-width: 760px)').matches ? fmtViewerShort : fmtViewer).format(parseLocal(p.taken_at)) + (isVideo ? ` · ${fmtDur(p.duration)}` : '');
  $('#vCount').textContent = `${vIndex + 1} / ${state.next ? `${state.photos.length}+` : state.photos.length}`;
  $('#vFav').classList.toggle('on', p.favorite);
  $('#vDelete').hidden = !canDelete(p);
  $('#vRestore').hidden = !state.trashMode;
  $('#vFav').hidden = $('#vAlbum').hidden = !!state.trashMode;
  $('#vDelete').title = state.trashMode ? 'Delete forever' : 'Move to trash (Del)';
  $('#vDownload').href = $('#vUnsupportedDl').href = `/media/original/${p.id}?download=1`;
  $('#vPrev').disabled = vIndex === 0;
  $('#vNext').disabled = vIndex === state.photos.length - 1 && !state.next;
  [vIndex - 1, vIndex + 1].forEach((i) => { const n = state.photos[i]; if (n) new Image().src = `/media/preview/${n.id}?v=${n.v || ''}`; });
  if (vIndex > state.photos.length - 10 && state.next) loadMore();
  if (!$('#vInfoPanel').hidden) renderInfo(p);
  view.querySelector(`.tile[data-id="${p.id}"]`)?.scrollIntoView({ block: 'nearest' });
}
vVideo.addEventListener('ended', () => { if (slideshow) step(1); });
vVideo.addEventListener('error', () => { if (vVideo.getAttribute('src')) { vVideo.hidden = true; $('#vUnsupported').hidden = false; } });

async function step(d) {
  const n = vIndex + d;
  if (n < 0) return;
  if (n >= state.photos.length) { if (!state.next) return; await loadMore(); if (n >= state.photos.length) return; }
  vIndex = n; showItem();
}
function toggleInfo(force) {
  const panel = $('#vInfoPanel');
  const open = force ?? panel.hidden;
  panel.hidden = !open; viewer.classList.toggle('info-open', open);
  localStorage.setItem('picturd.info', open ? '1' : '0');
  if (open && state.photos[vIndex]) renderInfo(state.photos[vIndex]);
}
async function renderInfo(p) {
  const panel = $('#vInfoPanel');
  const full = await api(`/api/photos/${p.id}`).catch(() => p);
  if (state.photos[vIndex]?.id !== p.id) return;
  const d = parseLocal(full.taken_at);
  const src = { exif: 'from EXIF', metadata: 'from video metadata', manual: 'set manually', file: 'from file date' }[full.taken_at_source] || '';
  const camBits = [full.aperture && `ƒ/${full.aperture}`, full.exposure, full.focal_length && `${Math.round(full.focal_length)}mm`, full.iso && `ISO ${full.iso}`].filter(Boolean).join(' · ');
  const isVideo = full.media_type === 'video';
  panel.innerHTML = `<h3>Details</h3>
    <div class="item">${ICON.cal}<div><div class="k">${esc(fmtLong.format(d))}</div>
      <div class="v">${esc(fmtTime.format(d))} · ${src}${isMine(full) ? ' · <button class="edit-date" id="editDate">Edit</button>' : ''}</div></div></div>
    ${full.read_only ? `<div class="item">${ICON.drive}<div><div class="k">${esc(full.source_name || 'Drive')}</div><div class="v">${esc(full.rel_path || '')}${canDelete(full) ? '' : ' · read-only'}</div></div></div>` : ''}
    <div class="item">${isVideo ? ICON.film : ICON.img}<div><div class="k">${esc(full.original_name)}</div>
      <div class="v">${full.width}×${full.height}${isVideo ? ` · ${fmtDur(full.duration)}${full.video_codec ? ' · ' + esc(full.video_codec.toUpperCase()) : ''}` : ` · ${((full.width * full.height) / 1e6).toFixed(1)} MP`} · ${fmtSize(full.size)}</div></div></div>
    ${full.camera ? `<div class="item">${ICON.cam}<div><div class="k">${esc(full.camera)}</div><div class="v">${esc(full.lens ? full.lens + (camBits ? ' · ' : '') : '')}${esc(camBits)}</div></div></div>` : ''}
    ${full.latitude != null ? `<div class="item">${ICON.pin}<div><div class="k">${full.latitude.toFixed(5)}, ${full.longitude.toFixed(5)}</div>
      <div class="v"><a style="color:var(--accent)" target="_blank" rel="noopener noreferrer" href="https://www.openstreetmap.org/?mlat=${full.latitude}&mlon=${full.longitude}#map=15/${full.latitude}/${full.longitude}">Open map</a></div></div></div>` : ''}
    ${full.albums?.length ? `<div class="item">${ICON.folder}<div class="tags">${full.albums.map((a) => `<a href="#/album/${a.id}">${esc(a.name)}</a>`).join('')}</div></div>` : ''}
    ${state.album ? `<button class="btn" id="vCover">Use as album cover</button>` : ''}`;
  $('#vCover', panel)?.addEventListener('click', async () => { await api(`/api/albums/${state.album.id}`, { method: 'PATCH', body: { cover_photo_id: p.id } }); toast('Album cover updated'); });
  if ($('#editDate', panel)) $('#editDate', panel).onclick = async () => {
    const v = await promptModal('Date taken', '', full.taken_at.slice(0, 16), 'datetime-local');
    if (!v) return;
    const upd = await api(`/api/photos/${p.id}`, { method: 'PATCH', body: { taken_at: v } });
    Object.assign(p, upd); vDirty = true;
    showItem(); toast('Date updated. The timeline re-sorts when you close the viewer.');
  };
}
$('#vClose').onclick = () => closeViewer();
$('#vPrev').onclick = () => step(-1);
$('#vNext').onclick = () => step(1);
$('#vInfo').onclick = () => toggleInfo();
$('#vFav').onclick = async () => {
  const p = state.photos[vIndex];
  const upd = await api(`/api/photos/${p.id}`, { method: 'PATCH', body: { favorite: !p.favorite } });
  p.favorite = upd.favorite; $('#vFav').classList.toggle('on', p.favorite); refreshTile(p);
};
$('#vAlbum').onclick = () => pickAlbum([state.photos[vIndex].id], () => { if (!$('#vInfoPanel').hidden) renderInfo(state.photos[vIndex]); });
function dropFromViewer(p) {
  removeTile(p.id);
  state.photos.splice(vIndex, 1); state.byId.delete(p.id);
  loadStats();
  if (!state.photos.length) { closeViewer(); return route(); }
  vIndex = Math.min(vIndex, state.photos.length - 1); showItem();
}
$('#vDelete').onclick = async () => {
  const p = state.photos[vIndex];
  const kind = p.media_type === 'video' ? 'video' : 'photo';
  if (state.trashMode) {
    if (!(await confirmModal(`Delete this ${kind} forever?`, `${p.original_name} will be removed ${p.read_only ? 'from its drive' : 'from the server'}. This cannot be undone.`, 'Delete forever'))) return;
    await api(`/api/photos/${p.id}`, { method: 'DELETE' });
    toast(`Deleted ${p.original_name} forever`);
    return dropFromViewer(p);
  }
  if ((p.read_only || state.user.settings?.confirmDelete) && !(await confirmModal(`Move this ${kind} to the trash?`, `You can restore it from Trash for ${state.trashDays || 30} days.${p.read_only ? ` It's a file on ${esc(p.source_name || 'a drive')}: it disappears for everyone now, and the file is deleted from the drive when the trash is emptied.` : ''}`, 'Move to trash'))) return;
  await trashItems([p.id], () => { vDirty = true; dropFromViewer(p); });
};
$('#vRestore').onclick = async () => {
  const p = state.photos[vIndex];
  await api('/api/photos/bulk', { method: 'POST', body: { ids: [p.id], action: 'restore' } });
  toast(`Restored ${p.original_name}`);
  dropFromViewer(p);
};
// ---------- Zoom and pan (photos) ----------
// Double-click / double-tap or Z toggles zoom; the mouse wheel and pinch zoom smoothly; drag to pan.
// When zoomed in past the preview's size, the original is loaded for full detail.
const zoom = { s: 1, x: 0, y: 0 };
const BROWSER_IMG = /^image\/(jpeg|png|webp|gif|avif)$/;
function applyZoom() {
  vImg.style.transform = zoom.s > 1 ? `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.s})` : '';
  viewer.classList.toggle('zoomed', zoom.s > 1);
  $('#vZoom').classList.toggle('on', zoom.s > 1);
}
function clampPan() {
  const r = vImg.getBoundingClientRect(), w = r.width / zoom.s, h = r.height / zoom.s;
  const mx = Math.max(0, (w * zoom.s - innerWidth) / 2 + 40), my = Math.max(0, (h * zoom.s - innerHeight) / 2 + 40);
  zoom.x = Math.max(-mx, Math.min(mx, zoom.x)); zoom.y = Math.max(-my, Math.min(my, zoom.y));
}
function zoomTo(s, cx = innerWidth / 2, cy = innerHeight / 2) {
  const p = state.photos[vIndex]; if (!p || p.media_type === 'video') return;
  s = Math.max(1, Math.min(6, s));
  const st = vImg.parentElement.getBoundingClientRect();
  const ox = cx - (st.left + st.width / 2), oy = cy - (st.top + st.height / 2);
  // keep the point under the cursor in place
  zoom.x = ox - ((ox - zoom.x) * s) / zoom.s; zoom.y = oy - ((oy - zoom.y) * s) / zoom.s;
  zoom.s = s;
  if (s === 1) { zoom.x = 0; zoom.y = 0; } else clampPan();
  applyZoom();
  if (s > 1.5 && !vImg.dataset.full && BROWSER_IMG.test(p.mime || '') && Math.max(p.width, p.height) > 2048) {
    vImg.dataset.full = '1';
    const full = new Image(); full.src = `/media/original/${p.id}?v=${p.v || ''}`;
    full.onload = () => { if (state.photos[vIndex]?.id === p.id) vImg.src = full.src; };
  }
}
function resetZoom() { zoom.s = 1; zoom.x = 0; zoom.y = 0; delete vImg.dataset.full; applyZoom(); }
function toggleZoom(cx, cy) { zoomTo(zoom.s > 1 ? 1 : 2.5, cx, cy); }
$('#vZoom').onclick = () => toggleZoom();
vImg.addEventListener('dblclick', (e) => toggleZoom(e.clientX, e.clientY));
$('#vStage').addEventListener('wheel', (e) => {
  if (vImg.hidden) return;
  e.preventDefault();
  zoomTo(zoom.s * Math.exp(-e.deltaY * 0.0022), e.clientX, e.clientY);
}, { passive: false });
let drag = null;
vImg.addEventListener('pointerdown', (e) => { if (zoom.s <= 1 || e.pointerType === 'touch') return; drag = { x: e.clientX - zoom.x, y: e.clientY - zoom.y }; vImg.setPointerCapture(e.pointerId); e.preventDefault(); });
vImg.addEventListener('pointermove', (e) => { if (!drag) return; zoom.x = e.clientX - drag.x; zoom.y = e.clientY - drag.y; clampPan(); applyZoom(); });
vImg.addEventListener('pointerup', () => { drag = null; });
vImg.addEventListener('dragstart', (e) => e.preventDefault());
// Touch: pinch to zoom, one finger to pan when zoomed, double-tap to toggle.
let pinch = null, lastTap = 0, pan1 = null;
vImg.addEventListener('touchstart', (e) => {
  if (e.touches.length === 2) {
    const [a, b] = e.touches;
    pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), s: zoom.s, cx: (a.clientX + b.clientX) / 2, cy: (a.clientY + b.clientY) / 2 };
  } else if (e.touches.length === 1) {
    const now = Date.now();
    if (now - lastTap < 300) { toggleZoom(e.touches[0].clientX, e.touches[0].clientY); lastTap = 0; return; }
    lastTap = now;
    if (zoom.s > 1) pan1 = { x: e.touches[0].clientX - zoom.x, y: e.touches[0].clientY - zoom.y };
  }
}, { passive: true });
vImg.addEventListener('touchmove', (e) => {
  if (pinch && e.touches.length === 2) {
    const [a, b] = e.touches;
    zoomTo(pinch.s * (Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / pinch.d), pinch.cx, pinch.cy);
  } else if (pan1 && e.touches.length === 1) {
    zoom.x = e.touches[0].clientX - pan1.x; zoom.y = e.touches[0].clientY - pan1.y; clampPan(); applyZoom();
  }
}, { passive: true });
vImg.addEventListener('touchend', (e) => { if (e.touches.length < 2) pinch = null; if (!e.touches.length) pan1 = null; }, { passive: true });

// ---------- Slideshow ----------
let slideshow = null;
const SLIDE_MS = 4000;
function stopSlideshow() {
  if (!slideshow) return;
  clearInterval(slideshow); slideshow = null;
  viewer.classList.remove('playing'); $('#vPlay').classList.remove('on');
  $('#vPlay').title = 'Slideshow (S)';
}
function toggleSlideshow() {
  if (slideshow) return stopSlideshow();
  resetZoom();
  viewer.classList.add('playing'); $('#vPlay').classList.add('on');
  $('#vPlay').title = 'Stop slideshow (S)';
  toast('Slideshow started. Press S or Esc to stop.');
  slideshow = setInterval(async () => {
    const p = state.photos[vIndex];
    if (p?.media_type === 'video' && !vVideo.paused && !vVideo.ended) return; // let videos finish
    if (vIndex >= state.photos.length - 1 && !state.next) { vIndex = -1; }
    await step(1);
  }, SLIDE_MS);
}
$('#vPlay').onclick = toggleSlideshow;

// Hide controls after a moment of no mouse movement.
let idleTimer;
function poke() { viewer.classList.remove('idle'); clearTimeout(idleTimer); idleTimer = setTimeout(() => viewer.classList.add('idle'), 2800); }
viewer.addEventListener('mousemove', poke);
// Swipe on touch screens (not while scrubbing a video).
let touchX = null;
viewer.addEventListener('touchstart', (e) => { touchX = e.target === vVideo || zoom.s > 1 || e.touches.length > 1 ? null : e.touches[0].clientX; poke(); }, { passive: true });
viewer.addEventListener('touchend', (e) => { if (touchX == null || zoom.s > 1) return; const dx = e.changedTouches[0].clientX - touchX; if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1); touchX = null; });

document.addEventListener('keydown', (e) => {
  if (!state.user) return;
  if (e.key === 'Escape') {
    if (!$('#modal').hidden) { (modalEscape || closeModal)(); return; }
    if (!$('#datePop').hidden) { $('#datePop').hidden = true; return; }
    if (!editor.hidden) return closeEditor();
    if (!viewer.hidden) { if (slideshow) return stopSlideshow(); if (zoom.s > 1) return resetZoom(); return closeViewer(); }
    if (state.selected.size) return clearSelection();
    return;
  }
  if (!editor.hidden || !$('#modal').hidden || e.target.matches('input, textarea, select')) return;
  if (viewer.hidden) {
    if (e.key === '/') { e.preventDefault(); $('#searchInput').focus(); }
    else if ((e.ctrlKey || e.metaKey) && e.key === 'a' && state.photos.length && $('#groups')) { e.preventDefault(); state.photos.forEach((p) => state.selected.add(p.id)); syncSelection(); toast(`Selected ${plural(state.photos.length, 'item')}${state.next ? ' (scroll down to load more)' : ''}`); }
    else if (e.key === 'u') pickUpload();
    else if (e.key === '?') showShortcuts();
    return;
  }
  poke();
  if (e.key === 'ArrowRight') step(1);
  else if (e.key === 'ArrowLeft') step(-1);
  else if (e.key === ' ' && !vVideo.hidden && e.target !== vVideo) { e.preventDefault(); vVideo.paused ? vVideo.play() : vVideo.pause(); }
  else if (e.key === 'i') toggleInfo();
  else if (e.key === 'z') toggleZoom();
  else if (e.key === 's') toggleSlideshow();
  else if ((e.key === '+' || e.key === '=') && vImg.hidden === false) zoomTo(Math.min(zoom.s * 1.5, 6));
  else if (e.key === '-' && vImg.hidden === false) zoomTo(zoom.s / 1.5);
  else if (e.key === 'f') $('#vFav').click();
  else if (e.key === 'e' && editable(state.photos[vIndex])) openEditor();
  else if (e.key === 'Delete') $('#vDelete').click();
  else if (e.key === '?') showShortcuts();
});

// ---------- Search ----------
function go(q, from, to) {
  const qs = new URLSearchParams(); if (q) qs.set('q', q); if (from) qs.set('from', from); if (to) qs.set('to', to);
  location.hash = qs.toString() ? `#/search?${qs}` : '#/';
}
// Phones: the long example placeholder gets cut mid-word, so keep it short there.
if (matchMedia('(max-width: 760px)').matches) $('#searchInput').placeholder = 'Search dates, names, videos';
$('#searchForm').onsubmit = (e) => { e.preventDefault(); $('#searchInput').blur(); go($('#searchInput').value.trim(), $('#fromDate').value, $('#toDate').value); };
$('#searchInput').addEventListener('search', () => { if (!$('#searchInput').value && parseHash().query.q) go('', $('#fromDate').value, $('#toDate').value); });
$('#dateFilterBtn').onclick = () => { $('#datePop').hidden = !$('#datePop').hidden; };
$('#applyDates').onclick = () => { $('#datePop').hidden = true; go($('#searchInput').value.trim(), $('#fromDate').value, $('#toDate').value); };
$('#clearDates').onclick = () => { $('#fromDate').value = $('#toDate').value = ''; $('#datePop').hidden = true; go($('#searchInput').value.trim()); };
$('#menuBtn').onclick = () => document.body.classList.toggle('nav-open');
$('#scrim').onclick = () => document.body.classList.remove('nav-open');

// ---------- Upload ----------
$('#fileInput').onchange = (e) => { uploadFiles([...e.target.files]); e.target.value = ''; };
// In the Android app, Upload opens the app's own upload page with the phone's photo picker:
// the WebView's file picker didn't hand files back on some phones.
const nativeUpload = () => !!phoneApp && typeof phoneApp.upload === 'function';
function pickUpload(albumId) {
  if (nativeUpload()) return phoneApp.upload(String(albumId || (/^#\/album\//.test(location.hash) && state.album?.role !== 'viewer' ? state.album?.id || '' : '')));
  $('#fileInput').click();
}
window.pickUpload = pickUpload;
$('.upload-btn').addEventListener('click', (e) => { if (nativeUpload()) { e.preventDefault(); pickUpload(); } });
// The app calls this when an upload from its upload page finishes.
window.picturdRefresh = () => { if (state.user) route(); };
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => { if (!hasFiles(e) || !state.user) return; e.preventDefault(); dragDepth++; $('#dropzone').hidden = false; });
window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#dropzone').hidden = true; } });
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault(); dragDepth = 0; $('#dropzone').hidden = true;
  if (state.user) uploadFiles([...e.dataTransfer.files]);
});

const ACCEPT = /\.(jpe?g|png|webp|gif|tiff?|avif|mp4|m4v|mov|webm|mkv|avi|3gp|mpe?g)$/i;
// Phones always get asked where an upload goes; computers only when there's a drive to pick.
const onPhone = () => !!phoneApp || matchMedia('(pointer: coarse)').matches;

// Where an upload goes: the private library or a drive that takes uploads, and
// optionally an album too. Resolves with { driveId, albumId } or null when cancelled.
async function chooseUploadTarget(count) {
  const targets = (state.myDrives || []).filter((d) => d.uploads);
  const inAlbum = state.album && state.album.role !== 'viewer' && /^#\/album\//.test(location.hash) ? state.album : null;
  if (!targets.length && !onPhone()) return { driveId: '', albumId: inAlbum?.id || '' };
  const albums = await api('/api/albums').then((r) => r.albums.filter((a) => a.role !== 'viewer')).catch(() => []);
  const here = parseHash().path.match(/^\/drive\/(\d+)/)?.[1];
  const last = localStorage.getItem('picturd.uploadTo') || '';
  const pick = targets.some((d) => String(d.id) === here) ? here : targets.some((d) => String(d.id) === last) ? last : '';
  const hidden = state.user.is_admin && (state.myDrives || []).some((d) => !d.uploads);
  return new Promise((resolve) => {
    const body = $('#modalBody');
    const opt = (v, title, sub, icon) => `<label class="target"><input type="radio" name="to" value="${v}" ${v === pick ? 'checked' : ''}>${icon}<span><b>${esc(title)}</b><small>${sub}</small></span></label>`;
    body.innerHTML = `<h2>Upload ${plural(count, 'file')} to…</h2><form><div class="targets">
      ${opt('', 'My library', 'Private to you. You can delete them later.', ICON.img)}
      ${targets.map((d) => opt(String(d.id), d.name, `Saved on the drive in <code>Picturd uploads/${esc(state.user.username)}</code>. Everyone who can see the drive sees them.`, ICON.drive)).join('')}
      </div>${hidden ? '<p class="hint" style="margin:-6px 0 14px">Drives that don\'t take uploads aren\'t listed. Switch on "Allow uploads" in <a href="#/settings/drives">Settings &gt; Drives</a>.</p>' : ''}
      <label class="field">Also add to an album
        <select name="album"><option value="">No album</option>
          ${albums.map((a) => `<option value="${a.id}" ${a.id === inAlbum?.id ? 'selected' : ''}>${esc(a.name)}${a.role === 'contributor' ? ` (shared by ${esc(a.owner_name || 'someone')})` : ''}</option>`).join('')}
          <option value="new">New album…</option></select></label>
      <label class="field" data-newalbum hidden>New album name<input name="newAlbum" maxlength="200" placeholder="Album name"></label>
      <div class="row"><button class="btn ghost" type="button" data-cancel>Cancel</button><button class="btn primary">Upload</button></div></form>`;
    const form = $('form', body);
    form.album.onchange = () => { const n = form.album.value === 'new'; $('[data-newalbum]', body).hidden = !n; if (n) form.newAlbum.focus(); };
    openModal(); $('.btn.primary', body).focus();
    form.onsubmit = async (e) => {
      e.preventDefault();
      const driveId = $('input[name=to]:checked', body)?.value || '';
      let albumId = form.album.value;
      if (albumId === 'new') {
        const name = form.newAlbum.value.trim();
        if (!name) return form.newAlbum.focus();
        try { albumId = (await api('/api/albums', { method: 'POST', body: { name } })).id; } catch (err) { return toast(err.message); }
      }
      localStorage.setItem('picturd.uploadTo', driveId); closeModal(); resolve({ driveId, albumId });
    };
    $('[data-cancel]', body).onclick = () => { closeModal(); resolve(null); };
    modalEscape = () => { closeModal(); resolve(null); };
  });
}

// ---------- Transfers (upload and download progress) ----------
const CLOSE_SVG = '<svg viewBox="0 0 24 24" style="width:16px;height:16px"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const newToken = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
// A card in the stack at the bottom right. Every upload and download gets its own.
function transferCard() {
  const box = $('#uploads'); box.hidden = false;
  const card = document.createElement('div'); card.className = 'transfer';
  box.append(card);
  card.remove_ = () => { card.remove(); if (!box.children.length) box.hidden = true; };
  return card;
}
// Speed over the last few seconds, for "2.1 MB/s · about 30 s left".
function rateMeter() {
  const samples = [];
  return (bytes) => {
    const now = performance.now();
    samples.push([now, bytes]);
    while (samples.length > 2 && now - samples[0][0] > 6000) samples.shift();
    const [t0, b0] = samples[0];
    return now - t0 > 800 ? ((bytes - b0) / (now - t0)) * 1000 : 0;
  };
}
function fmtEta(sec) {
  if (!isFinite(sec) || sec <= 0) return '';
  if (sec < 60) return `about ${Math.max(1, Math.round(sec / 5) * 5)} s left`;
  if (sec < 3600) return `about ${Math.round(sec / 60)} min left`;
  return `about ${(sec / 3600).toFixed(1)} h left`;
}
const fmtRate = (bps) => (bps > 0 ? `${fmtSize(bps)}/s` : '');

// Follows a zip download by asking the server how far it has got.
function trackDownload(token, label) {
  const card = transferCard();
  const rate = rateMeter();
  let waited = 0, timer;
  const close = () => { clearTimeout(timer); card.remove_(); };
  const render = (title, pct, line, cls = '') => {
    card.className = `transfer ${cls}`;
    card.innerHTML = `<div class="h"><span>${title}</span><button class="icon-btn" aria-label="Hide">${CLOSE_SVG}</button></div>
      <div class="cur">${esc(label)}</div>
      <div class="bar ${pct == null ? 'busy' : ''}"><i style="width:${pct ?? 100}%"></i></div><div class="d">${line}</div>`;
    $('.icon-btn', card).onclick = close;
  };
  render('Preparing download…', null, phoneApp ? 'Your phone saves it in Downloads.' : 'Your browser saves it as it arrives.');
  const poll = async () => {
    let p;
    try { p = await api(`/api/downloads/${token}`); } catch { p = { state: 'waiting' }; }
    if (p.state === 'waiting') {
      waited++;
      // The server never saw it: the download manager may be waiting for a network, or it was blocked.
      if (waited > 90) return render('Download handed over', 100, phoneApp ? 'See the notification for its progress.' : 'See your browser\'s downloads for its progress.');
    } else if (p.state === 'sending') {
      const bps = rate(p.sent), pct = p.total ? Math.min(100, (p.sent / p.total) * 100) : 0;
      render(`Downloading ${Math.floor(pct)}%`, pct, [`${fmtSize(p.sent)} of ${fmtSize(p.total)}`, fmtRate(bps), fmtEta((p.total - p.sent) / bps)].filter(Boolean).join(' · '));
    } else if (p.state === 'done') {
      render('Download complete', 100, `${plural(p.count, 'item')} · ${fmtSize(p.total)}${p.skipped ? ` · ${p.skipped} couldn't be read (see "Not included.txt")` : ''}${phoneApp ? ' · in Downloads' : ''}`, 'ok');
      timer = setTimeout(close, 8000); return;
    } else {
      render('Download stopped', 100, esc(p.error || 'Something went wrong'), 'err'); return;
    }
    timer = setTimeout(poll, 1000);
  };
  timer = setTimeout(poll, 600);
}

const STATUS_TEXT = { added: 'Added', restored: 'Restored from trash', duplicate: 'Already there', saved: 'Saved on drive', unsupported: 'Not supported', error: 'Failed', cancelled: 'Cancelled' };
// Some phone pickers hand over files without an extension (just "1000012345"): name them from their type.
const EXT_FOR = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/tiff': 'tif', 'image/avif': 'avif',
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/x-matroska': 'mkv', 'video/3gpp': '3gp', 'video/mpeg': 'mpg', 'video/x-msvideo': 'avi' };
const withExt = (f) => (/\.[a-z0-9]{2,5}$/i.test(f.name) || !EXT_FOR[f.type] ? f
  : new File([f], `${f.name || 'upload'}.${EXT_FOR[f.type]}`, { type: f.type, lastModified: f.lastModified }));
async function uploadFiles(files) {
  files = files.map(withExt);
  const ok = files.filter((f) => ACCEPT.test(f.name));
  const skipped = files.length - ok.length;
  if (!ok.length) return toast(skipped ? 'Those files aren\'t supported. Picturd takes JPEG, PNG, WebP, GIF, TIFF, AVIF, MP4, MOV, WebM and MKV.' : 'No files');
  const target = await chooseUploadTarget(ok.length);
  if (!target) return;
  const { driveId, albumId } = target;
  const where = [driveId ? (state.myDrives || []).find((d) => String(d.id) === String(driveId))?.name || 'a drive' : 'My library'];
  if (albumId) where.push(`album "${(await api(`/api/albums/${albumId}`).catch(() => null))?.name || 'chosen'}"`);

  const card = transferCard();
  const total = ok.reduce((s, f) => s + f.size, 0) || 1;
  const items = ok.map((f) => ({ f, sent: 0, status: 'waiting' }));
  const counts = { added: 0, duplicate: 0, error: 0, unsupported: skipped };
  const errors = [];
  let sent = 0, finished = false, cancelled = false, xhr = null, showList = ok.length <= 3, title = `Uploading ${plural(ok.length, 'file')}`;
  const rate = rateMeter();
  card.innerHTML = `<div class="h"><span data-t></span><button class="icon-btn" data-x aria-label="Cancel upload" title="Cancel">${CLOSE_SVG}</button></div>
    <div class="cur">To ${esc(where.join(', '))}</div>
    <div class="bar"><i></i></div><div class="d" data-line></div><div class="d" data-counts></div>
    <button class="linkish" data-toggle></button>
    <ul class="files" ${showList ? '' : 'hidden'}>${items.map(() => '<li><span class="n"></span><span class="s"></span><span class="fb"><i></i></span></li>').join('')}</ul>`;
  const rows = $$('.files li', card);
  items.forEach((it, i) => { it.row = rows[i]; $('.n', it.row).textContent = it.f.name; });
  const toggle = $('[data-toggle]', card);
  toggle.onclick = () => { showList = !showList; $('.files', card).hidden = !showList; paint(); };
  $('[data-x]', card).onclick = async () => {
    if (finished) return card.remove_();
    if (!(await confirmModal('Cancel the upload?', 'Files that already finished stay. The rest are not uploaded.', 'Cancel upload', 'Keep uploading'))) return;
    cancelled = true; xhr?.abort();
  };
  let queued = false;
  const paint = () => {
    queued = false;
    const pct = Math.min(100, (sent / total) * 100);
    const bps = finished ? 0 : rate(sent);
    const doneFiles = items.filter((it) => !['waiting', 'uploading', 'sent', 'processing'].includes(it.status)).length;
    $('[data-t]', card).textContent = finished ? title : `${title} · ${Math.floor(pct)}%`;
    $('.bar i', card).style.width = `${pct}%`;
    $('[data-line]', card).textContent = finished ? `${fmtSize(total)} sent` : [`${doneFiles} of ${ok.length} files`, `${fmtSize(sent)} of ${fmtSize(total)}`, fmtRate(bps), fmtEta((total - sent) / bps)].filter(Boolean).join(' · ');
    $('[data-counts]', card).innerHTML = `${counts.added} added${counts.restored ? ` · ${counts.restored} restored from trash` : ''}${counts.duplicate ? ` · ${counts.duplicate} already there` : ''}${counts.saved ? ` · ${counts.saved} saved on drive` : ''}${counts.onDrive ? ` · ${counts.onDrive} also on a drive (<a href="#/duplicates">see Duplicates</a>)` : ''}${counts.error ? ` · ${counts.error} failed` : ''}${counts.unsupported ? ` · ${counts.unsupported} skipped` : ''}${counts.cancelled ? ` · ${counts.cancelled} cancelled` : ''}`
      + (errors.length ? `<div class="err-line">${esc(errors.slice(-1)[0])}</div>` : '');
    toggle.textContent = showList ? 'Hide files' : `Show ${plural(ok.length, 'file')}`;
    if (!showList) return;
    for (const it of items) {
      const p = it.f.size ? Math.min(100, (it.sent / it.f.size) * 100) : 100;
      const txt = it.status === 'uploading' ? `${Math.floor(p)}%` : it.status === 'processing' ? 'Processing…' : it.status === 'sent' ? 'Sent' : it.status === 'waiting' ? 'Waiting' : STATUS_TEXT[it.status] || it.status;
      if (it.txt !== txt) { it.txt = txt; $('.s', it.row).textContent = txt; it.row.className = it.status; if (it.error) it.row.title = it.error; }
      $('.fb i', it.row).style.width = `${it.status === 'waiting' ? 0 : it.status === 'uploading' ? p : 100}%`;
    }
    const active = items.find((it) => it.status === 'uploading') || items.find((it) => it.status === 'processing');
    if (active && !finished) { const ul = $('.files', card); if (active.row.offsetTop < ul.scrollTop || active.row.offsetTop > ul.scrollTop + ul.clientHeight - 30) ul.scrollTop = active.row.offsetTop - 40; }
  };
  const repaint = () => { if (!queued) { queued = true; requestAnimationFrame(paint); } };
  paint();

  // Batches of up to 8 files / 64 MB; big videos go alone.
  const batches = []; let cur = [], curSize = 0;
  for (const it of items) { if (cur.length && (cur.length >= 8 || curSize + it.f.size > 64e6)) { batches.push(cur); cur = []; curSize = 0; } cur.push(it); curSize += it.f.size; }
  if (cur.length) batches.push(cur);
  for (const batch of batches) {
    if (cancelled) break;
    const fd = new FormData();
    if (albumId) fd.append('albumId', albumId);
    if (driveId) fd.append('driveId', driveId);
    batch.forEach((it) => fd.append('lastModified', it.f.lastModified));
    batch.forEach((it) => fd.append('files', it.f, it.f.name));
    const batchSize = batch.reduce((s, it) => s + it.f.size, 0), base = sent;
    batch.forEach((it) => (it.status = 'uploading'));
    try {
      const res = await xhrUpload(fd, (loaded) => {
        sent = base + Math.min(loaded, batchSize);
        // The form sends files in order, so the bytes so far say how far each file is.
        let left = loaded;
        for (const it of batch) { it.sent = Math.max(0, Math.min(it.f.size, left)); left -= it.f.size; if (it.sent >= it.f.size) it.status = loaded >= batchSize ? 'processing' : 'sent'; }
        repaint();
      }, (x) => (xhr = x));
      res.results.forEach((r, i) => {
        const it = batch[i]; if (it) { it.status = r.status; it.error = r.error; }
        counts[r.status] = (counts[r.status] || 0) + 1; if (r.on_drive) counts.onDrive = (counts.onDrive || 0) + 1; if (r.status === 'error') errors.push(`${r.name}: ${r.error}`);
      });
    } catch (e) {
      const why = cancelled ? 'cancelled' : 'error';
      batch.forEach((it) => { it.status = why; it.error = e.message; });
      counts[why] = (counts[why] || 0) + batch.length;
      if (!cancelled) errors.push(e.message);
    }
    sent = base + batchSize;
    repaint();
  }
  items.filter((it) => it.status === 'waiting').forEach((it) => { it.status = 'cancelled'; counts.cancelled = (counts.cancelled || 0) + 1; });
  finished = true;
  title = cancelled ? 'Upload cancelled' : counts.error ? 'Upload finished with errors' : 'Upload complete';
  card.classList.add(counts.error ? 'err' : 'ok');
  $('[data-x]', card).setAttribute('aria-label', 'Hide'); $('[data-x]', card).title = 'Hide';
  paint();
  if (!counts.error && !cancelled) setTimeout(() => card.isConnected && card.remove_(), 6000);
  if (driveId) loadDriveNav(); else loadStats();
  if (!state.selected.size && viewer.hidden && !/^#\/settings/.test(location.hash)) route();
}
function xhrUpload(fd, onProgress, onStart) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/photos');
    x.upload.onprogress = (e) => onProgress(e.loaded);
    x.onload = () => {
      if (x.status < 300) return resolve(JSON.parse(x.responseText));
      if (x.status === 401) showAuth('login');
      let msg = x.statusText; try { msg = JSON.parse(x.responseText).error || msg; } catch {}
      reject(new Error(msg || 'Upload failed'));
    };
    x.onerror = () => reject(new Error('Network error'));
    x.onabort = () => reject(new Error('Cancelled'));
    onStart?.(x);
    x.send(fd);
  });
}

// ---------- Misc ----------
async function loadStats() {
  try {
    const me = await api('/api/me');
    const tc = $('#trashCount'); tc.hidden = !me.stats.trash; tc.textContent = me.stats.trash.toLocaleString();
    $('#stats').innerHTML = `${plural(me.stats.photos, 'photo')} · ${plural(me.stats.videos, 'video')}<br>${fmtSize(me.stats.bytes)} uploaded${me.stats.drive_items ? `<br>${me.stats.drive_items.toLocaleString()} on drives` : ''}`;
  } catch {}
}
function emptyArt() {
  return `<svg viewBox="0 0 120 120" style="width:130px;height:130px;stroke:none">
    <rect x="16" y="30" width="56" height="66" rx="8" fill="#f4a259" transform="rotate(-10 44 63)"/>
    <rect x="44" y="24" width="56" height="66" rx="8" fill="#5bc0be" transform="rotate(8 72 57)"/>
    <circle cx="80" cy="42" r="7" fill="#fdf6ec"/><path d="M58 70l10-12 8 9 6-5 10 12z" fill="#1f5f63" opacity=".55"/></svg>`;
}

boot();

// ---------- Photo editor ----------
// Crop, rotate, straighten, flip, light and color, filters. The preview is drawn here from the
// 2048px preview image; on Save the server renders the same edits from the full-size original
// (the pixel math is shared: editmath.mjs) and saves a new copy. The original never changes,
// unless you choose Replace, which moves it to the trash.
const editor = $('#editor'), edCanvas = $('#edCanvas'), edFrame = $('#edFrame'), edBox = $('#edBox');
const ED_MAX = 1400; // preview working size
const ED_ICON = {
  rotl: '<svg viewBox="0 0 24 24"><path d="M4 9a8 8 0 1 1 1.5 8M4 4v5h5"/></svg>',
  rotr: '<svg viewBox="0 0 24 24"><path d="M20 9a8 8 0 1 0-1.5 8M20 4v5h-5"/></svg>',
  fliph: '<svg viewBox="0 0 24 24"><path d="M12 3v18M9 7L4 17h5zM15 7l5 10h-5z"/></svg>',
  flipv: '<svg viewBox="0 0 24 24"><path d="M3 12h18M7 9L17 4v5zM7 15l10 5v-5z"/></svg>',
  auto: '<svg viewBox="0 0 24 24"><path d="M5 19L15 9M13 5l1-2 1 2 2 1-2 1-1 2-1-2-2-1zM18 12l.7-1.3L20 10l-1.3-.7L18 8l-.7 1.3L16 10l1.3.7zM7 4l.5-1 .5 1 1 .5-1 .5L7 6l-.5-1-1-.5z"/></svg>',
};
const ed = { photo: null, base: null, geo: null, colored: null, edits: null, tab: 'crop', aspect: 'free', adj: 'brightness', dirty: false, raf: 0, compare: false, saving: false, hist: [], hi: 0 };
const blankEdits = () => normalizeEdits({});
const edCrop = () => ed.edits.crop || { x: 0, y: 0, w: 1, h: 1 };
const editable = (p) => !!p && p.media_type === 'image' && !state.trashMode;
const edPhone = () => matchMedia('(max-width: 600px)').matches;

async function openEditor() {
  const p = state.photos[vIndex];
  if (!editable(p)) return;
  stopSlideshow(); resetZoom();
  Object.assign(ed, { photo: p, edits: blankEdits(), tab: 'crop', aspect: 'free', dirty: false, base: null, geo: null, colored: null, compare: false, saving: false });
  ed.hist = [JSON.stringify(ed.edits)]; ed.hi = 0;
  editor.hidden = false;
  history.pushState({ viewer: p.id, editor: true }, '');
  edBusy('Loading…');
  $('#edSave').textContent = canDelete(p) ? 'Save…' : 'Save copy';
  edSyncButtons(); edTabs();
  const img = new Image();
  img.src = `/media/preview/${p.id}?v=${p.v || ''}`;
  try { await img.decode(); } catch { edBusy(null); toast("Couldn't load this photo for editing"); return closeEditor(); }
  if (editor.hidden || ed.photo !== p) return;
  const k = Math.min(1, ED_MAX / Math.max(img.naturalWidth, img.naturalHeight));
  ed.base = document.createElement('canvas');
  ed.base.width = Math.round(img.naturalWidth * k); ed.base.height = Math.round(img.naturalHeight * k);
  ed.base.getContext('2d').drawImage(img, 0, 0, ed.base.width, ed.base.height);
  edBusy(null);
  edGeometry();
}
function edBusy(text) { $('#edBusy').hidden = !text; if (text) $('#edBusyText').textContent = text; }
async function closeEditor(fromPop) {
  if (editor.hidden) return;
  if (ed.saving) { if (fromPop) history.pushState({ viewer: ed.photo.id, editor: true }, ''); return; }
  if (ed.dirty && !(await confirmModal('Discard your edits?', 'The photo stays as it was.', 'Discard', 'Keep editing'))) {
    if (fromPop) history.pushState({ viewer: ed.photo.id, editor: true }, '');
    return;
  }
  editor.hidden = true; ed.base = ed.geo = ed.colored = ed.geoData = null;
  if (!fromPop && history.state?.editor) history.back();
}
// Back button / swipe back: close the editor, not the viewer under it. Returns true if it did.
function editorPop() { if (editor.hidden) return false; closeEditor(true); return true; }

// Rotated, flipped and straightened, uncropped, uncolored. Straightening enlarges the picture
// just enough that no empty corners show, which is the frame the server keeps.
function edGeometry() {
  if (!ed.base) return;
  const { rotate, flipH, flipV, straighten } = ed.edits;
  const [w, h] = rotatedSize(ed.base.width, ed.base.height, rotate);
  const c = ed.geo || document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(w / 2, h / 2);
  if (straighten) { const k = straightenScale(w, h, straighten); ctx.rotate((straighten * Math.PI) / 180); ctx.scale(k, k); }
  ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1); ctx.rotate((rotate * Math.PI) / 180);
  ctx.drawImage(ed.base, -ed.base.width / 2, -ed.base.height / 2);
  ed.geo = c;
  ed.geoData = ctx.getImageData(0, 0, w, h);
  edColor();
}
// Light, color, sharpening and vignette on top of the geometry, then draw.
function edColor() {
  if (!ed.geo) return;
  const W = ed.geo.width, H = ed.geo.height, E = ed.edits;
  const c = ed.colored || document.createElement('canvas');
  c.width = W; c.height = H;
  const data = new ImageData(new Uint8ClampedArray(ed.geoData.data), W, H);
  applyColor(data, E);
  applySharpen(data.data, W, H, E.sharpness, sharpenRadius(Math.max(W, H)));
  applyVignette(data.data, W, H, E.vignette, edCrop());
  c.getContext('2d').putImageData(data, 0, 0);
  ed.colored = c;
  edDraw();
  if (ed.tab === 'filters') edFilterThumbs();
}
const edSchedule = (fn) => { cancelAnimationFrame(ed.raf); ed.raf = requestAnimationFrame(fn); };

// Fit the picture into the stage. In the crop tab it shows whole with the crop box on top;
// otherwise just the cropped part.
function edDraw() {
  if (!ed.colored) return;
  const src = ed.compare ? ed.base : ed.colored;
  const cropping = ed.tab === 'crop' && !ed.compare;
  const cr = ed.compare ? { x: 0, y: 0, w: 1, h: 1 } : edCrop();
  const sw = cropping ? src.width : Math.max(1, Math.round(cr.w * src.width)), sh = cropping ? src.height : Math.max(1, Math.round(cr.h * src.height));
  const sx = cropping ? 0 : Math.round(cr.x * src.width), sy = cropping ? 0 : Math.round(cr.y * src.height);
  const stage = $('#edStage').getBoundingClientRect();
  const pad = edPhone() ? 40 : 48;
  const k = Math.min((stage.width - pad) / sw, (stage.height - pad) / sh, 2);
  const dpr = Math.min(devicePixelRatio || 1, 2);
  edCanvas.style.width = `${Math.round(sw * k)}px`; edCanvas.style.height = `${Math.round(sh * k)}px`;
  edCanvas.width = Math.round(sw * k * dpr); edCanvas.height = Math.round(sh * k * dpr);
  const ctx = edCanvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, edCanvas.width, edCanvas.height);
  $('#edCrop').hidden = !cropping;
  if (cropping) edPlaceBox();
}
function edPlaceBox() {
  const c = edCrop();
  Object.assign(edBox.style, { left: `${c.x * 100}%`, top: `${c.y * 100}%`, width: `${c.w * 100}%`, height: `${c.h * 100}%` });
}
window.addEventListener('resize', () => { if (!editor.hidden) edSchedule(edDraw); });

// commit: a finished step for undo (a slider while dragging isn't one until it's let go).
function edChanged(geometry, commit = true) {
  ed.dirty = !isIdentity(ed.edits);
  if (commit) {
    const snap = JSON.stringify(ed.edits);
    if (snap !== ed.hist[ed.hi]) { ed.hist = ed.hist.slice(0, ed.hi + 1); ed.hist.push(snap); if (ed.hist.length > 100) ed.hist.shift(); ed.hi = ed.hist.length - 1; }
  }
  edSyncButtons();
  edSchedule(geometry ? edGeometry : edColor);
}
function edUndo(d) {
  const i = ed.hi + d;
  if (i < 0 || i >= ed.hist.length || ed.saving) return;
  const before = ed.edits;
  ed.hi = i; ed.edits = JSON.parse(ed.hist[i]);
  const geo = ['rotate', 'flipH', 'flipV', 'straighten'].some((k) => before[k] !== ed.edits[k]);
  edChanged(geo, false); edTabs();
}
function edSyncButtons() {
  $('#edSave').disabled = !ed.dirty || ed.saving;
  $('#edReset').disabled = !ed.dirty || ed.saving;
  $('#edUndo').disabled = ed.hi <= 0 || ed.saving;
  $('#edRedo').disabled = ed.hi >= ed.hist.length - 1 || ed.saving;
}

// ----- Tools -----
const ASPECTS = [['free', 'Free'], ['orig', 'Original'], ['1', 'Square'], ['4:3', '4:3'], ['3:2', '3:2'], ['16:9', '16:9']];
const fmtAdj = (v) => (v > 0 ? `+${v}` : String(v));
const fmtDeg = (v) => `${v > 0 ? '+' : ''}${(+v).toFixed(1)}°`;
const sliderHtml = (k, label, min, max, step, value, fmt) => `<div class="ed-slider"><label for="edA-${k}" title="Double-click to reset">${label}</label>
  <input type="range" id="edA-${k}" data-adj="${k}" min="${min}" max="${max}" step="${step}" value="${value}"><output>${fmt(value)}</output></div>`;
function edTabs() {
  $$('.ed-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === ed.tab));
  const t = $('#edTools'), E = ed.edits;
  if (ed.tab === 'crop') {
    t.innerHTML = `<div class="ed-col wide"><div class="ed-row">
        <button class="ed-tool" data-act="rotl">${ED_ICON.rotl}Left</button>
        <button class="ed-tool" data-act="rotr">${ED_ICON.rotr}Right</button>
        <button class="ed-tool${E.flipH ? ' on' : ''}" data-act="fliph">${ED_ICON.fliph}Flip</button>
        <button class="ed-tool${E.flipV ? ' on' : ''}" data-act="flipv">${ED_ICON.flipv}Flip vertical</button>
      </div>
      ${sliderHtml('straighten', 'Straighten', -MAX_STRAIGHTEN, MAX_STRAIGHTEN, 0.1, E.straighten, fmtDeg)}
      <div class="ed-row">${ASPECTS.map(([k, l]) => `<button class="ed-chip${ed.aspect === k ? ' on' : ''}" data-aspect="${k}">${l}</button>`).join('')}</div></div>`;
  } else if (ed.tab === 'adjust') {
    const auto = `<button class="ed-chip auto" data-act="auto">${ED_ICON.auto}Auto</button>`;
    if (edPhone()) {
      // Phones: pick one adjustment, then one big slider. A dot marks the ones in use.
      const cur = ADJUSTMENTS.find(([k]) => k === ed.adj) || ADJUSTMENTS[0];
      t.innerHTML = `<div class="ed-col"><div class="ed-adjs">${auto}${ADJUSTMENTS.map(([k, l]) => `<button class="ed-chip${k === cur[0] ? ' on' : ''}${E[k] ? ' set' : ''}" data-pick="${k}">${l}</button>`).join('')}</div>
        ${sliderHtml(cur[0], cur[1], cur[2], 100, 1, E[cur[0]], fmtAdj)}</div>`;
      const on = $('.ed-adjs .on', t); if (on) on.parentElement.scrollLeft = on.offsetLeft - (on.parentElement.clientWidth - on.offsetWidth) / 2;
    } else {
      t.innerHTML = `<div class="ed-col wide"><div class="ed-grid">${ADJUSTMENTS.map(([k, l, min]) => sliderHtml(k, l, min, 100, 1, E[k], fmtAdj)).join('')}</div><div class="ed-row">${auto}</div></div>`;
    }
  } else {
    t.innerHTML = `<div class="ed-filters">${FILTERS.map(([k, l]) => `<button class="ed-filter${E.filter === k ? ' on' : ''}" data-filter="${k}"><canvas width="128" height="128"></canvas>${l}</button>`).join('')}</div>`;
    edFilterThumbs();
  }
  edDraw();
}
// Small previews of each filter, on the current crop with the current adjustments.
function edFilterThumbs() {
  if (!ed.geo) return;
  const c = edCrop(), S = 128;
  const side = Math.min(c.w * ed.geo.width, c.h * ed.geo.height);
  const sx = c.x * ed.geo.width + (c.w * ed.geo.width - side) / 2, sy = c.y * ed.geo.height + (c.h * ed.geo.height - side) / 2;
  const tmp = document.createElement('canvas'); tmp.width = tmp.height = S;
  const tctx = tmp.getContext('2d', { willReadFrequently: true });
  tctx.drawImage(ed.geo, sx, sy, side, side, 0, 0, S, S);
  const src = tctx.getImageData(0, 0, S, S);
  $$('.ed-filter').forEach((b) => {
    const d = new ImageData(new Uint8ClampedArray(src.data), S, S);
    b.querySelector('canvas').getContext('2d').putImageData(applyColor(d, { ...ed.edits, filter: b.dataset.filter }), 0, 0);
  });
}

$('.ed-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b && b.dataset.tab !== ed.tab) { ed.tab = b.dataset.tab; edTabs(); } });
$('#edTools').addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act, asp = e.target.closest('[data-aspect]')?.dataset.aspect;
  const fil = e.target.closest('[data-filter]')?.dataset.filter, pick = e.target.closest('[data-pick]')?.dataset.pick;
  const E = ed.edits, c = edCrop();
  if (act === 'rotl' || act === 'rotr') {
    // Turning the picture turns the crop box with it. Flips applied before a turn swap axes.
    const cw = act === 'rotr';
    E.rotate = (E.rotate + (cw ? 90 : 270)) % 360;
    [E.flipH, E.flipV] = E.flipH !== E.flipV ? [E.flipV, E.flipH] : [E.flipH, E.flipV];
    if (E.crop) E.crop = cw ? { x: 1 - c.y - c.h, y: c.x, w: c.h, h: c.w } : { x: c.y, y: 1 - c.x - c.w, w: c.h, h: c.w };
    edChanged(true); edTabs(); return;
  }
  if (act === 'fliph' || act === 'flipv') {
    // A mirror turns a straightening angle the other way.
    if (act === 'fliph') { E.flipH = !E.flipH; if (E.crop) E.crop = { ...c, x: 1 - c.x - c.w }; }
    else { E.flipV = !E.flipV; if (E.crop) E.crop = { ...c, y: 1 - c.y - c.h }; }
    E.straighten = -E.straighten || 0;
    edChanged(true); edTabs(); return;
  }
  if (act === 'auto') {
    if (!ed.geoData) return;
    Object.assign(E, autoAdjust(ed.geoData.data));
    edChanged(false); edTabs(); toast('Auto adjusted light and color. Undo puts it back.'); return;
  }
  if (pick) { ed.adj = pick; edTabs(); return; }
  if (asp) { ed.aspect = asp; edApplyAspect(); edTabs(); return; }
  if (fil) { E.filter = fil; $$('.ed-filter').forEach((b) => b.classList.toggle('on', b.dataset.filter === fil)); edChanged(false); }
});
// Sliders: preview while dragging, one undo step when let go.
const edSlider = (e, commit) => {
  const k = e.target.dataset?.adj; if (!k) return;
  const v = +e.target.value;
  ed.edits[k] = v; e.target.nextElementSibling.textContent = k === 'straighten' ? fmtDeg(v) : fmtAdj(v);
  $(`[data-pick="${k}"]`)?.classList.toggle('set', !!v);
  edChanged(k === 'straighten', commit);
};
$('#edTools').addEventListener('input', (e) => edSlider(e, false));
$('#edTools').addEventListener('change', (e) => edSlider(e, true));
$('#edTools').addEventListener('dblclick', (e) => {
  const s = e.target.closest('.ed-slider'); if (!s) return;
  const input = $('input', s); input.value = 0;
  input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
});
// Straightening: show a fine grid while the slider moves.
$('#edTools').addEventListener('pointerdown', (e) => { if (e.target.id === 'edA-straighten') edBox.classList.add('fine'); });
document.addEventListener('pointerup', () => edBox.classList.remove('fine'));

// Width / height of the chosen aspect, in crop fractions (the picture isn't square).
function edAspect() {
  if (ed.aspect === 'free' || !ed.geo) return null;
  const W = ed.geo.width, H = ed.geo.height;
  let r = ed.aspect === 'orig' ? W / H : ed.aspect === '1' ? 1 : ed.aspect.split(':').reduce((a, b) => a / b);
  if (ed.aspect !== 'orig' && ed.aspect !== '1' && H > W) r = 1 / r; // follow the picture's orientation
  return r * (H / W);
}
// Largest box of the chosen shape, centered on the current one.
function edApplyAspect() {
  const a = edAspect(); if (!a) return;
  const c = edCrop(), cx = c.x + c.w / 2, cy = c.y + c.h / 2;
  let w = c.w, h = w / a;
  if (h > c.h) { h = c.h; w = h * a; }
  if (!ed.edits.crop) { w = 1; h = w / a; if (h > 1) { h = 1; w = a; } }
  const x = Math.min(Math.max(0, cx - w / 2), 1 - w), y = Math.min(Math.max(0, cy - h / 2), 1 - h);
  ed.edits.crop = { x, y, w, h };
  edCropDone();
}
function edCropDone() { ed.edits = normalizeEdits(ed.edits); edPlaceBox(); edChanged(false); }

// Drag the crop box, or its corners and edges. Pointer events cover mouse, touch and pen.
let edDrag = null;
edBox.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  edDrag = { h: e.target.dataset.h || 'move', x: e.clientX, y: e.clientY, c: { ...edCrop() }, r: edFrame.getBoundingClientRect() };
  edBox.setPointerCapture(e.pointerId);
});
edBox.addEventListener('pointermove', (e) => {
  if (!edDrag) return;
  const { h, c, r } = edDrag, dx = (e.clientX - edDrag.x) / r.width, dy = (e.clientY - edDrag.y) / r.height;
  const MIN = 0.04;
  let { x, y, w, h: hh } = c;
  if (h === 'move') { x = Math.min(Math.max(0, c.x + dx), 1 - c.w); y = Math.min(Math.max(0, c.y + dy), 1 - c.h); }
  else {
    let l = c.x, t = c.y, rr = c.x + c.w, b = c.y + c.h;
    if (h.includes('w')) l = Math.min(Math.max(0, l + dx), rr - MIN);
    if (h.includes('e')) rr = Math.max(Math.min(1, rr + dx), l + MIN);
    if (h.includes('n')) t = Math.min(Math.max(0, t + dy), b - MIN);
    if (h.includes('s')) b = Math.max(Math.min(1, b + dy), t + MIN);
    const a = edAspect();
    if (a) {
      // Keep the shape: size follows the dragged side, anchored on the opposite side.
      let nw = rr - l, nh = b - t;
      if (h === 'n' || h === 's') nw = nh * a; else if (h === 'e' || h === 'w') nh = nw / a; else if (nw / nh > a) nh = nw / a; else nw = nh * a;
      const ax = h.includes('w') ? c.x + c.w : h.includes('e') ? c.x : c.x + c.w / 2;
      const ay = h.includes('n') ? c.y + c.h : h.includes('s') ? c.y : c.y + c.h / 2;
      const maxW = h.includes('w') ? ax : h.includes('e') ? 1 - ax : 2 * Math.min(ax, 1 - ax);
      const maxH = h.includes('n') ? ay : h.includes('s') ? 1 - ay : 2 * Math.min(ay, 1 - ay);
      const k = Math.min(1, maxW / nw, maxH / nh); nw *= k; nh *= k;
      l = h.includes('w') ? ax - nw : h.includes('e') ? ax : ax - nw / 2;
      t = h.includes('n') ? ay - nh : h.includes('s') ? ay : ay - nh / 2;
      rr = l + nw; b = t + nh;
    }
    x = l; y = t; w = rr - l; hh = b - t;
  }
  ed.edits.crop = { x, y, w, h: hh };
  edPlaceBox();
});
const edDragEnd = () => { if (edDrag) { edDrag = null; edCropDone(); } };
edBox.addEventListener('pointerup', edDragEnd);
edBox.addEventListener('pointercancel', edDragEnd);

// Hold to see the original.
const edCompare = (on) => { if (ed.compare === on || !ed.base) return; ed.compare = on; edDraw(); };
$('#edCompare').addEventListener('pointerdown', (e) => { e.preventDefault(); edCompare(true); });
['pointerup', 'pointerleave', 'pointercancel'].forEach((t) => $('#edCompare').addEventListener(t, () => edCompare(false)));
$('#edCompare').addEventListener('contextmenu', (e) => e.preventDefault());

$('#edReset').onclick = () => { ed.edits = blankEdits(); ed.aspect = 'free'; edChanged(true); edTabs(); };
$('#edUndo').onclick = () => edUndo(-1);
$('#edRedo').onclick = () => edUndo(1);
$('#edCancel').onclick = () => closeEditor();
$('#vEdit').onclick = () => openEditor();
// Editor keys: Ctrl/Cmd+Z undo, Shift+Ctrl/Cmd+Z or Ctrl+Y redo, Ctrl/Cmd+S save, \ (held) compare.
document.addEventListener('keydown', (e) => {
  if (editor.hidden || !$('#modal').hidden) return;
  const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  if (mod && k === 'z') { e.preventDefault(); edUndo(e.shiftKey ? 1 : -1); }
  else if (mod && k === 'y') { e.preventDefault(); edUndo(1); }
  else if (mod && k === 's') { e.preventDefault(); $('#edSave').click(); }
  else if (e.key === '\\' && !e.repeat) edCompare(true);
});
document.addEventListener('keyup', (e) => { if (e.key === '\\') edCompare(false); });

// Save as a copy, or (for what you may delete) replace: save the copy, original to the trash.
function edSaveChoice(p) {
  return new Promise((resolve) => {
    const body = $('#modalBody');
    body.innerHTML = `<h2>Save your edits</h2>
      <div class="ed-choice">
        <button class="btn primary block" data-v="copy">Save as a copy</button>
        <small>Keeps the original. The copy sits next to it.</small>
        <button class="btn block" data-v="replace">Replace the original</button>
        <small>The original moves to the trash, where you can restore it for ${state.trashDays || 30} days.${p.read_only ? ` After that it's deleted from ${esc(p.source_name || 'the drive')}.` : ''}</small>
      </div>
      <div class="row"><button class="btn ghost" data-v="">Cancel</button></div>`;
    openModal(); $('[data-v="copy"]', body).focus();
    body.onclick = (e) => { const b = e.target.closest('[data-v]'); if (b) { closeModal(); resolve(b.dataset.v || null); } };
    modalEscape = () => { closeModal(); resolve(null); };
  });
}
$('#edSave').onclick = async () => {
  if (!ed.dirty || ed.saving) return;
  const p = ed.photo;
  const mode = canDelete(p) ? await edSaveChoice(p) : 'copy';
  if (!mode) return;
  ed.saving = true; edSyncButtons(); edBusy(mode === 'replace' ? 'Saving…' : 'Saving a copy…');
  try {
    const r = await api(`/api/photos/${p.id}/edit`, { method: 'POST', body: { edits: ed.edits, replace: mode === 'replace' } });
    ed.dirty = false; ed.saving = false; edBusy(null);
    await closeEditor();
    // The copy sorts right before the original (same date, newer): show it in the viewer.
    if (r.photo && !state.photos.some((x) => x.id === r.photo.id)) {
      const at = state.photos.indexOf(p);
      if (at >= 0) { state.photos.splice(at, 0, r.photo); state.byId?.set(r.photo.id, r.photo); vIndex = at; }
    } else if (r.photo) vIndex = state.photos.findIndex((x) => x.id === r.photo.id);
    if (r.replaced) {
      const at = state.photos.indexOf(p);
      if (at >= 0) { state.photos.splice(at, 1); state.byId?.delete(p.id); if (at < vIndex) vIndex--; }
      removeTile(p.id);
    }
    vDirty = true; showItem(); loadStats();
    if (r.replaced) toast(`Saved. The original is in the trash for ${r.trash_days} days.`, { label: 'Undo', run: async () => {
      await api('/api/photos/bulk', { method: 'POST', body: { ids: [p.id], action: 'restore' } });
      await api('/api/photos/bulk', { method: 'POST', body: { ids: [r.photo.id], action: 'delete' } });
      await api('/api/photos/bulk', { method: 'POST', body: { ids: [r.photo.id], action: 'purge' } }).catch(() => {});
      toast('Original restored'); closeViewer(); route();
    } });
    else toast(r.status === 'duplicate' ? 'You already saved this exact edit' : r.saved_to?.drive ? `Saved a copy next to the original on ${r.saved_to.drive}` : 'Saved an edited copy. The original is unchanged.');
  } catch (e) {
    ed.saving = false; edBusy(null); edSyncButtons();
    toast(e.message || "Couldn't save the edit");
  }
};
