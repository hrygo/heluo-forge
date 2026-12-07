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
	"strings"
	"time"
)

const (
	version         = "heluo-forge cli/1"
	exitUnavailable = 4
	exitUsage       = 64
	maxChildOutput  = 1 << 20
)

const usage = `用法：
  heluo-forge [--session web|desktop] auth whoami [--json]
  heluo-forge [--session web|desktop] auth token [--json]
  heluo-forge client-secret set --issuer URL --client-id ID --method METHOD --ref REF
  heluo-forge client-secret replace --issuer URL --client-id ID --method METHOD --ref REF
                                    --old-issuer URL --old-client-id ID --old-method METHOD
  heluo-forge --help
  heluo-forge --version

  auth 自动选端时优先选通过安装与绑定校验的桌面版，否则检查 Web 版。
  显式 --session 优先；省略时 HELUO_IAM_DESKTOP=1 固定选桌面版。
  一旦选定会话，不因登录状态、环境冲突或调用失败切换到另一端。
  client-secret 从标准输入读取原始 UTF-8 字节。
`

const (
	envDesktop       = "HELUO_IAM_DESKTOP"
	envSession       = "HELUO_FORGE_SESSION"
	envStore         = "HELUO_FORGE_STORE_DIRECTORY"
	envService       = "HELUO_FORGE_KEYCHAIN_SERVICE"
	envAccountPrefix = "HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX"
	envManagement    = "HELUO_FORGE_CLI_MANAGEMENT"
	managedSecretArg = "--managed-client-secret"
	managedUsageExit = 65
)

type invocation struct {
	session    string // Empty only for automatic auth session selection.
	args       []string
	json       bool
	management bool
	explicit   bool // True when the caller selected a session with --session.
}

func parseInvocation(args []string) (invocation, bool) {
	var session string
	explicit := false
	if len(args) > 1 && args[0] == "client-secret" && (args[1] == "set" || args[1] == "replace") {
		for _, arg := range args[2:] {
			if arg == "--session" || strings.HasPrefix(arg, "--session=") {
				return invocation{}, false
			}
		}
		if session == "" {
			if os.Getenv(envDesktop) == "1" {
				session = "desktop"
			} else {
				session = "web"
			}
		}
		return invocation{session: session, args: args, management: true}, true
	}
	if len(args) > 1 && args[0] == "--session" && (args[1] == "web" || args[1] == "desktop") {
		session = args[1]
		explicit = true
		args = args[2:]
	}
	if len(args) < 2 || len(args) > 3 || args[0] != "auth" || (args[1] != "whoami" && args[1] != "token") {
		return invocation{}, false
	}
	jsonOutput := len(args) == 3
	if jsonOutput && args[2] != "--json" {
		return invocation{}, false
	}
	return invocation{session: session, args: args, json: jsonOutput, explicit: explicit}, true
}

type diagnostic struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

var (
	targetUnavailable   = diagnostic{"IAM_CLI_TARGET_UNAVAILABLE", "所选会话的命令行目标不可用，请检查对应安装或运行修复。"}
	targetNotRegistered = diagnostic{"IAM_CLI_TARGET_UNAVAILABLE", "所选会话的命令行目标尚未登记，请安装对应产品或运行修复。"}
	targetIncompatible  = diagnostic{"IAM_CLI_TARGET_INCOMPATIBLE", "所选会话的安装与命令行登记不一致，请检查 DSH_HOME 或修复对应安装。"}
	bindingMismatch     = diagnostic{"IAM_CLI_BINDING_MISMATCH", "所选会话的凭据绑定尚未确认或已变化，请检查凭据环境变量并启动对应 Host。"}
)

func report(stderr io.Writer, jsonOutput bool, failure *diagnostic) int {
	if jsonOutput {
		_ = json.NewEncoder(stderr).Encode(struct {
			Error *diagnostic `json:"error"`
		}{failure})
	} else {
		fmt.Fprintf(stderr, "%s: %s\n", failure.Code, failure.Message)
	}
	return exitUnavailable
}

func run(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	if len(args) == 1 {
		switch args[0] {
		case "--version":
			fmt.Fprintln(stdout, version)
			return 0
		case "--help", "-h":
			fmt.Fprint(stdout, usage)
			return 0
		}
	}
	call, valid := parseInvocation(args)
	if !valid {
		fmt.Fprint(stderr, usage)
		return exitUsage
	}
	registryDir, ok := registryDirectory()
	if !ok {
		return report(stderr, call.json, &targetUnavailable)
	}
	session := call.session
	pinned := call.explicit
	if !call.management && !pinned {
		if value, set := os.LookupEnv(envSession); set && value != "" {
			if value != "web" && value != "desktop" {
				fmt.Fprint(stderr, usage)
				return exitUsage
			}
			session, pinned = value, true
		}
	}
	if !call.management && !pinned && os.Getenv(envDesktop) == "1" {
		session, pinned = "desktop", true
	}
	if session == "" {
		session = "desktop"
	}
	target, failure := loadTarget(registryDir, session)
	if failure != nil && !pinned && !call.management {
		web, webFailure := loadTarget(registryDir, "web")
		// Only automatic selection may try Web, and only before invoking IAM.
		// Keep the desktop diagnostic when there is no Web registration.
		if webFailure != &targetNotRegistered {
			session, target, failure = "web", web, webFailure
		}
	}
	if failure != nil {
		return report(stderr, call.json, failure)
	}
	env, ok := resolvedEnvironment(session, target.binding)
	if !ok {
		return report(stderr, call.json, &bindingMismatch)
	}

	var childOut, childErr limitedOutput
	childArgs := []string{target.entry}
	if call.management {
		// An older IAM entry must reject a managed write before reading stdin.
		childArgs = append(childArgs, managedSecretArg)
		proof, _ := json.Marshal(map[string]string{
			"registry": registryDir, "session": session, "bindingId": target.binding.BindingID,
			"registrationSha256": fmt.Sprintf("%x", sha256.Sum256(target.registrationBytes)),
			"bindingSha256":      fmt.Sprintf("%x", sha256.Sum256(target.bindingBytes)),
		})
		env = append(env, envManagement+"="+string(proof))
	} else {
		childArgs = append(childArgs, "--session", session)
	}
	cmd := exec.Command(target.node, append(childArgs, call.args...)...)
	cmd.Env = env
	cmd.Stdout = &childOut
	cmd.Stderr = &childErr
	cmd.WaitDelay = 2 * time.Second
	if call.management {
		cmd.Stdin = stdin
	}
	err := cmd.Run()

	if childOut.overflow || childErr.overflow {
		return report(stderr, call.json, &targetUnavailable)
	}

	exitCode := 0
	if err != nil {
		var exitError *exec.ExitError
		if !errors.As(err, &exitError) {
			return report(stderr, call.json, &targetUnavailable)
		}
		exitCode = exitError.ExitCode()
		switch exitCode {
		case 2, 3, 4:
			// IAM application errors retain the original diagnostic and exit code.
		case exitUsage:
			return report(stderr, call.json, &targetIncompatible)
		case managedUsageExit:
			if !call.management {
				return report(stderr, call.json, &targetUnavailable)
			}
			exitCode = exitUsage
		default:
			// Runtime startup errors may contain absolute paths and stacks.
			return report(stderr, call.json, &targetUnavailable)
		}
	}
	if !call.management {
		if failure := commitAuthResult(registryDir, session, target); failure != nil {
			return report(stderr, call.json, failure)
		}
	}
	if exitCode == 0 {
		_, _ = childOut.buffer.WriteTo(stdout)
	}
	_, _ = childErr.buffer.WriteTo(stderr)
	return exitCode
}

func resolvedEnvironment(session string, binding bindingReceipt) ([]string, bool) {
	if directory, set := os.LookupEnv(envStore); set && !sameDirectory(directory, binding.Directory) {
		return nil, false
	}
	if service, set := os.LookupEnv(envService); set && service != binding.Service {
		return nil, false
	}
	if prefix, set := os.LookupEnv(envAccountPrefix); set && prefix != binding.AccountPrefix {
		return nil, false
	}

	env := make([]string, 0, len(os.Environ())+4)
	for _, variable := range os.Environ() {
		key, _, _ := strings.Cut(variable, "=")
		key = strings.ToUpper(key)
		if strings.HasPrefix(key, "DYLD_") {
			continue
		}
		switch key {
		case envDesktop, envSession, envStore, envService, envAccountPrefix, envManagement,
			"NODE_OPTIONS", "NODE_PATH", "NODE_DEBUG", "NODE_DEBUG_NATIVE", "NODE_COMPILE_CACHE",
			"NODE_V8_COVERAGE", "NODE_REDIRECT_WARNINGS", "NODE_USE_ENV_PROXY",
			"ELECTRON_RUN_AS_NODE", "ELECTRON_NO_ASAR", "LD_PRELOAD", "LD_AUDIT", "LD_LIBRARY_PATH":
			continue
		}
		env = append(env, variable)
	}
	desktop := "0"
	if session == "desktop" {
		desktop = "1"
	}
	return append(env,
		envDesktop+"="+desktop,
		envStore+"="+binding.DataDirectory.Path,
		envService+"="+binding.Service,
		envAccountPrefix+"="+binding.AccountPrefix,
	), true
}

type limitedOutput struct {
	buffer   bytes.Buffer
	overflow bool
}

func (output *limitedOutput) Write(data []byte) (int, error) {
	if len(data) > maxChildOutput-output.buffer.Len() {
		output.overflow = true
		output.buffer.Reset()
	}
	if !output.overflow {
		_, _ = output.buffer.Write(data)
	}
	return len(data), nil
}

func main() {
	os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}
