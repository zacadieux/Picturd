const test = require('node:test');
const assert = require('node:assert');
const { parseQuery } = require('../src/search');

test('dates with a year become taken_at ranges the index can use', () => {
  assert.deepStrictEqual(parseQuery('2019').params, ['2019', '2020']);
  assert.deepStrictEqual(parseQuery('december 2019').params, ['2019-12', '2020-01']);
  assert.deepStrictEqual(parseQuery('2019-02-03').params, ['2019-02-03', '2019-02-03￿']);
  assert.ok('2019-02-03T23:59:59.999Z' < '2019-02-03￿');
  // Without a year it's a month in any year.
  assert.deepStrictEqual(parseQuery('june'), { where: ['substr(taken_at, 6, 2) = ?'], params: ['06'] });
});
