const fs = require('fs');
const path = require('path');
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'));
if (!manifest.name || !manifest.version || !Array.isArray(manifest.scrapers) || !manifest.scrapers.length) throw new Error('Invalid Nuvio manifest');
for (const scraper of manifest.scrapers) {
  for (const key of ['id', 'name', 'version', 'filename']) if (!scraper[key]) throw new Error('Missing scraper field: ' + key);
  if (!fs.existsSync(path.join(__dirname, '..', scraper.filename))) throw new Error('Missing provider file: ' + scraper.filename);
  if (!Array.isArray(scraper.supportedTypes) || !scraper.supportedTypes.includes('movie')) throw new Error('supportedTypes must include movie');
}
const source = fs.readFileSync(path.join(__dirname, '..', 'providers/moviebox.js'), 'utf8');
if (!source.includes('module.exports.getStreams')) throw new Error('Nuvio getStreams export missing');
for (const marker of ['x-tr-signature', 'play-info/v2', 'get-stream-captions', 'h5-api.aoneroom.com']) {
  if (!source.includes(marker)) throw new Error('Expected MovieBox logic missing: ' + marker);
}
console.log('Manifest and provider static checks passed.');
