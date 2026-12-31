#!/usr/bin/env node
// 只读校验 AIHUB 产出的 format-1 索引；不生成、不托管、不安装。
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import {
  IndexFormatError,
  inspectMarketIndex,
  normalizeHostname,
  normalizeRegistryPrefix,
  parseMarketIndex,
} from './index-format.mjs';

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 15_000;

/** 校验已读取的文本；indexUrl 用于解析相对 icon。 */
export function validateIndexText(text, indexUrl, options = {}) {
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new IndexFormatError('$', `invalid JSON: ${error.message}`);
  }
  const index = parseMarketIndex(value, indexUrl, options);
  return {
    index,
    plugins: index.plugins.length,
    versions: index.plugins.reduce((total, plugin) => total + plugin.versions.length, 0),
  };
}

function splitList(values) {
  const items = [];
  for (const raw of values) {
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (trimmed !== '') items.push(trimmed);
    }
  }
  return items;
}

function parseArgs(argv) {
  const positionals = [];
  let base;
  let strictEnterprise = false;
  let allowRepository = false;
  const registries = [];
  const iconHosts = [];
  let hasIconAllowlist = false;
  const homepageHosts = [];
  let hasHomepageAllowlist = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const takeValue = () => {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`option ${arg} requires a value`);
      index += 1;
      return value;
    };
    if (arg === '--base') {
      base = takeValue();
    } else if (arg === '--strict-enterprise') {
      strictEnterprise = true;
    } else if (arg === '--allow-repository') {
      allowRepository = true;
    } else if (arg === '--registry-allowlist') {
      registries.push(takeValue());
    } else if (arg === '--icon-host-allowlist') {
      hasIconAllowlist = true;
      iconHosts.push(takeValue());
    } else if (arg === '--homepage-host-allowlist') {
      hasHomepageAllowlist = true;
      homepageHosts.push(takeValue());
    } else if (arg.startsWith('--')) {
      throw new Error(`unknown option: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }

  const source = positionals[0];
  if (!source || positionals.length > 1) {
    throw new Error('usage: node services/market-index/validate-index.mjs <url|file> [--base https://.../index.json] [--strict-enterprise --registry-allowlist <url1,url2> [--icon-host-allowlist <h1,h2>] [--homepage-host-allowlist <h1,h2>] [--allow-repository]]');
  }

  const options = {};
  // The allowlists only have meaning in strict mode; ignoring them would report a pass that checked nothing.
  if (!strictEnterprise && (registries.length + iconHosts.length + homepageHosts.length > 0 || allowRepository)) {
    throw new Error('--registry-allowlist, --icon-host-allowlist, --homepage-host-allowlist and --allow-repository require --strict-enterprise');
  }
  if (strictEnterprise) {
    const allowedRegistries = splitList(registries);
    if (allowedRegistries.length === 0) {
      throw new Error('--strict-enterprise requires a non-empty --registry-allowlist');
    }
    for (const entry of allowedRegistries) normalizeRegistryPrefix(entry);
    const parsedIconHosts = hasIconAllowlist ? splitList(iconHosts) : undefined;
    if (hasIconAllowlist && parsedIconHosts.length === 0) {
      throw new Error('--icon-host-allowlist must not be empty');
    }
    if (parsedIconHosts) {
      for (const entry of parsedIconHosts) normalizeHostname(entry);
    }
    const parsedHomepageHosts = hasHomepageAllowlist ? splitList(homepageHosts) : undefined;
    if (hasHomepageAllowlist && parsedHomepageHosts.length === 0) {
      throw new Error('--homepage-host-allowlist must not be empty');
    }
    if (parsedHomepageHosts) {
      for (const entry of parsedHomepageHosts) normalizeHostname(entry);
    }
    options.strictEnterprise = true;
    options.allowedRegistries = allowedRegistries;
    if (parsedIconHosts !== undefined) options.allowedIconHosts = parsedIconHosts;
    if (parsedHomepageHosts !== undefined) options.allowedHomepageHosts = parsedHomepageHosts;
    options.allowRepository = allowRepository;
  }
  return { source, base, options };
}

async function load(source, base) {
  if (/^https?:\/\//u.test(source)) {
    let response;
    try {
      response = await fetch(source, {
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: 'application/json' },
      });
    } catch (error) {
      throw new Error(`fetch failed: ${error.message}`);
    }
    if (!response.ok) throw new Error(`fetch failed: HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_BYTES) throw new Error(`index too large: ${bytes.byteLength} bytes`);
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), indexUrl: base ?? response.url ?? source };
  }

  const bytes = await readFile(source);
  if (bytes.byteLength > MAX_BYTES) throw new Error(`index too large: ${bytes.byteLength} bytes`);
  return { text: bytes.toString('utf8'), indexUrl: base ?? pathToFileURL(source).href };
}

async function main(argv) {
  let parsedArgs;
  try {
    parsedArgs = parseArgs(argv);
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  const { source, base, options } = parsedArgs;

  try {
    const { text, indexUrl } = await load(source, base);
    if (options.strictEnterprise) {
      let value;
      try {
        value = JSON.parse(text);
      } catch (error) {
        throw new IndexFormatError('$', `invalid JSON: ${error.message}`);
      }
      const { index, findings } = inspectMarketIndex(value, indexUrl, options);
      const warnings = findings.filter((item) => item.severity === 'warning');
      const errors = findings.filter((item) => item.severity === 'error');
      for (const warning of warnings) console.warn(`warning [${warning.code}]: ${warning.path} ${warning.message}`);
      if (errors.length > 0) {
        for (const error of errors) console.error(`invalid [${error.code}]: ${error.path} ${error.message}`);
        process.exit(1);
      }
      console.log(`ok: format=${index.format} plugins=${index.plugins.length} versions=${index.plugins.reduce((sum, entry) => sum + entry.versions.length, 0)} warnings=${warnings.length}`);
      for (const entry of index.plugins) {
        console.log(`- ${entry.name}: ${entry.versions.map((v) => v.version).join(', ')}`);
      }
      return;
    }
    const result = validateIndexText(text, indexUrl);
    console.log(`ok: format=${result.index.format} plugins=${result.plugins} versions=${result.versions}`);
    for (const plugin of result.index.plugins) {
      console.log(`- ${plugin.name}: ${plugin.versions.map((entry) => entry.version).join(', ')}`);
    }
  } catch (error) {
    if (error instanceof IndexFormatError) console.error(`invalid: ${error.path} ${error.reason}`);
    else console.error(`invalid: ${error.message}`);
    process.exit(1);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
