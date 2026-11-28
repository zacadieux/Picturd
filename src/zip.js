// Streams a ZIP of files straight to a response, without temp files or a dependency.
// Photos and videos are already compressed, so entries are stored as-is (no deflate),
// which keeps it fast and lets the download start at once. ZIP64 is used when an entry,
// the archive or the entry count passes the classic ZIP limits (4 GB / 65535 entries).
const fs = require('fs');
const { crc32 } = require('zlib');

const MAX32 = 0xffffffff;

function dosTime(d) {
  const t = d instanceof Date && !isNaN(d) && d.getFullYear() >= 1980 ? d : new Date(1980, 0, 1);
  return {
    time: (t.getHours() << 11) | (t.getMinutes() << 5) | Math.floor(t.getSeconds() / 2),
    date: ((t.getFullYear() - 1980) << 9) | ((t.getMonth() + 1) << 5) | t.getDate(),
  };
}

// Write a chunk, waiting for the socket to drain so large archives don't pile up in memory.
function write(out, buf) {
  if (out.destroyed) return Promise.reject(new Error('client went away'));
  if (out.write(buf)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const done = (err) => { out.off('drain', ok); out.off('close', gone); err ? reject(err) : resolve(); };
    const ok = () => done(), gone = () => done(new Error('client went away'));
    out.once('drain', ok); out.once('close', gone);
  });
}

/**
 * entries: [{ name, file, date }]. Missing or unreadable files are skipped and listed
 * in a "Not included.txt" at the end. Resolves with { count, skipped }.
 */
async function streamZip(out, entries) {
  let offset = 0;
  const central = [];
  const skipped = [];
  const put = async (buf) => { await write(out, buf); offset += buf.length; };

  const addEntry = async (name, date, source, knownSize) => {
    const nameBuf = Buffer.from(name, 'utf8');
    const { time, date: day } = dosTime(date);
    const start = offset;
    // Local header: sizes and CRC follow in a data descriptor (flag bit 3); bit 11 = UTF-8 names.
    // Only entries that could pass 4 GB, or start past it, get the ZIP64 form; the plain
    // form is what every unzip tool handles best.
    const z64 = knownSize >= MAX32 - 1024 || start >= MAX32;
    const local = Buffer.alloc(30 + nameBuf.length + (z64 ? 20 : 0));
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(z64 ? 45 : 20, 4); local.writeUInt16LE(0x0808, 6); local.writeUInt16LE(0, 8);
    local.writeUInt16LE(time, 10); local.writeUInt16LE(day, 12);
    local.writeUInt32LE(0, 14); local.writeUInt32LE(z64 ? MAX32 : 0, 18); local.writeUInt32LE(z64 ? MAX32 : 0, 22);
    local.writeUInt16LE(nameBuf.length, 26); local.writeUInt16LE(z64 ? 20 : 0, 28);
    nameBuf.copy(local, 30);
    if (z64) { const ex = 30 + nameBuf.length; local.writeUInt16LE(0x0001, ex); local.writeUInt16LE(16, ex + 2); }
    await put(local);

    let crc = 0, size = 0;
    for await (const chunk of source) { crc = crc32(chunk, crc); size += chunk.length; await put(chunk); }

    if (!z64 && size >= MAX32) throw new Error(`${name} grew past 4 GB while zipping`);
    const desc = Buffer.alloc(z64 ? 24 : 16);
    desc.writeUInt32LE(0x08074b50, 0); desc.writeUInt32LE(crc >>> 0, 4);
    if (z64) { desc.writeBigUInt64LE(BigInt(size), 8); desc.writeBigUInt64LE(BigInt(size), 16); }
    else { desc.writeUInt32LE(size, 8); desc.writeUInt32LE(size, 12); }
    await put(desc);
    central.push({ nameBuf, time, day, crc: crc >>> 0, size, start });
  };

  const used = new Set();
  const unique = (name) => {
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
    let n = name;
    for (let i = 2; used.has(n.toLowerCase()); i++) n = `${stem} (${i})${ext}`;
    used.add(n.toLowerCase());
    return n;
  };

  for (const e of entries) {
    let st;
    try { await fs.promises.access(e.file, fs.constants.R_OK); st = await fs.promises.stat(e.file); } catch { skipped.push(e.name); continue; }
    // A file that fails part-way can't be taken back out of a stream: the download is cut off.
    await addEntry(unique(e.name), e.date, fs.createReadStream(e.file, { highWaterMark: 1 << 20 }), st.size);
  }
  if (skipped.length) {
    const text = `These items could not be read (is their drive mounted?) and are not in this zip:\r\n\r\n${skipped.join('\r\n')}\r\n`;
    const buf = Buffer.from(text, 'utf8');
    await addEntry(unique('Not included.txt'), new Date(), [buf], buf.length);
  }

  // Central directory.
  const cdStart = offset;
  for (const c of central) {
    const big = c.size >= MAX32 || c.start >= MAX32;
    const extra = big ? Buffer.alloc(28) : Buffer.alloc(0);
    if (big) {
      extra.writeUInt16LE(0x0001, 0); extra.writeUInt16LE(24, 2);
      extra.writeBigUInt64LE(BigInt(c.size), 4); extra.writeBigUInt64LE(BigInt(c.size), 12); extra.writeBigUInt64LE(BigInt(c.start), 20);
    }
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0);
    h.writeUInt16LE(0x033f, 4); // made by: Unix, spec 6.3
    h.writeUInt16LE(big ? 45 : 20, 6); h.writeUInt16LE(0x0808, 8); h.writeUInt16LE(0, 10);
    h.writeUInt16LE(c.time, 12); h.writeUInt16LE(c.day, 14);
    h.writeUInt32LE(c.crc, 16);
    h.writeUInt32LE(big ? MAX32 : c.size, 20); h.writeUInt32LE(big ? MAX32 : c.size, 24);
    h.writeUInt16LE(c.nameBuf.length, 28); h.writeUInt16LE(extra.length, 30);
    h.writeUInt16LE(0, 32); h.writeUInt16LE(0, 34); h.writeUInt16LE(0, 36);
    h.writeUInt32LE((0o100644 << 16) >>> 0, 38); // regular file, rw-r--r--
    h.writeUInt32LE(big ? MAX32 : c.start, 42);
    await put(Buffer.concat([h, c.nameBuf, extra]));
  }
  const cdSize = offset - cdStart;
  const need64 = central.length >= 0xffff || cdStart >= MAX32 || cdSize >= MAX32;
  if (need64) {
    const z = Buffer.alloc(56 + 20);
    z.writeUInt32LE(0x06064b50, 0); z.writeBigUInt64LE(44n, 4);
    z.writeUInt16LE(45, 12); z.writeUInt16LE(45, 14); z.writeUInt32LE(0, 16); z.writeUInt32LE(0, 20);
    z.writeBigUInt64LE(BigInt(central.length), 24); z.writeBigUInt64LE(BigInt(central.length), 32);
    z.writeBigUInt64LE(BigInt(cdSize), 40); z.writeBigUInt64LE(BigInt(cdStart), 48);
    z.writeUInt32LE(0x07064b50, 56); z.writeUInt32LE(0, 60); z.writeBigUInt64LE(BigInt(offset), 64); z.writeUInt32LE(1, 72);
    await put(z);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Math.min(central.length, 0xffff), 8); end.writeUInt16LE(Math.min(central.length, 0xffff), 10);
  end.writeUInt32LE(need64 ? MAX32 : cdSize, 12); end.writeUInt32LE(need64 ? MAX32 : cdStart, 16);
  await put(end);
  return { count: central.length - (skipped.length ? 1 : 0), skipped };
}

module.exports = { streamZip };
