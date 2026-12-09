package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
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
		if code != 0 || stdout != "heluo-forge cli/1\n" || stderr != "" {
			t.Fatalf("version = %d, %q, %q", code, stdout, stderr)
		}
	})
	t.Run("help", func(t *testing.T) {
		code, stdout, stderr := invoke("--help")
		if code != 0 || !strings.Contains(stdout, "--session web|desktop") || stderr != "" {
			t.Fatalf("help = %d, %q, %q", code, stdout, stderr)
		}
	})
	tests := []struct {
		name string
		args []string
	}{
		{"missing value", []string{"--session"}},
		{"unknown value", []string{"--session", "dev", "auth", "whoami"}},
		{"equals syntax", []string{"--session=web", "auth", "whoami"}},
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

func TestSelectsOneTargetAndPinsChildArguments(t *testing.T) {
	registry := isolateLauncherEnv(t)
	web := newTarget(t, registry, "web")
	desktop := newTarget(t, registry, "desktop")
	t.Setenv("DSH_HOME", web.root)

	tests := []struct {
		name    string
		ambient string
		args    []string
		target  targetFixture
	}{
		{"default desktop", "", []string{"auth", "whoami", "--json"}, desktop},
		{"token also defaults to desktop", "", []string{"auth", "token", "--json"}, desktop},
		{"zero uses automatic selection", "0", []string{"auth", "whoami", "--json"}, desktop},
		{"inherited desktop", "1", []string{"auth", "whoami", "--json"}, desktop},
		{"explicit desktop", "0", []string{"--session", "desktop", "auth", "whoami", "--json"}, desktop},
		{"explicit web", "1", []string{"--session", "web", "auth", "whoami", "--json"}, web},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv("HELUO_IAM_DESKTOP", tt.ambient)
			t.Setenv("NODE_OPTIONS", "launcher-test-options")
			t.Setenv(envManagement, "inherited management marker")
			t.Setenv("NODE_PATH", "launcher-test-path")
			t.Setenv("ELECTRON_RUN_AS_NODE", "launcher-test-electron")
			t.Setenv("HELUO_FORGE_STORE_DIRECTORY", tt.target.binding.Directory)
			code, stdout, stderr := invoke(tt.args...)
			value := decodeChildResponse(t, code, stdout, stderr)
			want := append([]string{"--session", tt.target.target.Session}, tt.args[len(tt.args)-3:]...)
			if !reflect.DeepEqual(value.Args, want) {
				t.Errorf("child args = %v, want %v", value.Args, want)
			}
			ambient := "0"
			if tt.target.target.Session == "desktop" {
				ambient = "1"
			}
			if value.Desktop != ambient || value.Directory != tt.target.binding.DataDirectory.Path ||
				value.Service != tt.target.binding.Service || value.AccountPrefix != tt.target.binding.AccountPrefix ||
				value.NodeOptions != "" || value.NodePath != "" || value.ElectronRunAsNode != "" || value.Management != "" {
				t.Errorf("unexpected child environment: %+v", value)
			}
		})
	}
}

func TestDesktopOnlyUsesDesktopByDefault(t *testing.T) {
	registry := isolateLauncherEnv(t)
	desktop := newTarget(t, registry, "desktop")
	code, stdout, stderr := invoke("auth", "whoami", "--json")
	if value := decodeChildResponse(t, code, stdout, stderr); value.AccountPrefix != desktop.binding.AccountPrefix {
		t.Fatalf("selected prefix = %q, want %q", value.AccountPrefix, desktop.binding.AccountPrefix)
	}
	code, stdout, stderr = invoke("--session", "web", "auth", "whoami", "--json")
	expectLauncherError(t, code, stdout, stderr, "IAM_CLI_TARGET_UNAVAILABLE")
}

func TestAutomaticSelectionUsesWebWhenDesktopIsNotReady(t *testing.T) {
	tests := []struct {
		name       string
		invalidate func(*testing.T, targetFixture)
	}{
		{"missing registration", func(t *testing.T, f targetFixture) { removeFixtureFile(t, f.registration) }},
		{"stale binding receipt", func(t *testing.T, f targetFixture) {
			writeFixtureJSON(t, f.activation, map[string]string{"bindingId": otherBindingID})
		}},
		{"changed IAM entry", func(t *testing.T, f targetFixture) { writeFixtureFile(t, f.entry, []byte("changed")) }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			registry := isolateLauncherEnv(t)
			desktop := newTarget(t, registry, "desktop")
			web := newTarget(t, registry, "web")
			tt.invalidate(t, desktop)
			for _, action := range []string{"whoami", "token"} {
				code, stdout, stderr := invoke("auth", action, "--json")
				if value := decodeChildResponse(t, code, stdout, stderr); value.AccountPrefix != web.binding.AccountPrefix {
					t.Fatalf("selected prefix = %q, want %q", value.AccountPrefix, web.binding.AccountPrefix)
				}
			}
		})
	}
}

func TestUnreadyDesktopOnlyReportsItsBindingFailure(t *testing.T) {
	registry := isolateLauncherEnv(t)
	desktop := newTarget(t, registry, "desktop")
	removeFixtureFile(t, desktop.receipt)
	code, stdout, stderr := invoke("auth", "whoami", "--json")
	expectLauncherError(t, code, stdout, stderr, "IAM_CLI_BINDING_MISMATCH")
}

func TestExplicitWebDoesNotSwitchToDesktop(t *testing.T) {
	tests := []struct {
		name       string
		invalidate func(*testing.T, targetFixture)
		diagnostic string
	}{
		{"missing registration", func(t *testing.T, f targetFixture) { removeFixtureFile(t, f.registration) }, "IAM_CLI_TARGET_UNAVAILABLE"},
		{"stale binding receipt", func(t *testing.T, f targetFixture) {
			writeFixtureJSON(t, f.activation, map[string]string{"bindingId": otherBindingID})
		}, "IAM_CLI_BINDING_MISMATCH"},
		{"changed IAM entry", func(t *testing.T, f targetFixture) { writeFixtureFile(t, f.entry, []byte("changed")) }, "IAM_CLI_TARGET_INCOMPATIBLE"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			registry := isolateLauncherEnv(t)
			newTarget(t, registry, "desktop")
			web := newTarget(t, registry, "web")
			tt.invalidate(t, web)
			for _, action := range []string{"whoami", "token"} {
				code, stdout, stderr := invoke("--session", "web", "auth", action, "--json")
				expectLauncherError(t, code, stdout, stderr, tt.diagnostic)
			}
		})
	}
}

func TestPinnedDesktopRequiresItsBindingEvenWithWebAvailable(t *testing.T) {
	registry := isolateLauncherEnv(t)
	desktop := newTarget(t, registry, "desktop")
	removeFixtureFile(t, desktop.receipt)
	newTarget(t, registry, "web")
	code, stdout, stderr := invoke("--session", "desktop", "auth", "whoami", "--json")
	expectLauncherError(t, code, stdout, stderr, "IAM_CLI_BINDING_MISMATCH")
	t.Setenv(envDesktop, "1")
	code, stdout, stderr = invoke("auth", "whoami", "--json")
	expectLauncherError(t, code, stdout, stderr, "IAM_CLI_BINDING_MISMATCH")
}

func TestAutomaticSelectionKeepsDesktopOnCredentialEnvironmentConflict(t *testing.T) {
	registry := isolateLauncherEnv(t)
	newTarget(t, registry, "desktop")
	web := newTarget(t, registry, "web")
	t.Setenv(envStore, web.binding.Directory)
	code, stdout, stderr := invoke("auth", "token", "--json")
	expectLauncherError(t, code, stdout, stderr, "IAM_CLI_BINDING_MISMATCH")
}

func TestUsesPlatformRegistrationDirectory(t *testing.T) {
	registry := isolateLauncherEnv(t)
	switch runtime.GOOS {
	case "linux":
		t.Setenv("XDG_DATA_HOME", "relative-xdg-data")
		registry = filepath.Join(os.Getenv("HOME"), ".local", "share", "heluo-forge", "cli")
	case "windows":
		newTarget(t, registry, "web")
		unsetEnv(t, "LOCALAPPDATA")
		code, stdout, stderr := invoke("auth", "whoami", "--json")
		expectLauncherError(t, code, stdout, stderr, "IAM_CLI_TARGET_UNAVAILABLE")
		t.Setenv("LOCALAPPDATA", filepath.Dir(filepath.Dir(registry)))
	}
	newTarget(t, registry, "web")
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
	target := newTarget(t, registry, "web")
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

func TestExplicitDSHHomeCaseVariantMustNameTheRegisteredRoot(t *testing.T) {
	registry := isolateLauncherEnv(t)
	target := newTarget(t, registry, "web")
	alternate := filepath.Join(filepath.Dir(target.root), strings.ToLower(filepath.Base(target.root)))
	t.Setenv("DSH_HOME", alternate)
	if _, err := os.Stat(alternate); os.IsNotExist(err) {
		if err := os.Mkdir(alternate, 0o700); err != nil {
			t.Fatal(err)
		}
		code, stdout, stderr := invoke("auth", "whoami", "--json")
		expectLauncherError(t, code, stdout, stderr, "IAM_CLI_TARGET_INCOMPATIBLE")
	} else if err != nil {
		t.Fatal(err)
	} else {
		t.Setenv(envStore, filepath.Join(alternate, filepath.Base(target.binding.Directory)))
		code, stdout, stderr := invoke("auth", "whoami", "--json")
		decodeChildResponse(t, code, stdout, stderr)
	}
}

func TestMatchingReceiptsCannotEnrollAReplacementProfileRoot(t *testing.T) {
	registry := isolateLauncherEnv(t)
	original := newTarget(t, registry, "web")
	target, failure := loadTarget(registry, "web")
	if failure != nil {
		t.Fatalf("could not load the original profile: %v", failure)
	}
	saved := original.root + "-saved"
	if err := os.Rename(original.root, saved); err != nil {
		t.Fatal(err)
	}
	newTarget(t, registry, "web")
	original.publishTarget(t)
	for _, directory := range []string{original.binding.Directory, original.binding.Directory + ".keys"} {
		if err := os.Remove(directory); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(filepath.Join(saved, filepath.Base(directory)), directory); err != nil {
			t.Fatal(err)
		}
	}
	writeFixtureJSON(t, original.receipt, original.binding)
	if failure := recheckGenerations(registry, "web", target); failure != &targetIncompatible {
		t.Fatalf("locked result check accepted a replaced profile root: %v", failure)
	}
	code, stdout, stderr := invoke("auth", "whoami", "--json")
	expectLauncherError(t, code, stdout, stderr, "IAM_CLI_TARGET_INCOMPATIBLE")
}

func TestLegacyRegistrationRemainsUsableWhileAnotherTargetIsUpgraded(t *testing.T) {
	registry := isolateLauncherEnv(t)
	original := newTarget(t, registry, "web")
	original.target.Schema = 1
	original.target.ProfileRootIdentity = ""
	original.publishTarget(t)
	newTarget(t, registry, "desktop")
	code, stdout, stderr := invoke("--session", "web", "auth", "whoami", "--json")
	decodeChildResponse(t, code, stdout, stderr)
}

func TestRelativeDSHHomeAndCredentialDirectoryUseTheCallingDirectory(t *testing.T) {
	registry := isolateLauncherEnv(t)
	target := newTarget(t, registry, "web")
	parent := filepath.Dir(target.root)
	t.Chdir(parent)
	t.Setenv("DSH_HOME", filepath.Base(target.root))
	directory, err := filepath.Rel(parent, target.binding.Directory)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(envStore, directory)
	code, stdout, stderr := invoke("auth", "whoami", "--json")
	if child := decodeChildResponse(t, code, stdout, stderr); child.Directory != target.binding.DataDirectory.Path {
		t.Fatalf("child directory = %q, want %q", child.Directory, target.binding.DataDirectory.Path)
	}
}

func TestRejectsRetargetedCredentialDirectoryBeforeStartingIAM(t *testing.T) {
	registry := isolateLauncherEnv(t)
	fixture := newTarget(t, registry, "web")
	before, after := filepath.Join(fixture.root, "volume-a"), filepath.Join(fixture.root, "volume-b")
	for _, path := range []string{before, after} {
		if err := os.MkdirAll(filepath.Join(path, "credentials"), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Join(path, "credentials.keys"), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	alias := filepath.Join(fixture.root, "storage alias")
	if err := os.Symlink(before, alias); err != nil {
		t.Skipf("directory symlinks unavailable: %v", err)
	}
	fixture.binding.Directory = filepath.Join(alias, "credentials")
	fixture.binding.DataDirectory = newStoreDirectoryProof(t, fixture.binding.Directory)
	fixture.binding.KeyDirectory = newStoreDirectoryProof(t, fixture.binding.Directory+".keys")
	writeFixtureJSON(t, fixture.receipt, fixture.binding)
	code, stdout, stderr := invoke("--session", "web", "auth", "whoami", "--json")
	decodeChildResponse(t, code, stdout, stderr)

	removeFixtureFile(t, alias)
	if err := os.Symlink(after, alias); err != nil {
		t.Fatal(err)
	}
	started := filepath.Join(registry, "iam-started")
	t.Setenv("FORGE_LAUNCHER_TEST_STARTED", started)
	code, stdout, stderr = invoke("--session", "web", "auth", "whoami", "--json")
	expectLauncherError(t, code, stdout, stderr, "IAM_CLI_BINDING_MISMATCH")
	if _, err := os.Stat(started); !os.IsNotExist(err) {
		t.Fatalf("IAM was started with a different physical store: %v", err)
	}
}

func TestRejectsInvalidInstallationOrBindingBeforeLaunching(t *testing.T) {
	tests := []struct {
		name       string
		invalidate func(*testing.T, targetFixture)
		code       string
	}{
		{"missing selected entry", func(t *testing.T, f targetFixture) {
			removeFixtureFile(t, f.entry)
		}, "IAM_CLI_TARGET_UNAVAILABLE"},
		{"legacy entry without target marker", func(t *testing.T, f targetFixture) {
			removeFixtureFile(t, f.marker)
		}, "IAM_CLI_TARGET_INCOMPATIBLE"},
		{"different entry", func(t *testing.T, f targetFixture) {
			writeFixtureFile(t, f.entry, []byte("replaced"))
		}, "IAM_CLI_TARGET_INCOMPATIBLE"},
		{"different installation record", func(t *testing.T, f targetFixture) {
			writeFixtureFile(t, f.install, []byte("{}"))
		}, "IAM_CLI_TARGET_INCOMPATIBLE"},
		{"different profile marker bytes", func(t *testing.T, f targetFixture) {
			writeFixtureFile(t, f.marker, append(readFixtureFile(t, f.marker), '\n', ' '))
		}, "IAM_CLI_TARGET_INCOMPATIBLE"},
		{"unknown schema", func(t *testing.T, f targetFixture) {
			f.target.Schema = registrationSchema + 1
			f.publishTarget(t)
		}, "IAM_CLI_TARGET_INCOMPATIBLE"},
		{"relative runtime", func(t *testing.T, f targetFixture) {
			f.target.Node = "node"
			f.publishTarget(t)
		}, "IAM_CLI_TARGET_INCOMPATIBLE"},
		{"missing absolute runtime", func(t *testing.T, f targetFixture) {
			f.target.Node = filepath.Join(f.root, "missing", "node.exe")
			f.publishTarget(t)
		}, "IAM_CLI_TARGET_UNAVAILABLE"},
		{"target registered under wrong session", func(t *testing.T, f targetFixture) {
			f.target.Session = "desktop"
			f.publishTarget(t)
		}, "IAM_CLI_TARGET_INCOMPATIBLE"},
		{"profile from another shape", func(t *testing.T, f targetFixture) {
			f.target.ProfileDir = filepath.Join(f.root, "profiles", "some-other-profile")
			f.publishTarget(t)
		}, "IAM_CLI_TARGET_INCOMPATIBLE"},
		{"conflicting DSH home", func(t *testing.T, _ targetFixture) {
			t.Setenv("DSH_HOME", t.TempDir())
		}, "IAM_CLI_TARGET_INCOMPATIBLE"},
		{"relative DSH home", func(t *testing.T, _ targetFixture) {
			t.Setenv("DSH_HOME", ".")
		}, "IAM_CLI_TARGET_INCOMPATIBLE"},
		{"missing receipt", func(t *testing.T, f targetFixture) {
			removeFixtureFile(t, f.receipt)
		}, "IAM_CLI_BINDING_MISMATCH"},
		{"legacy receipt without physical directory proofs", func(t *testing.T, f targetFixture) {
			f.binding.Schema = 1
			f.binding.DataDirectory, f.binding.KeyDirectory = storeDirectoryProof{}, storeDirectoryProof{}
			writeFixtureJSON(t, f.receipt, f.binding)
		}, "IAM_CLI_BINDING_MISMATCH"},
		{"recreated credential directory at the same path", func(t *testing.T, f targetFixture) {
			path := f.binding.DataDirectory.Path
			if err := os.Rename(path, path+".previous"); err != nil {
				t.Fatal(err)
			}
			if err := os.Mkdir(path, 0o700); err != nil {
				t.Fatal(err)
			}
		}, "IAM_CLI_BINDING_MISMATCH"},
		{"recreated key directory at the same path", func(t *testing.T, f targetFixture) {
			path := f.binding.KeyDirectory.Path
			if err := os.Rename(path, path+".previous"); err != nil {
				t.Fatal(err)
			}
			if err := os.Mkdir(path, 0o700); err != nil {
				t.Fatal(err)
			}
		}, "IAM_CLI_BINDING_MISMATCH"},
		{"new activation pending while old receipt remains", func(t *testing.T, f targetFixture) {
			writeFixtureJSON(t, f.activation, map[string]string{"bindingId": otherBindingID})
		}, "IAM_CLI_BINDING_MISMATCH"},
		{"receipt belongs to another activation", func(t *testing.T, f targetFixture) {
			f.binding.BindingID = otherBindingID
			writeFixtureJSON(t, f.receipt, f.binding)
		}, "IAM_CLI_BINDING_MISMATCH"},
		{"receipt from prior install", func(t *testing.T, f targetFixture) {
			f.binding.InstallID = "old-test-install"
			writeFixtureJSON(t, f.receipt, f.binding)
		}, "IAM_CLI_BINDING_MISMATCH"},
		{"missing required input", func(t *testing.T, f targetFixture) {
			delete(f.binding.Inputs, filepath.Join(f.root, "cordis.patch.yml"))
			writeFixtureJSON(t, f.receipt, f.binding)
		}, "IAM_CLI_BINDING_MISMATCH"},
		{"legacy receipt without policy pipeline", func(t *testing.T, f targetFixture) {
			delete(f.binding.Inputs, filepath.Join(f.profile, policyPipelinePath()))
			writeFixtureJSON(t, f.receipt, f.binding)
		}, "IAM_CLI_BINDING_MISMATCH"},
		{"policy pipeline absent", func(t *testing.T, f targetFixture) {
			pipeline := filepath.Join(f.profile, policyPipelinePath())
			removeFixtureFile(t, pipeline)
			f.binding.Inputs[pipeline] = nil
			writeFixtureJSON(t, f.receipt, f.binding)
		}, "IAM_CLI_BINDING_MISMATCH"},
		{"changed input", func(t *testing.T, f targetFixture) {
			writeFixtureFile(t, filepath.Join(f.profile, "cordis.patch.yml"), []byte("changed\n"))
		}, "IAM_CLI_BINDING_MISMATCH"},
		{"previously absent input", func(t *testing.T, f targetFixture) {
			writeFixtureFile(t, filepath.Join(f.root, "cordis.patch.yml"), []byte("new inherited config"))
		}, "IAM_CLI_BINDING_MISMATCH"},
		{"conflicting inherited credential directory", func(t *testing.T, _ targetFixture) {
			t.Setenv("HELUO_FORGE_STORE_DIRECTORY", t.TempDir())
		}, "IAM_CLI_BINDING_MISMATCH"},
		{"conflicting inherited credential service", func(t *testing.T, _ targetFixture) {
			t.Setenv("HELUO_FORGE_KEYCHAIN_SERVICE", "different-service")
		}, "IAM_CLI_BINDING_MISMATCH"},
		{"conflicting inherited credential account prefix", func(t *testing.T, _ targetFixture) {
			t.Setenv("HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX", "different-account-prefix")
		}, "IAM_CLI_BINDING_MISMATCH"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			registry := isolateLauncherEnv(t)
			fixture := newTarget(t, registry, "web")
			newTarget(t, registry, "desktop")
			started := filepath.Join(registry, "started")
			t.Setenv("FORGE_LAUNCHER_TEST_STARTED", started)
			tt.invalidate(t, fixture)
			code, stdout, stderr := invoke("--session", "web", "auth", "token", "--json")
			expectLauncherError(t, code, stdout, stderr, tt.code)
			if _, err := os.Stat(started); !os.IsNotExist(err) {
				t.Fatalf("a child ran for an invalid target: %v", err)
			}
		})
	}
}

func TestMetadataFilesCannotBeSymbolicLinks(t *testing.T) {
	for _, testCase := range []struct {
		name string
		path func(targetFixture) string
		code string
	}{
		{"user registration", func(f targetFixture) string { return f.registration }, "IAM_CLI_TARGET_INCOMPATIBLE"},
		{"profile marker", func(f targetFixture) string { return f.marker }, "IAM_CLI_TARGET_INCOMPATIBLE"},
		{"binding generation", func(f targetFixture) string { return f.activation }, "IAM_CLI_BINDING_MISMATCH"},
		{"binding receipt", func(f targetFixture) string { return f.receipt }, "IAM_CLI_BINDING_MISMATCH"},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			registry := isolateLauncherEnv(t)
			fixture := newTarget(t, registry, "web")
			path := testCase.path(fixture)
			original := path + ".saved"
			if err := os.Rename(path, original); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(original, path); err != nil {
				if runtime.GOOS == "windows" {
					t.Skipf("symlinks are unavailable: %v", err)
				}
				t.Fatal(err)
			}
			code, stdout, stderr := invoke("auth", "whoami", "--json")
			expectLauncherError(t, code, stdout, stderr, testCase.code)
		})
	}
}

func TestDiscardsBothAuthStreamsWhenEvidenceChangesDuringCall(t *testing.T) {
	tests := []struct {
		name string
		path func(targetFixture) string
		code string
	}{
		{"receipt republished with different bytes", func(f targetFixture) string { return f.receipt }, "IAM_CLI_BINDING_MISMATCH"},
		{"new Host activation", func(f targetFixture) string { return f.activation }, "IAM_CLI_BINDING_MISMATCH"},
		{"configuration changed", func(f targetFixture) string { return filepath.Join(f.profile, "cordis.patch.yml") }, "IAM_CLI_BINDING_MISMATCH"},
		{"previously absent configuration published", func(f targetFixture) string { return filepath.Join(f.root, "cordis.patch.yml") }, "IAM_CLI_BINDING_MISMATCH"},
		{"registration changed", func(f targetFixture) string { return f.registration }, "IAM_CLI_TARGET_INCOMPATIBLE"},
		{"entry replaced", func(f targetFixture) string { return f.entry }, "IAM_CLI_TARGET_INCOMPATIBLE"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			registry := isolateLauncherEnv(t)
			newTarget(t, registry, "web")
			fixture := newTarget(t, registry, "desktop")
			t.Setenv("FORGE_LAUNCHER_TEST_CHANGE", tt.path(fixture))
			t.Setenv("FORGE_LAUNCHER_TEST_RESPONSE", "streams")
			code, stdout, stderr := invoke("auth", "token", "--json")
			expectLauncherError(t, code, stdout, stderr, tt.code)
			if strings.Contains(stderr, "synthetic child diagnostic") {
				t.Errorf("retained stderr from discarded child result: %q", stderr)
			}
		})
	}
}

func TestDiscardsAuthResultWhileInstallerHoldsRegistry(t *testing.T) {
	registry := isolateLauncherEnv(t)
	newTarget(t, registry, "web")
	lock := filepath.Join(registry, ".registry.lock")
	owner := filepath.Join(lock, fmt.Sprintf("%d-abcdef", os.Getpid()))
	writeFixtureFile(t, owner, []byte{})
	t.Setenv("FORGE_LAUNCHER_TEST_RESPONSE", "streams")
	code, stdout, stderr := invoke("auth", "whoami", "--json")
	expectLauncherError(t, code, stdout, stderr, "IAM_CLI_TARGET_UNAVAILABLE")
	if strings.Contains(stderr, "synthetic child diagnostic") {
		t.Fatalf("retained child diagnostic from an uncommitted result: %q", stderr)
	}
	removeFixtureFile(t, owner)
	removeFixtureFile(t, lock)
	t.Setenv("FORGE_LAUNCHER_TEST_RESPONSE", "")
	code, stdout, stderr = invoke("auth", "whoami", "--json")
	decodeChildResponse(t, code, stdout, stderr)
	if _, err := os.Lstat(lock); !os.IsNotExist(err) {
		t.Fatalf("commit lock was not released: %v", err)
	}
}

// A published lock is a live write, not a denied one: the commit path must not
// skip the lock for it. Windows reports the collision as a permission error, so
// the classification is asserted at the source instead of through the platform.
func TestAHeldRegistryLockIsNotADeniedWrite(t *testing.T) {
	registry := isolateLauncherEnv(t)
	newTarget(t, registry, "web")
	lock := filepath.Join(registry, ".registry.lock")
	writeFixtureFile(t, filepath.Join(lock, fmt.Sprintf("%d-abcdef", os.Getpid())), []byte{})
	_, err := lockRegistry(registry)
	if !errors.Is(err, errLockHeld) {
		t.Fatalf("a held lock must be reported as held, got %v", err)
	}
	if writeDenied(err) {
		t.Fatalf("a held lock must not read as a denied write: %v", err)
	}
}

func TestServesValidatedResultWhenTheRegistryCannotBeLocked(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root bypasses the directory permission this test relies on")
	}
	registry := isolateLauncherEnv(t)
	newTarget(t, registry, "web")
	newTarget(t, registry, "desktop")
	// A denied write stands in for an execution environment, such as an agent
	// sandbox, that lets the caller read the registry but not create the lock.
	if err := os.Chmod(registry, 0o500); err != nil {
		t.Fatal(err)
	}
	code, stdout, stderr := invoke("auth", "whoami", "--json")
	if err := os.Chmod(registry, 0o700); err != nil {
		t.Fatal(err)
	}
	decodeChildResponse(t, code, stdout, stderr)
	if _, err := os.Lstat(filepath.Join(registry, ".registry.lock")); !os.IsNotExist(err) {
		t.Fatalf("no lock may be left behind: %v", err)
	}
}

func TestDiscardsWithoutWriteAccessWhenEvidenceChangesDuringCall(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root bypasses the directory permission this test relies on")
	}
	registry := isolateLauncherEnv(t)
	newTarget(t, registry, "web")
	fixture := newTarget(t, registry, "desktop")
	if err := os.Chmod(registry, 0o500); err != nil {
		t.Fatal(err)
	}
	// The change lands in the profile, which stays writable, while the registry
	// that the launcher can only read holds the evidence it must revalidate.
	t.Setenv("FORGE_LAUNCHER_TEST_CHANGE", filepath.Join(fixture.profile, "cordis.patch.yml"))
	code, stdout, stderr := invoke("auth", "token", "--json")
	if err := os.Chmod(registry, 0o700); err != nil {
		t.Fatal(err)
	}
	expectLauncherError(t, code, stdout, stderr, "IAM_CLI_BINDING_MISMATCH")
}

func TestPreservesExistingChildErrorAndExitCode(t *testing.T) {
	registry := isolateLauncherEnv(t)
	newTarget(t, registry, "web")
	newTarget(t, registry, "desktop")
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
			newTarget(t, registry, "web")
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
	for _, session := range []string{"web", "desktop"} {
		t.Run(session, func(t *testing.T) {
			registry := isolateLauncherEnv(t)
			web := newTarget(t, registry, "web")
			desktop := newTarget(t, registry, "desktop")
			selected := web
			if session == "desktop" {
				t.Setenv(envDesktop, "1")
				selected = desktop
			}
			file := filepath.Join(registry, "child invocation count")
			t.Setenv("FORGE_LAUNCHER_TEST_STARTED", file)
			t.Setenv(envManagement, "inherited management marker")
			var stdout, stderr bytes.Buffer
			code := run(args, strings.NewReader(stdin), &stdout, &stderr)
			value := decodeChildResponse(t, code, stdout.String(), stderr.String())
			if !reflect.DeepEqual(value.Args, append([]string{"--managed-client-secret"}, args...)) ||
				value.AccountPrefix != selected.binding.AccountPrefix || value.Input != stdin {
				t.Fatalf("management invocation = %+v", value)
			}
			var proof map[string]string
			if err := json.Unmarshal([]byte(value.Management), &proof); err != nil {
				t.Fatal(err)
			}
			want := map[string]string{
				"registry": registry, "session": session, "bindingId": selected.binding.BindingID,
				"registrationSha256": fmt.Sprintf("%x", sha256.Sum256(readFixtureFile(t, filepath.Join(registry, session+".json")))),
				"bindingSha256":      fmt.Sprintf("%x", sha256.Sum256(readFixtureFile(t, selected.receipt))),
			}
			if !reflect.DeepEqual(proof, want) {
				t.Fatalf("management proof = %+v, want %+v", proof, want)
			}
			if got := string(readFixtureFile(t, file)); got != "called\n" {
				t.Fatalf("child invocation count = %q", got)
			}
		})
	}
}

func TestManagementDistinguishesLegacyEntryFromBadArguments(t *testing.T) {
	registry := isolateLauncherEnv(t)
	newTarget(t, registry, "web")
	t.Setenv("FORGE_LAUNCHER_TEST_RESPONSE", "legacy usage")
	code, stdout, stderr := invoke("client-secret", "set", "--issuer", "https://corp.example", "--client-id", "synthetic",
		"--method", "client_secret_post", "--ref", "synthetic-ref")
	if code != exitUnavailable || stdout != "" || !strings.HasPrefix(stderr, "IAM_CLI_TARGET_INCOMPATIBLE: ") {
		t.Fatalf("legacy usage = %d, %q, %q", code, stdout, stderr)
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

func policyPipelinePath() string {
	return filepath.FromSlash("node_modules/@heluo/forge-enterprise-bundle/node_modules/@heluo/forge-core-policy/src/pipeline.mjs")
}

func newTarget(t *testing.T, registry, session string) targetFixture {
	t.Helper()
	root := filepath.Join(filepath.Dir(registry), "DSH root")
	profileName := session
	if session == "desktop" {
		profileName = "heluo-desktop"
	}
	profile := filepath.Join(root, "profiles", profileName)
	enterprise := filepath.Join(profile, "node_modules", "@heluo", "forge-enterprise-bundle")
	fixture := targetFixture{
		root: root, profile: profile, registration: filepath.Join(registry, session+".json"),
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
		Schema: registrationSchema, Session: session, InstallID: "test-install-" + session, ProfileDir: profile, Node: exec,
		ProfileRootIdentity: newStoreDirectoryProof(t, root).Identity,
		EntrySHA256:         fmt.Sprintf("%x", sha256.Sum256(entryData)), InstallRecordSHA256: fmt.Sprintf("%x", sha256.Sum256(installData)),
	}
	fixture.publishTarget(t)
	writeFixtureFile(t, fixture.entry, entryData)
	writeFixtureFile(t, fixture.install, installData)
	fixture.binding = bindingReceipt{
		Schema: 2, InstallID: fixture.target.InstallID, BindingID: fixtureBindingID, Directory: filepath.Join(root, "credentials "+session),
		Service: "test-service-" + session, AccountPrefix: "test-prefix-" + session, Inputs: map[string]*string{},
	}
	for _, path := range []string{
		filepath.Join(profile, "cordis.patch.yml"), filepath.Join(profile, "cordis.yml"), filepath.Join(profile, "package.json"),
		filepath.Join(enterprise, "cordis.patch.yml"), filepath.Join(profile, policyPipelinePath()),
	} {
		data := []byte("# synthetic input\n")
		writeFixtureFile(t, path, data)
		digest := fmt.Sprintf("%x", sha256.Sum256(data))
		fixture.binding.Inputs[path] = &digest
	}
	fixture.binding.Inputs[filepath.Join(root, "cordis.patch.yml")] = nil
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
	if path := os.Getenv("FORGE_LAUNCHER_TEST_CHANGE"); filepath.Base(path) == bindingActivationFile {
		if err := os.WriteFile(path, []byte(`{"bindingId":"`+otherBindingID+`"}`), 0o600); err != nil {
			return 1
		}
	} else if path != "" {
		file, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
		if err != nil {
			return 1
		}
		fmt.Fprintln(file, " ")
		file.Close()
	}
	switch os.Getenv("FORGE_LAUNCHER_TEST_RESPONSE") {
	case "streams":
		fmt.Fprintln(os.Stdout, "synthetic child token")
		fmt.Fprintln(os.Stderr, "synthetic child diagnostic")
		return 0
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
