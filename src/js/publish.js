/*
 * Package authoring: create a new Wally and/or pesde package that's ready to publish,
 * then check it, bump its version, log in and publish — all from the "Package" tab.
 *
 * Wally: wally.toml ([package] name/version/registry/realm…) + default.project.json ($path → src).
 *        Files in .gitignore / `exclude` stay out of the upload. Publishing needs `wally login` once.
 * pesde: pesde.toml (name, version, includes, [target] roblox + lib + build_files, Rojo scripts).
 *        Publishing needs an up-to-date pesde.lock (we run `pesde install` first) and `pesde auth login` once.
 *        default.project.json must NOT be in `includes` (pesde generates it for dependants).
 */
(function () {
  'use strict';
  const CE = window.CE;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const NR = () => window.nativeRojo;
  const WALLY_INDEX = 'https://github.com/UpliftGames/wally-index';
  const PESDE_INDEX = 'https://github.com/pesde-pkg/index';
  const ICON = '<svg viewBox="0 0 16 16"><path d="M2.5 4.5L8 1.8l5.5 2.7v7L8 14.2l-5.5-2.7z" fill="none" stroke="#3fb950" stroke-width="1.2" stroke-linejoin="round"/><path d="M8 5v5M5.8 7.2L8 5l2.2 2.2" fill="none" stroke="#3fb950" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const tq = (s) => JSON.stringify(String(s)); // TOML basic strings use the same escapes as JSON for what we write

  // ---------------- names ----------------
  const pascal = (s) => String(s).split(/[^A-Za-z0-9]+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join('') || 'Package';
  const toWally = (s) => String(s || '').toLowerCase().replace(/_/g, '-');
  const toPesde = (s) => String(s || '').toLowerCase().replace(/-/g, '_');
  function wallyError(part, what) {
    if (!part) return `the ${what} is empty`;
    if (part.length > 64) return `the ${what} must be 64 characters or fewer`;
    if (/[^a-z0-9-]/.test(part)) return `the ${what} can only use lowercase letters, digits and -`;
    return null;
  }
  function pesdeError(part, what, min) {
    if (part.length < min || part.length > 32) return `the ${what} must be ${min}-32 characters long`;
    if (/[^a-z0-9_]/.test(part)) return `the ${what} can only use lowercase letters, digits and _`;
    if (/^\d+$/.test(part)) return `the ${what} can't be only digits`;
    if (/^_|_$/.test(part)) return `the ${what} can't start or end with _`;
    return null;
  }
  const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

  // ---------------- licenses ----------------
  const LICENSES = {
    MIT: (y, who) => `MIT License\n\nCopyright (c) ${y} ${who}\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the "Software"), to deal\nin the Software without restriction, including without limitation the rights\nto use, copy, modify, merge, publish, distribute, sublicense, and/or sell\ncopies of the Software, and to permit persons to whom the Software is\nfurnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\nFITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\nLIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\nOUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE\nSOFTWARE.\n`,
    ISC: (y, who) => `ISC License\n\nCopyright (c) ${y} ${who}\n\nPermission to use, copy, modify, and/or distribute this software for any\npurpose with or without fee is hereby granted, provided that the above\ncopyright notice and this permission notice appear in all copies.\n\nTHE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES\nWITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF\nMERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR\nANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES\nWHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN\nACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF\nOR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.\n`,
    Unlicense: () => `This is free and unencumbered software released into the public domain.\n\nAnyone is free to copy, modify, publish, use, compile, sell, or\ndistribute this software, either in source code form or as a compiled\nbinary, for any purpose, commercial or non-commercial, and by any\nmeans.\n\nIn jurisdictions that recognize copyright laws, the author or authors\nof this software dedicate any and all copyright interest in the\nsoftware to the public domain. We make this dedication for the benefit\nof the public at large and to the detriment of our heirs and\nsuccessors. We intend this dedication to be an overt act of\nrelinquishment in perpetuity of all present and future rights to this\nsoftware under copyright law.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,\nEXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF\nMERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.\nIN NO EVENT SHALL THE AUTHORS BE LIABLE FOR ANY CLAIM, DAMAGES OR\nOTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE,\nARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR\nOTHER DEALINGS IN THE SOFTWARE.\n\nFor more information, please refer to <https://unlicense.org>\n`,
    'Apache-2.0': (y, who) => `Copyright ${y} ${who}\n\nLicensed under the Apache License, Version 2.0 (the "License");\nyou may not use this file except in compliance with the License.\nYou may obtain a copy of the License at\n\n    http://www.apache.org/licenses/LICENSE-2.0\n\nUnless required by applicable law or agreed to in writing, software\ndistributed under the License is distributed on an "AS IS" BASIS,\nWITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.\nSee the License for the specific language governing permissions and\nlimitations under the License.\n`,
    'MPL-2.0': (y, who) => `Copyright (c) ${y} ${who}\n\nThis Source Code Form is subject to the terms of the Mozilla Public\nLicense, v. 2.0. If a copy of the MPL was not distributed with this\nfile, You can obtain one at https://mozilla.org/MPL/2.0/.\n`
  };

  // ---------------- form state ----------------
  const F = {
    registries: 'both', scope: '', name: '', version: '0.1.0', description: '', license: 'MIT', authors: '', repository: '',
    realm: 'shared', location: 'new', parent: '', git: true, install: true, touched: {}
  };
  let tab = 'new';

  function derived() {
    const wally = F.registries !== 'pesde', pesde = F.registries !== 'wally';
    const w = { scope: toWally(F.scope), name: toWally(F.name) };
    const p = { scope: toPesde(F.scope), name: toPesde(F.name) };
    const errors = {};
    if (!F.scope) errors.scope = 'Required — use your GitHub username (the first person to publish a scope owns it).';
    else {
      const e = (wally && wallyError(w.scope, 'scope')) || (pesde && pesdeError(p.scope, 'scope', 3));
      if (e) errors.scope = e[0].toUpperCase() + e.slice(1) + (pesde ? ' (pesde)' : '') + '.';
    }
    if (!F.name) errors.name = 'Required.';
    else {
      const e = (wally && wallyError(w.name, 'name')) || (pesde && pesdeError(p.name, 'name', 1));
      if (e) errors.name = e[0].toUpperCase() + e.slice(1) + '.';
    }
    if (!SEMVER.test(F.version)) errors.version = 'Use a version like 0.1.0.';
    if (F.location === 'new' && !F.parent) errors.parent = 'Choose where to create the package folder.';
    if (F.repository && !/^https?:\/\//.test(F.repository)) errors.repository = 'Use a full URL (https://…).';
    const folder = toWally(F.name) || 'my-package';
    const module = pascal(F.name || 'my package');
    return { wally, pesde, w, p, errors, folder, module, ok: !Object.keys(errors).length };
  }
  function authorsList() { return F.authors.split(/\s*,\s*(?=[^<>]*(?:<|$))/).map(s => s.trim()).filter(Boolean); }

  // ---------------- file templates ----------------
  let rojoBlocks = null; // pesde/scripts_rojo info, fetched once
  async function files() {
    const d = derived();
    const authors = authorsList();
    const who = authors[0] ? authors[0].replace(/\s*<[^>]*>\s*/, '') : (F.scope || 'the authors');
    const year = new Date().getFullYear();
    const out = {};
    out['src/init.luau'] = `--!strict
--[[
	${F.name || 'my-package'}${F.description ? ' — ' + F.description : ''}
]]

local ${d.module} = {}

--[=[
	Returns a greeting. Replace this with your package's API.

	\`\`\`lua
	print(${d.module}.greet("Builderman")) --> Hello, Builderman!
	\`\`\`
]=]
function ${d.module}.greet(name: string): string
	return \`Hello, {name}!\`
end

return ${d.module}
`;
    const installs = [];
    if (d.wally) installs.push(`### Wally\n\nAdd it to the \`[dependencies]\` of your \`wally.toml\`:\n\n\`\`\`toml\n${d.module} = "${d.w.scope}/${d.w.name}@${F.version}"\n\`\`\`\n\nthen run \`wally install\`.`);
    if (d.pesde) installs.push(`### pesde\n\n\`\`\`sh\npesde add ${d.p.scope}/${d.p.name}\npesde install\n\`\`\``);
    out['README.md'] = `# ${F.name || 'my-package'}\n\n${F.description || 'A Roblox package.'}\n\n## Installation\n\n${installs.join('\n\n')}\n\n## Usage\n\n\`\`\`lua\nlocal ReplicatedStorage = game:GetService("ReplicatedStorage")\nlocal ${d.module} = require(ReplicatedStorage.Packages.${d.wally ? d.module : d.p.name})\n\nprint(${d.module}.greet("Builderman"))\n\`\`\`\n\n## License\n\n${F.license}\n`;
    if (LICENSES[F.license]) out['LICENSE'] = LICENSES[F.license](year, who);
    out['.gitignore'] = ['# installed packages', 'Packages/', 'ServerPackages/', 'DevPackages/', 'roblox_packages/', 'roblox_server_packages/', 'lune_packages/', 'luau_packages/', '',
      '# Rojo / Studio', 'sourcemap.json', '*.rbxl', '*.rbxlx', '*.rbxl.lock', '*.rbxlx.lock', '', '# OS', '.DS_Store', 'Thumbs.db', ''].join('\n');
    // a place to try the package in Studio with Rojo (not part of the published package)
    out['dev.project.json'] = JSON.stringify({ name: d.folder + '-dev', tree: { $className: 'DataModel', ReplicatedStorage: { [d.module]: { $path: 'src' } } } }, null, '\t') + '\n';
    if (d.wally) {
      const exclude = ['dev.project.json', ...(d.pesde ? ['pesde.toml', 'pesde.lock', '.pesde', 'roblox_packages', 'roblox_server_packages', 'lune_packages', 'luau_packages'] : []), 'node_modules'];
      out['wally.toml'] = [
        '[package]',
        `name = ${tq(d.w.scope + '/' + d.w.name)}`,
        `version = ${tq(F.version)}`,
        `registry = ${tq(WALLY_INDEX)}`,
        `realm = ${tq(F.realm)}`,
        F.description ? `description = ${tq(F.description)}` : null,
        F.license ? `license = ${tq(F.license)}` : null,
        `authors = [${authors.map(tq).join(', ')}]`,
        F.repository ? `repository = ${tq(F.repository)}` : null,
        `exclude = [${exclude.map(tq).join(', ')}]`,
        '', '[dependencies]', ''
      ].filter(l => l !== null).join('\n');
      out['default.project.json'] = JSON.stringify({ name: d.w.name, tree: { $path: 'src' } }, null, '\t') + '\n';
    }
    if (d.pesde) {
      if (!rojoBlocks && CE.Pesde && CE.Pesde.rojoBlocks) rojoBlocks = CE.Pesde.rojoBlocks().catch(() => null);
      const blocks = rojoBlocks ? await rojoBlocks : null;
      out['pesde.toml'] = [
        `name = ${tq(d.p.scope + '/' + d.p.name)}`,
        `version = ${tq(F.version)}`,
        F.description ? `description = ${tq(F.description)}` : null,
        F.license ? `license = ${tq(F.license)}` : null,
        `authors = [${authors.map(tq).join(', ')}]`,
        F.repository ? `repository = ${tq(F.repository)}` : null,
        `includes = ["pesde.toml", "README.md", "LICENSE", "src/**/*.luau", "src/**/*.lua"]`,
        '',
        '[target]',
        `environment = ${tq(F.realm === 'server' ? 'roblox_server' : 'roblox')}`,
        'lib = "src/init.luau"',
        'build_files = ["src"]',
        '',
        '[indices]', `default = ${tq(PESDE_INDEX)}`, '',
        ...(blocks ? [blocks.scripts, '', blocks.engines, '', blocks.devDeps, ''] : []),
        '[dependencies]', ''
      ].filter(l => l !== null).join('\n');
    }
    return out;
  }

  // ---------------- creating ----------------
  async function create() {
    const d = derived();
    if (!d.ok) { F.touched = { scope: 1, name: 1, version: 1, parent: 1, repository: 1 }; updateLive(); CE.toast('Fix the highlighted fields first.', 'warn'); return; }
    const native = !!window.nativeFS;
    const out = await files();
    let rootAbs = null;
    try {
      if (F.location === 'here') {
        if (!CE.fs || !CE.fs.root) throw new Error('Open a folder first.');
        CE.app.Tree.invalidate(''); CE.app.Tree.invalidate('src');
        const clash = [];
        for (const rel of Object.keys(out)) if (await CE.app.Tree.resolve(rel)) clash.push(rel);
        if (clash.length) {
          const ok = await CE.modal({ title: 'Replace files?', message: `These files already exist in this folder and will be replaced: <code>${clash.map(esc).join('</code>, <code>')}</code>`, buttons: [{ label: 'Cancel', value: false }, { label: 'Replace', value: true, danger: true }] });
          if (!ok) return;
        }
        await writeHere(out);
        rootAbs = CE.fs.root.abs || null;
      } else {
        if (!native) throw new Error('Creating a new folder needs the desktop app — open an empty folder and choose "This folder".');
        const sep = F.parent.includes('\\') ? '\\' : '/';
        if (await window.nativeFS.exists(F.parent, d.folder)) throw new Error(`A folder named "${d.folder}" already exists there.`);
        rootAbs = await window.nativeFS.createDir(F.parent, d.folder);
        for (const [rel, text] of Object.entries(out)) {
          const parts = rel.split('/');
          let dir = rootAbs;
          for (const seg of parts.slice(0, -1)) {
            if (!(await window.nativeFS.exists(dir, seg))) await window.nativeFS.createDir(dir, seg);
            dir = dir + sep + seg;
          }
          await window.nativeFS.writeFile(dir + sep + parts[parts.length - 1], text);
        }
      }
    } catch (e) { CE.toast('Could not create the package: ' + esc(e.message || e), 'error', 8000); return; }

    // open it, then git + pesde install
    if (F.location === 'new' && rootAbs) await CE.app.openFolder(rootAbs);
    else { CE.app.Tree.invalidate(''); await CE.app.Tree.refresh(); }
    const log = [];
    if (F.git && window.nativeGit && rootAbs) {
      try {
        const r = await window.nativeGit.run({ cwd: rootAbs, args: ['rev-parse', '--is-inside-work-tree'] });
        if (r.code !== 0) { await window.nativeGit.run({ cwd: rootAbs, args: ['init'] }); log.push('Initialized a git repository.'); }
        if (CE.Git) { await CE.Git.detect(); CE.Git.refresh(true); }
      } catch (e) { /* git missing: fine */ }
    }
    const node = await CE.app.Tree.resolve('src/init.luau');
    if (node) await CE.app.openNode(node);
    tab = 'publish';
    CE.app.openPage('package');
    CE.toast(`Created <b>${esc(d.folder)}</b>.${log.length ? ' ' + log.join(' ') : ''}`, '', 6000);
    if (d.pesde && F.install && NR()) runTool('pesde', ['install'], 'pesde install (creates pesde.lock, needed to publish)');
  }
  async function writeHere(out) {
    for (const [rel, text] of Object.entries(out)) {
      const parts = rel.split('/');
      let dir = CE.fs.root;
      for (const seg of parts.slice(0, -1)) {
        CE.app.Tree.invalidate(dir.path || '');
        let n = await CE.app.Tree.resolve(dir.path ? dir.path + '/' + seg : seg);
        if (!n) { await CE.fs.createDir(dir, seg); CE.app.Tree.invalidate(dir.path || ''); n = await CE.app.Tree.resolve(dir.path ? dir.path + '/' + seg : seg); }
        dir = n;
      }
      CE.app.Tree.invalidate(dir.path || '');
      let f = await CE.app.Tree.resolve(rel);
      if (!f) { await CE.fs.createFile(dir, parts[parts.length - 1]); CE.app.Tree.invalidate(dir.path || ''); f = await CE.app.Tree.resolve(rel); }
      await CE.fs.writeFile(f, text);
      const open = Array.from(CE.app.docs.values()).find(x => x.path === rel && x.model);
      if (open) { open.model.setValue(text); open.savedVersion = open.model.getAlternativeVersionId(); open.savedText = text; }
    }
  }

  // ---------------- reading the open package ----------------
  /** Tiny TOML reader for the keys we need: { '': {...top level}, package: {...}, target: {...} } */
  function readToml(text) {
    const out = { '': {} };
    let sec = '';
    for (const raw of String(text || '').split(/\r?\n/)) {
      const line = raw.replace(/^\s+|\s+$/g, '');
      if (!line || line[0] === '#') continue;
      const h = /^\[\s*([^\]]+?)\s*\]$/.exec(line);
      if (h) { sec = h[1].replace(/"/g, ''); out[sec] = out[sec] || {}; continue; }
      const m = /^("?[\w.-]+"?)\s*=\s*(.+)$/.exec(line);
      if (!m) continue;
      let v = m[2].replace(/\s+#[^"\]]*$/, '');
      let val;
      if (v[0] === '"') { try { val = JSON.parse(/^"(?:[^"\\]|\\.)*"/.exec(v)[0]); } catch (e) { val = v.replace(/^"|"$/g, ''); } }
      else if (v[0] === '[') val = Array.from(v.matchAll(/"((?:[^"\\]|\\.)*)"/g), x => x[1]);
      else if (v === 'true' || v === 'false') val = v === 'true';
      else val = v;
      out[sec][m[1].replace(/"/g, '')] = val;
    }
    return out;
  }
  async function readFileText(path) {
    CE.app.Tree.invalidate(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
    const n = await CE.app.Tree.resolve(path);
    if (!n || n.kind === 'directory') return null;
    const open = Array.from(CE.app.docs.values()).find(x => x.path === path && x.model);
    return open ? open.model.getValue() : CE.fs.readFile(n);
  }
  const exists = async (path) => { CE.app.Tree.invalidate(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''); return !!(await CE.app.Tree.resolve(path)); };

  /** Static checks for publishing, per registry. */
  async function inspect() {
    if (!CE.fs || !CE.fs.root) return null;
    const res = { wally: null, pesde: null };
    const wt = await readFileText('wally.toml');
    if (wt != null) {
      const t = readToml(wt), p = t.package || {};
      const checks = [];
      const add = (ok, text, level) => checks.push({ ok, text, level: ok ? 'ok' : level || 'error' });
      const [scope = '', name = ''] = String(p.name || '').split('/');
      add(!!p.name && !wallyError(scope, 'scope') && !wallyError(name, 'name'), p.name ? `Name ${p.name}${wallyError(scope, 'scope') || wallyError(name, 'name') ? ' — ' + (wallyError(scope, 'scope') || wallyError(name, 'name')) : ''}` : 'wally.toml has no [package] name');
      add(SEMVER.test(p.version || ''), `Version ${p.version || '(missing)'}`);
      add(!!p.registry, p.registry ? 'Registry set' : 'registry is missing');
      add(['shared', 'server', 'dev'].includes(p.realm), `Realm ${p.realm || '(missing)'}`);
      add(p.private !== true, p.private === true ? 'private = true — Wally refuses to publish private packages' : 'Not private');
      const pj = await readFileText('default.project.json');
      let pjOk = false;
      if (pj != null) { try { const j = CE.parseJsonc ? CE.parseJsonc(pj) : JSON.parse(pj); pjOk = !!(j.tree && (j.tree.$path || Object.keys(j.tree).some(k => !k.startsWith('$')))); } catch (e) { /* bad json */ } }
      add(pjOk, pjOk ? 'default.project.json maps the package' : 'default.project.json is missing or has no tree — Wally packages need one ({"tree": {"$path": "src"}})');
      add(!!p.description, p.description ? 'Description' : 'No description (shown on wally.run)', 'warn');
      add(!!p.license, p.license ? `License ${p.license}` : 'No license', 'warn');
      add(await exists('README.md'), 'README.md', 'warn');
      res.wally = { name: p.name, version: p.version, checks, ok: checks.every(c => c.ok || c.level !== 'error') };
    }
    const pt = await readFileText('pesde.toml');
    if (pt != null) {
      const t = readToml(pt), top = t[''] || {}, target = t.target || {};
      const checks = [];
      const add = (ok, text, level) => checks.push({ ok, text, level: ok ? 'ok' : level || 'error' });
      const nameErr = top.name ? (CE.Pesde && CE.Pesde.nameError ? CE.Pesde.nameError(top.name) : null) : 'missing';
      add(!nameErr, top.name ? `Name ${top.name}${nameErr ? ' — ' + nameErr : ''}` : 'pesde.toml has no name');
      add(SEMVER.test(top.version || ''), `Version ${top.version || '(missing)'}`);
      add(top.private !== true, top.private === true ? 'private = true — pesde refuses to publish private packages' : 'Not private');
      const env = target.environment;
      add(!!env, env ? `Target ${env}` : 'No [target] environment');
      const lib = target.lib;
      add(!!lib && await exists(lib), lib ? `Library ${lib}${await exists(lib) ? '' : ' — file not found'}` : 'No [target] lib — set lib = "src/init.luau"');
      const includes = Array.isArray(top.includes) ? top.includes : [];
      add(includes.length > 0, includes.length ? `Includes ${includes.length} pattern${includes.length > 1 ? 's' : ''}` : 'No includes — list the files to publish (e.g. "src/**/*.luau")');
      if (/^roblox/.test(env || '')) {
        const bf = Array.isArray(target.build_files) ? target.build_files : [];
        add(bf.length > 0, bf.length ? `Build files ${bf.join(', ')}` : 'No build_files — Roblox packages need e.g. build_files = ["src"]');
        for (const b of bf) {
          const there = await exists(b);
          const covered = includes.some(g => g === b || g.startsWith(b + '/') || g.startsWith(b + '\\'));
          if (!there || !covered) add(false, !there ? `Build file ${b} doesn't exist` : `Build file ${b} isn't in includes`);
        }
      }
      add(!includes.some(g => /default\.project\.json/.test(g)), includes.some(g => /default\.project\.json/.test(g)) ? 'default.project.json is in includes — pesde forbids it (dependants generate their own)' : 'default.project.json not published');
      add(!!top.description, top.description ? 'Description' : 'No description', 'warn');
      add(!!top.license, top.license ? `License ${top.license}` : 'No license', 'warn');
      add(includes.some(g => /readme/i.test(g)), 'README included', 'warn');
      res.pesde = { name: top.name, version: top.version, checks, ok: checks.every(c => c.ok || c.level !== 'error') };
    }
    // already published?
    await Promise.all([
      res.wally && res.wally.name ? fetch(`https://api.wally.run/v1/package-metadata/${res.wally.name}`).then(r => (r.ok ? r.json() : null)).then(j => { if (j) res.wally.published = (j.versions || []).map(v => v.package.version); }).catch(() => {}) : null,
      res.pesde && res.pesde.name ? fetch('https://registry.pesde.daimond113.com/v1/packages/' + encodeURIComponent(res.pesde.name)).then(r => (r.ok ? r.json() : null)).then(j => { if (j) res.pesde.published = Object.keys(j.versions || {}); }).catch(() => {}) : null
    ]);
    for (const k of ['wally', 'pesde']) {
      const r = res[k];
      if (r && r.published && r.published.includes(r.version)) { r.checks.push({ ok: false, level: 'error', text: `Version ${r.version} is already published — bump the version` }); r.ok = false; }
      else if (r && r.published) r.checks.push({ ok: true, level: 'ok', text: `Latest published: ${r.published.slice().sort(cmpVer).pop() || 'none'}` });
    }
    return res;
  }
  function cmpVer(a, b) { const x = a.split(/[.-]/).map(Number), y = b.split(/[.-]/).map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; }

  async function bump(kind) {
    const targets = [['wally.toml', /^(\s*version\s*=\s*)"([^"]+)"/m, 'package'], ['pesde.toml', /^(version\s*=\s*)"([^"]+)"/m, '']];
    let next = null, changed = [];
    for (const [file, re] of targets) {
      const text = await readFileText(file);
      if (text == null) continue;
      // wally: the version inside [package]; pesde: the top-level one
      const start = file === 'wally.toml' ? Math.max(0, text.search(/^\[package\]/m)) : 0;
      const end = file === 'pesde.toml' ? (text.search(/^\[/m) < 0 ? text.length : text.search(/^\[/m)) : text.length;
      const part = text.slice(start, end);
      const m = re.exec(part);
      if (!m) continue;
      const v = m[2].replace(/[-+].*$/, '').split('.').map(Number);
      if (!next) next = kind === 'major' ? `${v[0] + 1}.0.0` : kind === 'minor' ? `${v[0]}.${v[1] + 1}.0` : `${v[0]}.${v[1]}.${v[2] + 1}`;
      const newText = text.slice(0, start) + part.replace(re, `$1"${next}"`) + text.slice(end);
      const n = await CE.app.Tree.resolve(file);
      const open = Array.from(CE.app.docs.values()).find(x => x.path === file && x.model);
      if (open) { open.model.pushEditOperations([], [{ range: open.model.getFullModelRange(), text: newText }], () => null); await CE.app.saveDoc(open, { silent: true, noFormat: true }); }
      else await CE.fs.writeFile(n, newText);
      changed.push(file);
    }
    if (next) CE.toast(`Version is now <b>${esc(next)}</b> (${changed.map(esc).join(', ')}).`);
    renderPublish();
  }

  // ---------------- running wally / pesde ----------------
  const procs = new Map(); // id -> { onData, resolve, output }
  let listening = false;
  let output = '';
  let loginHint = null;
  function listen() {
    if (listening || !NR()) return;
    listening = true;
    NR().onOutput(({ id, data }) => { const p = procs.get(id); if (p) { p.output += data; p.onData(data); } });
    NR().onExit(({ id, code }) => { const p = procs.get(id); if (p) { procs.delete(id); p.resolve({ code, output: p.output }); } });
  }
  const clean = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  async function toolPath(tool) {
    const N = NR();
    const root = CE.fs.root.abs;
    let info = await N.find(root, CE.settings[tool + 'Path'] || null, tool);
    if (!info) {
      const name = tool === 'pesde' ? 'pesde' : 'Wally';
      const ok = await CE.modal({ title: `${name} is not installed`, message: `Download the latest ${name} for this computer?`, buttons: [{ label: 'Cancel', value: false }, { label: `Install ${name}`, value: true, primary: true }] });
      if (!ok) return null;
      appendOut(`Installing ${name}…\n`);
      info = await N.install(tool);
    }
    return info.path;
  }
  let running = null;
  async function runTool(tool, args, label) {
    if (!NR()) { CE.toast(`Run <code>${esc(tool + ' ' + args.join(' '))}</code> in a terminal (the desktop app can run it for you).`, 'warn', 7000); return { code: -1, output: '' }; }
    if (running) { CE.toast('Wait for ' + esc(running) + ' to finish.', 'warn'); return { code: -1, output: '' }; }
    listen();
    running = label || `${tool} ${args.join(' ')}`;
    renderPublish(false);
    try {
      const exe = await toolPath(tool);
      if (!exe) return { code: -1, output: '' };
      appendOut(`\n> ${tool} ${args.join(' ')}\n`);
      const id = await NR().run({ kind: tool, rojoPath: exe, args, cwd: CE.fs.root.abs, label: running });
      return await new Promise((resolve) => procs.set(id, { output: '', resolve, onData: (d) => { appendOut(clean(d)); detectLogin(clean(d)); } }));
    } catch (e) {
      appendOut('\n' + (e.message || e) + '\n');
      return { code: -1, output: String(e.message || e) };
    } finally { running = null; renderPublish(false); }
  }
  function appendOut(t) {
    output += t;
    if (output.length > 40000) output = output.slice(-30000);
    const pre = document.querySelector('#pkg-out');
    if (pre) { pre.textContent = output; pre.scrollTop = pre.scrollHeight; pre.parentElement.style.display = ''; }
  }
  /** GitHub device login: "code: ABCD-1234" + https://github.com/login/device */
  function detectLogin(text) {
    const code = /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/.exec(text);
    const url = /(https:\/\/github\.com\/login\/device\S*)/.exec(text);
    if (code || url) {
      loginHint = Object.assign(loginHint || {}, code ? { code: code[1] } : {}, url ? { url: url[1].replace(/[.,]$/, '') } : {});
      renderLoginHint();
    }
  }
  function renderLoginHint() {
    const el = document.querySelector('#pkg-login');
    if (!el) return;
    if (!loginHint || !running) { el.style.display = 'none'; return; }
    el.style.display = '';
    el.innerHTML = `<div><b>Sign in with GitHub</b> — enter this code on the GitHub page:</div>
      <div class="pkg-code">${esc(loginHint.code || '…')}</div>
      <div class="rojo-row"><button class="btn" id="pkg-copy-code">Copy Code</button><button class="btn primary" id="pkg-open-gh">Open GitHub</button></div>
      <div class="muted small">This finishes by itself once you approve it in the browser.</div>`;
    el.querySelector('#pkg-copy-code').onclick = () => loginHint.code && navigator.clipboard.writeText(loginHint.code);
    el.querySelector('#pkg-open-gh').onclick = () => window.open(loginHint.url || 'https://github.com/login/device', '_blank');
  }

  async function login(tool) {
    loginHint = null;
    const r = await runTool(tool, tool === 'pesde' ? ['auth', 'login'] : ['login'], `${tool === 'pesde' ? 'pesde' : 'Wally'} login`);
    loginHint = null; renderLoginHint();
    if (r.code === 0) CE.toast(`Logged in to ${tool === 'pesde' ? 'pesde' : 'Wally'}.`);
    return r.code === 0;
  }
  async function publish(tool) {
    const info = (await inspect()) || {};
    const r = info[tool];
    if (!r) { CE.toast(`This folder has no ${tool === 'pesde' ? 'pesde.toml' : 'wally.toml'}.`, 'warn'); return; }
    if (!r.ok) { CE.toast('Fix the problems marked ✗ first.', 'warn', 6000); renderPublish(); return; }
    for (const d of CE.app.docs.values()) if (d.kind === 'file' && CE.app.isDirty(d)) await CE.app.saveDoc(d, { silent: true, noFormat: true });
    const ok = await CE.modal({ title: `Publish to ${tool === 'pesde' ? 'pesde' : 'Wally'}?`, message: `Publish <b>${esc(r.name)}@${esc(r.version)}</b>? Published versions can't be deleted or replaced.`, buttons: [{ label: 'Cancel', value: false }, { label: 'Publish', value: true, primary: true }] });
    if (!ok) return;
    const attempt = async () => {
      if (tool === 'pesde') {
        const i = await runTool('pesde', ['install'], 'pesde install');
        if (i.code !== 0) return i;
        return runTool('pesde', ['publish', '-y'], 'Publishing to pesde');
      }
      return runTool('wally', ['publish'], 'Publishing to Wally');
    };
    let res = await attempt();
    const needsLogin = (t) => /use `?wally login`?|authentication is required|not logged in|unauthorized|401|no token|auth login/i.test(t);
    if (res.code !== 0 && needsLogin(res.output)) {
      const go = await CE.modal({ title: 'Log in first', message: `${tool === 'pesde' ? 'pesde' : 'Wally'} needs you to sign in with GitHub before publishing. Sign in now?`, buttons: [{ label: 'Cancel', value: false }, { label: 'Sign In', value: true, primary: true }] });
      if (go && await login(tool)) res = await attempt();
    }
    if (res.code === 0) {
      const url = tool === 'pesde' ? `https://pesde.dev/packages/${r.name}` : `https://wally.run/package/${r.name}`;
      CE.toast(`Published <b>${esc(r.name)}@${esc(r.version)}</b>. <a href="${url}" target="_blank" rel="noopener">View it</a>`, '', 9000);
    } else if (res.code !== -1) CE.toast(`Publishing failed — see the output below.`, 'error', 7000);
    renderPublish();
  }
  async function check(tool) {
    if (tool === 'pesde') {
      const i = await runTool('pesde', ['install'], 'pesde install');
      if (i.code === 0) await runTool('pesde', ['publish', '--dry-run', '-y'], 'pesde publish --dry-run');
    } else await runTool('wally', ['package', '--list'], 'wally package --list');
  }

  // ---------------- page ----------------
  let pageEl = null;
  const HELP = {};
  const field = (key, label, input, help) => {
    HELP[key] = help || '';
    const d = derived();
    const err = F.touched[key] && d.errors[key];
    return `<label class="pkg-field${err ? ' bad' : ''}" data-field="${key}"><span class="l">${label}</span>${input}<span class="${err ? 'err' : 'help'}" data-msg="${key}">${err ? esc(err) : help}</span></label>`;
  };
  const text = (key, ph) => `<input class="field" data-k="${key}" value="${esc(F[key])}" placeholder="${esc(ph || '')}" spellcheck="false">`;

  function render() {
    if (!pageEl) return;
    const hasPkg = CE.fs && CE.fs.root;
    pageEl.innerHTML = `<div class="pkg">
      <div class="pkg-head">${ICON}<h2>Package</h2>
        <div class="wly-seg" id="pkg-tabs"><button data-t="new"${tab === 'new' ? ' class="on"' : ''}>New Package</button><button data-t="publish"${tab === 'publish' ? ' class="on"' : ''}${hasPkg ? '' : ' disabled'}>Publish</button></div>
      </div>
      <div id="pkg-body"></div>
    </div>`;
    pageEl.querySelectorAll('#pkg-tabs button').forEach(b => b.onclick = () => { tab = b.dataset.t; render(); });
    if (tab === 'publish' && hasPkg) renderPublish(); else renderNew();
  }

  async function renderNew() {
    const body = pageEl && pageEl.querySelector('#pkg-body');
    if (!body) return;
    const d = derived();
    const hereOk = !!(CE.fs && CE.fs.root);
    if (!hereOk && F.location === 'here') F.location = 'new';
    body.innerHTML = `<div class="pkg-grid">
      <div class="pkg-form">
        <div class="pkg-field"><span class="l">Publish to</span>
          <div class="wly-seg" id="pkg-reg"><button data-r="both">Wally + pesde</button><button data-r="wally">Wally</button><button data-r="pesde">pesde</button></div></div>
        <div class="pkg-row">
          ${field('scope', 'Scope', text('scope', 'your-github-name'), 'Usually your GitHub username. The first account to publish a scope owns it.')}
          ${field('name', 'Package name', text('name', 'my-package'), '')}
        </div>
        <div class="pkg-ids">${d.wally ? `<span>Wally: <code>${esc((d.w.scope || 'scope') + '/' + (d.w.name || 'name'))}</code></span>` : ''}${d.pesde ? `<span>pesde: <code>${esc((d.p.scope || 'scope') + '/' + (d.p.name || 'name'))}</code></span>` : ''}</div>
        ${field('description', 'Description', text('description', 'What does it do?'), '')}
        <div class="pkg-row">
          ${field('version', 'Version', text('version', '0.1.0'), '')}
          ${field('license', 'License', `<select class="field" data-k="license">${Object.keys(LICENSES).map(l => `<option${l === F.license ? ' selected' : ''}>${l}</option>`).join('')}</select>`, '')}
          ${field('realm', 'Runs on', `<select class="field" data-k="realm"><option value="shared"${F.realm === 'shared' ? ' selected' : ''}>Client and server (shared)</option><option value="server"${F.realm === 'server' ? ' selected' : ''}>Server only</option></select>`, '')}
        </div>
        ${field('authors', 'Authors', text('authors', 'Your Name <you@example.com>'), 'Separate several with commas.')}
        ${field('repository', 'Repository', text('repository', 'https://github.com/you/my-package'), 'Optional, but shown on the registry pages.')}
        <div class="pkg-field"><span class="l">Location</span>
          <label class="pkg-radio"><input type="radio" name="pkg-loc" value="new"${F.location === 'new' ? ' checked' : ''}${window.nativeFS ? '' : ' disabled'}> New folder <b>${esc(d.folder)}</b> in
            <span class="pkg-parent">${F.parent ? `<code>${esc(F.parent)}</code>` : '<span class="muted">(choose)</span>'}</span> <button class="btn tiny" id="pkg-browse"${window.nativeFS ? '' : ' disabled'}>Browse…</button></label>
          <span class="err" data-msg="parent">${F.touched.parent && d.errors.parent ? esc(d.errors.parent) : ''}</span>
          <label class="pkg-radio"><input type="radio" name="pkg-loc" value="here"${F.location === 'here' ? ' checked' : ''}${hereOk ? '' : ' disabled'}> This folder${hereOk ? ` (<b>${esc(CE.fs.root.name)}</b>)` : ''}</label>
        </div>
        <div class="pkg-field"><label class="pkg-check"><input type="checkbox" data-k="git"${F.git ? ' checked' : ''}${window.nativeGit ? '' : ' disabled'}> Initialize a git repository</label>
          ${d.pesde ? `<label class="pkg-check"><input type="checkbox" data-k="install"${F.install ? ' checked' : ''}${NR() ? '' : ' disabled'}> Run <code>pesde install</code> afterwards (pesde needs pesde.lock to publish)</label>` : ''}</div>
        <div class="rojo-row"><button class="btn primary" id="pkg-create">Create Package</button></div>
      </div>
      <div class="pkg-preview"><div class="pkg-files" id="pkg-files"></div><pre class="pkg-file" id="pkg-file"></pre></div>
    </div>`;
    body.querySelectorAll('#pkg-reg button').forEach(b => { b.classList.toggle('on', b.dataset.r === F.registries); b.onclick = () => { F.registries = b.dataset.r; renderNew(); }; });
    body.querySelectorAll('[data-k]').forEach(inp => {
      const k = inp.dataset.k;
      const upd = () => {
        F[k] = inp.type === 'checkbox' ? inp.checked : inp.value;
        if ((k === 'scope' || k === 'name') && !F.repoEdited) F.repository = F.scope && F.name ? `https://github.com/${F.scope}/${toWally(F.name)}` : '';
        if (k === 'repository') F.repoEdited = true;
        updateLive();
      };
      inp.addEventListener(inp.tagName === 'SELECT' || inp.type === 'checkbox' ? 'change' : 'input', upd);
      inp.addEventListener('blur', () => { F.touched[k] = 1; updateLive(); });
    });
    body.querySelectorAll('input[name="pkg-loc"]').forEach(r => r.onchange = () => { F.location = r.value; renderNew(); });
    const br = body.querySelector('#pkg-browse');
    if (br) br.onclick = async (e) => { e.preventDefault(); const p = await window.nativeFS.pickFolder(); if (p) { F.parent = p; F.location = 'new'; renderNew(); } };
    body.querySelector('#pkg-create').onclick = () => create();
    updateLive();
  }
  let previewSel = 'wally.toml', previewToken = 0;
  async function updateLive() {
    const body = pageEl && pageEl.querySelector('#pkg-body');
    if (!body) return;
    const d = derived();
    // messages under the fields (errors once a field has been visited)
    body.querySelectorAll('[data-msg]').forEach(m => {
      const k = m.dataset.msg, err = F.touched[k] && d.errors[k];
      m.className = err ? 'err' : 'help';
      m.innerHTML = err ? esc(err) : (HELP[k] || '');
      const f = m.closest('[data-field]'); if (f) f.classList.toggle('bad', !!err);
    });
    const ids = body.querySelector('.pkg-ids');
    if (ids) ids.innerHTML = `${d.wally ? `<span>Wally: <code>${esc((d.w.scope || 'scope') + '/' + (d.w.name || 'name'))}</code></span>` : ''}${d.pesde ? `<span>pesde: <code>${esc((d.p.scope || 'scope') + '/' + (d.p.name || 'name'))}</code></span>` : ''}`;
    const repo = body.querySelector('[data-k="repository"]');
    if (repo && document.activeElement !== repo) repo.value = F.repository;
    const folderB = body.querySelector('.pkg-radio b');
    if (folderB) folderB.textContent = d.folder;
    const tok = ++previewToken;
    const out = await files();
    if (tok !== previewToken) return;
    const names = Object.keys(out).sort((a, b) => (a.includes('/') - b.includes('/')) || a.localeCompare(b));
    if (!out[previewSel]) previewSel = d.wally ? 'wally.toml' : 'pesde.toml';
    const list = body.querySelector('#pkg-files'), pre = body.querySelector('#pkg-file');
    if (!list || !pre || !body.isConnected) return;
    list.innerHTML = `<div class="muted small">Files to create in <b>${esc(F.location === 'here' && CE.fs && CE.fs.root ? CE.fs.root.name : d.folder)}/</b></div>` +
      names.map(n => `<div class="pkg-fn${n === previewSel ? ' on' : ''}" data-f="${esc(n)}"><span class="icon">${CE.app.fileIcon(n.split('/').pop(), 'file')}</span>${esc(n)}</div>`).join('');
    list.querySelectorAll('[data-f]').forEach(r => r.onclick = () => { previewSel = r.dataset.f; updateLive(); });
    pre.textContent = out[previewSel] || '';
    const btn = body.querySelector('#pkg-create');
    if (btn) btn.title = d.ok ? '' : Object.values(d.errors).join('\n');
  }

  let publishToken = 0;
  async function renderPublish(reinspect = true) {
    const body = pageEl && pageEl.querySelector('#pkg-body');
    if (!body || tab !== 'publish') return;
    const tok = ++publishToken;
    if (reinspect || !lastInfo) {
      if (!body.querySelector('.pkg-pub')) body.innerHTML = '<div class="muted" style="padding:20px"><div class="spinner small"></div> Checking the package…</div>';
      const info = await inspect();
      if (tok !== publishToken) return;
      lastInfo = info;
    }
    const info = lastInfo || {};
    const card = (tool, r) => {
      const title = tool === 'pesde' ? 'pesde' : 'Wally';
      if (!r) return `<div class="pkg-card off"><h3>${title}</h3><p class="muted">No ${tool === 'pesde' ? 'pesde.toml' : 'wally.toml'} in this folder. Create a package on the <a href="#" data-goto="new">New Package</a> tab.</p></div>`;
      return `<div class="pkg-card"><h3>${title} <code>${esc(r.name || '?')}@${esc(r.version || '?')}</code></h3>
        <ul class="pkg-checks">${r.checks.map(c => `<li class="${c.level}">${c.ok ? '✓' : c.level === 'warn' ? '!' : '✗'} ${esc(c.text)}</li>`).join('')}</ul>
        <div class="rojo-row">
          <button class="btn primary" data-pub="${tool}"${running || !r.ok ? ' disabled' : ''}>Publish to ${title}</button>
          <button class="btn" data-check="${tool}"${running ? ' disabled' : ''}>${tool === 'pesde' ? 'Dry Run' : 'List Files'}</button>
          <button class="btn" data-login="${tool}"${running ? ' disabled' : ''}>Sign In…</button>
        </div></div>`;
    };
    body.innerHTML = `<div class="pkg-pub">
      <div class="rojo-row pkg-bump"><span class="muted">Bump version:</span><button class="btn" data-bump="patch">Patch</button><button class="btn" data-bump="minor">Minor</button><button class="btn" data-bump="major">Major</button>
        <button class="btn" id="pkg-recheck">Re-check</button>${running ? `<span class="muted"><div class="spinner small"></div> ${esc(running)}…</span>` : ''}</div>
      <div class="pkg-cards">${card('wally', info.wally)}${card('pesde', info.pesde)}</div>
      <div class="pkg-login" id="pkg-login" style="display:none"></div>
      <div class="pkg-outwrap"${output ? '' : ' style="display:none"'}><div class="muted small">Output</div><pre id="pkg-out" class="wly-log">${esc(output)}</pre></div>
    </div>`;
    const pre = body.querySelector('#pkg-out'); if (pre) pre.scrollTop = pre.scrollHeight;
    renderLoginHint();
    body.querySelectorAll('[data-goto]').forEach(a => a.onclick = (e) => { e.preventDefault(); tab = 'new'; render(); });
    body.querySelectorAll('[data-pub]').forEach(b => b.onclick = () => publish(b.dataset.pub));
    body.querySelectorAll('[data-check]').forEach(b => b.onclick = () => check(b.dataset.check));
    body.querySelectorAll('[data-login]').forEach(b => b.onclick = () => login(b.dataset.login));
    body.querySelectorAll('[data-bump]').forEach(b => b.onclick = () => bump(b.dataset.bump));
    body.querySelector('#pkg-recheck').onclick = () => renderPublish(true);
  }
  let lastInfo = null;

  async function prefill() {
    if (F.authors || !window.nativeGit) return;
    try {
      const n = await window.nativeGit.run({ args: ['config', '--get', 'user.name'] });
      const m = await window.nativeGit.run({ args: ['config', '--get', 'user.email'] });
      const name = (n.stdout || '').trim(), mail = (m.stdout || '').trim();
      if (name) F.authors = mail ? `${name} <${mail}>` : name;
      if (!F.scope && name && /^[A-Za-z0-9-]+$/.test(name)) F.scope = name.toLowerCase();
    } catch (e) { /* no git */ }
  }

  CE.pages = CE.pages || {};
  CE.pages.package = {
    title: 'Package', icon: ICON, transient: true,
    async render(el, opts) {
      pageEl = el;
      if (opts && opts.tab) { tab = opts.tab; opts.tab = null; }
      if (CE.fs && CE.fs.root && !F.parent && CE.fs.root.abs) {
        const abs = CE.fs.root.abs;
        F.parent = abs.replace(/[\\/][^\\/]+[\\/]?$/, '') || abs;
      }
      await prefill();
      render();
    },
    onClose() { pageEl = null; }
  };

  CE.on('ready', () => {
    CE.app.cmd('package.new', 'Package: New Wally / pesde Package…', null, () => CE.app.openPage('package', { tab: 'new' }), { category: 'Packages' });
    CE.app.cmd('package.publish', 'Package: Check & Publish…', null, () => CE.app.openPage('package', { tab: 'publish' }), { category: 'Packages' });
    CE.app.cmd('package.publishWally', 'Package: Publish to Wally', null, () => { tab = 'publish'; CE.app.openPage('package'); publish('wally'); }, { category: 'Packages' });
    CE.app.cmd('package.publishPesde', 'Package: Publish to pesde', null, () => { tab = 'publish'; CE.app.openPage('package'); publish('pesde'); }, { category: 'Packages' });
    CE.app.cmd('package.loginWally', 'Package: Sign In to Wally', null, () => { tab = 'publish'; CE.app.openPage('package'); login('wally'); }, { category: 'Packages' });
    CE.app.cmd('package.loginPesde', 'Package: Sign In to pesde', null, () => { tab = 'publish'; CE.app.openPage('package'); login('pesde'); }, { category: 'Packages' });
    CE.on('folder', () => { lastInfo = null; if (pageEl) render(); });
  });
  CE.PackageAuthor = { files, derived, F, inspect, readToml };
})();
