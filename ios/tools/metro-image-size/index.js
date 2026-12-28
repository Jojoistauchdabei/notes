// Metro in Expo SDK 52 calls the CommonJS export with either a file path or bytes.
const { readFileSync } = require('node:fs');
const { imageSize } = require('image-size-modern');

module.exports = input => imageSize(typeof input === 'string' ? readFileSync(input) : input);
