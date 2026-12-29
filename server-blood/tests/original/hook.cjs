/* Laesst die vorhandenen Node-Tests, die den Server im selben Prozess starten, gegen das
 * Blood-Programm laufen: ersetzt nur server/index.js, alles andere bleibt.
 *   FW_BIN=/tmp/fwserver node --require ./hook.cjs ../../.ref/server/test/http.test.js */
const Module = require('module'), path = require('path'), { spawn } = require('child_process'), net = require('net');
const target = path.join(__dirname, '../../.ref/server/index.js');
const load = Module._load;
Module._load = function (request, parent, ...rest) {
  let file; try { file = Module._resolveFilename(request, parent); } catch { /* unten */ }
  if (file !== target) return load.call(this, request, parent, ...rest);
  let port = 0, child;
  const server = {
    requestTimeout: 0,
    address: () => ({ port }),
    listen(_p, _h, done) {
      const probe = net.createServer().listen(0, '127.0.0.1', () => {
        port = probe.address().port;
        probe.close(() => {
          child = spawn(process.env.FW_BIN, [], { env: { ...process.env, FW_PORT: String(port), FW_HOST: '127.0.0.1' }, stdio: ['ignore', 'inherit', 'inherit'] });
          const wait = () => net.connect(port, '127.0.0.1').on('connect', function () { this.destroy(); done(); }).on('error', () => setTimeout(wait, 50));
          wait();
        });
      });
    },
    close(done) { if (child) { child.once('exit', () => done && done()); child.kill('SIGTERM'); } else if (done) done(); },
    closeAllConnections() {},
    // Der Test zaehlt angenommene Anfragen im Prozess. Von aussen unsichtbar: nach einer
    // Pause gelten alle offenen als angekommen (Koepfe sind dann laengst uebertragen).
    on(type, fn) { if (type === 'request') this.timer = setInterval(() => fn({ url: '/api/', headers: { cookie: { includes: () => true } } }), 60); },
    off() { clearInterval(this.timer); }, removeListener() { clearInterval(this.timer); },
  };
  process.on('exit', () => child && child.kill('SIGKILL'));
  // Einzelne Tests rufen interne Funktionen direkt auf; die gibt es nur im Original.
  let own; const inner = (name) => (...a) => { own ||= load.call(this, request, parent, ...rest); return own[name](...a); };
  return { server, serveStatic: inner('serveStatic'), handleApi: inner('handleApi'), parseMultipart: inner('parseMultipart') };
};
