const { r, pick, same, end, js } = require('./rnd.cjs');
const ref = require(js + 'chat-attachments.js'), mine = require('../host/chat-attachments.js');
const v = () => pick([undefined, null, '', 'x', NaN, Infinity, -1, 0, 0.4, 0.5, 1.5, 2.5, '7', ' 8 ', '1e2', true, r(400), String(r(400)), r(90) / 7]);
for (let i = 0; i < 12000; i++) {
  const a = [v(), v(), 1 + r(300)];
  same('clampRange', mine.clampRange(...a), ref.clampRange(...a), a.map(String));
  const s = [r(5000) / pick([1, 3]), r(5000)];
  same('imageTokens', mine.imageTokens(...s), ref.imageTokens(...s), s);
}
end('chat-attachments');
