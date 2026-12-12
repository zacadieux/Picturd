// Turn a free-text query into SQL conditions.
// Understands: video(s) · photo(s) · 2023 · 2023-06 · 2023-06-15 · "june" · "june 2023" · "15 june 2023"; everything else matches filename, camera, lens or folder on a drive.
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

function monthIndex(tok) {
  if (tok.length < 3) return -1;
  return MONTHS.findIndex((m) => m.startsWith(tok));
}

function parseQuery(q) {
  const where = [];
  const params = [];
  const text = [];
  const tokens = String(q || '').toLowerCase().trim().split(/[\s,]+/).filter(Boolean);
  let year = null, month = null, day = null, type = null;

  for (const t of tokens) {
    let m;
    if ((m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) { year = m[1]; month = +m[2]; day = +m[3]; }
    else if ((m = t.match(/^(\d{4})-(\d{1,2})$/))) { year = m[1]; month = +m[2]; }
    else if (/^(19|20)\d{2}$/.test(t)) year = t;
    else if (t === 'video' || t === 'videos') type = 'video';
    else if (t === 'photo' || t === 'photos') type = 'image';
    else if (/^\d{1,2}(st|nd|rd|th)?$/.test(t) && +parseInt(t, 10) <= 31) day = parseInt(t, 10);
    else if (monthIndex(t) >= 0 && !/\./.test(t)) month = monthIndex(t) + 1;
    else text.push(t);
  }
  // A lone number with no month/year is probably part of a filename (e.g. "IMG 12").
  if (day && !month && !year) { text.push(String(day)); day = null; }

  const pad = (n) => String(n).padStart(2, '0');
  if (type) { where.push('media_type = ?'); params.push(type); }
  // With a year, the date is a range of taken_at, which the timeline index can jump to
  // (a substr() test has to look at every item). Without one, it's a month or day in any year.
  if (year) {
    const [from, to] = !month ? [year, String(+year + 1)]
      : !day ? [`${year}-${pad(month)}`, month === 12 ? `${+year + 1}-01` : `${year}-${pad(month + 1)}`]
      : [`${year}-${pad(month)}-${pad(day)}`, `${year}-${pad(month)}-${pad(day)}\uffff`];
    where.push('taken_at >= ? AND taken_at < ?'); params.push(from, to);
    if (day && !month) { where.push("substr(taken_at, 9, 2) = ?"); params.push(pad(day)); }
  } else {
    if (month) { where.push("substr(taken_at, 6, 2) = ?"); params.push(pad(month)); }
    if (day) { where.push("substr(taken_at, 9, 2) = ?"); params.push(pad(day)); }
  }
  for (const t of text) {
    // Drive items also match their folder path, so "rome" finds photos/Rome/... on a drive.
    where.push("(original_name LIKE ? ESCAPE '\\' OR IFNULL(camera,'') LIKE ? ESCAPE '\\' OR IFNULL(lens,'') LIKE ? ESCAPE '\\' OR IFNULL(rel_path,'') LIKE ? ESCAPE '\\')");
    const like = `%${t.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    params.push(like, like, like, like);
  }
  return { where, params };
}

module.exports = { parseQuery };
