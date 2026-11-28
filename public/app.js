// Picturd frontend: no build step, plain ES modules.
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
  scan: '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4"/></svg>',
};
const COLORS = ['#1f7a78', '#c2453d', '#e07a2f', '#7a5cc2', '#2f6fd6', '#3f8f4a', '#b8407e', '#5d6b73'];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;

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

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  t.style.animation = 'none'; t.offsetHeight; t.style.animation = '';
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 2800);
}

// ---------- Auth ----------
async function boot() {
  try {
    const s = await api('/api/auth/state');
    if (s.user) return startApp(s.user);
    showAuth(s.setupNeeded ? 'setup' : 'login');
  } catch (e) { showAuth('login'); }
}

function showAuth(mode) {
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
  $$('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === nav && !query.q));
}

function renderAccount() {
  const u = state.user;
  const av = $('#avatar');
  av.textContent = (u.display_name || u.username).trim()[0] || '?';
  av.style.background = u.color;
  $('#whoName').textContent = u.display_name;
  $('#whoUser').textContent = '@' + u.username;
  $('#usersLink').hidden = !u.is_admin;
  $('#drivesLink').hidden = !u.is_admin;
}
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
  const size = s.tileSize || 200;
  // Phones get a proportionally smaller row height so a desktop zoom level doesn't give one photo per row.
  const px = matchMedia('(max-width: 760px)').matches ? Math.round(size * 0.6) : size;
  if (s.tileSize) document.documentElement.style.setProperty('--tile-h', `${px}px`);
  else document.documentElement.style.removeProperty('--tile-h');
  $('#zoom').value = size;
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
  saveSettings({ tileSize: +e.target.value });
};

// ---------- Router ----------
function parseHash() {
  const [path, qs] = location.hash.slice(1).split('?');
  return { path: path || '/', query: Object.fromEntries(new URLSearchParams(qs || '')) };
}
window.addEventListener('hashchange', () => state.user && route());

async function route() {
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
  hideScrubber();

  if (parts[0] === 'albums') return renderAlbums();
  if (parts[0] === 'album' && parts[1]) return renderAlbum(+parts[1]);
  if (parts[0] === 'profile') return renderProfile();
  if (parts[0] === 'users') return state.user.is_admin ? renderUsers() : (location.hash = '#/');
  if (parts[0] === 'drives') return state.user.is_admin ? renderDrives() : (location.hash = '#/');
  if (parts[0] === 'drive' && parts[1]) {
    const d = (state.myDrives || []).find((x) => x.id === +parts[1]);
    return renderMediaView({ source: parts[1] }, { title: d?.name || 'Drive', sub: 'Drive · read-only', emptyTitle: 'Nothing here yet', emptyText: 'This drive has no photos or videos indexed yet. If it was just added, the first scan may still be running.' });
  }
  if (parts[0] === 'favorites') return renderMediaView({ favorite: '1' }, { title: 'Favorites', emptyTitle: 'No favorites yet', emptyText: 'Tap the heart on any photo or video to keep it here.' });
  if (parts[0] === 'videos') return renderMediaView({ type: 'video' }, { title: 'Videos', emptyTitle: 'No videos yet', emptyText: 'Upload MP4, MOV, WebM or MKV files and they will show up here and in your timeline.', upload: true });
  if (query.q || query.from || query.to) {
    const bits = [query.q && `"${query.q}"`, query.from && `from ${query.from}`, query.to && `to ${query.to}`].filter(Boolean).join(' ');
    return renderMediaView({ q: query.q || '', from: query.from || '', to: query.to || '' }, { title: 'Search results', sub: bits, emptyTitle: 'No matches', emptyText: 'Try a year (2023), a month (june 2024), a date (2024-06-15), "videos", or part of a filename.' });
  }
  return renderMediaView({}, { timeline: true, emptyTitle: `Welcome, ${state.user.display_name}`, emptyText: 'Your library is empty. Drop photos or videos anywhere on this page, or use Upload. Picturd reads the capture date from each file and builds your timeline.', upload: true });
}

// ---------- Media grid views ----------
async function renderMediaView(params, opts = {}) {
  state.params = params; state.photos = []; state.byId.clear(); state.next = null; state.groupCursor = null; state.monthCounts = null;
  const token = (state.route = Symbol());
  const head = opts.title || opts.head ? `<div class="page-head">${opts.head || `<h1>${esc(opts.title)}</h1>`}<div class="sub" id="subline">${esc(opts.sub || '')}</div></div>` : '';
  view.innerHTML = `${head}<div id="groups"><div class="skeleton">${'<i style="width:calc(var(--tile-h)*1.4)"></i><i style="width:calc(var(--tile-h)*.8)"></i><i style="width:var(--tile-h)"></i>'.repeat(3)}</div></div>
    <div class="loading" id="loadingMsg" hidden>Loading…</div><div class="sentinel" id="sentinel"></div>`;
  const timeline = opts.timeline ? api('/api/timeline').catch(() => null) : null;
  await loadMore(token);
  if (token !== state.route) return;
  $('.skeleton')?.remove();
  if (!state.photos.length) {
    $('#groups').innerHTML = `<div class="empty"><div class="art">${emptyArt()}</div><h2>${esc(opts.emptyTitle)}</h2><div>${esc(opts.emptyText)}</div>
      ${opts.upload ? `<button class="btn primary" onclick="document.getElementById('fileInput').click()">${ICON.plus}Upload</button>` : ''}</div>`;
    return;
  }
  if (!opts.title && !opts.head) {}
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
  for (const p of photos) {
    state.photos.push(p); state.byId.set(p.id, p);
    const month = p.taken_at.slice(0, 7), day = p.taken_at.slice(0, 10);
    let c = state.groupCursor;
    if (!c || c.month !== month) {
      const h = document.createElement('h2'); h.className = 'month-h'; h.dataset.month = month;
      h.textContent = fmtMonth.format(parseLocal(month + '-01'));
      addMonthCount(h);
      const days = document.createElement('div'); days.className = 'month-days';
      groups.append(h, days);
      c = state.groupCursor = { month, days };
    }
    if (c.day !== day) {
      const g = document.createElement('section'); g.className = 'day-group'; g.dataset.day = day;
      g.innerHTML = `<div class="day-h"><button class="daysel" title="Select this day">${ICON.check.replace('<svg', '<svg style="width:12px;height:12px;stroke:#fff;stroke-width:3"')}</button>${esc(dayLabel(p.taken_at))}</div><div class="grid"></div>`;
      c.days.append(g);
      c.day = day; c.grid = $('.grid', g);
    }
    c.grid.append(tileEl(p));
  }
}

function tileEl(p) {
  const el = document.createElement('div');
  el.className = 'tile' + (state.selected.has(p.id) ? ' selected' : '');
  el.dataset.id = p.id;
  const r = p.width && p.height ? Math.max(0.5, Math.min(2.6, p.width / p.height)) : 1;
  el.style.setProperty('--r', r.toFixed(3));
  const badges = [p.favorite ? `<span class="fav">${ICON.heart}</span>` : '', p.read_only ? `<span class="drv" title="On drive: ${esc(p.source_name || '')}">${ICON.drive}</span>` : '', p.media_type === 'video' ? `<span class="dur">${ICON.play}${fmtDur(p.duration)}</span>` : ''].join('');
  el.innerHTML = `<img loading="lazy" decoding="async" alt="${esc(p.original_name)}" src="/media/thumb/${p.id}?v=${p.v || ''}" onload="this.classList.add('loaded')" onerror="this.classList.add('loaded')">
    <button class="check" aria-label="Select">${ICON.check}</button>${badges ? `<div class="badges">${badges}</div>` : ''}`;
  return el;
}
function refreshTile(p) { view.querySelector(`.tile[data-id="${p.id}"]`)?.replaceWith(tileEl(p)); }

view.addEventListener('click', (e) => {
  const daysel = e.target.closest('.daysel');
  if (daysel) {
    const ids = $$('.tile', daysel.closest('.day-group')).map((t) => +t.dataset.id);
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
  if (h) window.scrollTo({ top: h.getBoundingClientRect().top + window.scrollY - parseInt(getComputedStyle(document.documentElement).getPropertyValue('--top')) + 1, behavior: 'smooth' });
});
let scrollRaf;
window.addEventListener('scroll', () => { cancelAnimationFrame(scrollRaf); scrollRaf = requestAnimationFrame(updateScrubberCurrent); }, { passive: true });
function updateScrubberCurrent() {
  if ($('#scrubber').hidden) return;
  let cur = null;
  for (const h of $$('.month-h')) { if (h.getBoundingClientRect().top <= 120) cur = h.dataset.month; else break; }
  cur ??= $('.month-h')?.dataset.month;
  $$('#scrubber .mo').forEach((m) => m.classList.toggle('cur', m.dataset.month === cur));
}

// ---------- Selection ----------
function syncSelection() {
  const n = state.selected.size;
  document.body.classList.toggle('selecting', n > 0);
  $('#selbar').hidden = n === 0;
  $('#selCount').textContent = `${n} selected`;
  $$('.tile', view).forEach((t) => t.classList.toggle('selected', state.selected.has(+t.dataset.id)));
  $$('.day-group', view).forEach((g) => {
    const tiles = $$('.tile', g);
    g.classList.toggle('allsel', tiles.length > 0 && tiles.every((t) => t.classList.contains('selected')));
  });
  const ids = [...state.selected];
  $('#selFav').textContent = ids.length && ids.every((id) => state.byId.get(id)?.favorite) ? 'Unfavorite' : 'Favorite';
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
  await api(`/api/albums/${state.album.id}/photos/remove`, { method: 'POST', body: { photoIds: ids } });
  toast(`Removed ${ids.length} from ${state.album.name}`);
  route();
};
$('#selDelete').onclick = async () => {
  const ids = [...state.selected];
  const onDrive = ids.filter((id) => state.byId.get(id)?.read_only).length;
  if (onDrive === ids.length) return toast('Items on drives are read-only here. Manage those files on the drive itself.');
  if (!(await confirmModal(`Delete ${plural(ids.length - onDrive, 'item')}?`, `The original files and thumbnails are removed from the server. This cannot be undone.${onDrive ? ` ${plural(onDrive, 'item')} on drives will be skipped, since drives are read-only.` : ''}`, 'Delete'))) return;
  const r = await api('/api/photos/bulk', { method: 'POST', body: { ids, action: 'delete' } });
  toast(`Deleted ${plural(r.count, 'item')}${r.skipped ? ` · ${r.skipped} on drives skipped` : ''}`);
  route(); loadStats();
};

// ---------- Albums ----------
function rangeLabel(a, b) {
  const x = fmtMonthShort.format(parseLocal(a)), y = fmtMonthShort.format(parseLocal(b));
  return x === y ? x : `${x} – ${y}`;
}
async function renderAlbums() {
  const token = (state.route = Symbol()); state.photos = [];
  const { albums } = await api('/api/albums');
  if (token !== state.route) return;
  view.innerHTML = `<div class="page-head"><h1>Albums</h1><div class="sub">${plural(albums.length, 'album')}</div></div>
    <div class="albums">
      <a class="album-card new" href="#" id="newAlbum"><div class="cover">${ICON.plus}</div><div class="name">New album</div><div class="meta">Collect photos and videos together</div></a>
      ${albums.map((a) => `<a class="album-card" href="#/album/${a.id}">
        <div class="cover">${a.cover_id ? `<img loading="lazy" src="/media/thumb/${a.cover_id}" alt="">` : ICON.folder}</div>
        <div class="name">${esc(a.name)}</div><div class="meta">${plural(a.count, 'item')}${a.first_taken ? ' · ' + rangeLabel(a.first_taken, a.last_taken) : ''}</div></a>`).join('')}
    </div>`;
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
  $('#selRemove').hidden = false;
  const head = `<h1 id="albumTitle" title="Click to rename" style="cursor:text">${esc(album.name)}</h1>
    <div class="sub">${plural(album.count, 'item')}${album.first_taken ? ' · ' + rangeLabel(album.first_taken, album.last_taken) : ''}</div>
    <div class="actions"><button class="btn" id="albumAdd">${ICON.plus}Upload to album</button><button class="btn ghost" id="albumDel">Delete album</button></div>`;
  await renderMediaView({ album: id }, { head, sub: ' ', emptyTitle: 'This album is empty', emptyText: 'Select items in your timeline and choose "Add to album", or drop files here to upload straight into this album.' });
  $('#subline')?.remove();
  $('#albumTitle').onclick = async () => {
    const name = await promptModal('Rename album', 'Album name', album.name);
    if (name && name !== album.name) { await api(`/api/albums/${id}`, { method: 'PATCH', body: { name } }); route(); }
  };
  $('#albumAdd').onclick = () => $('#fileInput').click();
  $('#albumDel').onclick = async () => {
    if (!(await confirmModal(`Delete "${album.name}"?`, 'The album is removed. Its photos and videos stay in your library.', 'Delete album'))) return;
    await api(`/api/albums/${id}`, { method: 'DELETE' });
    location.hash = '#/albums';
  };
}

async function pickAlbum(photoIds, done) {
  const { albums } = await api('/api/albums');
  const body = $('#modalBody');
  body.innerHTML = `<h2>Add ${plural(photoIds.length, 'item')} to album</h2><div class="list">
    <button data-new="1"><span class="ph">${ICON.plus}</span><span>New album…</span></button>
    ${albums.map((a) => `<button data-id="${a.id}">${a.cover_id ? `<img src="/media/thumb/${a.cover_id}" alt="">` : `<span class="ph">${ICON.folder}</span>`}<span><b>${esc(a.name)}</b><br><small class="muted">${plural(a.count, 'item')}</small></span></button>`).join('')}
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
async function renderProfile() {
  const token = (state.route = Symbol());
  const me = await api('/api/me');
  if (token !== state.route) return;
  state.user = { ...state.user, ...me }; renderAccount();
  const s = me.settings || {};
  view.innerHTML = `
    <div class="cards">
      <div class="card">
        <div class="profile-head">${avatarHtml(me, 'lg')}<div><h1>${esc(me.display_name)}</h1><div class="muted">@${esc(me.username)}${me.is_admin ? '<span class="tag">Admin</span>' : ''}</div></div></div>
        <div class="stat-row">
          <div class="stat"><b>${me.stats.photos.toLocaleString()}</b><small>Photos</small></div>
          <div class="stat"><b>${me.stats.videos.toLocaleString()}</b><small>Videos</small></div>
          <div class="stat"><b>${me.stats.albums.toLocaleString()}</b><small>Albums</small></div>
          <div class="stat"><b>${fmtSize(me.stats.bytes)}</b><small>Storage used</small></div>
        </div>
      </div>
      <form class="card" id="profileForm">
        <h2>Profile</h2>
        <label class="field"><span>Display name</span><input name="display_name" value="${esc(me.display_name)}" maxlength="60" required></label>
        <div class="field"><span>Color</span></div>
        <div class="swatches">${COLORS.map((c) => `<button type="button" data-color="${c}" class="${c === me.color ? 'on' : ''}" style="background:${c}" aria-label="Color ${c}"></button>`).join('')}</div>
        <div class="row"><button class="btn primary">Save profile</button></div>
      </form>
      <div class="card">
        <h2>Appearance</h2>
        <div class="field"><span>Theme</span></div>
        <div class="seg" id="themeSeg">${['system', 'light', 'dark'].map((t) => `<button type="button" data-theme="${t}" class="${(s.theme || 'system') === t ? 'on' : ''}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div>
        <label class="field"><span>Thumbnail size</span><input type="range" id="profileZoom" min="110" max="360" step="10" value="${s.tileSize || 200}" style="accent-color:var(--accent);padding:0"></label>
      </div>
      <form class="card" id="pwForm">
        <h2>Change password</h2>
        <label class="field"><span>Current password</span><input name="current_password" type="password" autocomplete="current-password" required></label>
        <div class="two">
          <label class="field"><span>New password</span><input name="new_password" type="password" autocomplete="new-password" minlength="8" required></label>
          <label class="field"><span>Repeat new password</span><input name="repeat" type="password" autocomplete="new-password" minlength="8" required></label>
        </div>
        <div class="form-error" id="pwError" hidden></div>
        <div class="row"><button class="btn primary">Update password</button></div>
      </form>
    </div>`;
  let color = me.color;
  $('.swatches').onclick = (e) => {
    const b = e.target.closest('[data-color]'); if (!b) return;
    color = b.dataset.color; $$('.swatches button').forEach((x) => x.classList.toggle('on', x === b));
  };
  $('#profileForm').onsubmit = async (e) => {
    e.preventDefault();
    const u = await api('/api/me', { method: 'PATCH', body: { display_name: e.target.display_name.value, color } });
    state.user = { ...state.user, ...u }; toast('Profile saved'); renderProfile();
  };
  $('#themeSeg').onclick = (e) => {
    const b = e.target.closest('[data-theme]'); if (!b) return;
    $$('#themeSeg button').forEach((x) => x.classList.toggle('on', x === b));
    saveSettings({ theme: b.dataset.theme });
  };
  $('#profileZoom').oninput = (e) => saveSettings({ tileSize: +e.target.value });
  $('#pwForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target, err = $('#pwError');
    err.hidden = true;
    if (f.new_password.value !== f.repeat.value) { err.textContent = 'The new passwords don\'t match'; err.hidden = false; return; }
    try {
      await api('/api/me', { method: 'PATCH', body: { current_password: f.current_password.value, new_password: f.new_password.value } });
      f.reset(); toast('Password updated');
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  };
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
  const statusClass = (st) => (!st ? '' : st.startsWith('error') ? 'err' : st.startsWith('warning') ? 'warn' : '');
  view.innerHTML = `<div class="page-head"><h1>Drives</h1><div class="sub">Folders Picturd indexes in place. Files stay where they are and are never changed.</div>
      <div class="actions"><button class="btn primary" id="addDrive">${ICON.plus}Add drive</button></div></div>
    <div class="cards">
      ${drives.map((d) => {
        const busy = d.scan;
        const dot = busy ? 'busy' : !d.enabled ? '' : d.online ? 'on' : 'off';
        const state_ = busy ? (busy.state === 'queued' ? 'Waiting to scan…' : `Scanning… ${busy.found.toLocaleString()} found, ${busy.added} new${busy.updated ? `, ${busy.updated} updated` : ''}${busy.current ? ` · ${esc(busy.current)}` : ''}`)
          : !d.enabled ? 'Disabled: hidden from everyone and not scanned' : !d.online ? 'Folder not found. Check that the drive is mounted into the container.' : '';
        return `<div class="card drive-card" data-id="${d.id}">
          <div class="drive-top"><div class="drive-icon">${ICON.drive}</div>
            <div class="info"><b>${esc(d.name)}</b><code>${esc(d.path)}</code></div>
            <div class="drive-actions">
              <button class="btn" data-act="scan" ${busy || !d.enabled ? 'disabled' : ''}>${ICON.scan}Scan now</button>
              <button class="btn ghost" data-act="edit">Edit</button>
            </div></div>
          <div class="drive-meta"><span><i class="dot ${dot}"></i>${busy ? 'Scanning' : !d.enabled ? 'Disabled' : d.online ? 'Online' : 'Offline'}</span>
            <span>${plural(d.photos, 'photo')} · ${plural(d.videos, 'video')} · ${fmtSize(d.bytes)}</span>
            <span>Rescan: ${intervalLabel(d.scan_interval_min)}</span><span>Last scan: ${timeAgo(d.last_scan_at)}</span></div>
          ${state_ ? `<div class="drive-status ${busy ? '' : 'warn'}">${state_}</div>` : d.last_scan_status ? `<div class="drive-status ${statusClass(d.last_scan_status)}">${esc(d.last_scan_status.replace(/^ok: /, ''))}</div>` : ''}
          <div class="chips"><span class="muted small" style="margin-right:4px">Access:</span>${d.user_ids.length ? d.user_ids.map((id) => userById.get(id)).filter(Boolean).map((u) => `<span class="chip-user">${avatarHtml(u)}${esc(u.display_name)}</span>`).join('') : '<span class="muted small">Nobody yet</span>'}</div>
        </div>`;
      }).join('') || `<div class="card help-box"><h2>No drives yet</h2>
        Mount a folder or disk into the container under <code>${esc(roots[0])}</code>, for example <code>/mnt/photos:${esc(roots[0])}/photos:ro</code> in your stack or compose file. Then click <b>Add drive</b>, pick the folder and choose who can see it.
        Picturd reads the files where they are, makes thumbnails, and rescans on a schedule to pick up new, changed and deleted files.</div>`}
    </div>`;
  $('#addDrive').onclick = () => driveModal(null, users, roots);
  view.querySelector('.cards').onclick = async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const d = drives.find((x) => x.id === +b.closest('.drive-card').dataset.id);
    try {
      if (b.dataset.act === 'scan') { await api(`/api/drives/${d.id}/scan`, { method: 'POST' }); renderDrives(); }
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
    <div class="field"><span>Who can see it</span></div>
    <div class="checks">${users.map((u) => `<label><input type="checkbox" name="user" value="${u.id}" ${d ? (d.user_ids.includes(u.id) ? 'checked' : '') : 'checked'}>${avatarHtml(u)}<span>${esc(u.display_name)} <small class="muted">@${esc(u.username)}</small></span></label>`).join('')}</div>
    ${d ? `<label class="check-field"><input type="checkbox" name="enabled" ${d.enabled ? 'checked' : ''}> Enabled (uncheck to hide it from everyone and stop scanning)</label>` : ''}
    <div class="form-error" hidden></div>
    <div class="row">${d ? '<button class="btn danger-ghost" type="button" data-remove style="margin-right:auto">Remove</button>' : ''}<button class="btn ghost" type="button" data-cancel>Cancel</button><button class="btn primary">${d ? 'Save' : 'Add and scan'}</button></div></form>`;
  openModal();
  const form = $('form', body), err = $('.form-error', body);
  const showErr = (m) => { err.textContent = m; err.hidden = false; };
  $('[data-cancel]', body).onclick = closeModal;

  async function browse(p) {
    const picker = $('#picker', body);
    try {
      const r = await api(`/api/drives/folders?path=${encodeURIComponent(p || '')}`);
      folder = r.path || '';
      if (!form.name.dataset.touched) form.name.value = r.parent === '' || !folder ? '' : folder.split('/').filter(Boolean).pop() || '';
      picker.innerHTML = `<div class="crumb">${r.path ? `<button type="button" data-go="${esc(r.parent ?? '')}">← Up</button><span>${esc(r.path)}</span>` : '<span>Choose a mounted folder</span>'}</div>
        <div class="list">${r.folders.map((f) => `<button type="button" data-go="${esc(f.path)}" ${f.exists === false ? 'disabled' : ''}>${ICON.folder}<span>${esc(f.name)}</span>${f.exists === false ? '<small class="muted">(not mounted)</small>' : ''}</button>`).join('') || '<div class="empty-f">No sub-folders. Use this folder, or go up.</div>'}</div>`;
      err.hidden = true;
    } catch (ex) { showErr(ex.message); }
  }
  if (!d) {
    $('#picker', body).onclick = (e) => { const b = e.target.closest('[data-go]'); if (b) browse(b.dataset.go); };
    form.name.addEventListener('input', () => (form.name.dataset.touched = '1'));
    browse(roots.length === 1 ? roots[0] : '');
  }
  const remove = $('[data-remove]', body);
  if (remove) remove.onclick = async () => {
    closeModal();
    if (!(await confirmModal(`Remove "${d.name}"?`, `Picturd forgets the ${plural(d.photos + d.videos, 'item')} it indexed and deletes their thumbnails. Favorites and album entries for them go too. The files on the drive are not touched.`, 'Remove drive'))) return;
    try { await api(`/api/drives/${d.id}`, { method: 'DELETE' }); toast('Drive removed'); renderDrives(); loadDriveNav(); } catch (ex) { toast(ex.message); }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const body_ = { name: form.name.value, scan_interval_min: +form.interval.value, user_ids: $$('input[name=user]:checked', form).map((c) => +c.value) };
    try {
      if (d) await api(`/api/drives/${d.id}`, { method: 'PATCH', body: { ...body_, enabled: form.enabled.checked } });
      else {
        if (!folder) return showErr('Open the folder you want to add first.');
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
function confirmModal(title, text, okLabel = 'OK') {
  return new Promise((resolve) => {
    const body = $('#modalBody');
    body.innerHTML = `<h2>${esc(title)}</h2><p>${esc(text)}</p><div class="row"><button class="btn ghost" data-v="0">Cancel</button><button class="btn danger" data-v="1">${esc(okLabel)}</button></div>`;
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
    <kbd>← →</kbd><span>Previous / next in viewer</span><kbd>Space</kbd><span>Play / pause video</span><kbd>i</kbd><span>Info panel</span><kbd>f</kbd><span>Favorite</span><kbd>Del</kbd><span>Delete</span><kbd>?</kbd><span>This list</span></div>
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
  viewer.hidden = true; vImg.removeAttribute('src'); stopVideo();
  document.body.style.overflow = '';
  if (!fromRoute && history.state?.viewer) history.back();
  if (vDirty && !fromRoute) { vDirty = false; route(); }
}
window.addEventListener('popstate', () => { if (!viewer.hidden) { viewer.hidden = true; stopVideo(); document.body.style.overflow = ''; if (vDirty) { vDirty = false; route(); } } });

function showItem() {
  const p = state.photos[vIndex]; if (!p) return;
  const isVideo = p.media_type === 'video';
  viewer.classList.toggle('video', isVideo);
  $('#vUnsupported').hidden = true;
  stopVideo();
  if (isVideo) {
    vImg.hidden = true; vVideo.hidden = false;
    vVideo.poster = `/media/preview/${p.id}?v=${p.v || ''}`;
    vVideo.src = `/media/original/${p.id}?v=${p.v || ''}`;
    vVideo.play().catch(() => {});
  } else {
    vVideo.hidden = true; vImg.hidden = false;
    vImg.src = `/media/thumb/${p.id}?v=${p.v || ''}`; // instant low-res, then the sharp preview
    const hi = new Image(); hi.src = `/media/preview/${p.id}?v=${p.v || ''}`;
    hi.onload = () => { if (state.photos[vIndex]?.id === p.id) vImg.src = hi.src; };
  }
  $('#vTitle').textContent = p.original_name;
  $('#vSub').textContent = fmtViewer.format(parseLocal(p.taken_at)) + (isVideo ? ` · ${fmtDur(p.duration)}` : '');
  $('#vCount').textContent = `${vIndex + 1} / ${state.next ? `${state.photos.length}+` : state.photos.length}`;
  $('#vFav').classList.toggle('on', p.favorite);
  $('#vDelete').hidden = !!p.read_only;
  $('#vDownload').href = $('#vUnsupportedDl').href = `/media/original/${p.id}?download=1`;
  $('#vPrev').disabled = vIndex === 0;
  $('#vNext').disabled = vIndex === state.photos.length - 1 && !state.next;
  [vIndex - 1, vIndex + 1].forEach((i) => { const n = state.photos[i]; if (n) new Image().src = `/media/preview/${n.id}?v=${n.v || ''}`; });
  if (vIndex > state.photos.length - 10 && state.next) loadMore();
  if (!$('#vInfoPanel').hidden) renderInfo(p);
  view.querySelector(`.tile[data-id="${p.id}"]`)?.scrollIntoView({ block: 'nearest' });
}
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
      <div class="v">${esc(fmtTime.format(d))} · ${src}${full.read_only ? '' : ' · <button class="edit-date" id="editDate">Edit</button>'}</div></div></div>
    ${full.read_only ? `<div class="item">${ICON.drive}<div><div class="k">${esc(full.source_name || 'Drive')}</div><div class="v">${esc(full.rel_path || '')} · read-only</div></div></div>` : ''}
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
$('#vDelete').onclick = async () => {
  const p = state.photos[vIndex];
  if (!(await confirmModal(`Delete this ${p.media_type === 'video' ? 'video' : 'photo'}?`, `${p.original_name} will be removed from the server. This cannot be undone.`, 'Delete'))) return;
  await api(`/api/photos/${p.id}`, { method: 'DELETE' });
  view.querySelector(`.tile[data-id="${p.id}"]`)?.remove();
  state.photos.splice(vIndex, 1); state.byId.delete(p.id);
  loadStats();
  if (!state.photos.length) { closeViewer(); return route(); }
  vIndex = Math.min(vIndex, state.photos.length - 1); showItem();
};
// Hide controls after a moment of no mouse movement.
let idleTimer;
function poke() { viewer.classList.remove('idle'); clearTimeout(idleTimer); idleTimer = setTimeout(() => viewer.classList.add('idle'), 2800); }
viewer.addEventListener('mousemove', poke);
// Swipe on touch screens (not while scrubbing a video).
let touchX = null;
viewer.addEventListener('touchstart', (e) => { touchX = e.target === vVideo ? null : e.touches[0].clientX; poke(); }, { passive: true });
viewer.addEventListener('touchend', (e) => { if (touchX == null) return; const dx = e.changedTouches[0].clientX - touchX; if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1); touchX = null; });

document.addEventListener('keydown', (e) => {
  if (!state.user) return;
  if (e.key === 'Escape') {
    if (!$('#modal').hidden) { (modalEscape || closeModal)(); return; }
    if (!$('#datePop').hidden) { $('#datePop').hidden = true; return; }
    if (!viewer.hidden) return closeViewer();
    if (state.selected.size) return clearSelection();
    return;
  }
  if (!$('#modal').hidden || e.target.matches('input, textarea, select')) return;
  if (viewer.hidden) {
    if (e.key === '/') { e.preventDefault(); $('#searchInput').focus(); }
    else if (e.key === 'u') $('#fileInput').click();
    else if (e.key === '?') showShortcuts();
    return;
  }
  poke();
  if (e.key === 'ArrowRight') step(1);
  else if (e.key === 'ArrowLeft') step(-1);
  else if (e.key === ' ' && !vVideo.hidden && e.target !== vVideo) { e.preventDefault(); vVideo.paused ? vVideo.play() : vVideo.pause(); }
  else if (e.key === 'i') toggleInfo();
  else if (e.key === 'f') $('#vFav').click();
  else if (e.key === 'Delete') $('#vDelete').click();
  else if (e.key === '?') showShortcuts();
});

// ---------- Search ----------
function go(q, from, to) {
  const qs = new URLSearchParams(); if (q) qs.set('q', q); if (from) qs.set('from', from); if (to) qs.set('to', to);
  location.hash = qs.toString() ? `#/search?${qs}` : '#/';
}
$('#searchForm').onsubmit = (e) => { e.preventDefault(); $('#searchInput').blur(); go($('#searchInput').value.trim(), $('#fromDate').value, $('#toDate').value); };
$('#searchInput').addEventListener('search', () => { if (!$('#searchInput').value && parseHash().query.q) go('', $('#fromDate').value, $('#toDate').value); });
$('#dateFilterBtn').onclick = () => { $('#datePop').hidden = !$('#datePop').hidden; };
$('#applyDates').onclick = () => { $('#datePop').hidden = true; go($('#searchInput').value.trim(), $('#fromDate').value, $('#toDate').value); };
$('#clearDates').onclick = () => { $('#fromDate').value = $('#toDate').value = ''; $('#datePop').hidden = true; go($('#searchInput').value.trim()); };
$('#menuBtn').onclick = () => document.body.classList.toggle('nav-open');
$('#scrim').onclick = () => document.body.classList.remove('nav-open');

// ---------- Upload ----------
$('#fileInput').onchange = (e) => { uploadFiles([...e.target.files]); e.target.value = ''; };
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
async function uploadFiles(files) {
  const ok = files.filter((f) => ACCEPT.test(f.name));
  const skipped = files.length - ok.length;
  if (!ok.length) return toast(skipped ? 'Those files aren\'t supported. Picturd takes JPEG, PNG, WebP, GIF, TIFF, AVIF, MP4, MOV, WebM and MKV.' : 'No files');
  const albumId = state.album?.id;
  const box = $('#uploads'); box.hidden = false;
  const total = ok.reduce((s, f) => s + f.size, 0) || 1;
  let sent = 0, current = '';
  const counts = { added: 0, duplicate: 0, error: 0, unsupported: skipped };
  const errors = [];
  const label = `Uploading ${plural(ok.length, 'file')}…`;
  const render = (title) => {
    box.innerHTML = `<div class="h"><span>${title}</span><button class="icon-btn" style="width:28px;height:28px" aria-label="Hide" onclick="this.closest('.uploads').hidden=true"><svg viewBox="0 0 24 24" style="width:16px;height:16px"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
      <div class="bar"><i style="width:${Math.round((sent / total) * 100)}%"></i></div>
      <div class="d">${counts.added} added${counts.duplicate ? ` · ${counts.duplicate} already in library` : ''}${counts.error ? ` · ${counts.error} failed` : ''}${counts.unsupported ? ` · ${counts.unsupported} skipped` : ''}</div>
      ${current ? `<div class="cur">${esc(current)}</div>` : ''}${errors.length ? `<div class="cur" style="color:var(--danger)">${esc(errors.slice(-1)[0])}</div>` : ''}`;
  };
  render(label);
  // Batches of up to 8 files / 64 MB; big videos go alone.
  const batches = []; let cur = [], curSize = 0;
  for (const f of ok) { if (cur.length && (cur.length >= 8 || curSize + f.size > 64e6)) { batches.push(cur); cur = []; curSize = 0; } cur.push(f); curSize += f.size; }
  if (cur.length) batches.push(cur);
  for (const batch of batches) {
    const fd = new FormData();
    if (albumId) fd.append('albumId', albumId);
    batch.forEach((f) => fd.append('lastModified', f.lastModified));
    batch.forEach((f) => fd.append('files', f, f.name));
    const batchSize = batch.reduce((s, f) => s + f.size, 0), base = sent;
    current = batch.length === 1 ? batch[0].name : `${batch[0].name} and ${batch.length - 1} more`;
    try {
      const res = await xhrUpload(fd, (loaded) => {
        sent = base + Math.min(loaded, batchSize);
        render(loaded >= batchSize ? 'Processing…' : label);
      });
      res.results.forEach((r) => { counts[r.status] = (counts[r.status] || 0) + 1; if (r.status === 'error') errors.push(`${r.name}: ${r.error}`); });
    } catch (e) { counts.error += batch.length; errors.push(e.message); }
    sent = base + batchSize;
  }
  current = '';
  render(counts.error ? 'Upload finished with errors' : 'Upload complete');
  if (!counts.error) setTimeout(() => (box.hidden = true), 5000);
  loadStats();
  if (!state.selected.size && viewer.hidden && !/^#\/(profile|users)/.test(location.hash)) route();
}
function xhrUpload(fd, onProgress) {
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
    x.send(fd);
  });
}

// ---------- Misc ----------
async function loadStats() {
  try {
    const me = await api('/api/me');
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
