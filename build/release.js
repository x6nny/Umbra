// Helpers for Publish Release.bat
//   node build/release.js latest                 -> newest release version on GitHub, "none", or "unknown"
//   node build/release.js compare A B            -> "newer" | "same" | "older"  (A compared with B)
//   node build/release.js bump patch|minor|major [floor]
//                                                -> raises "version" in package.json above both itself and
//                                                   [floor] (e.g. the newest release), prints the new version
//   node build/release.js built                  -> version inside dist\win-unpacked (what the installer would install), or "none"
'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.join(__dirname, '..');
const PKG = path.join(ROOT, 'package.json');
const pkg = JSON.parse(fs.readFileSync(PKG, 'utf8'));
const REPO = (pkg.umbra && pkg.umbra.updateRepo) || 'x6nny/Umbra';

function parts(v) {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/.exec(String(v || '').trim());
  return m ? { nums: [+m[1] || 0, +m[2] || 0, +m[3] || 0], pre: m[4] || null } : null;
}
function compare(a, b) {
  const x = parts(a), y = parts(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] - y.nums[i];
  if (x.pre && !y.pre) return -1;
  if (!x.pre && y.pre) return 1;
  return x.pre === y.pre ? 0 : x.pre < y.pre ? -1 : 1;
}

function latest() {
  return new Promise((resolve) => {
    const req = https.get({ host: 'api.github.com', path: `/repos/${REPO}/releases/latest`, headers: { 'User-Agent': 'Umbra-Release', Accept: 'application/vnd.github+json' }, timeout: 10000 }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => {
        if (res.statusCode === 404) return resolve('none');
        try { const j = JSON.parse(body); resolve(j.tag_name ? String(j.tag_name).replace(/^v/i, '') : 'unknown'); } catch (e) { resolve('unknown'); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve('unknown'); });
    req.on('error', () => resolve('unknown'));
  });
}

(async () => {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === 'latest') { console.log(await latest()); return; }
  if (cmd === 'compare') { const c = compare(a, b); console.log(c > 0 ? 'newer' : c < 0 ? 'older' : 'same'); return; }
  if (cmd === 'built') {
    try { console.log(JSON.parse(fs.readFileSync(path.join(ROOT, 'dist', 'win-unpacked', 'resources', 'app', 'package.json'), 'utf8')).version || 'none'); }
    catch (e) { console.log('none'); }
    return;
  }
  if (cmd === 'bump') {
    const kind = a || 'patch';
    let base = pkg.version;
    if (b && parts(b) && compare(b, base) > 0) base = b; // never go below the newest release
    const p = parts(base).nums;
    if (kind === 'major') { p[0]++; p[1] = 0; p[2] = 0; }
    else if (kind === 'minor') { p[1]++; p[2] = 0; }
    else p[2]++;
    const next = p.join('.');
    // change only the version line, keeping the file's formatting
    const text = fs.readFileSync(PKG, 'utf8');
    fs.writeFileSync(PKG, text.replace(/("version"\s*:\s*")[^"]*(")/, `$1${next}$2`));
    console.log(next);
    return;
  }
  console.error('usage: node build/release.js latest | compare A B | bump patch|minor|major [floor] | built');
  process.exit(1);
})();
