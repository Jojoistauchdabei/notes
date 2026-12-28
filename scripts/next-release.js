'use strict';
const { execFileSync } = require('node:child_process');

function nextRelease(version, tags) {
  const prefix = version.slice(0, version.lastIndexOf('.') + 1);
  let patch = BigInt(version.slice(prefix.length));
  for (const tag of tags) {
    if (!tag.startsWith(prefix)) continue;
    const suffix = tag.slice(prefix.length);
    if (/^(0|[1-9][0-9]*)$/.test(suffix) && BigInt(suffix) >= patch) patch = BigInt(suffix) + 1n;
  }
  return prefix + patch;
}
if (require.main === module) {
  const tags = execFileSync('git', ['tag', '--list'], { encoding: 'utf8' });
  console.log(nextRelease(process.argv[2], tags.split('\n')));
}
module.exports = nextRelease;
