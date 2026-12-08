// Builds the custom setup program: dist\Code-Editor-Setup-<version>.exe
//
// 1. zips dist\win-unpacked (the packed app made by electron-builder)
// 2. compiles build\installer\Setup.cs with the C# compiler that comes with Windows (.NET Framework 4.x),
//    first as the uninstaller, then as the installer with the app zip and the uninstaller embedded.
//
// Usage: node build/make-installer.js            (Windows)
//        node build/make-installer.js --zip-only (any OS; just makes the zip)
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const PRODUCT = (pkg.build && pkg.build.productName) || pkg.productName || 'Umbra';
const VERSION = pkg.version;
const UNPACKED = path.join(ROOT, 'dist', 'win-unpacked');
const WORK = path.join(ROOT, 'dist', 'setup-build');
const OUT = path.join(ROOT, 'dist', `${PRODUCT.replace(/\s+/g, '-')}-Setup-${VERSION}.exe`);
const zipOnly = process.argv.includes('--zip-only');

function log(msg) { console.log('  • ' + msg); }
function die(msg) { console.error('\n  ✗ ' + msg + '\n'); process.exit(1); }

// ---------------------------------------------------------------- zip writer (deflate, UTF-8 names)
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
  return t;
})();
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function dosTime(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  };
}
function listFiles(dir, base = '') {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? base + '/' + e.name : e.name;
    if (e.isDirectory()) out.push(...listFiles(path.join(dir, e.name), rel));
    else if (e.isFile()) out.push(rel);
  }
  return out;
}
function writeZip(srcDir, zipPath) {
  const files = listFiles(srcDir);
  const fd = fs.openSync(zipPath, 'w');
  let offset = 0;
  const central = [];
  let raw = 0, packed = 0;
  const write = (b) => { fs.writeSync(fd, b); offset += b.length; };
  files.forEach((rel, i) => {
    const full = path.join(srcDir, rel);
    const data = fs.readFileSync(full);
    const comp = zlib.deflateRawSync(data, { level: 6 });
    const useStore = comp.length >= data.length;
    const body = useStore ? data : comp;
    const crc = crc32(data);
    const name = Buffer.from(rel, 'utf8');
    const { time, date } = dosTime(fs.statSync(full).mtime);
    const method = useStore ? 0 : 8;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    const at = offset;
    write(local); write(name); write(body);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(method, 10);
    c.writeUInt16LE(time, 12); c.writeUInt16LE(date, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(name.length, 28); c.writeUInt16LE(0, 30); c.writeUInt16LE(0, 32); c.writeUInt16LE(0, 34); c.writeUInt16LE(0, 36);
    c.writeUInt32LE(0, 38); c.writeUInt32LE(at, 42);
    central.push(Buffer.concat([c, name]));
    raw += data.length; packed += body.length;
    if (offset > 0xfffffff0) die('The app is too big for this zip writer (over 4 GB).');
    if (i % 50 === 0 || i === files.length - 1) process.stdout.write(`\r  • zipping the app… ${i + 1}/${files.length} files`);
  });
  const cdStart = offset;
  for (const c of central) write(c);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6);
  end.writeUInt16LE(central.length, 8); end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(offset - cdStart, 12); end.writeUInt32LE(cdStart, 16); end.writeUInt16LE(0, 20);
  write(end);
  fs.closeSync(fd);
  if (central.length > 0xffff) die('Too many files for this zip writer.');
  process.stdout.write('\n');
  log(`app: ${(raw / 1048576).toFixed(0)} MB in ${files.length} files → ${(packed / 1048576).toFixed(0)} MB zipped`);
}

// ---------------------------------------------------------------- C# compile
function findCsc() {
  const win = process.env.WINDIR || 'C:\\Windows';
  for (const fw of ['Framework64', 'Framework']) {
    const dir = path.join(win, 'Microsoft.NET', fw, 'v4.0.30319');
    if (fs.existsSync(path.join(dir, 'csc.exe'))) return dir;
  }
  return null;
}
function buildInfo() {
  const v4 = (VERSION.replace(/[-+].*$/, '').split('.').concat(['0', '0', '0', '0'])).slice(0, 4).map(n => String(parseInt(n, 10) || 0)).join('.');
  const q = (s) => JSON.stringify(String(s)); // C# and JSON escapes agree for these strings
  const publisher = typeof pkg.author === 'string' ? pkg.author : (pkg.author && pkg.author.name) || PRODUCT;
  return `// generated by build/make-installer.js
using System.Reflection;
[assembly: AssemblyTitle(${q(PRODUCT + ' Setup')})]
[assembly: AssemblyDescription(${q(PRODUCT + ' Setup')})]
[assembly: AssemblyProduct(${q(PRODUCT)})]
[assembly: AssemblyCompany(${q(publisher)})]
[assembly: AssemblyCopyright(${q((pkg.build && pkg.build.copyright) || '')})]
[assembly: AssemblyVersion(${q(v4)})]
[assembly: AssemblyFileVersion(${q(v4)})]
[assembly: AssemblyInformationalVersion(${q(VERSION)})]
namespace UmbraSetup
{
    static class BuildInfo
    {
        public const string ProductName = ${q(PRODUCT)};
        public const string Version = ${q(VERSION)};
        public const string Publisher = ${q(publisher)};
        public const string Description = ${q(pkg.description || PRODUCT)};
        public const string ExeName = ${q(PRODUCT + '.exe')};
        public const string RegKeyName = ${q(PRODUCT.replace(/[^A-Za-z0-9]/g, ''))};
    }
}
`;
}
function compile(fwDir, out, resources) {
  const wpf = path.join(fwDir, 'WPF');
  const refs = [
    path.join(wpf, 'PresentationFramework.dll'), path.join(wpf, 'PresentationCore.dll'), path.join(wpf, 'WindowsBase.dll'),
    path.join(fwDir, 'System.Xaml.dll'), path.join(fwDir, 'System.Xml.dll'), path.join(fwDir, 'System.dll'), path.join(fwDir, 'System.Core.dll'),
    path.join(fwDir, 'System.IO.Compression.dll'), path.join(fwDir, 'System.Windows.Forms.dll')
  ];
  for (const r of refs) if (!fs.existsSync(r)) die('Missing .NET Framework file: ' + r);
  const args = ['/nologo', '/target:winexe', '/optimize+', '/platform:anycpu', '/utf8output', '/codepage:65001',
    '/out:' + out, '/win32icon:' + path.join(ROOT, 'build', 'icon.ico'),
    ...refs.map(r => '/reference:' + r),
    ...resources.map(([file, name]) => `/resource:${file},${name}`),
    path.join(__dirname, 'installer', 'Setup.cs'), path.join(WORK, 'BuildInfo.cs')];
  try {
    execFileSync(path.join(fwDir, 'csc.exe'), args, { stdio: 'pipe', maxBuffer: 16 * 1024 * 1024 });
  } catch (e) {
    const outText = String((e.stdout || '') + (e.stderr || '')).trim();
    die('The C# compiler reported errors:\n\n' + outText);
  }
}

// ---------------------------------------------------------------- main
if (!fs.existsSync(path.join(UNPACKED, PRODUCT + '.exe'))) die(`Packed app not found: ${path.join(UNPACKED, PRODUCT + '.exe')} — run electron-builder first.`);
fs.mkdirSync(WORK, { recursive: true });
const zipPath = path.join(WORK, 'payload.zip');
writeZip(UNPACKED, zipPath);
if (zipOnly) { log('zip only: ' + zipPath); process.exit(0); }
if (process.platform !== 'win32') die('The setup program can only be compiled on Windows.');

const fwDir = findCsc();
if (!fwDir) die('The .NET Framework 4 C# compiler (csc.exe) was not found.');
fs.writeFileSync(path.join(WORK, 'BuildInfo.cs'), buildInfo());
const ui = [path.join(__dirname, 'installer', 'Setup.xaml'), 'ui.xaml'];
const icon = [path.join(ROOT, 'build', 'icon.png'), 'icon.png'];
const uninstallExe = path.join(WORK, 'uninstall.exe');
log('compiling the uninstaller…');
compile(fwDir, uninstallExe, [ui, icon]);
log('compiling the installer…');
compile(fwDir, OUT, [ui, icon, [uninstallExe, 'uninstall.exe'], [zipPath, 'payload.zip']]);
log(`installer: ${OUT} (${(fs.statSync(OUT).size / 1048576).toFixed(0)} MB)`);
