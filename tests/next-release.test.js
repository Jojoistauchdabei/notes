const test = require('node:test');
const assert = require('node:assert/strict');
const nextRelease = require('../scripts/next-release');
test('release numbering continues past 100 tags and ignores other series and prereleases', () => {
  const tags = Array.from({length: 101}, (_, i) => 'v1.9.' + i);
  tags.push('v1.9.105-beta', 'v1.90.200', 'v2.0.0');
  assert.equal(nextRelease('v1.9.0', tags), 'v1.9.101');
  assert.equal(nextRelease('v1.9.110', tags), 'v1.9.110');
});
