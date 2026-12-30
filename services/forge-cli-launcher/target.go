package main

import (
	"context"
	"encoding/json"
	"errors"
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

// The local Web edition is retired: registration and target resolution
// cover the desktop session only (#826).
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
	var schemaProbe struct {
		Schema *int `json:"schema"`
	}
	if json.Unmarshal(registered, &schemaProbe) != nil || schemaProbe.Schema == nil {
		return target, &targetIncompatible
	}
	if *schemaProbe.Schema > registrationSchema {
		return target, &targetLauncherOutdated
	}
	if *schemaProbe.Schema < minRegistrationSchema {
		return target, &targetOutdated
	}
	var record registration
	if json.Unmarshal(registered, &record) != nil || record.Session != desktopSession ||
		!filepath.IsAbs(record.ProfileDir) || !filepath.IsAbs(record.Node) {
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
	if explicitRoot := strings.TrimSpace(os.Getenv("DSH_HOME")); explicitRoot != "" && !sameDirectory(explicitRoot, realRoot) {
		return target, &targetIncompatible
	}

	node := filepath.Clean(record.Node)
	nodeInfo, err := inspectRuntime(node)
	if err != nil || (runtime.GOOS != "windows" && nodeInfo.Mode().Perm()&0o111 == 0) {
		return target, &targetUnavailable
	}
	enterprise := filepath.Join(profile, "node_modules", "@heluo", "forge-enterprise-bundle")
	entry := filepath.Join(enterprise, "node_modules", "@heluo", "forge-core-iam", "bin", "heluo-forge.mjs")
	entryFile, err := openRegularFile(entry)
	if err != nil {
		return target, &targetUnavailable
	}
	_ = entryFile.Close()

	// Store-location receipt is optional: static file-hash verification is removed (#1283).
	// When absent, heluo-forge.mjs falls back to the platform default store and namespace.
	binding, bindingBytes := loadOptionalBinding(profile)
	return launchTarget{
		profile: profile, node: node, entry: entry,
		registrationBytes: registered, bindingBytes: bindingBytes, binding: binding,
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

func loadOptionalBinding(profile string) (bindingReceipt, []byte) {
	id := activeBindingID(profile)
	if id == "" {
		return bindingReceipt{}, nil
	}
	data, err := readMetadata(filepath.Join(profile, bindingReceiptFile(id)))
	if err != nil {
		return bindingReceipt{}, nil
	}
	var receipt bindingReceipt
	if json.Unmarshal(data, &receipt) != nil {
		return bindingReceipt{}, nil
	}
	return receipt, data
}

func inspectRuntime(path string) (fs.FileInfo, error) {
	file, err := openRegularFile(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	return file.Stat()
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
