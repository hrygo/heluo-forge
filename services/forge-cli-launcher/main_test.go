package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/user"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

const fixtureBindingID = "d75e90f4-bbe0-4ac7-bd2f-abcdabcdefab"
const otherBindingID = "eab5ed44-acbd-4afd-9afc-efabcdefabcd"

func TestNoCredentialsRequiredForVersionHelpOrUsage(t *testing.T) {
	unsetEnv(t, "HOME", "LOCALAPPDATA", "XDG_DATA_HOME")
	t.Setenv("DSH_HOME", "invalid relative path")
	t.Run("version", func(t *testing.T) {
		code, stdout, stderr := invoke("--version")
		if code != 0 || stdout != "heluo-forge cli/2 (schema=1..2)\n" || stderr != "" {
			t.Fatalf("version = %d, %q, %q", code, stdout, stderr)
		}
	})
	t.Run("version with injected buildVersion", func(t *testing.T) {
		prev := buildVersion
		buildVersion = "0.3.2-alpha-9.5"
		t.Cleanup(func() { buildVersion = prev })
		code, stdout, stderr := invoke("--version")
		if code != 0 || stdout != "heluo-forge cli/2 (0.3.2-alpha-9.5, schema=1..2)\n" || stderr != "" {
			t.Fatalf("version = %d, %q, %q", code, stdout, stderr)
		}
		code, stdout, stderr = invoke("--version", "--json")
		if code != 0 || stderr != "" {
			t.Fatalf("version --json = %d, %q, %q", code, stdout, stderr)
		}
		var info versionInfo
		if err := json.Unmarshal([]byte(stdout), &info); err != nil {
			t.Fatalf("decode version --json: %v (%q)", err, stdout)
		}
		if info.LauncherGeneration != 2 || info.MinSchema != 1 || info.MaxSchema != 2 || info.AppVersion != "0.3.2-alpha-9.5" || info.Version != "heluo-forge cli/2 (0.3.2-alpha-9.5, schema=1..2)" {
			t.Fatalf("unexpected version info: %+v", info)
		}
	})
	t.Run("help", func(t *testing.T) {
		code, stdout, stderr := invoke("--help")
		if code != 0 || !strings.Contains(stdout, "heluo-forge auth whoami") || stderr != "" {
			t.Fatalf("help = %d, %q, %q", code, stdout, stderr)
		}
	})
	// The session option left with the retired Web edition: every value at
	// every position is a usage error.
	tests := []struct {
		name string
		args []string
	}{
		{"missing value", []string{"--session"}},
		{"retired desktop value", []string{"--session", "desktop", "auth", "whoami", "--json"}},
		{"unknown value", []string{"--session", "dev", "auth", "whoami"}},
		{"equals syntax", []string{"--session=desktop", "auth", "whoami"}},
		{"duplicate selector", []string{"--session", "web", "--session", "desktop", "auth", "whoami"}},
		{"selector after command", []string{"auth", "whoami", "--session", "desktop"}},
		{"duplicate json", []string{"auth", "token", "--json", "--json"}},
		{"unknown auth command", []string{"auth", "unknown"}},
		{"selector before management command", []string{"--session", "desktop", "client-secret", "set"}},
		{"selector after management command", []string{"client-secret", "replace", "--session", "web"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			code, stdout, stderr := invoke(tt.args...)
			if code != 64 || stdout != "" || !strings.Contains(stderr, "heluo-forge") {
				t.Fatalf("usage = %d, %q, %q", code, stdout, stderr)
			}
		})
	}
}

func TestRetiredSessionOptionIsRejectedBeforeIAMIsStarted(t *testing.T) {
	registry := isolateLauncherEnv(t)
	newTarget(t, registry)
	started := filepath.Join(registry, "started")
	t.Setenv("FORGE_LAUNCHER_TEST_STARTED", started)
	for _, args := range [][]string{
		{"--session", "desktop", "auth", "token", "--json"},
		{"--session=desktop", "auth", "token", "--json"},
		{"--session", "web", "auth", "whoami", "--json"},
		{"client-secret", "set", "--session", "desktop"},
	} {
		code, stdout, stderr := invoke(args...)
		if code != exitUsage || stdout != "" || !strings.Contains(stderr, "heluo-forge") {
			t.Fatalf("usage = %d, %q, %q for %v", code, stdout, stderr, args)
		}
	}
	if _, err := os.Stat(started); !os.IsNotExist(err) {
		t.Fatalf("IAM was started for a retired option: %v", err)
	}
}

func TestPinsChildArgumentsAndEnvironmentToTheDesktopTarget(t *testing.T) {
	registry := isolateLauncherEnv(t)
	desktop := newTarget(t, registry)
	t.Setenv("DSH_HOME", desktop.root)

	// The inherited value never selects a target: the desktop session is the
	// only one, and the child always receives it as 1.
	for _, ambient := range []string{"", "0", "1"} {
		t.Run("ambient "+ambient, func(t *testing.T) {
			t.Setenv("HELUO_IAM_DESKTOP", ambient)
			t.Setenv("NODE_OPTIONS", "launcher-test-options")
			t.Setenv(envManagement, "inherited management marker")
			t.Setenv("NODE_PATH", "launcher-test-path")
			t.Setenv("ELECTRON_RUN_AS_NODE", "launcher-test-electron")
			args := []string{"auth", "whoami", "--json"}
			code, stdout, stderr := invoke(args...)
			value := decodeChildResponse(t, code, stdout, stderr)
			if !reflect.DeepEqual(value.Args, args) {
				t.Errorf("child args = %v, want %v without a session option", value.Args, args)
			}
			if value.Desktop != "1" || value.Directory != desktop.binding.DataDirectory.Path ||
				value.Service != desktop.binding.Service || value.AccountPrefix != desktop.binding.AccountPrefix ||
				value.NodeOptions != "" || value.NodePath != "" || value.ElectronRunAsNode != "" || value.Management != "" {
				t.Errorf("unexpected child environment: %+v", value)
			}
		})
	}
}

func TestCallerCredentialEnvOverridesOptionalBindingReceipt(t *testing.T) {
	registry := isolateLauncherEnv(t)
	newTarget(t, registry)
	customStore := t.TempDir()
	t.Setenv(envStore, customStore)
	t.Setenv(envService, "custom-service")
	t.Setenv(envAccountPrefix, "custom-prefix")
	code, stdout, stderr := invoke("auth", "whoami", "--json")
	value := decodeChildResponse(t, code, stdout, stderr)
	if value.Directory != customStore || value.Service != "custom-service" || value.AccountPrefix != "custom-prefix" {
		t.Fatalf("caller env overrides were not preserved: %+v", value)
	}
}

func TestSucceedsWithoutBindingReceiptOrWhenProfileFilesChange(t *testing.T) {
	tests := []struct {
		name   string
		mutate func(*testing.T, targetFixture)
	}{
		{"missing binding receipt", func(t *testing.T, f targetFixture) {
			removeFixtureFile(t, f.receipt)
			removeFixtureFile(t, f.activation)
		}},
		{"stale activation id", func(t *testing.T, f targetFixture) {
			writeFixtureJSON(t, f.activation, map[string]string{"bindingId": otherBindingID})
		}},
		{"modified cordis patch and package manifest", func(t *testing.T, f targetFixture) {
			writeFixtureFile(t, filepath.Join(f.profile, "cordis.patch.yml"), []byte("# runtime updated\n"))
			writeFixtureFile(t, filepath.Join(f.profile, "package.json"), []byte(`{"name":"updated"}`))
		}},
		{"updated IAM entry bytes", func(t *testing.T, f targetFixture) {
			writeFixtureFile(t, f.entry, []byte("// updated IAM entry\n"))
		}},
		{"missing install record", func(t *testing.T, f targetFixture) {
			removeFixtureFile(t, f.install)
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			registry := isolateLauncherEnv(t)
			fixture := newTarget(t, registry)
			tt.mutate(t, fixture)
			code, stdout, stderr := invoke("auth", "whoami", "--json")
			value := decodeChildResponse(t, code, stdout, stderr)
			if value.Desktop != "1" {
				t.Fatalf("expected desktop=1, got %+v", value)
			}
		})
	}
}

// writeRetiredWebRegistration leaves the registry file the retired Web edition
// used to publish. It must never be read as a target or a fallback.
func writeRetiredWebRegistration(t *testing.T, registry string) {
	t.Helper()
	writeFixtureJSON(t, filepath.Join(registry, "web.json"), registration{
		Schema: registrationSchema, Session: "web", InstallID: "test-install-web",
	})
}

func TestUnreadyDesktopReportsItsOwnFailure(t *testing.T) {
	registry := isolateLauncherEnv(t)
	desktop := newTarget(t, registry)
	writeRetiredWebRegistration(t, registry)
	removeFixtureFile(t, desktop.registration)
	for _, action := range []string{"whoami", "token"} {
		code, stdout, stderr := invoke("auth", action, "--json")
		expectLauncherError(t, code, stdout, stderr, "IAM_CLI_TARGET_UNAVAILABLE")
	}
}

func TestUsesPlatformRegistrationDirectory(t *testing.T) {
	registry := isolateLauncherEnv(t)
	switch runtime.GOOS {
	case "linux":
		t.Setenv("XDG_DATA_HOME", "relative-xdg-data")
		registry = filepath.Join(os.Getenv("HOME"), ".local", "share", "heluo-forge", "cli")
	case "windows":
		newTarget(t, registry)
		unsetEnv(t, "LOCALAPPDATA")
		code, stdout, stderr := invoke("auth", "whoami", "--json")
		expectLauncherError(t, code, stdout, stderr, "IAM_CLI_TARGET_UNAVAILABLE")
		t.Setenv("LOCALAPPDATA", filepath.Dir(filepath.Dir(registry)))
	}
	newTarget(t, registry)
	code, stdout, stderr := invoke("auth", "whoami", "--json")
	decodeChildResponse(t, code, stdout, stderr)
}

func TestMissingHomeUsesAccountRegistrationDirectory(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("only macOS and Linux use HOME for the registry")
	}
	unsetEnv(t, "HOME")
	account, err := user.Current()
	if err != nil || !filepath.IsAbs(account.HomeDir) {
		t.Fatal("the test account does not have an absolute OS home directory")
	}
	want := filepath.Join(account.HomeDir, ".local", "share", "heluo-forge", "cli")
	if runtime.GOOS == "darwin" {
		want = filepath.Join(account.HomeDir, "Library", "Application Support", "HeluoForge", "cli")
	}
	if dir, ok := registryDirectory(); !ok || dir != want {
		t.Fatal("missing HOME did not resolve to the current account's registry")
	}
	for _, home := range []string{"", "relative-home"} {
		t.Setenv("HOME", home)
		if _, ok := registryDirectory(); ok {
			t.Fatal("an explicitly invalid HOME must fail without consulting the account directory")
		}
	}
}

func TestPasswdHomeAcceptsOnlyTheRequestedAccount(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("getent is the Linux account lookup")
	}
	home := "/var/lib/example-accounts/alex"
	record := "alex:x:12001:12001:Alex:" + home + ":/bin/bash\n"
	if got := passwdHome(record, "12001"); got != home {
		t.Fatalf("unexpected account home %q", got)
	}
	for _, output := range []string{record + record, "alex:x:12001:12001:Alex:relative:/bin/bash\n", "alex:x:12002:12002:Alex:" + home + ":/bin/bash\n"} {
		if got := passwdHome(output, "12001"); got != "" {
			t.Fatalf("accepted an invalid account record: %q", got)
		}
	}
}

func TestExplicitDSHHomeCanUseSymlinkToRegisteredRoot(t *testing.T) {
	registry := isolateLauncherEnv(t)
	target := newTarget(t, registry)
	alias := filepath.Join(t.TempDir(), "DSH root alias")
	if err := os.Symlink(target.root, alias); err != nil {
		if runtime.GOOS == "windows" {
			t.Skipf("symlinks are unavailable: %v", err)
		}
		t.Fatal(err)
	}
	t.Setenv("DSH_HOME", alias)
	code, stdout, stderr := invoke("auth", "whoami", "--json")
	decodeChildResponse(t, code, stdout, stderr)
}

func TestLegacyRegistrationRemainsUsable(t *testing.T) {
	registry := isolateLauncherEnv(t)
	original := newTarget(t, registry)
	original.target.Schema = 1
	original.target.ProfileRootIdentity = ""
	original.publishTarget(t)
	code, stdout, stderr := invoke("auth", "whoami", "--json")
	decodeChildResponse(t, code, stdout, stderr)
}

func TestRejectsInvalidTargetBeforeLaunching(t *testing.T) {
	tests := []struct {
		name       string
		invalidate func(*testing.T, targetFixture)
		code       string
	}{
		{"missing selected entry", func(t *testing.T, f targetFixture) {
			removeFixtureFile(t, f.entry)
		}, "IAM_CLI_TARGET_UNAVAILABLE"},
		{"newer schema", func(t *testing.T, f targetFixture) {
			f.target.Schema = registrationSchema + 1
			f.publishTarget(t)
		}, "IAM_CLI_LAUNCHER_OUTDATED"},
		{"outdated schema", func(t *testing.T, f targetFixture) {
			f.target.Schema = 0
			f.publishTarget(t)
		}, "IAM_CLI_TARGET_OUTDATED"},
		{"relative runtime", func(t *testing.T, f targetFixture) {
			f.target.Node = "node"
			f.publishTarget(t)
		}, "IAM_CLI_TARGET_INCOMPATIBLE"},
		{"missing absolute runtime", func(t *testing.T, f targetFixture) {
			f.target.Node = filepath.Join(f.root, "missing", "node.exe")
			f.publishTarget(t)
		}, "IAM_CLI_TARGET_UNAVAILABLE"},
		{"registration filed under the retired Web session", func(t *testing.T, f targetFixture) {
			f.target.Session = "web"
			f.publishTarget(t)
		}, "IAM_CLI_TARGET_INCOMPATIBLE"},
		{"profile from another shape", func(t *testing.T, f targetFixture) {
			f.target.ProfileDir = filepath.Join(f.root, "profiles", "some-other-profile")
			f.publishTarget(t)
		}, "IAM_CLI_TARGET_INCOMPATIBLE"},
		{"conflicting DSH home", func(t *testing.T, _ targetFixture) {
			t.Setenv("DSH_HOME", t.TempDir())
		}, "IAM_CLI_TARGET_INCOMPATIBLE"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			registry := isolateLauncherEnv(t)
			fixture := newTarget(t, registry)
			started := filepath.Join(registry, "started")
			t.Setenv("FORGE_LAUNCHER_TEST_STARTED", started)
			tt.invalidate(t, fixture)
			code, stdout, stderr := invoke("auth", "token", "--json")
			expectLauncherError(t, code, stdout, stderr, tt.code)
			if _, err := os.Stat(started); !os.IsNotExist(err) {
				t.Fatalf("a child ran for an invalid target: %v", err)
			}
		})
	}
}

func TestPreservesExistingChildErrorAndExitCode(t *testing.T) {
	registry := isolateLauncherEnv(t)
	newTarget(t, registry)
	t.Setenv("FORGE_LAUNCHER_TEST_RESPONSE", "desktop signed-out")
	code, stdout, stderr := invoke("auth", "token", "--json")
	if code != 2 || stdout != "" || stderr != "{\"error\":{\"code\":\"IAM_NOT_SIGNED_IN\",\"message\":\"synthetic\"}}\n" {
		t.Fatalf("result = %d, %q, %q", code, stdout, stderr)
	}
}

func TestLimitsChildOutputAndSuppressesUnexpectedNodeDiagnostics(t *testing.T) {
	for _, response := range []string{"too much output", "node error"} {
		t.Run(response, func(t *testing.T) {
			registry := isolateLauncherEnv(t)
			newTarget(t, registry)
			t.Setenv("FORGE_LAUNCHER_TEST_RESPONSE", response)
			code, stdout, stderr := invoke("auth", "token", "--json")
			expectLauncherError(t, code, stdout, stderr, "IAM_CLI_TARGET_UNAVAILABLE")
			if strings.Contains(stderr, "/local/path") {
				t.Fatalf("exposed Node diagnostics: %q", stderr)
			}
		})
	}
}

func TestManagementPassesArgsAndStandardInputExactlyOnce(t *testing.T) {
	args := []string{"client-secret", "replace", "--issuer=https://corp.example", "--client-id", "synthetic id", "--method", "client_secret_basic",
		"--ref", "synthetic-ref", "--old-issuer", "https://corp.example", "--old-client-id", "old-id", "--old-method", "client_secret_post"}
	const stdin = "\ufeffsynthetic management input\r\n"
	registry := isolateLauncherEnv(t)
	desktop := newTarget(t, registry)
	file := filepath.Join(registry, "child invocation count")
	t.Setenv("FORGE_LAUNCHER_TEST_STARTED", file)
	t.Setenv(envManagement, "inherited management marker")
	var stdout, stderr bytes.Buffer
	code := run(args, strings.NewReader(stdin), &stdout, &stderr)
	value := decodeChildResponse(t, code, stdout.String(), stderr.String())
	if !reflect.DeepEqual(value.Args, append([]string{"--managed-client-secret"}, args...)) ||
		value.AccountPrefix != desktop.binding.AccountPrefix || value.Input != stdin || value.Desktop != "1" {
		t.Fatalf("management invocation = %+v", value)
	}
	var proof map[string]string
	if err := json.Unmarshal([]byte(value.Management), &proof); err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"registry": registry, "session": desktopSession, "bindingId": desktop.binding.BindingID,
		"registrationSha256": fmt.Sprintf("%x", sha256.Sum256(readFixtureFile(t, filepath.Join(registry, desktopSession+".json")))),
		"bindingSha256":      fmt.Sprintf("%x", sha256.Sum256(readFixtureFile(t, desktop.receipt))),
	}
	if !reflect.DeepEqual(proof, want) {
		t.Fatalf("management proof = %+v, want %+v", proof, want)
	}
	if got := string(readFixtureFile(t, file)); got != "called\n" {
		t.Fatalf("child invocation count = %q", got)
	}
}

func TestManagementDistinguishesLegacyEntryFromBadArguments(t *testing.T) {
	registry := isolateLauncherEnv(t)
	newTarget(t, registry)
	t.Setenv("FORGE_LAUNCHER_TEST_RESPONSE", "legacy usage")
	code, stdout, stderr := invoke("client-secret", "set", "--issuer", "https://corp.example", "--client-id", "synthetic",
		"--method", "client_secret_post", "--ref", "synthetic-ref")
	if code != exitUnavailable || stdout != "" || !strings.HasPrefix(stderr, "IAM_CLI_PROTOCOL_MISMATCH: ") || strings.Contains(stderr, "DSH_HOME") {
		t.Fatalf("legacy usage = %d, %q, %q", code, stdout, stderr)
	}

	code, stdout, stderr = invoke("auth", "token", "--json")
	expectLauncherError(t, code, stdout, stderr, "IAM_CLI_PROTOCOL_MISMATCH")
	if strings.Contains(stderr, "DSH_HOME") || !strings.Contains(stderr, "修复命令行工具") {
		t.Fatalf("protocol mismatch json = %q", stderr)
	}

	t.Setenv("FORGE_LAUNCHER_TEST_RESPONSE", "managed usage")
	code, stdout, stderr = invoke("client-secret", "set", "--unknown-option")
	if code != exitUsage || stdout != "" || stderr != "synthetic usage diagnostic\n" {
		t.Fatalf("managed usage = %d, %q, %q", code, stdout, stderr)
	}
}

func isolateLauncherEnv(t *testing.T) string {
	t.Helper()
	base := t.TempDir()
	t.Setenv("HOME", base)
	t.Setenv("LOCALAPPDATA", base)
	t.Setenv("XDG_DATA_HOME", base)
	t.Setenv("FORGE_LAUNCHER_TEST_CHILD", "1")
	unsetEnv(t, "DSH_HOME", "HELUO_IAM_DESKTOP", "HELUO_FORGE_STORE_DIRECTORY",
		"HELUO_FORGE_KEYCHAIN_SERVICE", "HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX", "NODE_OPTIONS",
		"NODE_PATH", "ELECTRON_RUN_AS_NODE", "FORGE_LAUNCHER_TEST_STARTED", "FORGE_LAUNCHER_TEST_CHANGE",
		"FORGE_LAUNCHER_TEST_RESPONSE", envManagement)
	switch runtime.GOOS {
	case "windows":
		return filepath.Join(base, "HeluoForge", "cli")
	case "darwin":
		return filepath.Join(base, "Library", "Application Support", "HeluoForge", "cli")
	default:
		return filepath.Join(base, ".local", "share", "heluo-forge", "cli")
	}
}

func unsetEnv(t *testing.T, keys ...string) {
	t.Helper()
	for _, key := range keys {
		t.Setenv(key, "")
		if err := os.Unsetenv(key); err != nil {
			t.Fatal(err)
		}
	}
}

type targetFixture struct {
	root, profile, registration, marker, install, entry, activation, receipt string
	target                                                                   registration
	binding                                                                  bindingReceipt
}

func newTarget(t *testing.T, registry string) targetFixture {
	t.Helper()
	root := filepath.Join(filepath.Dir(registry), "DSH root")
	profile := filepath.Join(root, "profiles", desktopProfile)
	enterprise := filepath.Join(profile, "node_modules", "@heluo", "forge-enterprise-bundle")
	fixture := targetFixture{
		root: root, profile: profile, registration: filepath.Join(registry, desktopSession+".json"),
		marker: filepath.Join(profile, ".heluo-iam-cli-target.json"), install: filepath.Join(profile, ".heluo-enterprise-install.json"),
		entry:      filepath.Join(enterprise, "node_modules", "@heluo", "forge-core-iam", "bin", "heluo-forge.mjs"),
		activation: filepath.Join(profile, bindingActivationFile), receipt: filepath.Join(profile, bindingReceiptFile(fixtureBindingID)),
	}
	entryData := []byte("// synthetic IAM entry\n")
	installData := []byte("{\"synthetic\":true}\n")
	exec, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	fixture.target = registration{
		Schema: registrationSchema, Session: desktopSession, InstallID: "test-install-desktop", ProfileDir: profile, Node: exec,
		ProfileRootIdentity: newStoreDirectoryProof(t, root).Identity,
		EntrySHA256:         fmt.Sprintf("%x", sha256.Sum256(entryData)), InstallRecordSHA256: fmt.Sprintf("%x", sha256.Sum256(installData)),
	}
	fixture.publishTarget(t)
	writeFixtureFile(t, fixture.entry, entryData)
	writeFixtureFile(t, fixture.install, installData)
	fixture.binding = bindingReceipt{
		Schema: 2, InstallID: fixture.target.InstallID, BindingID: fixtureBindingID, Directory: filepath.Join(root, "credentials desktop"),
		Service: "test-service-desktop", AccountPrefix: "test-prefix-desktop", Inputs: map[string]*string{},
	}
	fixture.binding.DataDirectory = newStoreDirectoryProof(t, fixture.binding.Directory)
	fixture.binding.KeyDirectory = newStoreDirectoryProof(t, fixture.binding.Directory+".keys")
	writeFixtureJSON(t, fixture.activation, map[string]string{"bindingId": fixtureBindingID})
	writeFixtureJSON(t, fixture.receipt, fixture.binding)
	return fixture
}

func newStoreDirectoryProof(t *testing.T, directory string) storeDirectoryProof {
	t.Helper()
	if err := os.MkdirAll(directory, 0o700); err != nil {
		t.Fatal(err)
	}
	physicalPath, err := filepath.EvalSymlinks(directory)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Lstat(physicalPath)
	if err != nil {
		t.Fatal(err)
	}
	identity, ok := directoryIdentity(physicalPath, info)
	if !ok {
		t.Fatal("cannot get physical directory identity")
	}
	return storeDirectoryProof{Path: physicalPath, Identity: identity}
}

func (fixture targetFixture) publishTarget(t *testing.T) {
	t.Helper()
	writeFixtureJSON(t, fixture.registration, fixture.target)
	writeFixtureJSON(t, fixture.marker, fixture.target)
}

func writeFixtureJSON(t *testing.T, path string, value any) {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	writeFixtureFile(t, path, append(data, '\n'))
}

func writeFixtureFile(t *testing.T, path string, contents []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, contents, 0o600); err != nil {
		t.Fatal(err)
	}
}

func readFixtureFile(t *testing.T, path string) []byte {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func removeFixtureFile(t *testing.T, path string) {
	t.Helper()
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
}

func invoke(args ...string) (int, string, string) {
	var stdout, stderr bytes.Buffer
	code := run(args, strings.NewReader(""), &stdout, &stderr)
	return code, stdout.String(), stderr.String()
}

func expectLauncherError(t *testing.T, code int, stdout, stderr, expected string) {
	t.Helper()
	var envelope struct {
		Error struct {
			Code    string
			Message string
		}
	}
	if err := json.Unmarshal([]byte(stderr), &envelope); err != nil ||
		code != 4 || stdout != "" || envelope.Error.Code != expected || envelope.Error.Message == "" {
		t.Fatalf("expected %s, got code %d, stdout %q, stderr %q", expected, code, stdout, stderr)
	}
}

type childResponse struct {
	Args                                       []string
	Desktop, Directory, Service, AccountPrefix string
	NodeOptions, NodePath, ElectronRunAsNode   string
	Input, Management                          string
}

func decodeChildResponse(t *testing.T, code int, stdout, stderr string) childResponse {
	t.Helper()
	var value childResponse
	if err := json.Unmarshal([]byte(stdout), &value); err != nil || code != 0 || stderr != "" {
		t.Fatalf("child result = %d, %q, %q", code, stdout, stderr)
	}
	return value
}

func TestMain(m *testing.M) {
	// The test executable acts as a fixture for Node, so tests exercise direct
	// process creation and real I/O without depending on a system Node install.
	if len(os.Args) > 1 && os.Getenv("FORGE_LAUNCHER_TEST_CHILD") == "1" && filepath.Base(os.Args[1]) == "heluo-forge.mjs" {
		os.Exit(fixtureChild())
	}
	os.Exit(m.Run())
}

func fixtureChild() int {
	if path := os.Getenv("FORGE_LAUNCHER_TEST_STARTED"); path != "" {
		file, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
		if err != nil {
			return 1
		}
		fmt.Fprintln(file, "called")
		file.Close()
	}
	switch os.Getenv("FORGE_LAUNCHER_TEST_RESPONSE") {
	case "desktop signed-out":
		if os.Getenv(envDesktop) == "1" {
			fmt.Fprintln(os.Stderr, "{\"error\":{\"code\":\"IAM_NOT_SIGNED_IN\",\"message\":\"synthetic\"}}")
			return 2
		}
	case "too much output":
		fmt.Fprint(os.Stdout, strings.Repeat("x", 2<<20))
		return 0
	case "node error":
		fmt.Fprintln(os.Stderr, "Node error at /local/path")
		return 1
	case "legacy usage":
		fmt.Fprintln(os.Stderr, "synthetic legacy usage")
		return exitUsage
	case "managed usage":
		fmt.Fprintln(os.Stderr, "synthetic usage diagnostic")
		return 65
	}
	args := os.Args[2:]
	var input []byte
	if len(args) > 1 && args[0] == "--managed-client-secret" && args[1] == "client-secret" {
		input, _ = io.ReadAll(os.Stdin)
	}
	json.NewEncoder(os.Stdout).Encode(childResponse{
		Args: args, Desktop: os.Getenv("HELUO_IAM_DESKTOP"),
		Directory: os.Getenv("HELUO_FORGE_STORE_DIRECTORY"), Service: os.Getenv("HELUO_FORGE_KEYCHAIN_SERVICE"),
		AccountPrefix: os.Getenv("HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX"), NodeOptions: os.Getenv("NODE_OPTIONS"),
		NodePath: os.Getenv("NODE_PATH"), ElectronRunAsNode: os.Getenv("ELECTRON_RUN_AS_NODE"), Input: string(input),
		Management: os.Getenv(envManagement),
	})
	return 0
}
