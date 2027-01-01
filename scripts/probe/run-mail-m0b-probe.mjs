#!/usr/bin/env node
/**
 * XiaoYuan Mail M0-B host capability, FTS5 trigram benchmark, and DSH slot
 * compatibility probe (CORP-DSH-DESIGN-040D / 040J / 040B and issue #1385).
 *
 * Strictly isolated: runs against an in-memory SQLite DB, read-only ASAR
 * inspection, and a temporary DSH_HOME cleaned up in `finally`.
 * Never touches user profiles or stores credentials.
 */
import { spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

export const MAIL_EXPECTED_SLOTS = Object.freeze([
  'sidebar.panellist',
  'sidebar.panellist.trailing',
  'settings.section',
  'settings.section.icon',
  'conversation.input.left',
  'conversation.input.dock',
  'conversation.composer.dock',
  'conversation.user.text.node',
  'userText',
  'conversation.session.header.utilities',
  'conversation.chat.assistant-actions',
  'shell.overlay',
  'sidebar.right.pane.tab',
  'sidebar.right.pane.tab.title',
  'sidebarRightTabs',
  'tool.call.toolview',
  'presentationMeta',
  'conversation.chat.turnTail',
  'uiConversation',
  'uiWorkspace',
  'inputTriggers',
  'commandUi',
  'contextMenus',
  'shortcuts',
  'requestDraftInitialization',
  'captureInsertion',
  'selectPanel',
]);

export const MAIL_OPTIONAL_SLOTS = Object.freeze([
  'conversation.input.reference.icon',
]);

export const MAIL_EXPECTED_SCHEDULE_METHODS = Object.freeze([
  'create',
  'list',
  'view',
  'edit',
  'run',
  'history',
]);

/**
 * Benchmark `node:sqlite` FTS5 `trigram` indexing and CJK/ASCII phrase lookups.
 */
export function runFts5TrigramBenchmark({ docCount = 5000 } = {}) {
  const safeCount = Math.max(10, Math.min(50_000, Math.trunc(Number(docCount) || 5000)));
  const db = new DatabaseSync(':memory:');
  try {
    const compileOptions = db.prepare('PRAGMA compile_options')
      .all()
      .map((row) => String(Object.values(row)[0] ?? ''))
      .filter((opt) => /FTS/i.test(opt));
    const hasFts5 = compileOptions.some((opt) => opt.includes('ENABLE_FTS5'));
    if (!hasFts5) {
      return {
        ok: false,
        runtime: `node-${process.version}`,
        compileOptions,
        docCount: safeCount,
        reason: 'ENABLE_FTS5 missing',
      };
    }

    db.exec(
      'CREATE VIRTUAL TABLE mail_message_fts USING fts5('
      + 'account_id UNINDEXED, message_id UNINDEXED, subject, from_name, from_addr, snippet, body_text, '
      + 'tokenize="trigram")',
    );
    const insert = db.prepare('INSERT INTO mail_message_fts VALUES (?, ?, ?, ?, ?, ?, ?)');
    const exampleDomain = 'corp.example';
    const targetSeq = Math.min(250, Math.floor((safeCount - 1) / 250) * 250);
    const asciiTarget = `REQ-2026-${String(targetSeq).padStart(4, '0')}`;

    const t0 = performance.now();
    db.exec('BEGIN');
    for (let i = 0; i < safeCount; i += 1) {
      const tag = i % 250 === 0
        ? '季度预算审批通知'
        : (i % 100 === 0 ? '系统架构评审报告' : '日常工作周报同步');
      const sender = `u${i % 50}@${exampleDomain}`;
      insert.run(
        'acc_probe',
        `m_${i}`,
        `${tag} #${i}`,
        `同事${i % 50}`,
        sender,
        `摘要片段 ${tag} 编号 ${i}`,
        `请于本周五前核对并反馈相关材料，项目单号 REQ-2026-${String(i).padStart(4, '0')}，附带说明文档。`,
      );
    }
    db.exec('COMMIT');
    const indexMs = Number((performance.now() - t0).toFixed(2));

    const zhStart = performance.now();
    const zhHits = db.prepare(
      'SELECT message_id FROM mail_message_fts WHERE account_id = ? AND mail_message_fts MATCH ? LIMIT 20',
    ).all('acc_probe', '"预算审批"');
    const zhMs = Number((performance.now() - zhStart).toFixed(2));

    const asciiStart = performance.now();
    const asciiHits = db.prepare(
      'SELECT message_id FROM mail_message_fts WHERE account_id = ? AND mail_message_fts MATCH ? LIMIT 20',
    ).all('acc_probe', `"${asciiTarget}"`);
    const asciiMs = Number((performance.now() - asciiStart).toFixed(2));

    const ok = hasFts5 && zhHits.length > 0 && asciiHits.length > 0;
    return {
      ok,
      runtime: process.versions.electron
        ? `electron-${process.versions.electron}/node-${process.version}`
        : `node-${process.version}`,
      compileOptions,
      docCount: safeCount,
      indexMs,
      zhQuery: { term: '预算审批', hits: zhHits.length, ms: zhMs },
      asciiQuery: { term: asciiTarget, hits: asciiHits.length, ms: asciiMs },
    };
  } finally {
    db.close();
  }
}

/**
 * Open a read-only handle over an Electron `app.asar` archive header.
 */
export function readAsarIndex(asarPath) {
  const fd = openSync(asarPath, 'r');
  let closed = false;
  try {
    const hdr = Buffer.alloc(16);
    const hdrRead = readSync(fd, hdr, 0, 16, 0);
    if (hdrRead < 16) throw new Error('Invalid ASAR header');
    const headerSize = hdr.readUInt32LE(4);
    const jsonLen = hdr.readUInt32LE(12);
    if (jsonLen <= 0 || jsonLen > 64 * 1024 * 1024) {
      throw new Error('Invalid ASAR header JSON length');
    }
    const jsonBuf = Buffer.alloc(jsonLen);
    readSync(fd, jsonBuf, 0, jsonLen, 16);
    const tree = JSON.parse(jsonBuf.toString('utf8'));
    const dataOffset = 8 + headerSize;

    const getNode = (rel) => {
      let cur = tree;
      for (const part of String(rel).split('/').filter(Boolean)) {
        cur = cur?.files?.[part];
        if (!cur) return null;
      }
      return cur;
    };

    const readText = (rel) => {
      const node = getNode(rel);
      if (!node || node.files || node.unpacked || !Number.isFinite(node.size)) return null;
      const out = Buffer.alloc(node.size);
      readSync(fd, out, 0, node.size, dataOffset + Number(node.offset));
      return out.toString('utf8');
    };

    const listDir = (rel) => {
      const node = getNode(rel);
      return node?.files ? Object.keys(node.files).sort() : [];
    };

    const listFiles = (rel) => {
      const results = [];
      const walk = (node, prefix) => {
        if (!node) return;
        if (!node.files) {
          results.push(prefix);
          return;
        }
        for (const [name, child] of Object.entries(node.files)) {
          walk(child, prefix ? `${prefix}/${name}` : name);
        }
      };
      walk(getNode(rel), rel);
      return results.sort();
    };

    const close = () => {
      if (!closed) {
        closed = true;
        closeSync(fd);
      }
    };

    return { getNode, readText, listDir, listFiles, close };
  } catch (err) {
    if (!closed) closeSync(fd);
    throw err;
  }
}

function readPackageVersion(asar, pkgName) {
  const raw = asar.readText(`dsh/node_modules/@deepseek-ai/${pkgName}/package.json`);
  if (!raw) return null;
  try {
    return JSON.parse(raw).version ?? null;
  } catch {
    return null;
  }
}

/**
 * Inspect an `app.asar` archive for XiaoYuan Mail host service availability,
 * slot compatibility, outer web-server CSP headers, and OS notification services.
 */
export function inspectAsarMailCompatibility(asarPath) {
  const asar = readAsarIndex(asarPath);
  try {
    const scopeDir = 'dsh/node_modules/@deepseek-ai';
    const allPkgs = asar.listDir(scopeDir);
    const hasSchedule = allPkgs.includes('dsh-schedule');
    const hasLlm = allPkgs.includes('dsh-llm');
    const hasWebServer = allPkgs.includes('dsh-web-server');
    const dshVersion = readPackageVersion(asar, 'dsh')
      ?? readPackageVersion(asar, 'dsh-schedule')
      ?? readPackageVersion(asar, 'dsh-llm');

    const slotHits = Object.fromEntries(MAIL_EXPECTED_SLOTS.map((slot) => [slot, []]));
    const optionalSlotHits = Object.fromEntries(MAIL_OPTIONAL_SLOTS.map((slot) => [slot, []]));
    const notificationPackages = [];

    for (const pkg of allPkgs) {
      if (!/(?:client-|tools|schedule|desktop|chat|settings|conversation|sidebar|layout|notif|electron)/.test(pkg)) {
        continue;
      }
      const libFiles = asar.listFiles(`${scopeDir}/${pkg}/lib`);
      for (const file of libFiles) {
        if (!file.endsWith('.js') && !file.endsWith('.d.ts')) continue;
        const text = asar.readText(file);
        if (!text) continue;
        for (const slot of MAIL_EXPECTED_SLOTS) {
          if (text.includes(slot) && !slotHits[slot].includes(pkg)) {
            slotHits[slot].push(pkg);
          }
        }
        for (const slot of MAIL_OPTIONAL_SLOTS) {
          if (text.includes(slot) && !optionalSlotHits[slot].includes(pkg)) {
            optionalSlotHits[slot].push(pkg);
          }
        }
        if (/(?:new Notification\b|showNotification\b)/.test(text) && !notificationPackages.includes(pkg)) {
          notificationPackages.push(pkg);
        }
      }
    }

    const missingSlots = MAIL_EXPECTED_SLOTS.filter((slot) => slotHits[slot].length === 0);
    const optionalMissingSlots = MAIL_OPTIONAL_SLOTS.filter((slot) => optionalSlotHits[slot].length === 0);
    const webServerSrc = hasWebServer
      ? (asar.readText(`${scopeDir}/dsh-web-server/lib/index.js`) ?? '')
      : '';
    const webServerHasCsp = /content-security-policy/i.test(webServerSrc);

    const ok = hasSchedule && hasLlm && missingSlots.length === 0;
    return {
      ok,
      dshVersion,
      services: {
        schedule: { present: hasSchedule, version: readPackageVersion(asar, 'dsh-schedule') },
        llm: { present: hasLlm, version: readPackageVersion(asar, 'dsh-llm') },
        webServer: { present: hasWebServer, version: readPackageVersion(asar, 'dsh-web-server'), hasCspHeader: webServerHasCsp },
      },
      notificationServicePresent: notificationPackages.length > 0,
      notificationPackages,
      expectedSlotCount: MAIL_EXPECTED_SLOTS.length,
      missingSlots,
      slotHits,
      optionalSlotHits,
      optionalMissingSlots,
    };
  } finally {
    asar.close();
  }
}

/**
 * Generate a temporary Cordis probe plugin that validates `ctx.schedule` CRUD
 * with optimistic locking (`expectedUpdatedAt`) and `new_once` session targets.
 */
export function buildScheduleProbePluginSource() {
  return [
    "import { writeFileSync } from 'node:fs';",
    "export const name = 'mail-m0b-probe';",
    'export function apply(ctx) {',
    '  const outPath = process.env.MAIL_PROBE_OUT;',
    "  const expectedMethods = ['create', 'list', 'view', 'edit', 'run', 'history'];",
    '  const result = { ok: false, services: {}, scheduleCrud: null, error: null };',
    '  let finished = false;',
    '  const finish = () => {',
    '    if (finished) return;',
    '    finished = true;',
    '    writeFileSync(outPath, JSON.stringify(result, null, 2));',
    '  };',
    "  ctx.inject(['schedule', 'sessionController'], async (scope) => {",
    '    try {',
    '      const sched = scope.schedule;',
    "      const methods = expectedMethods.filter((m) => typeof sched?.[m] === 'function');",
    '      result.services = {',
    '        schedule: methods,',
    '        sessionController: Boolean(scope.sessionController),',
    "        llm: Boolean(ctx.get?.('llm')),",
    "        tools: Boolean(ctx.get?.('tools')),",
    "        skills: Boolean(ctx.get?.('skills')),",
    "        webServer: Boolean(ctx.get?.('webServer')),",
    '      };',
    '      const created = await sched.create({',
    "        title: '小原邮件每日晨报（M0-B 探针）',",
    "        prompt: '请调用只读工具 forge_mail_query（view=\"briefing\"）读取今日最新邮件晨报并呈现摘要卡片。',",
    "        timing: { kind: 'weekly', weekly: { time: '08:30:00', time_zone: 'Asia/Shanghai', weekdays: [1, 2, 3, 4, 5] } },",
    "        target: { kind: 'new_once' },",
    '      });',
    '      const viewed = await sched.view({ id: created.id });',
    '      const paused = await sched.edit({',
    '        id: created.id,',
    "        action: 'update',",
    '        expectedUpdatedAt: created.updatedAt,',
    "        patch: { active: false, timing: { kind: 'daily', daily: { time: '09:00:00', time_zone: 'Asia/Shanghai' } } },",
    '      });',
    '      const deleted = await sched.edit({',
    '        id: created.id,',
    "        action: 'delete',",
    '        expectedUpdatedAt: paused.updatedAt,',
    '      });',
    '      const after = await sched.view({ id: created.id });',
    '      result.scheduleCrud = {',
    '        createdKind: created.kind,',
    '        createdWeekdays: created.weekdays,',
    '        createdTimeZone: created.timeZone,',
    '        createdTargetKind: created.target?.kind,',
    '        reservedSessionIdPresent: Boolean(created.target?.sessionId),',
    '        viewedStatus: viewed.status,',
    '        pausedStatus: paused.status,',
    '        pausedKind: paused.kind,',
    '        pausedTime: paused.time,',
    '        deletedOk: !deleted.code,',
    '        afterDeleteCode: after.code ?? null,',
    '      };',
    '      result.ok = methods.length === expectedMethods.length',
    "        && created.kind === 'weekly'",
    "        && created.timeZone === 'Asia/Shanghai'",
    "        && created.target?.kind === 'new_once'",
    '        && Boolean(created.target?.sessionId)',
    "        && viewed.status === 'active'",
    "        && paused.status === 'paused'",
    "        && paused.kind === 'daily'",
    '        && !deleted.code',
    "        && after.code === 'schedule_not_found';",
    '    } catch (err) {',
    '      result.error = { name: err?.name ?? null, code: err?.code ?? null, message: String(err?.message ?? err) };',
    '    } finally {',
    '      finish();',
    '    }',
    '  });',
    '  setTimeout(() => {',
    '    if (!finished) {',
    "      result.error = { message: 'timeout waiting for schedule+sessionController' };",
    '      finish();',
    '    }',
    '  }, 15000);',
    '}',
    '',
  ].join('\n');
}

function resolveAppBinaries(appPath) {
  const macOsBin = join(appPath, 'Contents', 'MacOS');
  const resources = join(appPath, 'Contents', 'Resources');
  const asarPath = join(resources, 'app.asar');
  const embeddedCli = join(asarPath, 'src', 'embedded-cli.mjs');
  const candidate = join(macOsBin, 'heluo-forge-enterprise');
  return { electronBin: candidate, asarPath, embeddedCli };
}

/**
 * Run the live `ctx.schedule` CRUD probe inside a throwaway `DSH_HOME`.
 */
export function runLiveScheduleProbe({
  dshBin = null,
  appPath = null,
  profile = 'web',
  timeoutMs = 25_000,
} = {}) {
  return new Promise((resolvePromise) => {
    const tmp = mkdtempSync(join(tmpdir(), 'forge-mail-m0b-'));
    const pluginPath = join(tmp, 'probe-plugin.mjs');
    const patchPath = join(tmp, 'probe.patch.yml');
    const outPath = join(tmp, 'out.json');
    const dshHome = join(tmp, 'dsh-home');

    writeFileSync(pluginPath, buildScheduleProbePluginSource(), 'utf8');
    writeFileSync(patchPath, [
      '- insert:',
      '    - id: mail-m0b-probe',
      `      name: '${pathToFileURL(pluginPath).href}'`,
      '- id: storage-json',
      '  config:',
      `    root: '${join(tmp, 'storages')}'`,
      '- id: session-persistence-jsonl',
      '  config:',
      `    root: '${join(tmp, 'sessions')}'`,
      '',
    ].join('\n'), 'utf8');

    let command;
    let args;
    const env = { ...process.env, DSH_HOME: dshHome, MAIL_PROBE_OUT: outPath };
    if (appPath) {
      const { electronBin, embeddedCli } = resolveAppBinaries(appPath);
      command = electronBin;
      args = [embeddedCli, '--profile', profile, '--patch', patchPath];
      env.ELECTRON_RUN_AS_NODE = '1';
    } else if (dshBin) {
      command = dshBin;
      args = ['--profile', profile, '--patch', patchPath];
    } else {
      rmSync(tmp, { recursive: true, force: true });
      resolvePromise({ ok: false, error: { message: 'Either dshBin or appPath is required' } });
      return;
    }
    if (profile === 'web') args.push('--port', '0', '--no-open');

    const child = spawn(command, args, { cwd: tmp, stdio: ['pipe', 'pipe', 'pipe'], env });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });

    let settled = false;
    let pollTimer = null;
    let killTimer = null;
    let forceKillTimer = null;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      if (pollTimer) clearInterval(pollTimer);
      if (killTimer) clearTimeout(killTimer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      rmSync(tmp, { recursive: true, force: true });
      resolvePromise(payload);
    };

    pollTimer = setInterval(() => {
      if (!existsSync(outPath)) return;
      clearInterval(pollTimer);
      pollTimer = null;
      try { child.stdin.end(); } catch { /* ignore */ }
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      forceKillTimer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }, 2000);
    }, 200);

    killTimer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs);

    child.on('error', (err) => {
      finish({ ok: false, profile, error: { name: err.name, message: err.message } });
    });

    child.on('exit', (code) => {
      if (existsSync(outPath)) {
        try {
          const parsed = JSON.parse(readFileSync(outPath, 'utf8'));
          finish({ profile, ...parsed });
          return;
        } catch (err) {
          finish({ ok: false, profile, error: { message: `Invalid probe JSON: ${err.message}` } });
          return;
        }
      }
      finish({
        ok: false,
        profile,
        error: { message: `Probe exited without output (code=${code})`, stderrTail: stderr.slice(-400) },
      });
    });
  });
}

function parseArgs(argv) {
  const opts = { fts5: true, docCount: 5000, dshBin: null, appPath: null, profile: 'web', json: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--fts5') opts.fts5 = true;
    else if (arg === '--no-fts5') opts.fts5 = false;
    else if (arg === '--docs') opts.docCount = Number(argv[++i]);
    else if (arg === '--dsh') opts.dshBin = argv[++i] ?? null;
    else if (arg === '--app') opts.appPath = argv[++i] ?? null;
    else if (arg === '--profile') opts.profile = argv[++i] ?? 'web';
    else throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

export function resolveDshAsarPath(dshBin) {
  let resolved = resolve(dshBin);
  try {
    resolved = realpathSync(resolved);
  } catch {
    // Keep lexical path when target does not exist.
  }
  const normalized = resolved.replaceAll('\\', '/');
  const marker = '/Contents/Resources/';
  const idx = normalized.indexOf(marker);
  if (idx < 0) return null;
  const candidate = `${normalized.slice(0, idx + marker.length)}app.asar`;
  return existsSync(candidate) ? candidate : null;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log(
      'Usage: node scripts/probe/run-mail-m0b-probe.mjs [--fts5|--no-fts5] [--docs N] [--app <app>] [--dsh <bin>] [--profile web|sdk] [--json]',
    );
    return 0;
  }

  const report = { ok: true, fts5: null, asar: null, liveSchedule: null };
  if (opts.fts5) {
    report.fts5 = runFts5TrigramBenchmark({ docCount: opts.docCount });
    if (!report.fts5.ok) report.ok = false;
  }

  let asarPath = null;
  if (opts.appPath) {
    const info = resolveAppBinaries(resolve(opts.appPath));
    if (existsSync(info.asarPath)) asarPath = info.asarPath;
  } else if (opts.dshBin) {
    asarPath = resolveDshAsarPath(opts.dshBin);
  }

  if (asarPath) {
    report.asar = inspectAsarMailCompatibility(asarPath);
    if (!report.asar.ok) report.ok = false;
  }

  if (opts.appPath || opts.dshBin) {
    report.liveSchedule = await runLiveScheduleProbe({
      appPath: opts.appPath ? resolve(opts.appPath) : null,
      dshBin: opts.dshBin ? resolve(opts.dshBin) : null,
      profile: opts.profile,
    });
    if (!report.liveSchedule.ok) report.ok = false;
  }

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`mail-m0b-probe: ${report.ok ? 'ok' : 'failed'}`);
    if (report.fts5) {
      console.log(`  fts5: ${report.fts5.runtime} docs=${report.fts5.docCount} indexMs=${report.fts5.indexMs} zh=${report.fts5.zhQuery?.hits}/${report.fts5.zhQuery?.ms}ms ascii=${report.fts5.asciiQuery?.hits}/${report.fts5.asciiQuery?.ms}ms`);
    }
    if (report.asar) {
      console.log(`  asar: version=${report.asar.dshVersion} missingSlots=${report.asar.missingSlots.length} webServerCsp=${report.asar.services.webServer.hasCspHeader} notify=${report.asar.notificationServicePresent}`);
    }
    if (report.liveSchedule) {
      console.log(`  schedule(${report.liveSchedule.profile}): ok=${report.liveSchedule.ok} error=${report.liveSchedule.error?.message ?? 'none'}`);
    }
  }
  return report.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (err) => {
      console.error(`mail-m0b-probe: ${err?.message ?? err}`);
      process.exitCode = 1;
    },
  );
}
