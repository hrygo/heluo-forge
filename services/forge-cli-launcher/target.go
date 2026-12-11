package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

const maxMetadataSize = 256 << 10
const bindingActivationFile = ".heluo-iam-cli-binding.json"
const registrationSchema = 2

// The local Web edition is retired: registration, target checks and the
// management proof cover the desktop session only (#826).
const desktopSession = "desktop"
const desktopProfile = "heluo-desktop"

var bindingIDPattern = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)

type registration struct {
	Schema              int    `json:"schema"`
	Session             string `json:"session"`
	InstallID           string `json:"installId"`
	ProfileDir          string `json:"profileDir"`
	ProfileRootIdentity string `json:"profileRootIdentity"`
	Node                string `json:"node"`
	EntrySHA256         string `json:"entrySha256"`
	InstallRecordSHA256 string `json:"installRecordSha256"`
}

type storeDirectoryProof struct {
	Path     string `json:"path"`
	Identity string `json:"identity"`
}

type bindingReceipt struct {
	Schema        int                 `json:"schema"`
	InstallID     string              `json:"installId"`
	BindingID     string              `json:"bindingId"`
	Directory     string              `json:"directory"`
	DataDirectory storeDirectoryProof `json:"dataDirectory"`
	KeyDirectory  storeDirectoryProof `json:"keyDirectory"`
	Service       string              `json:"service"`
	AccountPrefix string              `json:"accountPrefix"`
	Inputs        map[string]*string  `json:"inputs"`
}

type launchTarget struct {
	profile, node, entry string
	profileRootIdentity  string
	nodeInfo             fs.FileInfo
	registrationBytes    []byte
	bindingBytes         []byte
	binding              bindingReceipt
}

func registryDirectory() (string, bool) {
	switch runtime.GOOS {
	case "windows":
		base := os.Getenv("LOCALAPPDATA")
		return filepath.Join(base, "HeluoForge", "cli"), filepath.IsAbs(base)
	case "darwin", "linux":
		// Match Node's home directory lookup when the caller supplies no HOME.
		home, present := os.LookupEnv("HOME")
		if !present {
			home = systemAccountHome()
		}
		if !filepath.IsAbs(home) {
			return "", false
		}
		if runtime.GOOS == "darwin" {
			return filepath.Join(home, "Library", "Application Support", "HeluoForge", "cli"), true
		}
		return filepath.Join(home, ".local", "share", "heluo-forge", "cli"), true
	default:
		return "", false
	}
}

func systemAccountHome() string {
	// With CGO disabled, Go only reads /etc/passwd on Linux. getent also resolves
	// accounts supplied by NSS, as the installer's system account lookup does.
	if runtime.GOOS == "linux" {
		uid := strconv.Itoa(os.Geteuid())
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		query := exec.CommandContext(ctx, "/usr/bin/getent", "passwd", uid)
		query.Env = []string{"LC_ALL=C"}
		if output, err := query.Output(); err == nil {
			return passwdHome(string(output), uid)
		}
	}
	account, err := user.Current()
	if err != nil {
		return ""
	}
	return account.HomeDir
}

func passwdHome(output, uid string) string {
	record := strings.TrimSuffix(output, "\n")
	fields := strings.Split(record, ":")
	if strings.Contains(record, "\n") || len(fields) != 7 || fields[2] != uid || !filepath.IsAbs(fields[5]) {
		return ""
	}
	return fields[5]
}

func loadTarget(directory string) (launchTarget, *diagnostic) {
	var target launchTarget
	registered, err := readMetadata(filepath.Join(directory, desktopSession+".json"))
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return target, &targetNotRegistered
		}
		if errors.Is(err, errInvalidMetadata) {
			return target, &targetIncompatible
		}
		return target, &targetUnavailable
	}
	var record registration
	if json.Unmarshal(registered, &record) != nil || (record.Schema != 1 && record.Schema != registrationSchema) || record.Session != desktopSession ||
		!validValue(record.InstallID) || !filepath.IsAbs(record.ProfileDir) || !filepath.IsAbs(record.Node) ||
		!validDigest(record.EntrySHA256) || !validDigest(record.InstallRecordSHA256) {
		return target, &targetIncompatible
	}
	profile := filepath.Clean(record.ProfileDir)
	root := filepath.Dir(filepath.Dir(profile))
	expectedProfile := filepath.Join(root, "profiles", desktopProfile)
	if pathKey(profile) != pathKey(expectedProfile) {
		return target, &targetIncompatible
	}
	realProfile, err := filepath.EvalSymlinks(profile)
	if err != nil {
		return target, &targetUnavailable
	}
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil || pathKey(realProfile) != pathKey(filepath.Join(realRoot, "profiles", desktopProfile)) {
		return target, &targetIncompatible
	}
	var rootIdentity string
	if record.Schema == registrationSchema {
		rootIdentity = record.ProfileRootIdentity
		if !matchesDirectoryIdentity(root, rootIdentity) {
			return target, &targetIncompatible
		}
	}
	if explicitRoot := strings.TrimSpace(os.Getenv("DSH_HOME")); explicitRoot != "" && !sameDirectory(explicitRoot, realRoot) {
		return target, &targetIncompatible
	}

	marker, err := readMetadata(filepath.Join(profile, ".heluo-iam-cli-target.json"))
	if err != nil || !bytes.Equal(marker, registered) {
		return target, &targetIncompatible
	}
	node := filepath.Clean(record.Node)
	nodeInfo, err := inspectRuntime(node)
	if err != nil || (runtime.GOOS != "windows" && nodeInfo.Mode().Perm()&0o111 == 0) {
		return target, &targetUnavailable
	}
	enterprise := filepath.Join(profile, "node_modules", "@heluo", "forge-enterprise-bundle")
	entry := filepath.Join(enterprise, "node_modules", "@heluo", "forge-core-iam", "bin", "heluo-forge.mjs")
	for _, evidence := range []struct{ path, hash string }{
		{filepath.Join(profile, ".heluo-enterprise-install.json"), record.InstallRecordSHA256},
		{entry, record.EntrySHA256},
	} {
		matches, err := fileMatches(evidence.path, evidence.hash)
		if errors.Is(err, fs.ErrNotExist) || errors.Is(err, fs.ErrPermission) {
			return target, &targetUnavailable
		}
		if err != nil || !matches {
			return target, &targetIncompatible
		}
	}
	requiredInputs := []bindingInput{
		{path: filepath.Join(profile, "cordis.patch.yml")},
		{path: filepath.Join(profile, "cordis.yml")},
		{path: filepath.Join(profile, "package.json")},
		{path: filepath.Join(root, "cordis.patch.yml"), mayBeAbsent: true},
		{path: filepath.Join(enterprise, "cordis.patch.yml")},
		{path: filepath.Join(enterprise, "node_modules", "@heluo", "forge-core-policy", "src", "pipeline.mjs")},
	}
	binding, bindingBytes, ok := activeBinding(profile, record.InstallID, requiredInputs)
	if !ok {
		return target, &bindingMismatch
	}
	return launchTarget{
		profile: profile, profileRootIdentity: rootIdentity, node: node, entry: entry, nodeInfo: nodeInfo,
		registrationBytes: registered, bindingBytes: bindingBytes, binding: binding,
	}, nil
}

func commitAuthResult(directory string, target launchTarget) *diagnostic {
	current, failure := loadTarget(directory)
	if failure != nil {
		return failure
	}
	if !bytes.Equal(target.registrationBytes, current.registrationBytes) || !sameRuntime(target, current) {
		return &targetIncompatible
	}
	if !bytes.Equal(target.bindingBytes, current.bindingBytes) {
		return &bindingMismatch
	}

	// Commit the result under the same lock used to withdraw an installation.
	// The expensive digests and the caller's potentially blocked streams stay
	// outside this lock. Re-read the generations after acquiring it.
	release, err := lockRegistry(directory)
	if err != nil {
		// A lock another installer holds is a live write on this registry, not an
		// environment that refuses writes: the caller must not skip the lock.
		// Windows reports the collision as a permission error, so the source of
		// the failure has to be told apart from a denied write here.
		if errors.Is(err, errLockHeld) {
			return &targetUnavailable
		}
		// A denied write means this caller executes where the registry cannot be
		// locked, such as an agent sandbox that allows reads outside its
		// workspace. No installer running there can withdraw or republish either,
		// so revalidate the same generations without the lock instead of failing
		// a self-check that has already passed. Any other failure keeps the
		// target unavailable.
		if !writeDenied(err) {
			return &targetUnavailable
		}
		return recheckGenerations(directory, target)
	}
	failure = recheckGenerations(directory, target)
	if err := release(); err != nil && failure == nil {
		return &targetUnavailable
	}
	return failure
}

// writeDenied reports whether a registry write failed because the execution
// environment forbids it rather than because the registry is contended.
func writeDenied(err error) bool {
	return errors.Is(err, fs.ErrPermission)
}

func recheckGenerations(directory string, target launchTarget) *diagnostic {
	registered, err := readMetadata(filepath.Join(directory, desktopSession+".json"))
	if err != nil || !bytes.Equal(target.registrationBytes, registered) {
		return &targetIncompatible
	}
	if target.profileRootIdentity != "" && !matchesDirectoryIdentity(filepath.Dir(filepath.Dir(target.profile)), target.profileRootIdentity) {
		return &targetIncompatible
	}
	marker, err := readMetadata(filepath.Join(target.profile, ".heluo-iam-cli-target.json"))
	if err != nil || !bytes.Equal(target.registrationBytes, marker) {
		return &targetIncompatible
	}
	receipt, err := readMetadata(filepath.Join(target.profile, bindingReceiptFile(target.binding.BindingID)))
	if err != nil || !bytes.Equal(target.bindingBytes, receipt) ||
		activeBindingID(target.profile) != target.binding.BindingID || !target.binding.matchesStore() {
		return &bindingMismatch
	}
	return nil
}

// Match the installer's nonempty-directory lease. Never remove a lock we did
// not publish. An interrupted owner can be reclaimed by installer repair.
func lockRegistry(directory string) (func() error, error) {
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return nil, err
	}
	owner := fmt.Sprintf("%d-%x", os.Getpid(), nonce)
	lock := filepath.Join(directory, ".registry.lock")
	stage := lock + "." + owner
	if err := os.Mkdir(stage, 0o700); err != nil {
		return nil, err
	}
	ownerPath := filepath.Join(stage, owner)
	cleanup := func() error {
		return errors.Join(os.Remove(ownerPath), os.Remove(stage))
	}
	if err := os.WriteFile(ownerPath, nil, 0o600); err != nil {
		return nil, errors.Join(err, cleanup())
	}
	if err := os.Rename(stage, lock); err != nil {
		// A published lock is what the rename collided with: another installer
		// owns this registry right now. Say so, because Windows reports the
		// collision as a permission error, which read-only callers also get.
		if _, statErr := os.Lstat(lock); statErr == nil {
			return nil, errors.Join(errLockHeld, cleanup())
		}
		return nil, errors.Join(err, cleanup())
	}
	return func() error {
		if err := os.Rename(lock, stage); err != nil {
			return err
		}
		return cleanup()
	}, nil
}

func bindingReceiptFile(id string) string {
	return ".heluo-iam-cli-binding-" + id + ".json"
}

func activeBindingID(profile string) string {
	var activation struct {
		BindingID string `json:"bindingId"`
	}
	state, err := readMetadata(filepath.Join(profile, bindingActivationFile))
	if err != nil || json.Unmarshal(state, &activation) != nil || !bindingIDPattern.MatchString(activation.BindingID) {
		return ""
	}
	return activation.BindingID
}

type bindingInput struct {
	path        string
	mayBeAbsent bool
}

func activeBinding(profile, installID string, requiredInputs []bindingInput) (bindingReceipt, []byte, bool) {
	id := activeBindingID(profile)
	if id == "" {
		return bindingReceipt{}, nil, false
	}
	data, err := readMetadata(filepath.Join(profile, bindingReceiptFile(id)))
	if err != nil {
		return bindingReceipt{}, nil, false
	}
	binding, ok := verifyBinding(data, installID, requiredInputs)
	// A new activation may have withdrawn this receipt during source validation.
	return binding, data, ok && binding.BindingID == id && activeBindingID(profile) == id
}

func inspectRuntime(path string) (fs.FileInfo, error) {
	// Stat the open handle so Windows captures the file ID before a runtime replacement.
	file, err := openRegularFile(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	return file.Stat()
}

func sameRuntime(first, current launchTarget) bool {
	return os.SameFile(first.nodeInfo, current.nodeInfo) &&
		first.nodeInfo.Size() == current.nodeInfo.Size() &&
		first.nodeInfo.ModTime().Equal(current.nodeInfo.ModTime())
}

func verifyBinding(data []byte, installID string, requiredInputs []bindingInput) (bindingReceipt, bool) {
	var receipt bindingReceipt
	if json.Unmarshal(data, &receipt) != nil || receipt.Schema != 2 || receipt.InstallID != installID ||
		!filepath.IsAbs(receipt.Directory) || !validValue(receipt.Service) || !validValue(receipt.AccountPrefix) ||
		!receipt.matchesStore() {
		return receipt, false
	}
	seen := make(map[string]bool, len(receipt.Inputs))
	for path, hash := range receipt.Inputs {
		if !filepath.IsAbs(path) || !validValue(path) {
			return receipt, false
		}
		key := pathKey(path)
		if _, exists := seen[key]; exists {
			return receipt, false
		}
		seen[key] = hash != nil
		if hash == nil {
			if _, err := os.Lstat(path); !errors.Is(err, fs.ErrNotExist) {
				return receipt, false
			}
		} else {
			matches, err := fileMatches(path, *hash)
			if err != nil || !matches {
				return receipt, false
			}
		}
	}
	for _, input := range requiredInputs {
		present, known := seen[pathKey(input.path)]
		if !known || (!present && !input.mayBeAbsent) {
			return receipt, false
		}
	}
	return receipt, true
}

func (receipt bindingReceipt) matchesStore() bool {
	return receipt.DataDirectory.matches(receipt.Directory) &&
		receipt.KeyDirectory.matches(receipt.Directory+".keys", receipt.DataDirectory.Path+".keys")
}

func matchesDirectoryIdentity(path, expected string) bool {
	info, err := os.Stat(path)
	if err != nil || !info.IsDir() {
		return false
	}
	identity, ok := directoryIdentity(path, info)
	return ok && identity == expected
}

func (proof storeDirectoryProof) matches(paths ...string) bool {
	if !filepath.IsAbs(proof.Path) || proof.Identity == "" {
		return false
	}
	for _, path := range append(paths, proof.Path) {
		info, err := os.Lstat(path)
		if err != nil || !info.IsDir() {
			return false
		}
		identity, ok := directoryIdentity(path, info)
		if !ok || identity != proof.Identity {
			return false
		}
	}
	return true
}

func pathKey(path string) string {
	path = filepath.Clean(path)
	if runtime.GOOS == "windows" {
		return strings.ToLower(path)
	}
	return path
}

func sameDirectory(first, second string) bool {
	if first == "" || !filepath.IsAbs(second) {
		return false
	}
	first, err := filepath.Abs(first)
	if err != nil {
		return false
	}
	firstInfo, firstErr := os.Stat(first)
	secondInfo, secondErr := os.Stat(second)
	return firstErr == nil && secondErr == nil && firstInfo.IsDir() && secondInfo.IsDir() && os.SameFile(firstInfo, secondInfo)
}

func validValue(value string) bool {
	return strings.TrimSpace(value) != "" && !strings.ContainsRune(value, 0)
}

func validDigest(value string) bool {
	if len(value) != sha256.Size*2 {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil
}

var errInvalidMetadata = errors.New("invalid installation evidence")

// errLockHeld separates a registry another process is writing from an
// environment that refuses writes: callers may serve a validated result
// only in the second case.
var errLockHeld = errors.New("registry lock held")

func openRegularFile(path string) (*os.File, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errInvalidMetadata
	}
	return os.Open(path)
}

func readMetadata(path string) ([]byte, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errInvalidMetadata
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil {
		return nil, err
	}
	if !opened.Mode().IsRegular() || !os.SameFile(info, opened) {
		return nil, errInvalidMetadata
	}
	data, err := io.ReadAll(io.LimitReader(file, maxMetadataSize+1))
	if len(data) > maxMetadataSize {
		return nil, errInvalidMetadata
	}
	return data, err
}

func fileMatches(path, expected string) (bool, error) {
	if !validDigest(expected) {
		return false, errInvalidMetadata
	}
	file, err := openRegularFile(path)
	if err != nil {
		return false, err
	}
	defer file.Close()
	hash := sha256.New()
	if _, err = io.Copy(hash, file); err != nil {
		return false, err
	}
	return strings.EqualFold(hex.EncodeToString(hash.Sum(nil)), expected), nil
}
