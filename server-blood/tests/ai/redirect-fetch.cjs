'use strict';
// Nur fuer den Node-Vergleichsserver: leitet die fest verdrahteten OpenAI-Adressen auf die Attrappe um.
const mock = process.env.TEST_MOCK, real = globalThis.fetch;
globalThis.fetch = (url, options) => {
  const u = new URL(url);
  if (['auth.openai.com', 'api.openai.com'].includes(u.hostname)) return real(mock + u.pathname + u.search, options);
  if (u.hostname !== '127.0.0.1') throw new Error('Fremdzugriff im Test: ' + u.hostname);
  return real(url, options);
};
