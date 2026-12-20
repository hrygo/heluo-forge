import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { keyIdFromPublicKey, sha256Hex } from '../../scripts/sensitive-scan/lib.mjs';

// The installer rejects group-writable fixtures; model a conventional umask so a
// host with umask 0002 cannot turn security checks into suite failures.
process.umask(0o022);

const verifier = resolve(import.meta.dirname, '../../scripts/sensitive-scan/verify.mjs');
export const hook = resolve(import.meta.dirname, '../../scripts/sensitive-scan/team-commit-msg.mjs');

export function fixture(t, format = 'sha1') {
  const dir = mkdtempSync(join(tmpdir(), 'sensitive-parent-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, 'repo'); mkdirSync(repo);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Synthetic', GIT_AUTHOR_EMAIL: 'test-user', GIT_COMMITTER_NAME: 'Synthetic', GIT_COMMITTER_EMAIL: 'test-user' };
  const git = (args, input, extra = {}) => {
    const r = spawnSync('git', args, { cwd: repo, env: { ...env, ...extra }, input, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr); return r.stdout.trim();
  };
  git(['init', '-q', `--object-format=${format}`]);
  const keys = generateKeyPairSync('ed25519');
  const publicDir = join(repo, '.github', 'sensitive-scan'); mkdirSync(publicDir, { recursive: true });
  writeFileSync(join(publicDir, 'team-public-key.pub'), keys.publicKey.export({ type: 'spki', format: 'pem' }));
  writeFileSync(join(repo, 'base.txt'), 'base\n'); git(['add', '.']);
  const baseTree = git(['write-tree']);
  const commit = (tree, parent, message, extra = {}) => git(['commit-tree', tree, ...(parent ? ['-p', parent] : [])], message, extra);
  const base = commit(baseTree, null, 'base\n');
  git(['update-ref', 'refs/heads/main', base]); git(['symbolic-ref', 'HEAD', 'refs/heads/main']);
  const tree = (text) => { writeFileSync(join(repo, 'change.txt'), text); git(['add', 'change.txt']); return git(['write-tree']); };
  const verify = (from, to) => spawnSync(process.execPath, [verifier, '--base', from, '--head', to], { cwd: repo, env, encoding: 'utf8' });
  const v2 = (targetTree, parentTree, body = 'signed\n', legacy = false) => {
    const fields = { tree: targetTree, parenttree: parentTree, message: sha256Hex(body), rules: 'b'.repeat(64), scanner: 'heluo-sensitive-scan@1.0.0', time: '1700000000', nonce: 'a'.repeat(32), key: keyIdFromPublicKey(keys.publicKey) };
    const payload = ['v2', `tree=${fields.tree}`, `parent-tree=${fields.parenttree}`, `message=${fields.message}`, ...(legacy ? [`rules=${fields.rules}`] : []), `scanner=${fields.scanner}`, `time=${fields.time}`, `nonce=${fields.nonce}`].join('\n');
    fields.sig = sign(null, Buffer.from(payload), keys.privateKey).toString('base64');
    return `${body}\nSensitive-Scan: v2\nSensitive-Scan-Tree: ${fields.tree}\nSensitive-Scan-ParentTree: ${fields.parenttree}\nSensitive-Scan-Message: ${fields.message}\n${legacy ? `Sensitive-Scan-Rules: ${fields.rules}\n` : ''}Sensitive-Scan-Scanner: ${fields.scanner}\nSensitive-Scan-Time: ${fields.time}\nSensitive-Scan-Nonce: ${fields.nonce}\nSensitive-Scan-Key: ${fields.key}\nSensitive-Scan-Sig: ${fields.sig}\n`;
  };
  return { dir, repo, env, git, keys, base, baseTree, commit, tree, verify, v2 };
}


export function runTeam(f, extra = {}, initialMessage = 'signed\n') {
  const key = join(f.dir, 'fixture-key.pem'); const rules = join(f.dir, 'fixture-rules.json'); const message = join(f.dir, 'fixture-message');
  writeFileSync(key, f.keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  writeFileSync(rules, JSON.stringify({ literals: { example: ['SYNTHETICWORD'] }, patterns: {}, allow: [], ignorePaths: [] }), { mode: 0o600 });
  writeFileSync(message, initialMessage);
  return spawnSync(process.execPath, [hook, message], { cwd: f.repo, env: { ...f.env, SENSITIVE_SCAN_KEY_FILE: key, SENSITIVE_SCAN_RULES: rules, ...extra }, encoding: 'utf8' });
}
