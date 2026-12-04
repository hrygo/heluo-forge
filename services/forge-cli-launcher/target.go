package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

const maxMetadataSize = 256 << 10
const bindingActivationFile = ".heluo-iam-cli-binding.json"

var bindingIDPattern = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)

type registration struct {
	Schema              int    `json:"schema"`
	Session             string `json:"session"`
	InstallID           string `json:"installId"`
	ProfileDir          string `json:"profileDir"`
	Node                string `json:"node"`
	EntrySHA256         string `json:"entrySha256"`
	InstallRecordSHA256 string `json:"installRecordSha256"`
}

type bindingReceipt struct {
	Schema        int                `json:"schema"`
	InstallID     string             `json:"installId"`
	BindingID     string             `json:"bindingId"`
	Directory     string             `json:"directory"`
	Service       string             `json:"service"`
	AccountPrefix string             `json:"accountPrefix"`
	Inputs        map[string]*string `json:"inputs"`
}

type launchTarget struct {
	node, entry       string
	nodeInfo          fs.FileInfo
	registrationBytes []byte
	bindingBytes      []byte
	binding           bindingReceipt
}

func registryDirectory() (string, bool) {
	switch runtime.GOOS {
	case "windows":
		base := os.Getenv("LOCALAPPDATA")
		return filepath.Join(base, "HeluoForge", "cli"), filepath.IsAbs(base)
	case "darwin":
		home, err := os.UserHomeDir()
		return filepath.Join(home, "Library", "Application Support", "HeluoForge", "cli"), err == nil && filepath.IsAbs(home)
	case "linux":
		// The registry and shared bin must have the same user scope in every shell.
		home, err := os.UserHomeDir()
		return filepath.Join(home, ".local", "share", "heluo-forge", "cli"), err == nil && filepath.IsAbs(home)
	default:
		return "", false
	}
}

func loadTarget(directory, session string) (launchTarget, *diagnostic) {
	var target launchTarget
	registered, err := readMetadata(filepath.Join(directory, session+".json"))
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) && session == "web" {
			if alternate, err := os.Stat(filepath.Join(directory, "desktop.json")); err == nil && alternate.Mode().IsRegular() {
				missingWeb := targetUnavailable
				missingWeb.Message = "Web 版命令行目标未登记。查询桌面版请运行 heluo-forge --session desktop auth whoami。"
				return target, &missingWeb
			}
		}
		if errors.Is(err, errInvalidMetadata) {
			return target, &targetIncompatible
		}
		return target, &targetUnavailable
	}
	var record registration
	if json.Unmarshal(registered, &record) != nil || record.Schema != 1 || record.Session != session ||
		!validValue(record.InstallID) || !filepath.IsAbs(record.ProfileDir) || !filepath.IsAbs(record.Node) ||
		!validDigest(record.EntrySHA256) || !validDigest(record.InstallRecordSHA256) {
		return target, &targetIncompatible
	}
	profileName := "web"
	if session == "desktop" {
		profileName = "heluo-desktop"
	}
	profile := filepath.Clean(record.ProfileDir)
	root := filepath.Dir(filepath.Dir(profile))
	expectedProfile := filepath.Join(root, "profiles", profileName)
	if pathKey(profile) != pathKey(expectedProfile) {
		return target, &targetIncompatible
	}
	realProfile, err := filepath.EvalSymlinks(profile)
	if err != nil {
		return target, &targetUnavailable
	}
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil || pathKey(realProfile) != pathKey(filepath.Join(realRoot, "profiles", profileName)) {
		return target, &targetIncompatible
	}
	if explicitRoot := strings.TrimSpace(os.Getenv("DSH_HOME")); explicitRoot != "" {
		absolute, err := filepath.Abs(explicitRoot)
		if err != nil {
			return target, &targetIncompatible
		}
		explicitReal, err := filepath.EvalSymlinks(absolute)
		if err != nil || pathKey(explicitReal) != pathKey(realRoot) {
			return target, &targetIncompatible
		}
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
	enterprise := filepath.Join(profile, "node_modules", "@heluo", "forge-enterprise")
	entry := filepath.Join(enterprise, "node_modules", "@heluo", "forge-iam", "bin", "heluo-forge.mjs")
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
	requiredInputs := []string{
		filepath.Join(profile, "cordis.patch.yml"),
		filepath.Join(profile, "cordis.yml"),
		filepath.Join(profile, "package.json"),
		filepath.Join(root, "cordis.patch.yml"),
		filepath.Join(enterprise, "cordis.patch.yml"),
	}
	binding, bindingBytes, ok := activeBinding(profile, record.InstallID, requiredInputs)
	if !ok {
		return target, &bindingMismatch
	}
	return launchTarget{
		node: node, entry: entry, nodeInfo: nodeInfo,
		registrationBytes: registered, bindingBytes: bindingBytes, binding: binding,
	}, nil
}

func bindingReceiptFile(id string) string {
	return ".heluo-iam-cli-binding-" + id + ".json"
}

func activeBinding(profile, installID string, requiredInputs []string) (bindingReceipt, []byte, bool) {
	var activation struct {
		BindingID string `json:"bindingId"`
	}
	statePath := filepath.Join(profile, bindingActivationFile)
	state, err := readMetadata(statePath)
	if err != nil || json.Unmarshal(state, &activation) != nil || !bindingIDPattern.MatchString(activation.BindingID) {
		return bindingReceipt{}, nil, false
	}
	data, err := readMetadata(filepath.Join(profile, bindingReceiptFile(activation.BindingID)))
	if err != nil {
		return bindingReceipt{}, nil, false
	}
	binding, ok := verifyBinding(data, installID, requiredInputs)
	if !ok || binding.BindingID != activation.BindingID {
		return bindingReceipt{}, nil, false
	}
	// A new activation may have withdrawn this receipt during source validation.
	current, err := readMetadata(statePath)
	return binding, data, err == nil && bytes.Equal(state, current)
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

func verifyBinding(data []byte, installID string, requiredInputs []string) (bindingReceipt, bool) {
	var receipt bindingReceipt
	if json.Unmarshal(data, &receipt) != nil || receipt.Schema != 1 || receipt.InstallID != installID ||
		!filepath.IsAbs(receipt.Directory) || !validValue(receipt.Service) || !validValue(receipt.AccountPrefix) {
		return receipt, false
	}
	seen := make(map[string]bool, len(receipt.Inputs))
	for path, hash := range receipt.Inputs {
		if !filepath.IsAbs(path) || !validValue(path) {
			return receipt, false
		}
		key := pathKey(path)
		if seen[key] {
			return receipt, false
		}
		seen[key] = true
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
	for _, path := range requiredInputs {
		if !seen[pathKey(path)] {
			return receipt, false
		}
	}
	return receipt, true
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
	if pathKey(first) == pathKey(second) {
		return true
	}
	firstReal, firstErr := filepath.EvalSymlinks(first)
	secondReal, secondErr := filepath.EvalSymlinks(second)
	return firstErr == nil && secondErr == nil && pathKey(firstReal) == pathKey(secondReal)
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
	file, err := openRegularFile(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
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
