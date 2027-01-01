const test = require('node:test');
const assert = require('node:assert/strict');
const { Worker } = require('node:worker_threads');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

global.window = new EventTarget();
global.Worker = class {
  constructor(file) {
    this.thread = new Worker(`
      const {parentPort} = require('node:worker_threads');
      global.self = {postMessage: data => parentPort.postMessage(data)};
      import(${JSON.stringify(pathToFileURL(path.resolve(file)).href)}).then(() =>
        parentPort.on('message', data => self.onmessage({data})));
    `, { eval: true });
    this.thread.on('message', data => this.onmessage({ data }));
    this.thread.on('error', error => this.onerror(error));
  }
  postMessage(data) { this.thread.postMessage(data); }
  terminate() { this.thread.terminate(); }
};
require('../js/chat-shell.js');
const shell = window.FederShell;
const request = [{ role: 'user', content: '/shell test' }];
async function command(id, cmd) {
  let result;
  await shell.run(id, request, async turns => {
    if (turns.length === 1) return { text: JSON.stringify({ shell: cmd }) };
    result = JSON.parse(turns.at(-1).content.split('only): ')[1]);
    return { text: 'ok' };
  });
  return result;
}

test('Browser shell keeps files per chat and clears on account change', async t => {
  const change = () => window.dispatchEvent(new Event('federwerk:account-change'));
  t.after(change);
  assert.equal((await command('a', 'mkdir tmp; cd tmp; echo abc > file')).exitCode, 0);
  assert.equal((await command('a', 'cat file | tr a-z A-Z')).stdout, 'ABC\n');
  assert.notEqual((await command('b', 'cat /work/tmp/file')).exitCode, 0);
  assert.notEqual((await command('a', 'command -v curl')).exitCode, 0);
  change();
  assert.notEqual((await command('a', 'cat /work/tmp/file')).exitCode, 0);
});

test('ordinary messages bypass tool parsing', async () => {
  const answer = { text: '{"shell":"echo hello"}' };
  assert.equal(await shell.run('a', [{ content: 'hello' }], async () => answer), answer);
});
