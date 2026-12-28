'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = path => fs.readFileSync(require.resolve('../' + path), 'utf8');

test('worker registration follows the deployed build, even behind a caching proxy', () => {
  const app = source('js/app.js');
  const block = app.match(/if \('serviceWorker' in navigator\) \{[\s\S]*?\n\}/)[0];
  const calls = [];
  const context = {
    window: { addEventListener(event, callback) { assert.equal(event, 'load'); callback(); } },
    navigator: { serviceWorker: { async register(url, options) { calls.push([url, options.updateViaCache]); } } },
    document: { getElementById(id) { return id === 'settingsBuild' ? { textContent: 'v1.9.98' } : null; } }
  };
  vm.runInNewContext(block, context);
  assert.deepEqual(calls, [['sw.js?v=1.9.98', 'none']]);
});

test('failed installation rejects and activation only retires older Federwerk shells', async () => {
  const handlers = {}, removed = [];
  let ready = false, claimed = false;
  const context = {
    self: {
      addEventListener(name, fn) { handlers[name] = fn; },
      skipWaiting() { ready = true; },
      clients: { claim() { claimed = true; } }
    },
    caches: {
      async open() { return { async addAll() { throw new Error('offline'); } }; },
      async keys() { return [context.current, 'federwerk-v0.1.0', 'unrelated-cache']; },
      async delete(key) { removed.push(key); }
    }
  };
  context.current = vm.runInNewContext(source('sw.js') + '\nCACHE', context);
  function dispatch(type) {
    let task;
    handlers[type]({ waitUntil(promise) { task = promise; } });
    return task;
  }
  await assert.rejects(dispatch('install'), /offline/);
  assert.equal(ready, false);
  assert.deepEqual(removed, []);
  await dispatch('activate');
  assert.equal(claimed, true);
  assert.deepEqual(removed, ['federwerk-v0.1.0']);
});

test('MCP and authenticated navigations bypass the offline cache', () => {
  const handlers = {}, origin = 'https://example.test';
  vm.runInNewContext(source('sw.js'), {
    URL, self: { location: { origin }, addEventListener(name, fn) { handlers[name] = fn; } }
  });
  for (const path of ['/mcp', '/mcp/tools', '/private']) {
    const headers = new Headers(path === '/private' ? { Authorization: 'Bearer test' } : {});
    handlers.fetch({ request: { url: origin + path, method: 'GET', mode: 'navigate', headers },
      respondWith() { assert.fail('Unexpected interception of ' + path); } });
  }
});
