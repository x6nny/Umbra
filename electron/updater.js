/*
 * Updates from GitHub Releases.
 *
 * The newest release of the repository in package.json ("umbra": { "updateRepo": "owner/name" })
 * is compared with this app's version. If it's newer, its Umbra-Setup-x.y.z.exe is downloaded
 * to the temp folder (checked against GitHub's sha256 digest when the release has one) and run
 * with /update, which updates the installed copy in place and starts Umbra again.
 */
const { app, net } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

function versionParts(v) {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/.exec(String(v || '').trim());
  if (!m) return null;
  return { nums: [+m[1] || 0, +m[2] || 0, +m[3] || 0], pre: m[4] || null };
}
/** > 0 when a is newer than b */
function compareVersions(a, b) {
  const x = versionParts(a), y = versionParts(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] - y.nums[i];
  if (x.pre && !y.pre) return -1; // 1.2.0-beta < 1.2.0
  if (!x.pre && y.pre) return 1;
  if (x.pre && y.pre) return x.pre < y.pre ? -1 : x.pre > y.pre ? 1 : 0;
  return 0;
}

/** Version in an installer's file name: Umbra-Setup-1.2.3.exe -> 1.2.3 */
function assetVersion(name) {
  const m = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?)/.exec(String(name || '').replace(/\.exe$/i, ''));
  return m ? m[1] : null;
}

function createUpdater({ root, send }) {
  let pkg = {};
  try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch (e) { /* keep defaults */ }
  const REPO = (pkg.umbra && pkg.umbra.updateRepo) || 'x6nny/Umbra';
  const installDir = path.dirname(process.execPath);
  const installed = app.isPackaged && fs.existsSync(path.join(installDir, '.umbra-install'));
  let latest = null;     // last release seen by check()
  let downloaded = null; // { file, version }
  let controller = null;

  const headers = { 'User-Agent': 'Umbra-Updater', Accept: 'application/vnd.github+json' };

  async function check() {
    const current = app.getVersion();
    const res = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers, cache: 'no-store' });
    if (res.status === 404) return { status: 'none', current, repo: REPO, noReleases: true, packaged: app.isPackaged, installed };
    if (res.status === 403 || res.status === 429) throw new Error('GitHub is limiting requests right now. Try again in a little while.');
    if (!res.ok) throw new Error('GitHub answered ' + res.status + '.');
    const rel = await res.json();
    const tag = String(rel.tag_name || rel.name || '').replace(/^v/i, '');
    const assets = (rel.assets || []).filter(x => /\.exe$/i.test(x.name));
    // prefer the installer built for this tag; otherwise the newest Umbra-Setup-x.y.z.exe
    const a = assets.find(x => assetVersion(x.name) && compareVersions(assetVersion(x.name), tag) === 0)
      || assets.filter(x => /^Umbra-Setup-/i.test(x.name)).sort((x, y) => compareVersions(assetVersion(y.name) || '0', assetVersion(x.name) || '0'))[0]
      || assets.find(x => /setup/i.test(x.name)) || assets[0];
    // The installer decides which version actually gets installed. A release tagged v1.0.1 that
    // carries Umbra-Setup-1.0.0.exe would install 1.0.0 again, so trust the file's version.
    const fileVersion = a ? assetVersion(a.name) : null;
    const version = fileVersion && compareVersions(fileVersion, tag) < 0 ? fileVersion : tag;
    latest = {
      version,
      tag,
      mismatch: fileVersion && compareVersions(fileVersion, tag) !== 0 ? { tag, file: fileVersion, name: a.name } : null,
      name: rel.name || 'Umbra ' + version,
      notes: rel.body || '',
      url: rel.html_url,
      publishedAt: rel.published_at,
      asset: a ? { name: a.name, size: a.size, url: a.browser_download_url, digest: a.digest || null } : null
    };
    const newer = compareVersions(version, current) > 0;
    return {
      status: newer ? 'available' : 'none',
      current, latest, repo: REPO,
      packaged: app.isPackaged, installed,
      canInstall: app.isPackaged && !!latest.asset && process.platform === 'win32',
      downloaded: !!(downloaded && downloaded.version === version && fs.existsSync(downloaded.file))
    };
  }

  function sha256(file) {
    return new Promise((resolve, reject) => {
      const h = crypto.createHash('sha256');
      fs.createReadStream(file).on('data', d => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
    });
  }
  const digestHex = (d) => (d && /^sha256:[0-9a-f]{64}$/i.test(d) ? d.slice(7).toLowerCase() : null);

  async function download() {
    if (!latest || !latest.asset) throw new Error('This release has no installer attached.');
    const a = latest.asset;
    // only ever download this repository's release files
    if (!String(a.url).startsWith(`https://github.com/${REPO}/releases/download/`)) throw new Error('Unexpected download address: ' + a.url);
    const dir = path.join(app.getPath('temp'), 'Umbra-Update');
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(dir)) if (f !== a.name) { try { fs.rmSync(path.join(dir, f), { force: true }); } catch (e) { /* in use */ } }
    const file = path.join(dir, a.name.replace(/[^\w.\- ]/g, '_'));
    const want = digestHex(a.digest);

    // already downloaded (e.g. "Later" and then "Update" again)
    if (fs.existsSync(file) && (!a.size || fs.statSync(file).size === a.size) && (!want || await sha256(file) === want)) {
      downloaded = { file, version: latest.version };
      send('update:progress', { got: a.size, total: a.size, speed: 0, done: true });
      return { file };
    }

    controller = new AbortController();
    const res = await net.fetch(a.url, { headers: { 'User-Agent': 'Umbra-Updater' }, signal: controller.signal });
    if (!res.ok || !res.body) throw new Error('Download failed (' + res.status + ').');
    const total = Number(res.headers.get('content-length')) || a.size || 0;
    const part = file + '.part';
    const out = fs.createWriteStream(part);
    const hash = crypto.createHash('sha256');
    let got = 0, lastSent = 0;
    const t0 = Date.now();
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        hash.update(buf);
        got += buf.length;
        if (!out.write(buf)) await new Promise(r => out.once('drain', r));
        const now = Date.now();
        if (now - lastSent > 120) { lastSent = now; send('update:progress', { got, total, speed: got / Math.max(0.001, (now - t0) / 1000) }); }
      }
      await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
    } catch (e) {
      out.destroy();
      try { fs.rmSync(part, { force: true }); } catch (x) { /* ignore */ }
      if (controller.signal.aborted) throw new Error('Download canceled.');
      throw e;
    } finally { controller = null; }
    if (a.size && got !== a.size) { fs.rmSync(part, { force: true }); throw new Error('The download was incomplete. Try again.'); }
    if (want && hash.digest('hex') !== want) { fs.rmSync(part, { force: true }); throw new Error("The downloaded installer didn't match GitHub's checksum, so it wasn't used. Try again."); }
    fs.renameSync(part, file);
    downloaded = { file, version: latest.version };
    send('update:progress', { got, total: total || got, speed: 0, done: true });
    return { file };
  }

  function cancel() { if (controller) controller.abort(); }

  /** Run the installer and quit; it updates the installed copy and starts Umbra again. */
  function install() {
    if (!downloaded || !fs.existsSync(downloaded.file)) throw new Error('Download the update first.');
    if (process.platform !== 'win32') throw new Error('Installing updates is only supported on Windows.');
    const args = installed ? ['/update', '/dir', installDir] : [];
    const child = spawn(downloaded.file, args, { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    setTimeout(() => app.quit(), 250);
    return true;
  }

  return { check, download, cancel, install, info: () => ({ version: app.getVersion(), repo: REPO, packaged: app.isPackaged, installed }) };
}

module.exports = { createUpdater, compareVersions, assetVersion };
