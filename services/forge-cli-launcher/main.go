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
  heluo-forge auth whoami [--json]
  heluo-forge auth token [--json]
  heluo-forge client-secret set --issuer URL --client-id ID --method METHOD --ref REF
  heluo-forge client-secret replace --issuer URL --client-id ID --method METHOD --ref REF
                                    --old-issuer URL --old-client-id ID --old-method METHOD
  heluo-forge --help
  heluo-forge --version

  auth 与 client-secret 只针对桌面应用的命令行登记。本机 Web 版已退役，
  --session 不再是有效选项，出现即按用法错误拒绝。
  client-secret 从标准输入读取原始 UTF-8 字节。
`

const (
	envDesktop       = "HELUO_IAM_DESKTOP"
	envStore         = "HELUO_FORGE_STORE_DIRECTORY"
	envService       = "HELUO_FORGE_KEYCHAIN_SERVICE"
	envAccountPrefix = "HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX"
	envManagement    = "HELUO_FORGE_CLI_MANAGEMENT"
	managedSecretArg = "--managed-client-secret"
	managedUsageExit = 65
)

type invocation struct {
	args       []string
	json       bool
	management bool
}

func parseInvocation(args []string) (invocation, bool) {
	for _, arg := range args {
		if arg == "--session" || strings.HasPrefix(arg, "--session=") {
			return invocation{}, false
		}
	}
	if len(args) > 1 && args[0] == "client-secret" && (args[1] == "set" || args[1] == "replace") {
		return invocation{args: args, management: true}, true
	}
	if len(args) < 2 || len(args) > 3 || args[0] != "auth" || (args[1] != "whoami" && args[1] != "token") {
		return invocation{}, false
	}
	jsonOutput := len(args) == 3
	if jsonOutput && args[2] != "--json" {
		return invocation{}, false
	}
	return invocation{args: args, json: jsonOutput}, true
}

type diagnostic struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

var (
	targetUnavailable   = diagnostic{"IAM_CLI_TARGET_UNAVAILABLE", "桌面应用的命令行目标不可用，请检查安装或运行修复。"}
	targetNotRegistered = diagnostic{"IAM_CLI_TARGET_UNAVAILABLE", "桌面应用的命令行目标尚未登记，请安装桌面应用或运行修复。"}
	targetIncompatible  = diagnostic{"IAM_CLI_TARGET_INCOMPATIBLE", "桌面应用的安装与命令行登记不一致，请检查 DSH_HOME 或修复对应安装。"}
	bindingMismatch     = diagnostic{"IAM_CLI_BINDING_MISMATCH", "桌面应用的凭据绑定尚未确认或已变化，请检查凭据环境变量并启动桌面应用。"}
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
	target, failure := loadTarget(registryDir)
	if failure != nil {
		return report(stderr, call.json, failure)
	}
	env, ok := resolvedEnvironment(target.binding)
	if !ok {
		return report(stderr, call.json, &bindingMismatch)
	}

	var childOut, childErr limitedOutput
	childArgs := []string{target.entry}
	if call.management {
		// An older IAM entry must reject a managed write before reading stdin.
		childArgs = append(childArgs, managedSecretArg)
		proof, _ := json.Marshal(map[string]string{
			"registry": registryDir, "session": desktopSession, "bindingId": target.binding.BindingID,
			"registrationSha256": fmt.Sprintf("%x", sha256.Sum256(target.registrationBytes)),
			"bindingSha256":      fmt.Sprintf("%x", sha256.Sum256(target.bindingBytes)),
		})
		env = append(env, envManagement+"="+string(proof))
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
		if failure := commitAuthResult(registryDir, target); failure != nil {
			return report(stderr, call.json, failure)
		}
	}
	if exitCode == 0 {
		_, _ = childOut.buffer.WriteTo(stdout)
	}
	_, _ = childErr.buffer.WriteTo(stderr)
	return exitCode
}

func resolvedEnvironment(binding bindingReceipt) ([]string, bool) {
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
		case envDesktop, envStore, envService, envAccountPrefix, envManagement,
			"NODE_OPTIONS", "NODE_PATH", "NODE_DEBUG", "NODE_DEBUG_NATIVE", "NODE_COMPILE_CACHE",
			"NODE_V8_COVERAGE", "NODE_REDIRECT_WARNINGS", "NODE_USE_ENV_PROXY",
			"ELECTRON_RUN_AS_NODE", "ELECTRON_NO_ASAR", "LD_PRELOAD", "LD_AUDIT", "LD_LIBRARY_PATH":
			continue
		}
		env = append(env, variable)
	}
	// An inherited value is dropped above. After a rollback the registered
	// launcher can be newer than the entry it starts; an older entry reads
	// this variable to select the desktop session, the only one left.
	return append(env,
		envDesktop+"=1",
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
