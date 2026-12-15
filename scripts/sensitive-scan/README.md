# Team sensitive-scan attestation

This change provides a local scan and a remote signature verifier using one team
Ed25519 key pair. Three Git hooks implement the local side: `commit-msg` scans
staged changes and the commit message, `post-rewrite` re-signs the commits that
`git commit --amend` or `git rebase` replay, and `pre-push` checks the commits a
push would add. GitHub verifies signed commit trailers using the public key from
the PR base. Git repository contents are pushed normally. The shared private key, real
rules and scan results must not be committed or uploaded to the remote service.
The verifier does not scan files or receive the real rules or findings.

## Installation and trust boundary

Use the controlled complete distribution and follow [TEAM-FULL-INSTALL.md](TEAM-FULL-INSTALL.md).
It includes the existing team key and rules; its unencrypted ZIP and extracted
copies are sensitive key material. Do not create individual developer keys.
The installer places scripts, private key and rules in the Git common dir and
installs all three Git-selected hooks and sets `pull.rebase` unless it is already configured; linked worktrees ordinarily share that setup,
while independent clones each need installation. Existing different hooks or
files are not overwritten. Check the installation guide for permission requirements (`umask 022`,
or the explicit `--allow-group-writable` opt-in), plus path, worktree and platform limitations; later Git configuration can bypass the hook.

A valid signature proves only that a holder of the shared private key signed a
v2 statement bound to the commit tree, the scanned baseline HEAD tree, normalized
commit message and trailer metadata. It does not prove the hook ran, the scanner was unmodified, or the rules were
correct or effective. A squash or merge commit created by the hosting service is
covered by its tree alone; no signature covers its rewritten message. A malicious or compromised key holder can sign a false
statement; this is not a defense against them, and individual holders cannot be
identified or revoked using the shared key. The v2 trailer and signed payload do
not contain a rules fingerprint; scanner ID, time and nonce are informational.
The verifier does not enforce a rules or scanner allowlist or attestation age.
It rejects older experimental v2 trailers that contain a rules field.

## Bootstrap and GitHub configuration

Once deployed in the PR base, the target workflow always verifies; no
repository-variable bypass is used, and a missing or invalid base public key
fails closed. A worktree copy does not establish remote deployment, successful
checks or branch rules.

1. Review and merge the verifier, workflow and `team-public-key.pub` into the PR
   base before requiring the new check. The bootstrap PR runs the workflow from
   its existing base, not the candidate workflow: the previous workflow skips
   verification when `SENSITIVE_SCAN_ENFORCE` is not enabled, so its success is
   not evidence that v2 was checked. If enabled, the previous verifier follows
   its own legacy configuration. Confirm the public key fingerprint through an
   independent trusted channel.
2. Test a correctly signed PR and an unsigned or incorrectly signed PR. Only
   after verifying the results, configure the one new required context
   `sensitive-attestation-verify`; keep the existing `require selected documentation or test lane to pass (ubuntu-x64)` check
   separately.
   Require up-to-date branches. The required check inspects only the PR's own
   commits, so squash and rebase merges are both supported; a server-created
   commit on the base branch is accepted by the audit path only through the tree
   binding below. Without this protection, a squash or merge of an out-of-date
   branch carries a different tree and the audit path rejects the server commit;
   the required check itself is unaffected. These are administrator actions, not
   effects of installing the package.
3. The `pull_request_target` workflow checks out trusted base code, fetches PR
   Git objects and verifies the event head; it does not check out or execute PR
   code, reads no secrets and uses read-only contents permission. Protect workflow
   and public key changes with review; an organization-level required workflow
   offers stronger control. Merge queue is not supported by this workflow.

## Verification and rotation

```sh
node scripts/sensitive-scan/verify.mjs --base origin/main --head HEAD
```

The team hook signs v2 with the actual scanned baseline HEAD tree. The verifier
reads the public key from `--base`, rejects v1 and requires exactly one parent;
it checks that the parent's tree matches the signed baseline tree, as well as
the signature, commit tree and message. Root and merge commits cannot be signed
by the team hook; empty ranges are rejected, and a merge commit on the branch is
reported as such instead of as a missing trailer.

`git commit --amend` and `git rebase` replay commits, which invalidates the
parent-tree binding, so both fire the `post-rewrite` hook. It re-scans every
replayed commit against its real parent tree, refreshes the trailer and moves the
branch once the whole chain signed; no manual re-sign loop is needed. A replayed
commit whose content no longer passes the scan stays unsigned and is reported by
count, so the verifier still fails closed.

The `pre-push` hook applies the same verifier to the commits a push would add and
refuses the push when any of them would fail the required check, so a commit made
with `--no-verify` or a merge commit on the branch is caught before it reaches the
remote. It compares an existing remote ref, and otherwise `origin/main`; a
repository's first push has nothing to check. Tags and branch deletions are not
verified. `git cherry-pick` runs neither hook:
use `git cherry-pick -n <commit>` followed by `git commit -C <commit>`, which
stages the change and lets `commit-msg` sign it against the real parent.

Add `--allow-server-merge` when auditing a base branch that received a web squash
or merge. A commit without a trailer is accepted only when its subject ends in
`(#N)` or starts with `Merge pull request #N` and its tree is identical to the
attested tree of `refs/pull/N/head`; the rewritten message of such a commit is not
covered by any signature. The required check verifies `base..head`, which never
contains a server-created commit, so it does not need this flag. Never pass it
for a pull request branch: a merge commit's tree can equal an attested head while
its parents and conflict resolution are exactly what that attestation does not
cover. Both server merge strategies preserve the attestation only while the PR
branch is up to date: replaying the branch onto a newer base recomputes its tree,
so branch protection must require branches to be up to date before merging. Set
the default squash commit title to the pull request title and its message to
blank: the `(#N)` suffix is how the audit path finds the attested head, and an
empty body keeps signed trailers out of a message no signature covers. Tree
binding does not prevent races during scanning or forgery by a key holder.
Unscannable content is blocked by the local hook unless explicitly excluded in
local rules; see the installation guide for supported file types and limitations.

### Updating a pull request branch

Update the branch locally. Both GitHub web actions rewrite commits where no local
hook can run: "Update branch" creates a merge commit that cannot carry a v2
attestation, and "Update with rebase" replays the commits onto a new parent tree
without the private key, so the signed parent tree no longer matches. Either
action turns the required check red although the diff is unchanged.

```sh
git fetch origin
git rebase --force-rebase origin/main
git log --merges --oneline origin/main..HEAD   # must print nothing
node scripts/sensitive-scan/verify.mjs --base origin/main --head HEAD
git push --force-with-lease
```

`--force-rebase` replays every commit even when the branch already sits on
`origin/main`. A plain `git rebase origin/main` is a no-op in that case, does not
fire `post-rewrite`, and leaves a missing or stale trailer unrepaired. The replay
drops merge commits and lets `post-rewrite` scan and re-sign each commit against
its real parent, so one rejected commit and a whole stale chain recover the same
way. A single rejected commit can also be repaired with
`git commit --amend --no-edit`, which fires the same hook. Content resolved while
rebasing is scanned before it is signed, so a finding leaves the commit unsigned;
re-signing does not resolve a content conflict. Before pushing, confirm the
worktree is clean and that no other session rewrites this branch:
`--force-with-lease` refuses a remote tip that moved after the fetch, but it
cannot detect a concurrent rewrite that already landed. Re-run the repository
checks after the rebase, because the attestation covers the scan, not the build.

The older `sensitive:scan` and `sensitive:install` CLI entries use the legacy v1
scanner and different rule format and paths; they cannot satisfy the v2 remote
check. The legacy `scan.mjs` outputs a rules digest and legacy `commit-msg.mjs`
signs one into its v1 trailer: do not use them with real sensitive rules. Use the
team hook instead. The legacy installer refuses to overwrite the team hook. Existing v1
complete-package installations require the new complete package and its explicit
`--upgrade-known-v1` procedure; see [TEAM-FULL-INSTALL.md](TEAM-FULL-INSTALL.md)
for preconditions, backups and interruption recovery. Do not overwrite unknown
hooks or replace private keys or rules manually.

Rotate the shared pair under custodian control. A reviewed key-replacement PR
must be signed with the old key because the verifier reads the base key. After
merge, securely distribute the new private key and re-sign in-flight PRs; only
one key is trusted at a time. If the old key is unavailable or compromised,
use a reviewed administrator-controlled recovery process rather than claiming an
unsigned PR passed the required check. The complete package does not configure
GitHub settings; platform and remote enforcement acceptance remain separate.
