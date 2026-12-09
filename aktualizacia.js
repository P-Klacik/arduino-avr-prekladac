'use strict';
/*
 * aktualizacia.js – kontrola a stiahnutie novej verzie z GitHub Releases.
 * Repozitár: https://github.com/P-Klacik/arduino-avr-prekladac
 */
const https = require('https');
const fs = require('fs');

const REPO = 'P-Klacik/arduino-avr-prekladac';
const ASSET = 'arduino-avr-prekladac.vsix';   // stály názov prílohy v každom vydaní

/** Porovná verzie "1.2.10" a "v1.3.0": > 0 ak a je novšia. */
function compareVersions(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/, '').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

function get(url, accept, redirects = 5) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'arduino-avr-prekladac', Accept: accept }, timeout: 15000 }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        resolve(get(new URL(res.headers.location, url).toString(), accept, redirects - 1));
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`HTTP ${res.statusCode}`)); return; }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

/** Najnovšie vydanie: { version, url } alebo null (bez prílohy .vsix). */
async function latestRelease() {
  const body = await get(`https://api.github.com/repos/${REPO}/releases/latest`, 'application/vnd.github+json');
  const rel = JSON.parse(body.toString('utf8'));
  const asset = (rel.assets || []).find((x) => x.name === ASSET) || (rel.assets || []).find((x) => /\.vsix$/.test(x.name));
  if (!asset) return null;
  return { version: String(rel.tag_name || '').replace(/^v/, ''), url: asset.browser_download_url };
}

/** Stiahne .vsix do súboru. */
async function download(url, dest) {
  const data = await get(url, 'application/octet-stream');
  fs.writeFileSync(dest, data);
  return dest;
}

module.exports = { REPO, ASSET, compareVersions, latestRelease, download };
