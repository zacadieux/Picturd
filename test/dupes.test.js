const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'picturd-dupes-'));
const { groupDuplicates } = require('../src/dupes');

const ids = (groups) => groups.map((g) => g.map((r) => r.id).sort((a, b) => a - b).join(',')).sort();

test('grouping: same file, look-alikes within the bit limit, kinds kept apart, flat hashes ignored', () => {
  const rows = [
    { id: 1, qhash: 'a', phash: '0f0f0f0f33333333', media_type: 'image' },
    { id: 2, qhash: 'b', phash: '0f0f0f0f3333333c', media_type: 'image' }, // 2 bits from 1
    { id: 3, qhash: 'c', phash: 'f0f0f0f0cccccccc', media_type: 'image' }, // far from 1
    { id: 4, qhash: 'c', phash: null, media_type: 'image' },               // same file as 3
    { id: 5, qhash: 'd', phash: '0f0f0f0f33333333', media_type: 'video' }, // same look as 1, but a video
    { id: 6, qhash: 'e', phash: '0000000000000000', media_type: 'image' }, // flat: never matched
    { id: 7, qhash: 'f', phash: '0000000000000001', media_type: 'image' },
    { id: 8, qhash: 'g', phash: '0f0f0f0f3333ffff', media_type: 'image' }, // 8 bits from 1
  ];
  assert.deepStrictEqual(ids(groupDuplicates(rows, 4)), ['1,2', '3,4']);
  assert.deepStrictEqual(ids(groupDuplicates(rows, 8)), ['1,2,8', '3,4']);
});
