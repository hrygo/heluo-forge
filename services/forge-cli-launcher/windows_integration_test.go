//go:build windows

package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestWindowsExecFileResolvesNativeLauncherByName(t *testing.T) {
	systemNode, err := exec.LookPath("node.exe")
	if errors.Is(err, exec.ErrNotFound) {
		t.Skip("node.exe is required for the Windows execFile integration test")
	}
	if err != nil {
		t.Fatal(err)
	}

	executables := t.TempDir()
	launcherDir := filepath.Join(executables, "launcher on PATH")
	nodeDir := filepath.Join(executables, "private Node runtime")
	for _, dir := range []string{launcherDir, nodeDir} {
		if err := os.Mkdir(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	launcher := filepath.Join(launcherDir, "heluo-forge.exe")
	build := exec.CommandContext(t.Context(), "go", "build", "-o", launcher, ".")
	if output, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build Windows launcher: %v\n%s", err, output)
	}
	node := filepath.Join(nodeDir, "node.exe")
	copyWindowsTestRuntime(t, systemNode, node)

	registry := isolateLauncherEnv(t)
	t.Setenv("PATH", launcherDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("ComSpec", filepath.Join(executables, "shell must not run.exe"))
	web := newTarget(t, registry, "web")
	desktop := newTarget(t, registry, "desktop")
	entry := []byte(`
import { writeFileSync } from 'node:fs';
writeFileSync(process.argv[1] + '.ran', 'ran');
process.stdout.write(JSON.stringify({
  args: process.argv.slice(2),
  node: process.execPath,
  prefix: process.env.HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX,
}) + '\n');
`)
	for _, fixture := range []targetFixture{web, desktop} {
		writeFixtureFile(t, fixture.entry, entry)
		fixture.target.Node = node
		fixture.target.EntrySHA256 = fmt.Sprintf("%x", sha256.Sum256(entry))
		fixture.publishTarget(t)
		// Publish identities from the actual Windows runtime, as the Host does.
		// A proof produced only by Go cannot catch disagreement with Node's stat.
		probe := exec.CommandContext(t.Context(), node, "-e", `
const { lstatSync, realpathSync } = require('node:fs');
process.stdout.write(JSON.stringify(process.argv.slice(1).map((name) => {
  const path = realpathSync.native(name);
  const {dev, ino} = lstatSync(path, {bigint:true});
  return {path, identity: BigInt.asUintN(64, dev) + ':' + BigInt.asUintN(64, ino)};
})));
`, fixture.binding.Directory, fixture.binding.Directory+".keys")
		output, err := probe.Output()
		if err != nil {
			t.Fatalf("read Node directory identities: %v", err)
		}
		var proofs [2]storeDirectoryProof
		if err := json.Unmarshal(output, &proofs); err != nil {
			t.Fatal(err)
		}
		fixture.binding.DataDirectory, fixture.binding.KeyDirectory = proofs[0], proofs[1]
		writeFixtureJSON(t, fixture.receipt, fixture.binding)
	}

	driver := filepath.Join(executables, "call without shell.mjs")
	writeFixtureFile(t, driver, []byte(`
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const argv = ['auth', 'whoami', '--json'];
const { stdout, stderr } = await promisify(execFile)('heluo-forge', argv);
process.stdout.write(stdout);
process.stderr.write(stderr);
`))
	var stderr bytes.Buffer
	call := exec.CommandContext(t.Context(), node, driver)
	call.Stderr = &stderr
	stdout, err := call.Output()
	if err != nil || stderr.Len() != 0 {
		t.Fatalf("node execFile result: %v, stderr %q", err, stderr.String())
	}

	var response struct {
		Args   []string
		Node   string
		Prefix string
	}
	if err := json.Unmarshal(stdout, &response); err != nil {
		t.Fatalf("decode child result %q: %v", stdout, err)
	}
	if want := []string{"--session", "desktop", "auth", "whoami", "--json"}; !slices.Equal(response.Args, want) {
		t.Errorf("child arguments = %q, want %q", response.Args, want)
	}
	if !strings.EqualFold(filepath.Clean(response.Node), node) || response.Prefix != desktop.binding.AccountPrefix {
		t.Errorf("child used runtime %q and prefix %q, want %q and %q", response.Node, response.Prefix, node, desktop.binding.AccountPrefix)
	}
	if got := string(readFixtureFile(t, desktop.entry+".ran")); got != "ran" {
		t.Errorf("desktop invocation marker = %q", got)
	}
	if _, err := os.Stat(web.entry + ".ran"); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("Web target must not run: %v", err)
	}
}

func copyWindowsTestRuntime(t *testing.T, source, destination string) {
	t.Helper()
	input, err := os.Open(source)
	if err != nil {
		t.Fatal(err)
	}
	defer input.Close()
	output, err := os.Create(destination)
	if err != nil {
		t.Fatal(err)
	}
	_, copyErr := io.Copy(output, input)
	if err := errors.Join(copyErr, output.Close()); err != nil {
		t.Fatal(err)
	}
}
