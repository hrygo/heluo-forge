import assert from 'node:assert/strict';
import test from 'node:test';

import { probeInstallEnvironment } from '../src/install-environment.mjs';

test('安装环境探测：只在 Windows 运行，经无壳 PowerShell 读取磁盘类型与杀软产品并清洗结果（正反向）', async () => {
  let calls = 0;
  const nonWindows = await probeInstallEnvironment({ platform: 'darwin', run: async () => { calls += 1; return { code: 0, stdout: '{}' }; } });
  assert.equal(nonWindows, null);
  assert.equal(calls, 0);

  const seen = [];
  const run = async (command, args, options) => {
    seen.push({ command, args, options });
    return { code: 0, stdout: JSON.stringify({ disk: 'SSD', antivirus: ['Windows Defender', '  Corp  AV \n', 42, ''] }) };
  };
  const found = await probeInstallEnvironment({ platform: 'win32', drive: 'D:', run, env: { PATH: 'C:\\Windows' }, timeoutMs: 1234 });
  assert.deepEqual(found, { disk: 'ssd', antivirus: ['Windows Defender', 'Corp AV'] });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].command, 'powershell.exe');
  assert.ok(seen[0].args.includes('-NoProfile') && seen[0].args.includes('-NonInteractive'));
  assert.equal(seen[0].options.timeout, 1234);
  assert.equal(seen[0].options.windowsHide, true);
  assert.equal(seen[0].options.env.HELUO_INSTALL_DRIVE, 'D:');
  assert.equal(seen[0].options.env.PATH, 'C:\\Windows');
  const script = seen[0].args[seen[0].args.length - 1];
  assert.match(script, /Get-Partition -DriveLetter \$letter/u, 'reads the disk that carries the install drive');
  assert.match(script, /MSFT_Partition/u, 'falls back to the storage partition associated with the same drive letter');
  assert.match(script, /MSFT_PhysicalDisk/u, 'queries physical disk metadata for MediaType and SpindleSpeed');
  assert.match(script, /SpindleSpeed/u, 'falls back to SpindleSpeed when MediaType is unspecified');
  assert.match(script, /\[Console\]::OutputEncoding = \$utf8/u, 'forces UTF-8 output for non-ASCII antivirus product names');
  assert.ok(script.includes('Get-PhysicalDisk -DeviceNumber $_.Number'), 'the fallback maps the drive letter to its own partition disk, never an arbitrary disk');
  assert.equal(script.includes('Get-PhysicalDisk |'), false, 'no arbitrary first-disk fallback');

  for (const [output, expected] of [
    [{ disk: 'HDD', antivirus: 'One Product' }, { disk: 'hdd', antivirus: ['One Product'] }],
    [{ disk: 4, antivirus: ['Windows Defender', 'Corp AV', 'Windows Defender', 'Corp AV', 'Third AV'] }, { disk: 'ssd', antivirus: ['Windows Defender', 'Corp AV', 'Third AV'] }],
    [{ disk: 5, antivirus: [] }, { disk: 'ssd', antivirus: [] }],
    [{ disk: 3, antivirus: [] }, { disk: 'hdd', antivirus: [] }],
    [{ disk: '4', antivirus: [] }, { disk: 'ssd', antivirus: [] }],
    [{ disk: '3', antivirus: [] }, { disk: 'hdd', antivirus: [] }],
    [{ disk: '0', antivirus: [] }, { disk: 'unknown', antivirus: [] }],
    [{ disk: 'Unspecified', antivirus: [] }, { disk: 'unknown', antivirus: [] }],
    [{ disk: 'NVMe', antivirus: ['1', '2', '3', '4', '5'] }, { disk: 'ssd', antivirus: ['1', '2', '3', '4'] }],
  ]) {
    const result = await probeInstallEnvironment({ platform: 'win32', run: async () => ({ code: 0, stdout: JSON.stringify(output) }) });
    assert.deepEqual(result, expected);
  }
  assert.deepEqual(
    await probeInstallEnvironment({ platform: 'win32', run: async () => ({ code: 1, stdout: '' }) }),
    { disk: 'unknown', antivirus: [] },
  );
  assert.deepEqual(
    await probeInstallEnvironment({ platform: 'win32', run: async () => ({ code: 0, stdout: 'not json' }) }),
    { disk: 'unknown', antivirus: [] },
  );
});
