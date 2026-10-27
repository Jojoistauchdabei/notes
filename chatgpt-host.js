#!/usr/bin/env node
/* Federwerk – Startskript für den lokalen ChatGPT-Host.
 *
 *   node chatgpt-host.js                 # Port 1455, 127.0.0.1
 *   node chatgpt-host.js --port 8931
 *   node chatgpt-host.js --open          # Anmeldeseite direkt im Browser öffnen
 *   node chatgpt-host.js --status        # einmalig den Status ausgeben und beenden
 *   node chatgpt-host.js --allow-origin https://notizen.example
 *
 * Der Host ist die einzige Komponente, die Tokens hält. Er bindet nur auf
 * 127.0.0.1 und beendet sich mit Strg+C.
 */
'use strict';

const { spawn } = require('node:child_process');
const host = require('./chatgpt/host');
const store = require('./chatgpt/credentials');

function arg(name, fallback) {
  const ix = process.argv.indexOf('--' + name);
  if (ix >= 0 && process.argv[ix + 1] && !String(process.argv[ix + 1]).startsWith('--')) {
    return process.argv[ix + 1];
  }
  const pref = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (pref) return pref.slice(name.length + 3);
  return fallback;
}
const has = (name) => process.argv.includes('--' + name);

async function openBrowser(url) {
  const cmd = process.platform === 'darwin' ? 'open'
    : process.platform === 'win32' ? 'start'
      : 'xdg-open';
  try {
    const p = spawn(cmd, [url], { stdio: 'ignore', detached: true, shell: process.platform === 'win32' });
    p.on('error', () => {});
    p.unref();
  } catch { /* Browser öffnen ist nur Bequemlichkeit */ }
}

async function main() {
  if (has('status')) {
    const s = host.statusObject();
    console.log(JSON.stringify(s, null, 2));
    return;
  }

  const port = Number(arg('port', process.env.FEDERWERK_CHATGPT_PORT)) || host.DEFAULT_PORT;
  const allowOrigin = process.argv
    .filter((a) => a.startsWith('--allow-origin='))
    .map((a) => a.slice('--allow-origin='.length));

  const h = host.createHost({ port, allowOrigin });
  const actual = await h.listen();

  const s = host.statusObject();
  console.log('Federwerk – ChatGPT-Host');
  console.log(' Adresse        http://127.0.0.1:' + actual);
  console.log(' Callback       http://127.0.0.1:' + actual + host.CALLBACK_PATH);
  console.log(' Credentials    ' + s.credentialsFile);
  console.log(' Status         ' + (s.connected ? `angemeldet als ${s.email || s.sub}` : 'nicht angemeldet')
    + (s.sharing ? ' · ChatGPT-Plan freigegeben' : ' · Plan-Nutzung nicht freigegeben'));
  console.log(' Modell         ' + s.model);
  console.log(' Beenden mit Strg+C.');

  if (has('open')) {
    await openBrowser(`http://127.0.0.1:${actual}/federwerk/status`);
  }

  process.on('SIGINT', () => {
    console.log('\nChatGPT-Host beendet.');
    h.close().then(() => process.exit(0));
  });
  process.on('SIGTERM', () => { h.close().then(() => process.exit(0)); });
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Fehler:', err.message);
    // Credentials-Pfad verraten nur bei echten Ablageproblemen – Tokens nie.
    if (store.configDir()) { /* noop */ }
    process.exit(1);
  });
}

module.exports = { main };