// Expo SDK 52 expects a default export. node-tar 8 exposes named exports.
const tar = require('tar-modern');
module.exports = { ...tar, default: tar };
