export const DEFAULT_JSX_RUNTIME_PATH: string;
export const DSH_PLATFORM_EXTERNALS: readonly string[];

export function normalizeBuildOutput(text: string, options?: { root?: string; ts?: unknown }): string;
export function sanitizeBundledDigitRuns(text: string): string;
export function rewriteWebkitBackdropFallback(cssText: string): string;
export function collectThirdPartyNotices(metafiles: unknown[], root: string, packageName?: string): Promise<string>;
export function buildPluginClientBundle(options: {
  root: string;
  pluginId: string;
  entry: string;
  outfile: string;
  jsxRuntimePath?: string | boolean;
  minifyWhitespace?: boolean;
  externals?: string[];
  plugins?: unknown[];
  esbuild?: unknown;
  ts?: unknown;
}): Promise<{ metafile: unknown }>;
export function publishStagedDir(options: {
  buildFn: (stageDir: string) => Promise<unknown>;
  targetDir: string;
  parentDir?: string;
}): Promise<void>;
export function checkGeneratedArtifacts(options: {
  buildFn: (outDir: string) => Promise<unknown>;
  trackedDir: string;
  tempPrefix?: string;
  label?: string;
}): Promise<string[]>;
