'use strict';
// Run on the computer with the browser. No credentials are stored here.
const http = require('node:http');
const { origin, protocol, hostname } = new URL(process.argv[2] || 'http://127.0.0.1:8080');
// Never relay a privately registered loopback authorization onto a hosted app.
if (!['127.0.0.1','localhost'].includes(hostname) || !['http:','https:'].includes(protocol)) throw new Error('Der Login-Helfer ist nur für eine lokale Federwerk-Installation vorgesehen.');
const listener = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (req.headers.host !== '127.0.0.1:' + listener.address().port ||
      url.pathname !== '/auth/callback' || !url.searchParams.has('state')) {
    res.writeHead(404).end(); return;
  }
  const fields = new URLSearchParams();
  for (const key of ['state','code','client_id','error'])
    if (url.searchParams.has(key)) fields.set(key, url.searchParams.get(key));
  res.writeHead(303, { Location: origin + '/#chatgpt-callback=' + fields,
    'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).end();
  listener.close();
});
listener.listen(0, '127.0.0.1', () => {
  console.log('Im angemeldeten Browser öffnen:', origin + '/#chatgpt-port=' + listener.address().port);
  setTimeout(() => listener.close(), 600000).unref();
});
