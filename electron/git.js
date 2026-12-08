/*
 * Runs git for the Source Control view. No shell: args go straight to git,
 * and only the subcommands the editor uses are allowed.
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');

const ALLOWED = new Set([
  'status', 'add', 'reset', 'restore', 'checkout', 'switch', 'commit', 'push', 'pull', 'fetch', 'branch', 'log', 'show',
  'diff', 'rev-parse', 'init', 'clone', 'remote', 'stash', 'merge', 'rm', 'config', 'ls-files', 'for-each-ref',
  'symbolic-ref', 'cat-file', 'rev-list', 'tag', 'clean', 'mv', 'version', 'check-ignore', 'check-ref-format', 'rebase', 'update-ref'
]);
// network operations may wait on a sign-in window from Git Credential Manager
const SLOW = new Set(['push', 'pull', 'fetch', 'clone']);

function createGit({ send }) {
  let seq = 0;
  const running = new Set();

  function run(opts) {
    const { cwd, args, input } = opts || {};
    return new Promise((resolve, reject) => {
      if (!Array.isArray(args) || !args.length || args.some(a => typeof a !== 'string')) return reject(new Error('bad git arguments'));
      const sub = args.find(a => !a.startsWith('-'));
      if (!ALLOWED.has(sub) && !(args.length === 1 && args[0] === '--version')) return reject(new Error('git ' + sub + ' is not allowed'));
      if (cwd && !fs.existsSync(cwd)) return reject(new Error('folder not found: ' + cwd));
      const id = opts.id || ('g' + (++seq));
      const full = ['-c', 'core.quotepath=false', '-c', 'color.ui=false', '-c', 'core.editor=true', ...args];
      let child;
      try {
        child = spawn('git', full, {
          cwd: cwd || undefined,
          windowsHide: true,
          env: Object.assign({}, process.env, { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LANGUAGE: 'en_US', GIT_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no' })
        });
      } catch (e) { return resolve({ code: -1, stdout: '', stderr: e.message, missing: true }); }
      running.add(child);
      const out = [], err = [];
      let errText = '';
      child.stdout.on('data', (b) => out.push(b));
      child.stderr.on('data', (b) => {
        err.push(b);
        if (opts.progress) {
          errText += b.toString('utf8');
          const line = errText.split(/[\r\n]+/).filter(Boolean).pop();
          if (line) send('git:progress', { id, line: line.slice(0, 200) });
          if (errText.length > 4096) errText = errText.slice(-1024);
        }
      });
      const timer = setTimeout(() => { try { child.kill(); } catch (e) { /* gone */ } }, SLOW.has(sub) ? 15 * 60e3 : 120e3);
      child.on('error', (e) => {
        clearTimeout(timer); running.delete(child);
        resolve({ code: -1, stdout: '', stderr: e.message, missing: e.code === 'ENOENT' });
      });
      child.on('close', (code) => {
        clearTimeout(timer); running.delete(child);
        resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') });
      });
      if (input != null) child.stdin.end(String(input), 'utf8'); else child.stdin.end();
    });
  }

  function killAll() { for (const c of running) { try { c.kill(); } catch (e) { /* gone */ } } running.clear(); }
  return { run, killAll };
}

module.exports = { createGit };
