import { spawn } from 'node:child_process';
import { win32 } from 'node:path';
import { ChannelError } from './errors.mjs';

const windowsInhibitor = `
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class HeluoIdleSleep {
  [DllImport("kernel32.dll")]
  private static extern uint SetThreadExecutionState(uint flags);
  public static void Hold() {
    const uint continuous = 0x80000000;
    const uint systemRequired = 1;
    if (SetThreadExecutionState(continuous | systemRequired) == 0)
      throw new InvalidOperationException("Unable to inhibit idle sleep.");
    try { Console.OpenStandardInput().ReadByte(); }
    finally { SetThreadExecutionState(continuous); }
  }
}
'@
[HeluoIdleSleep]::Hold()
`;

export function createKeepAwake({
  report, spawnProcess = spawn, platform = process.platform,
  systemRoot = process.env.SystemRoot ?? 'C:\\Windows',
}) {
  // Only prevent idle sleep. The macOS assertion expires with the Host. On
  // Linux the pipe closes on Host exit, ending cat and releasing the logind lock.
  let command;
  let args;
  if (platform === 'darwin') {
    command = '/usr/bin/caffeinate';
    args = ['-i', '-w', String(process.pid)];
  } else if (platform === 'linux') {
    command = '/usr/bin/systemd-inhibit';
    args = ['--what=idle', '--mode=block', '--who=小原 Work', '--why=小原AI助手已绑定', '/bin/cat'];
  } else if (platform === 'win32') {
    command = win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', windowsInhibitor];
  } else return () => {};
  let requested = false;
  let child;
  return (active) => {
    if (requested === active) return;
    requested = active;
    if (!active) {
      const current = child;
      child = undefined;
      current?.stdin?.end();
      current?.kill();
      return;
    }
    try {
      const current = spawnProcess(command, args, {
        stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true,
      });
      child = current;
      const failed = () => {
        if (child !== current) return;
        child = undefined;
        report(new ChannelError('POWER_INHIBIT_UNAVAILABLE'));
      };
      current.once('error', failed);
      current.once('exit', failed);
      current.stdin?.on('error', failed);
      current.stdin?.unref?.();
      current.unref();
    } catch {
      report(new ChannelError('POWER_INHIBIT_UNAVAILABLE'));
    }
  };
}
