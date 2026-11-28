// Picturd frontend: no build step, plain ES modules.
const $ = (s, el = document) => el.querySelector(s);
const view = $('#view');
const ICON = {
  check: '<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg>',
  heart: '<svg viewBox="0 0 24 24"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  cal: '<svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/></svg>',
  img: '<svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 15l4-4 4 4 3-3 5 5"/></svg>',
  cam: '<svg viewBox="0 0 24 24"><path d="M4 8h4l2-3h4l2 3h4v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  pin: '<svg viewBox="0 0 24 24"><path d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11z"/><circle cx="12" cy="10" r="2"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3 7h7l2 2h9v10H3z"/></svg>',
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

async function api(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: opts.body && !(opts.body instanceof FormData) ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body && !(opts.body instanceof FormData) ? JSON.stringify(opts.body) : opts.body,
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
  return res.json();
}

// ---------- Dates ----------
const parseLocal = (s) => { const [d, t = '00:00:00'] = s.split('T'); const [y, m, dd] = d.split('-').map(Number); const [h, mi, se] = t.split(':').map(Number); return new Date(y, m - 1, dd, h || 0, mi || 0, se || 0); };
const fmtMonth = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
const fmtDay = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const fmtDayYear = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const fmtFull = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short' });
function dayLabel(s) {
  const d = parseLocal(s), now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((today - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.getFullYear() === now.getFullYear() ? fmtDay.format(d) : fmtDayYear.format(d);
}
const fmtSize = (b) => b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.round(b / 1e3)} KB`;

// ---------- State ----------
const state = {
  route: null,
  photos: [],        // photos loaded for the current view, in display order
  byId: new Map(),
  next: null,
  loading: false,
  params: {},
  selected: new Set(),
  album: null,
  groupCursor: null, // { month, day, grid, group }
};

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 2600);
}

// ---------- Router ----------
function parseHash() {
  const [path, qs] = location.hash.slice(1).split('?');
  return { path: path || '/', query: Object.fromEntries(new URLSearchParams(qs || '')) };
}
window.addEventListener('hashchange', route);
async function route() {
  closeViewer(true);
  clearSelection();
  document.body.classList.remove('nav-open');
  const { path, query } = parseHash();
  const parts = path.split('/').filter(Boolean);
  const nav = parts[0] === 'album' ? 'albums' : parts[0] || 'timeline';
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === nav && !query.q));
  $('#searchInput').value = query.q || '';
  $('#fromDate').value = query.from || ''; $('#toDate').value = query.to || '';
  $('#dateFilterBtn').classList.toggle('on', !!(query.from || query.to));
  state.album = null;
  $('#selRemove').hidden = true;

  if (parts[0] === 'albums') return renderAlbums();
  if (parts[0] === 'album' && parts[1]) return renderAlbum(+parts[1]);
  if (parts[0] === 'favorites') return renderPhotoView({ favorite: '1' }, { title: 'Favorites', emptyTitle: 'No favorites yet', emptyText: 'Tap the heart on any photo to keep it here.' });
  if (query.q || query.from || query.to) {
    const bits = [query.q && `"${query.q}"`, query.from && `from ${query.from}`, query.to && `to ${query.to}`].filter(Boolean).join(' ');
    return renderPhotoView({ q: query.q || '', from: query.from || '', to: query.to || '' }, { title: 'Search results', sub: bits, emptyTitle: 'No matches', emptyText: 'Try a year (2023), a month (june 2024), a date (2024-06-15), or part of a filename.' });
  }
  return renderPhotoView({}, { emptyTitle: 'Your library is empty', emptyText: 'Drop photos anywhere on this page, or use Upload. Picturd reads the capture date from each photo and builds your timeline.', upload: true });
}

// ---------- Photo grid views ----------
async function renderPhotoView(params, opts = {}) {
  state.params = params; state.photos = []; state.byId.clear(); state.next = null; state.groupCursor = null;
  const token = (state.route = Symbol());
  view.innerHTML = `${opts.title || opts.head ? `<div class="page-head">${opts.head || `<h1>${esc(opts.title)}</h1>`}${opts.sub ? `<div class="sub">${esc(opts.sub)}</div>` : ''}</div>` : ''}
    <div id="groups"></div><div class="loading" id="loadingMsg">Loading…</div><div class="sentinel" id="sentinel"></div>`;
  state.emptyOpts = opts;
  await loadMore(token);
  if (token !== state.route) return;
  if (!state.photos.length) {
    $('#loadingMsg').remove();
    $('#groups').innerHTML = `<div class="empty"><div class="art">${emptyArt()}</div><h2>${esc(opts.emptyTitle)}</h2><div>${esc(opts.emptyText)}</div>
      ${opts.upload ? `<button class="btn primary" onclick="document.getElementById('fileInput').click()">Upload photos</button>` : ''}</div>`;
    return;
  }
  observeSentinel(token);
}

let observer;
function observeSentinel(token) {
  observer?.disconnect();
  observer = new IntersectionObserver((entries) => {
    if (entries[0].isIntersecting && state.next && !state.loading && token === state.route) loadMore(token);
  }, { rootMargin: '1200px' });
  observer.observe($('#sentinel'));
}

async function loadMore(token = state.route) {
  if (state.loading) return;
  state.loading = true;
  try {
    const qs = new URLSearchParams({ ...state.params, limit: 240 });
    if (state.next) qs.set('before', state.next);
    for (const [k, v] of [...qs]) if (!v) qs.delete(k);
    const data = await api(`/api/photos?${qs}`);
    if (token !== state.route) return;
    state.next = data.next;
    appendPhotos(data.photos);
    const lm = $('#loadingMsg'); if (lm) lm.hidden = !state.next;
  } catch (e) { toast(e.message); } finally { state.loading = false; }
}

function appendPhotos(photos) {
  const groups = $('#groups');
  for (const p of photos) {
    state.photos.push(p); state.byId.set(p.id, p);
    const month = p.taken_at.slice(0, 7), day = p.taken_at.slice(0, 10);
    let c = state.groupCursor;
    if (!c || c.month !== month) {
      const h = document.createElement('h2'); h.className = 'month-h'; h.textContent = fmtMonth.format(parseLocal(month + '-01'));
      const days = document.createElement('div'); days.className = 'month-days';
      groups.append(h, days);
      c = state.groupCursor = { month, days };
    }
    if (c.day !== day) {
      const g = document.createElement('section'); g.className = 'day-group'; g.dataset.day = day;
      g.innerHTML = `<div class="day-h"><button class="daysel" title="Select day">${ICON.check.replace('<svg', '<svg style="width:12px;height:12px;stroke:#fff;stroke-width:3"')}</button>${esc(dayLabel(p.taken_at))}</div><div class="grid"></div>`;
      c.days.append(g);
      c.day = day; c.group = g; c.grid = $('.grid', g);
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
  el.innerHTML = `<img loading="lazy" decoding="async" alt="${esc(p.original_name)}" src="/media/thumb/${p.id}" onload="this.classList.add('loaded')">
    <button class="check" aria-label="Select">${ICON.check}</button>${p.favorite ? `<span class="fav">${ICON.heart}</span>` : ''}`;
  return el;
}

function refreshTile(p) {
  const old = view.querySelector(`.tile[data-id="${p.id}"]`);
  if (old) old.replaceWith(tileEl(p));
}

view.addEventListener('click', (e) => {
  const daysel = e.target.closest('.daysel');
  if (daysel) {
    const g = daysel.closest('.day-group');
    const ids = [...g.querySelectorAll('.tile')].map((t) => +t.dataset.id);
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

// ---------- Selection ----------
function syncSelection() {
  const n = state.selected.size;
  document.body.classList.toggle('selecting', n > 0);
  $('#selbar').hidden = n === 0;
  $('#selCount').textContent = `${n} selected`;
  view.querySelectorAll('.tile').forEach((t) => t.classList.toggle('selected', state.selected.has(+t.dataset.id)));
  view.querySelectorAll('.day-group').forEach((g) => {
    const tiles = [...g.querySelectorAll('.tile')];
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
  if (!(await confirmModal(`Delete ${ids.length} photo${ids.length > 1 ? 's' : ''}?`, 'The original files and thumbnails are removed from the server. This cannot be undone.', 'Delete'))) return;
  await api('/api/photos/bulk', { method: 'POST', body: { ids, action: 'delete' } });
  toast(`Deleted ${ids.length} photo${ids.length > 1 ? 's' : ''}`);
  route(); loadStats();
};

// ---------- Albums ----------
async function renderAlbums() {
  state.route = Symbol(); state.photos = [];
  const { albums } = await api('/api/albums');
  view.innerHTML = `<div class="page-head"><h1>Albums</h1><div class="sub">${albums.length} album${albums.length === 1 ? '' : 's'}</div></div>
    <div class="albums">
      <a class="album-card new" href="#" id="newAlbum"><div class="cover">${ICON.plus}</div><div class="name">New album</div><div class="meta">Collect photos together</div></a>
      ${albums.map((a) => `<a class="album-card" href="#/album/${a.id}">
        <div class="cover">${a.cover_id ? `<img loading="lazy" src="/media/thumb/${a.cover_id}" alt="">` : ICON.folder}</div>
        <div class="name">${esc(a.name)}</div><div class="meta">${a.count} item${a.count === 1 ? '' : 's'}${a.first_taken ? ' · ' + rangeLabel(a.first_taken, a.last_taken) : ''}</div></a>`).join('')}
    </div>`;
  $('#newAlbum').onclick = async (e) => {
    e.preventDefault();
    const name = await promptModal('New album', 'Album name');
    if (!name) return;
    const a = await api('/api/albums', { method: 'POST', body: { name } });
    location.hash = `#/album/${a.id}`;
  };
}

function rangeLabel(a, b) {
  const f = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' });
  const x = f.format(parseLocal(a)), y = f.format(parseLocal(b));
  return x === y ? x : `${x} – ${y}`;
}

async function renderAlbum(id) {
  let album;
  try { album = await api(`/api/albums/${id}`); } catch { view.innerHTML = '<div class="empty"><h2>Album not found</h2></div>'; return; }
  state.album = album;
  $('#selRemove').hidden = false;
  const head = `<h1 id="albumTitle" title="Click to rename" style="cursor:text">${esc(album.name)}</h1>
    <div class="sub">${album.count} item${album.count === 1 ? '' : 's'}${album.first_taken ? ' · ' + rangeLabel(album.first_taken, album.last_taken) : ''}</div>
    <div class="actions"><button class="btn" id="albumAdd">${ICON.plus}Add photos</button><button class="btn ghost" id="albumDel">Delete album</button></div>`;
  await renderPhotoView({ album: id }, { head, emptyTitle: 'This album is empty', emptyText: 'Select photos in your timeline and choose "Add to album", or drop files here to upload straight into this album.' });
  $('#albumTitle').onclick = async () => {
    const name = await promptModal('Rename album', 'Album name', album.name);
    if (name && name !== album.name) { await api(`/api/albums/${id}`, { method: 'PATCH', body: { name } }); route(); }
  };
  $('#albumAdd').onclick = () => $('#fileInput').click();
  $('#albumDel').onclick = async () => {
    if (!(await confirmModal(`Delete "${album.name}"?`, 'The album is removed. Its photos stay in your library.', 'Delete album'))) return;
    await api(`/api/albums/${id}`, { method: 'DELETE' });
    location.hash = '#/albums';
  };
}

async function pickAlbum(photoIds, done) {
  const { albums } = await api('/api/albums');
  const body = $('#modalBody');
  body.innerHTML = `<h2>Add ${photoIds.length} to album</h2><div class="list">
    <button data-new="1"><span class="ph">${ICON.plus}</span><span>New album…</span></button>
    ${albums.map((a) => `<button data-id="${a.id}">${a.cover_id ? `<img src="/media/thumb/${a.cover_id}" alt="">` : `<span class="ph">${ICON.folder}</span>`}<span><b>${esc(a.name)}</b><br><small style="color:var(--muted)">${a.count} items</small></span></button>`).join('')}
    </div><div class="row"><button class="btn ghost" data-cancel="1">Cancel</button></div>`;
  $('#modal').hidden = false;
  body.onclick = async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.cancel) return closeModal();
    let albumId = +b.dataset.id, albumName = albums.find((a) => a.id === albumId)?.name;
    if (b.dataset.new) {
      closeModal();
      const name = await promptModal('New album', 'Album name'); if (!name) return;
      const a = await api('/api/albums', { method: 'POST', body: { name, photoIds } });
      toast(`Added to ${a.name}`); done?.(); return;
    }
    closeModal();
    await api(`/api/albums/${albumId}/photos`, { method: 'POST', body: { photoIds } });
    toast(`Added ${photoIds.length} to ${albumName}`); done?.();
  };
}

// ---------- Modals ----------
function closeModal() { $('#modal').hidden = true; $('#modalBody').onclick = null; }
$('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeModal(); });
function confirmModal(title, text, okLabel = 'OK') {
  return new Promise((resolve) => {
    const body = $('#modalBody');
    body.innerHTML = `<h2>${esc(title)}</h2><p>${esc(text)}</p><div class="row"><button class="btn ghost" data-v="0">Cancel</button><button class="btn danger" data-v="1">${esc(okLabel)}</button></div>`;
    $('#modal').hidden = false;
    body.onclick = (e) => { const b = e.target.closest('[data-v]'); if (b) { closeModal(); resolve(b.dataset.v === '1'); } };
    modalEscape = () => { closeModal(); resolve(false); };
  });
}
function promptModal(title, placeholder, value = '') {
  return new Promise((resolve) => {
    const body = $('#modalBody');
    body.innerHTML = `<h2>${esc(title)}</h2><form><input type="text" placeholder="${esc(placeholder)}" value="${esc(value)}" maxlength="200" required>
      <div class="row"><button class="btn ghost" type="button" data-cancel>Cancel</button><button class="btn primary">Save</button></div></form>`;
    $('#modal').hidden = false;
    const input = $('input', body); input.focus(); input.select();
    $('form', body).onsubmit = (e) => { e.preventDefault(); closeModal(); resolve(input.value.trim()); };
    $('[data-cancel]', body).onclick = () => { closeModal(); resolve(null); };
    modalEscape = () => { closeModal(); resolve(null); };
  });
}
let modalEscape = null;

// ---------- Viewer ----------
const viewer = $('#viewer'), vImg = $('#viewerImg');
let vIndex = -1;
function openViewer(id) {
  vIndex = state.photos.findIndex((p) => p.id === id);
  if (vIndex < 0) return;
  viewer.hidden = false;
  document.body.style.overflow = 'hidden';
  if (localStorage.getItem('picturd.info') === '1') toggleInfo(true);
  history.pushState({ viewer: id }, '');
  showPhoto();
}
function closeViewer(fromRoute) {
  if (viewer.hidden) return;
  viewer.hidden = true; vImg.removeAttribute('src');
  document.body.style.overflow = '';
  if (!fromRoute && history.state?.viewer) history.back();
}
window.addEventListener('popstate', () => { if (!viewer.hidden) { viewer.hidden = true; document.body.style.overflow = ''; } });

async function showPhoto() {
  const p = state.photos[vIndex]; if (!p) return;
  vImg.src = `/media/thumb/${p.id}`; // instant low-res, then swap in preview
  const hi = new Image(); hi.src = `/media/preview/${p.id}`;
  hi.onload = () => { if (state.photos[vIndex]?.id === p.id) vImg.src = hi.src; };
  $('#vTitle').textContent = `${p.original_name} · ${fmtFull.format(parseLocal(p.taken_at))}`;
  $('#vFav').classList.toggle('on', p.favorite);
  $('#vDownload').href = `/media/original/${p.id}?download=1`;
  $('#vPrev').disabled = vIndex === 0;
  $('#vNext').disabled = vIndex === state.photos.length - 1 && !state.next;
  [vIndex - 1, vIndex + 1].forEach((i) => { const n = state.photos[i]; if (n) new Image().src = `/media/preview/${n.id}`; });
  if (vIndex > state.photos.length - 10 && state.next) loadMore();
  if (!$('#vInfoPanel').hidden) renderInfo(p);
  // keep the grid scrolled to what you're viewing
  view.querySelector(`.tile[data-id="${p.id}"]`)?.scrollIntoView({ block: 'nearest' });
}
async function step(d) {
  const n = vIndex + d;
  if (n < 0) return;
  if (n >= state.photos.length) { if (!state.next) return; await loadMore(); if (n >= state.photos.length) return; }
  vIndex = n; showPhoto();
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
  const camBits = [full.aperture && `ƒ/${full.aperture}`, full.exposure, full.focal_length && `${Math.round(full.focal_length)}mm`, full.iso && `ISO ${full.iso}`].filter(Boolean).join(' · ');
  panel.innerHTML = `<h3>Info</h3>
    <div class="item">${ICON.cal}<div><div class="k">${esc(new Intl.DateTimeFormat(undefined, { dateStyle: 'long' }).format(d))}</div>
      <div class="v">${esc(new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(d))} · ${full.taken_at_source === 'exif' ? 'from EXIF' : full.taken_at_source === 'manual' ? 'set manually' : 'from file date (no EXIF)'}</div></div></div>
    <div class="item">${ICON.img}<div><div class="k">${esc(full.original_name)}</div><div class="v">${full.width}×${full.height} · ${((full.width * full.height) / 1e6).toFixed(1)} MP · ${fmtSize(full.size)}</div></div></div>
    ${full.camera ? `<div class="item">${ICON.cam}<div><div class="k">${esc(full.camera)}</div><div class="v">${esc(full.lens ? full.lens + (camBits ? ' · ' : '') : '')}${esc(camBits)}</div></div></div>` : ''}
    ${full.latitude != null ? `<div class="item">${ICON.pin}<div><div class="k">${full.latitude.toFixed(5)}, ${full.longitude.toFixed(5)}</div>
      <div class="v"><a style="color:var(--accent)" target="_blank" rel="noopener noreferrer" href="https://www.openstreetmap.org/?mlat=${full.latitude}&mlon=${full.longitude}#map=15/${full.latitude}/${full.longitude}">Open map</a></div></div></div>` : ''}
    ${full.albums?.length ? `<div class="item">${ICON.folder}<div class="tags">${full.albums.map((a) => `<a href="#/album/${a.id}">${esc(a.name)}</a>`).join('')}</div></div>` : ''}
    ${state.album ? `<button class="btn" id="vCover">Use as album cover</button>` : ''}`;
  const cover = $('#vCover', panel);
  if (cover) cover.onclick = async () => { await api(`/api/albums/${state.album.id}`, { method: 'PATCH', body: { cover_photo_id: p.id } }); toast('Album cover updated'); };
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
  if (!(await confirmModal('Delete this photo?', `${p.original_name} will be removed from the server. This cannot be undone.`, 'Delete'))) return;
  await api(`/api/photos/${p.id}`, { method: 'DELETE' });
  view.querySelector(`.tile[data-id="${p.id}"]`)?.remove();
  state.photos.splice(vIndex, 1); state.byId.delete(p.id);
  loadStats();
  if (!state.photos.length) { closeViewer(); return route(); }
  vIndex = Math.min(vIndex, state.photos.length - 1); showPhoto();
};
// swipe on touch devices
let touchX = null;
viewer.addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; }, { passive: true });
viewer.addEventListener('touchend', (e) => { if (touchX == null) return; const dx = e.changedTouches[0].clientX - touchX; if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1); touchX = null; });

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!$('#modal').hidden) { modalEscape?.(); closeModal(); return; }
    if (!$('#datePop').hidden) { $('#datePop').hidden = true; return; }
    if (!viewer.hidden) return closeViewer();
    if (state.selected.size) return clearSelection();
  }
  if (viewer.hidden || !$('#modal').hidden || e.target.matches('input')) return;
  if (e.key === 'ArrowRight') step(1);
  else if (e.key === 'ArrowLeft') step(-1);
  else if (e.key === 'i') toggleInfo();
  else if (e.key === 'f') $('#vFav').click();
  else if (e.key === 'Delete') $('#vDelete').click();
});

// ---------- Search ----------
function go(q, from, to) {
  const qs = new URLSearchParams(); if (q) qs.set('q', q); if (from) qs.set('from', from); if (to) qs.set('to', to);
  location.hash = qs.toString() ? `#/search?${qs}` : '#/';
}
$('#searchForm').onsubmit = (e) => { e.preventDefault(); go($('#searchInput').value.trim(), $('#fromDate').value, $('#toDate').value); };
$('#searchInput').addEventListener('search', () => { if (!$('#searchInput').value && parseHash().query.q) go('', $('#fromDate').value, $('#toDate').value); });
$('#dateFilterBtn').onclick = () => { $('#datePop').hidden = !$('#datePop').hidden; };
$('#applyDates').onclick = () => { $('#datePop').hidden = true; go($('#searchInput').value.trim(), $('#fromDate').value, $('#toDate').value); };
$('#clearDates').onclick = () => { $('#fromDate').value = $('#toDate').value = ''; $('#datePop').hidden = true; go($('#searchInput').value.trim()); };
$('#menuBtn').onclick = () => document.body.classList.toggle('nav-open');

// ---------- Upload ----------
$('#fileInput').onchange = (e) => { uploadFiles([...e.target.files]); e.target.value = ''; };
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('#dropzone').hidden = false; });
window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#dropzone').hidden = true; } });
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault(); dragDepth = 0; $('#dropzone').hidden = true;
  uploadFiles([...e.dataTransfer.files]);
});

const ACCEPT = /\.(jpe?g|png|webp|gif|tiff?|avif)$/i;
async function uploadFiles(files) {
  const ok = files.filter((f) => ACCEPT.test(f.name));
  const skipped = files.length - ok.length;
  if (!ok.length) return toast(skipped ? 'Those files are not supported images (JPEG, PNG, WebP, GIF, TIFF, AVIF)' : 'No files');
  const albumId = state.album?.id;
  const box = $('#uploads'); box.hidden = false;
  const total = ok.reduce((s, f) => s + f.size, 0);
  let sent = 0; const counts = { added: 0, duplicate: 0, error: 0, unsupported: skipped };
  const render = (label) => {
    box.innerHTML = `<div class="h"><span>${label}</span><button class="icon-btn" style="width:28px;height:28px" onclick="this.closest('.uploads').hidden=true">✕</button></div>
      <div class="bar"><i style="width:${Math.round((sent / total) * 100)}%"></i></div>
      <div class="d">${counts.added} added${counts.duplicate ? ` · ${counts.duplicate} already in library` : ''}${counts.error ? ` · ${counts.error} failed` : ''}${counts.unsupported ? ` · ${counts.unsupported} skipped` : ''}</div>`;
  };
  render(`Uploading ${ok.length} photo${ok.length > 1 ? 's' : ''}…`);
  // batches of ~8 files / 64MB keep requests reasonable
  const batches = []; let cur = [], curSize = 0;
  for (const f of ok) { if (cur.length && (cur.length >= 8 || curSize + f.size > 64e6)) { batches.push(cur); cur = []; curSize = 0; } cur.push(f); curSize += f.size; }
  if (cur.length) batches.push(cur);
  for (const batch of batches) {
    const fd = new FormData();
    if (albumId) fd.append('albumId', albumId);
    batch.forEach((f) => fd.append('lastModified', f.lastModified));
    batch.forEach((f) => fd.append('files', f, f.name));
    const batchSize = batch.reduce((s, f) => s + f.size, 0), base = sent;
    try {
      const res = await xhrUpload(fd, (loaded) => { sent = base + Math.min(loaded, batchSize); render(`Uploading ${ok.length} photo${ok.length > 1 ? 's' : ''}…`); });
      res.results.forEach((r) => { counts[r.status] = (counts[r.status] || 0) + 1; if (r.status === 'error') console.warn(r.name, r.error); });
    } catch (e) { counts.error += batch.length; console.error(e); }
    sent = base + batchSize;
  }
  render(counts.error ? 'Upload finished with errors' : 'Upload complete');
  setTimeout(() => { if (!counts.error) box.hidden = true; }, 5000);
  loadStats();
  if (!state.selected.size && viewer.hidden) route();
}
function xhrUpload(fd, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/photos');
    x.upload.onprogress = (e) => onProgress(e.loaded);
    x.onload = () => (x.status < 300 ? resolve(JSON.parse(x.responseText)) : reject(new Error(x.statusText || 'Upload failed')));
    x.onerror = () => reject(new Error('Network error'));
    x.send(fd);
  });
}

// ---------- Misc ----------
async function loadStats() {
  try { const t = await api('/api/timeline'); $('#stats').textContent = `${t.total.toLocaleString()} photo${t.total === 1 ? '' : 's'}`; } catch {}
}
function emptyArt() {
  return `<svg viewBox="0 0 120 120" style="width:120px;height:120px;stroke:none">
    <rect x="18" y="28" width="56" height="66" rx="8" fill="#f4a259" transform="rotate(-10 46 61)"/>
    <rect x="42" y="24" width="56" height="66" rx="8" fill="#5bc0be" transform="rotate(8 70 57)"/>
    <circle cx="78" cy="42" r="7" fill="#fdf6ec"/></svg>`;
}

loadStats();
route();
