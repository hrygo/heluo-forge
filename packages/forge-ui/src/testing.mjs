import assert from 'node:assert/strict';
import { DEPRECATED_DSW_TOKENS, DSH_PALETTES, LIVE_DSW_TOKENS } from './tokens.mjs';

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function stripAtBlocks(css, headerPredicate) {
  let out = '';
  let i = 0;
  while (i < css.length) {
    if (css[i] === '@') {
      const braceIdx = css.indexOf('{', i);
      const semiIdx = css.indexOf(';', i);
      if (braceIdx !== -1 && (semiIdx === -1 || braceIdx < semiIdx)) {
        const header = css.slice(i, braceIdx).trim();
        let depth = 1;
        let end = braceIdx + 1;
        while (end < css.length && depth > 0) {
          if (css[end] === '{') depth += 1;
          else if (css[end] === '}') depth -= 1;
          end += 1;
        }
        if (!headerPredicate(header, css.slice(braceIdx + 1, end - 1))) {
          out += css.slice(i, end);
        }
        i = end;
        continue;
      }
    }
    out += css[i];
    i += 1;
  }
  return out;
}

function collectAtBlocks(css, headerPredicate) {
  const blocks = [];
  let i = 0;
  while (i < css.length) {
    if (css[i] === '@') {
      const braceIdx = css.indexOf('{', i);
      const semiIdx = css.indexOf(';', i);
      if (braceIdx !== -1 && (semiIdx === -1 || braceIdx < semiIdx)) {
        const header = css.slice(i, braceIdx).trim();
        let depth = 1;
        let end = braceIdx + 1;
        while (end < css.length && depth > 0) {
          if (css[end] === '{') depth += 1;
          else if (css[end] === '}') depth -= 1;
          end += 1;
        }
        const body = css.slice(braceIdx + 1, end - 1);
        if (headerPredicate(header, body)) {
          blocks.push({ header, body });
        }
        i = end;
        continue;
      }
    }
    i += 1;
  }
  return blocks;
}

function splitTopLevelCommas(input) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(input.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(input.slice(start).trim());
  return parts;
}

function parseColorMixArgs(expr) {
  const trimmed = expr.trim();
  if (!trimmed.toLowerCase().startsWith('color-mix(') || !trimmed.endsWith(')')) return null;
  const inner = trimmed.slice('color-mix('.length, -1);
  const parts = splitTopLevelCommas(inner);
  if (parts.length !== 3 || parts[0].toLowerCase() !== 'in srgb') return null;
  const parseStop = (stop) => {
    const m = /^(.*?)(?:\s+(\d+(?:\.\d+)?)%)?$/.exec(stop.trim());
    if (!m) throw new Error(`invalid color-mix stop: ${stop}`);
    return { color: m[1].trim(), weight: m[2] === undefined ? null : Number(m[2]) / 100 };
  };
  const left = parseStop(parts[1]);
  const right = parseStop(parts[2]);
  const p1 = left.weight ?? (right.weight !== null ? 1 - right.weight : 0.5);
  const p2 = right.weight ?? 1 - p1;
  return { c1: left.color, p1, c2: right.color, p2 };
}

function compositeOver(fg, bg) {
  const a = fg[3];
  const outA = a + bg[3] * (1 - a);
  if (outA === 0) return [0, 0, 0, 0];
  return [
    (fg[0] * a + bg[0] * bg[3] * (1 - a)) / outA,
    (fg[1] * a + bg[1] * bg[3] * (1 - a)) / outA,
    (fg[2] * a + bg[2] * bg[3] * (1 - a)) / outA,
    outA,
  ];
}

function relativeLuminance(rgba) {
  const [r, g, b] = [rgba[0], rgba[1], rgba[2]].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(fg, bg) {
  const opaqueFg = fg[3] < 1 ? compositeOver(fg, bg) : fg;
  const l1 = relativeLuminance(opaqueFg);
  const l2 = relativeLuminance(bg);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Parse custom property aliases from CSS. By default excludes `@media` override
 * blocks (e.g. `max-resolution: 1.5dppx` or `prefers-reduced-motion: reduce`) so
 * base theme contrast evaluation is not clobbered by media fallbacks.
 */
export function parseCssAliases(css, prefixPattern = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gu, options = {}) {
  const stripped = stripCssComments(css);
  const source = options.includeMediaOverrides
    ? stripped
    : stripAtBlocks(stripped, (header) => /^@media\b/i.test(header));
  const map = new Map();
  for (const m of source.matchAll(prefixPattern)) {
    map.set(m[1], m[2].trim());
  }
  return map;
}

export function resolveColorExpression(expr, palette, aliases, depth = 0) {
  assert.ok(depth < 16, `cyclic token reference: ${expr}`);
  const trimmed = expr.trim();
  if (trimmed === 'transparent') return [0, 0, 0, 0];
  const varMatch = /^var\(\s*(--[a-z0-9-]+)(?:\s*,\s*(.+))?\s*\)$/u.exec(trimmed);
  if (varMatch) {
    const key = varMatch[1];
    if (palette[key]) return [...palette[key]];
    if (aliases.has(key)) return resolveColorExpression(aliases.get(key), palette, aliases, depth + 1);
    if (varMatch[2]) return resolveColorExpression(varMatch[2], palette, aliases, depth + 1);
    throw new Error(`unknown token in color expression: ${key}`);
  }
  const mix = parseColorMixArgs(trimmed);
  if (mix) {
    const c1 = resolveColorExpression(mix.c1, palette, aliases, depth + 1);
    const c2 = resolveColorExpression(mix.c2, palette, aliases, depth + 1);
    const total = mix.p1 + mix.p2;
    const w1 = total === 0 ? 0.5 : mix.p1 / total;
    const w2 = total === 0 ? 0.5 : mix.p2 / total;
    const alpha = c1[3] * w1 + c2[3] * w2;
    if (alpha === 0) return [0, 0, 0, 0];
    return [
      (c1[0] * c1[3] * w1 + c2[0] * c2[3] * w2) / alpha,
      (c1[1] * c1[3] * w1 + c2[1] * c2[3] * w2) / alpha,
      (c1[2] * c1[3] * w1 + c2[2] * c2[3] * w2) / alpha,
      alpha,
    ];
  }
  throw new Error(`unsupported color expression: ${trimmed}`);
}

/** Guard 1: Verify only live DSH tokens are referenced and no deprecated/static token appears. */
export function assertLiveDswTokens(css, options = {}) {
  const clean = stripCssComments(css);
  const allow = new Set([...LIVE_DSW_TOKENS, ...(options.allow ?? [])]);
  const referenced = new Set([...clean.matchAll(/var\(\s*(--(?:dsw|ds|dsh)-[a-z0-9-]+)/gu)].map((m) => m[1]));
  const staticTokens = [...clean.matchAll(/--dsw-static-[a-z0-9-]+/gu)].map((m) => m[0]);
  assert.deepEqual(staticTokens, [], `deprecated --dsw-static-* token(s) referenced: ${staticTokens.join(', ')}`);
  const unknown = [...referenced].filter((token) => !allow.has(token)).sort();
  assert.deepEqual(unknown, [], `unknown or non-live DSH token(s): ${unknown.join(', ')}`);
  for (const deprecated of DEPRECATED_DSW_TOKENS) {
    assert.equal(clean.includes(deprecated), false, `deprecated/invented token referenced: ${deprecated}`);
  }
  if (options.privatePrefix) {
    const escaped = options.privatePrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/^-+/, '');
    const defined = new Set([...clean.matchAll(new RegExp(`(--${escaped}-[a-z0-9-]*)\\s*:`, 'gu'))].map((m) => m[1]));
    const used = new Set([...clean.matchAll(new RegExp(`var\\(\\s*(--${escaped}-[a-z0-9-]*)`, 'gu'))].map((m) => m[1]));
    const missing = [...used].filter((t) => !defined.has(t)).sort();
    assert.deepEqual(missing, [], `undefined private CSS alias(es): ${missing.join(', ')}`);
  }
  return referenced;
}

/** Guard 2: Reject bare hex, rgb/rgba, and hsl/hsla literals outside allowlisted blocks. */
export function assertZeroBareColors(css, options = {}) {
  let clean = stripCssComments(css);
  for (const pattern of options.allowPatterns ?? []) {
    clean = clean.replace(pattern, '');
  }
  const hexMatches = clean.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
  const fnMatches = clean.match(/\b(?:rgba?|hsla?)\s*\(/gi) ?? [];
  assert.deepEqual([...hexMatches, ...fnMatches], [], `bare color literal(s) found: ${[...hexMatches, ...fnMatches].join(', ')}`);
}

/** Guard 3: Verify dual-theme WCAG 2.1 contrast and light-mode surface separation. */
export function assertDualThemeWcagContrast(css, checks = [], options = {}) {
  const aliases = parseCssAliases(css);
  const palettes = options.palettes ?? DSH_PALETTES;
  const results = [];
  for (const [mode, palette] of Object.entries(palettes)) {
    const fallbackSurface = palette['--dsw-alias-bg-base'] ?? palette['--dsw-alias-bg-layer-1'];
    for (const check of checks) {
      if (check.type === 'separation') {
        const rawA = resolveColorExpression(check.a, palette, aliases);
        const rawB = resolveColorExpression(check.b, palette, aliases);
        const a = rawA[3] < 1 && fallbackSurface ? compositeOver(rawA, fallbackSurface) : rawA;
        const b = rawB[3] < 1 && fallbackSurface ? compositeOver(rawB, fallbackSurface) : rawB;
        const delta = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
        assert.ok(delta >= (check.minDelta ?? 4), `${mode}: ${check.name ?? `${check.a} vs ${check.b}`} separation ${delta.toFixed(1)} < ${check.minDelta ?? 4}`);
        results.push({ mode, name: check.name, delta });
        continue;
      }
      const surface = check.surface ? resolveColorExpression(check.surface, palette, aliases) : palette['--dsw-alias-bg-layer-1'];
      const rawBg = resolveColorExpression(check.bg, palette, aliases);
      const bg = rawBg[3] < 1 ? compositeOver(rawBg, surface) : rawBg;
      const fg = resolveColorExpression(check.fg, palette, aliases);
      const ratio = contrastRatio(fg, bg);
      const min = check.minRatio ?? 4.5;
      assert.ok(ratio >= min, `${mode}: ${check.name ?? `${check.fg} on ${check.bg}`} contrast ${ratio.toFixed(2)} < ${min}`);
      results.push({ mode, name: check.name, ratio });
    }
  }
  return results;
}

/** Guard 4: Verify round superellipse pairing, zero border+elevation double borders, zero viewport units, and valid font shorthands. */
export function assertGeometryAndElevation(css, options = {}) {
  const clean = stripCssComments(css);
  if (options.banViewportUnits !== false) {
    const vp = clean.match(/\b\d+(?:\.\d+)?(?:vw|vh|dvh|svh|lvh|dvw|svw|lvw)\b/gi) ?? [];
    assert.deepEqual(vp, [], `forbidden viewport unit(s): ${vp.join(', ')}`);
  }
  if (options.banFontShorthandInFontSize !== false) {
    const badFont = clean.match(/font-size\s*:\s*var\(\s*--(?:dsw|fui)-font-(?!family|mono)[a-z0-9-]*/gi) ?? [];
    assert.deepEqual(badFont, [], `shorthand font token misused in font-size (use font: ...): ${badFont.join(', ')}`);
  }
  if (options.banCustomScrollbar) {
    assert.equal(/::-webkit-scrollbar\b/i.test(clean), false, 'self-drawn ::-webkit-scrollbar rules are forbidden');
  }
  const blockPattern = /([^{}]+)\{([^{}]+)\}/g;
  for (const match of clean.matchAll(blockPattern)) {
    const selector = match[1].trim();
    const body = match[2];
    if (options.requireCornerShapeRound !== false && /border-radius\s*:\s*(?:50%|100%|(?:999|9999)px\b)/i.test(body)) {
      assert.match(body, /corner-shape\s*:\s*round\b/i, `selector "${selector}" uses circular/pill border-radius without corner-shape: round`);
    }
    const decls = body.split(';').map((d) => d.trim()).filter(Boolean);
    const hasElevation = decls.some((d) => /^box-shadow\s*:.*(?:--dsw-elevation-|--fui-elevation-|--[a-z0-9-]+-shadow\b)/i.test(d));
    const hasVisibleBorder = decls.some((d) => {
      const m = /^border(?:-(?:top|right|bottom|left))?\s*:\s*(.+)$/i.exec(d);
      if (!m) return false;
      const val = m[1].trim().toLowerCase();
      return !(val === '0' || val === '0px' || val === 'none' || /^0(?:px)?\s+solid\b/.test(val));
    });
    if (hasElevation && hasVisibleBorder) {
      assert.fail(`selector "${selector}" combines visible border with elevation shadow (double border)`);
    }
    if (typeof options.maxFontWeight === 'number') {
      for (const d of decls) {
        const fw = /^font-weight\s*:\s*(\d+|bold|bolder)\b/i.exec(d);
        if (!fw) continue;
        const numeric = fw[1].toLowerCase() === 'bold' || fw[1].toLowerCase() === 'bolder' ? 700 : Number(fw[1]);
        assert.ok(
          numeric <= options.maxFontWeight,
          `selector "${selector}" font-weight ${fw[1]} exceeds ceiling ${options.maxFontWeight}`,
        );
      }
    }
  }
}

/** Guard 5: Verify dynamic `<style>` creation includes removal/disposal. */
export function assertStyleLifecycleDisposal(source) {
  if (!/createElement\s*\(\s*['"]style['"]\s*\)/.test(source)) return;
  assert.match(source, /\.(?:remove\s*\(|remove\?\.\s*\(|removeChild\s*\()/, '<style> injection lacks .remove() / removeChild() disposal');
}

/** Guard 6: Verify scoped `prefers-reduced-motion` (no bare global `*`) and `@media (hover: hover)` guards. */
export function assertHoverAndReducedMotion(css, options = {}) {
  const clean = stripCssComments(css);
  if (options.requireReducedMotion !== false) {
    assert.match(clean, /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/i, 'missing scoped prefers-reduced-motion rule');
  }
  if (options.banGlobalReducedMotionWildcard !== false) {
    const rmBlocks = collectAtBlocks(clean, (header) => /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/i.test(header));
    for (const block of rmBlocks) {
      for (const rule of block.body.matchAll(/([^{}]+)\{[^{}]*\}/g)) {
        const selectors = rule[1].split(',').map((s) => s.trim()).filter(Boolean);
        const unscoped = selectors.filter((s) => /^\*(?:::(?:before|after))?$/i.test(s));
        assert.deepEqual(unscoped, [], `unscoped global wildcard selector in prefers-reduced-motion pollutes host: ${unscoped.join(', ')}`);
      }
    }
  }
  if (options.requireHoverMedia) {
    const hoverStripped = stripAtBlocks(clean, (header) => /@media\s*\(\s*hover\s*:\s*hover\s*\)/i.test(header));
    const withoutKeyframes = stripAtBlocks(hoverStripped, (header) => /^@(?:-\w+-)?keyframes\b/i.test(header));
    const leakedHover = [];
    for (const rule of withoutKeyframes.matchAll(/([^{}]+)\{[^{}]*\}/g)) {
      const sel = rule[1].trim();
      if (/:hover\b/.test(sel)) leakedHover.push(sel);
    }
    assert.deepEqual(leakedHover, [], `unwrapped :hover rule(s) outside @media (hover: hover): ${leakedHover.join(', ')}`);
  }
}

/** Guard 7: Ban native browser modal dialogs and optionally require IME composition guards. */
export function assertAccessibilityAndIme(source, options = {}) {
  const hits = [];
  const pattern = /\b(window\.)?(confirm|alert|prompt)\s*\(/g;
  for (const match of source.matchAll(pattern)) {
    const idx = match.index ?? 0;
    const prev = idx > 0 ? source[idx - 1] : '';
    const isWindow = Boolean(match[1]);
    if (!isWindow && (prev === '.' || prev === '"' || prev === "'" || /[A-Za-z0-9_$]/.test(prev))) continue;
    hits.push(match[0]);
  }
  assert.deepEqual(hits, [], `native browser dialog call(s) forbidden: ${hits.join(', ')}`);
  if (options.requireImeGuard && /['"]Enter['"]/.test(source)) {
    assert.match(source, /isComposing|isImeEvent|isImeComposition|keyCode\s*[!=]==\s*229/, 'Enter key handler must guard IME composition');
  }
}

const DEFAULT_JARGON = Object.freeze([
  'OIDC',
  'Refresh Token',
  'JWKS',
  'SQLite',
  'SIGTERM',
  'PKCE',
  'ENTERPRISE_STATIC_KEY',
  'ENV_ALLOWLIST',
  'OWNER_MISMATCH',
  'persistentToken',
]);

function containsJargonTerm(text, term) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const startsAsciiWord = /^[A-Za-z0-9_]/.test(term);
  const endsAsciiWord = /[A-Za-z0-9_]$/.test(term);
  const prefix = startsAsciiWord ? '(?<![A-Za-z0-9_])' : '';
  const suffix = endsAsciiWord ? '(?![A-Za-z0-9_])' : '';
  return new RegExp(`${prefix}${escaped}${suffix}`, 'i').test(text);
}

/** Guard 8: Reject internal technical jargon leaked into user-facing copy. */
export function assertNoTechnicalJargon(text, options = {}) {
  const terms = options.terms ?? DEFAULT_JARGON;
  const hits = terms.filter((term) => containsJargonTerm(text, term));
  assert.deepEqual(hits, [], `internal jargon exposed in UI copy: ${hits.join(', ')}`);
}

/** Convenience all-in-one runner executing all 8 CORP-DSH-DESIGN-043 guards. */
export function runForgeUiDesignGuards(options) {
  const {
    css,
    sources = [],
    copyTexts = [],
    contrastChecks = [],
    tokenOptions,
    colorOptions,
    geometryOptions,
    motionOptions = { requireHoverMedia: true, requireReducedMotion: true },
    imeOptions = { requireImeGuard: true },
    jargonOptions,
  } = options;

  const referencedTokens = assertLiveDswTokens(css, tokenOptions);
  assertZeroBareColors(css, colorOptions);
  assertGeometryAndElevation(css, geometryOptions);
  assertHoverAndReducedMotion(css, motionOptions);
  const contrastResults = contrastChecks.length > 0
    ? assertDualThemeWcagContrast(css, contrastChecks)
    : [];

  for (const src of sources) {
    assertStyleLifecycleDisposal(src);
    assertAccessibilityAndIme(src, imeOptions);
  }
  for (const copy of copyTexts) {
    assertNoTechnicalJargon(copy, jargonOptions);
  }

  return { referencedTokens, contrastResults };
}
