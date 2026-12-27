'use strict';

const fs = require('node:fs');

function manifestForRelease(template, tag, repository, size, date) {
  if (!/^v?\d+\.\d+\.\d+$/.test(tag) || !Number.isSafeInteger(size) || size <= 0) {
    throw new Error('Ungültiger Release-Tag oder leere IPA');
  }
  const version = tag.replace(/^v/, '');
  const releases = `https://github.com/${repository}/releases`;
  const url = `${releases}/tag/${tag}`;
  const downloadURL = `${releases}/download/${tag}/Federwerk.ipa`;
  const versionDescription = `Federwerk ${version} · Änderungen auf GitHub unter ${url}`;
  const manifest = structuredClone(template);
  const app = manifest.apps.find(item => item.bundleIdentifier === 'org.ponnet.federwerk');
  Object.assign(app, {version, versionDate: date, versionDescription, downloadURL, size});
  app.versions = [{version, date, localizedDescription: versionDescription, downloadURL, size}];
  manifest.news = [{appID: app.bundleIdentifier, identifier: 'release-' + version,
    title: 'Federwerk ' + version, caption: 'Eine neue Version ist verfügbar.',
    imageURL: app.iconURL, tintColor: app.tintColor, notify: true, date, url}];
  return manifest;
}

if (require.main === module) {
  const size = fs.statSync(process.argv[2]).size;
  const manifest = manifestForRelease(require('../apps.json'), process.env.TAG,
    process.env.GITHUB_REPOSITORY, size, new Date().toISOString());
  process.stdout.write(JSON.stringify(manifest, null, 2) + '\n');
}
module.exports = { manifestForRelease };
