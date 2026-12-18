/**
 * The machine facts that explain how long a Windows installation took: the
 * install drive's media type and the antivirus products registered with the
 * operating system. The probe is best effort and runs beside the first run,
 * after the window exists, not on the way to the window; only controlled
 * values reach the log. A drive whose disk cannot be named is `unknown`, never
 * another disk's media type.
 */
import { runCommand } from './process.mjs';

const PROBE_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '$utf8 = New-Object System.Text.UTF8Encoding($false)',
  '[Console]::OutputEncoding = $utf8',
  '$OutputEncoding = $utf8',
  '$drive = $env:HELUO_INSTALL_DRIVE',
  "$disk = ''",
  "if ($drive -match '^([A-Za-z]):$') { $letter = $Matches[1]; $part = Get-CimInstance -Namespace root/Microsoft/Windows/Storage -ClassName MSFT_Partition | Where-Object { [string]$_.DriveLetter -eq $letter } | Select-Object -First 1; if ($part) { $pd = Get-CimInstance -Namespace root/Microsoft/Windows/Storage -ClassName MSFT_PhysicalDisk | Where-Object { [string]$_.DeviceId -eq [string]$part.DiskNumber } | Select-Object -First 1; if ($pd) { $disk = [string]$pd.MediaType; if (-not $disk -or $disk -eq '0' -or $disk -eq 'Unspecified') { if ($pd.SpindleSpeed -eq 0) { $disk = 'SSD' } elseif ($pd.SpindleSpeed -gt 0) { $disk = 'HDD' } } } }; if (-not $disk -or $disk -eq '0' -or $disk -eq 'Unspecified') { $disk = (Get-Partition -DriveLetter $letter | Get-Disk | ForEach-Object { Get-PhysicalDisk -DeviceNumber $_.Number } | Select-Object -First 1 -ExpandProperty MediaType) } }",
  '$av = @(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct | Select-Object -ExpandProperty displayName)',
  '[pscustomobject]@{ disk = [string]$disk; antivirus = @($av) } | ConvertTo-Json -Compress',
].join('; ');

const diskType = (value) => {
  if (typeof value === 'number') {
    if (value === 4 || value === 5) return 'ssd';
    if (value === 3) return 'hdd';
    return 'unknown';
  }
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (text === '4' || text === '5' || text.includes('ssd') || text.includes('nvme')) return 'ssd';
  if (text === '3' || text.includes('hdd') || text.includes('hard disk')) return 'hdd';
  return 'unknown';
};

const antivirusNames = (value) => {
  const raw = Array.isArray(value) ? value : typeof value === 'string' && value !== '' ? [value] : [];
  const seen = new Set();
  const names = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const cleaned = item.replace(/\s+/gu, ' ').trim().slice(0, 60);
    if (cleaned === '' || seen.has(cleaned)) continue;
    seen.add(cleaned);
    names.push(cleaned);
    if (names.length >= 4) break;
  }
  return names;
};

/**
 * Read the install disk type and antivirus names on Windows, or null on other
 * platforms. A failed probe is reported as an unknown disk and no antivirus
 * names, never as a failure of the application.
 *
 * @param {{platform?: string, drive?: string, run?: typeof runCommand, timeoutMs?: number, env?: object}} [options]
 * @returns {Promise<{disk: 'ssd'|'hdd'|'unknown', antivirus: string[]}|null>}
 */
export async function probeInstallEnvironment({ platform = process.platform, drive = '', run = runCommand, timeoutMs = 8000, env = process.env } = {}) {
  if (platform !== 'win32') return null;
  const result = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PROBE_SCRIPT], {
    timeout: timeoutMs,
    windowsHide: true,
    env: { ...env, HELUO_INSTALL_DRIVE: typeof drive === 'string' ? drive : '' },
  });
  if (result?.code !== 0) return { disk: 'unknown', antivirus: [] };
  try {
    const parsed = JSON.parse(String(result.stdout ?? '').trim());
    return { disk: diskType(parsed?.disk), antivirus: antivirusNames(parsed?.antivirus) };
  } catch {
    return { disk: 'unknown', antivirus: [] };
  }
}
