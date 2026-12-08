// electron-builder afterPack hook: gives "Umbra.exe" its icon and version info.
// (Done here with rcedit instead of electron-builder's own step, which downloads winCodeSign —
//  an archive that often fails to unpack on Windows without admin rights.)
'use strict';
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const projectDir = context.packager.projectDir;
  const info = context.packager.appInfo;
  const exe = path.join(context.appOutDir, `${info.productFilename}.exe`);
  const binDir = path.join(projectDir, 'node_modules', 'rcedit', 'bin');
  const candidates = ['rcedit-x64.exe', 'rcedit.exe'].map(n => path.join(binDir, n));
  const rcedit = candidates.find(p => fs.existsSync(p));
  if (!rcedit) { console.warn('  • rcedit not found — the app keeps the default Electron icon'); return; }
  const icon = path.join(projectDir, 'build', 'icon.ico');
  const v = info.version;
  const args = [exe,
    '--set-icon', icon,
    '--set-version-string', 'FileDescription', info.productName,
    '--set-version-string', 'ProductName', info.productName,
    '--set-version-string', 'CompanyName', info.companyName || info.productName,
    '--set-version-string', 'LegalCopyright', info.copyright || '',
    '--set-version-string', 'OriginalFilename', `${info.productFilename}.exe`,
    '--set-version-string', 'InternalName', info.productFilename,
    '--set-file-version', v,
    '--set-product-version', v
  ];
  console.log(`  • setting icon and version info  file=${path.basename(exe)}`);
  execFileSync(rcedit, args, { stdio: 'inherit' });
};
