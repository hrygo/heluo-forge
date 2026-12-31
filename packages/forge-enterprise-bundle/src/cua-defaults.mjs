const CUA_PLUGIN = '@deepseek-ai/dsh-cua';
const CUA_NATIVE_PROVIDERS = new Set([
  '@deepseek-ai/dsh-cua-macos',
  '@deepseek-ai/dsh-cua-windows',
]);

/**
 * 为 DSH 0.4 的自动电脑操作（CUA）补齐企业安全默认值（CORP-DSH-PLAN-052 D1 / U6）：
 * - `@deepseek-ai/dsh-cua` 在 `enabled` 未显式配置时默认补 `false`（保持默认关闭）；
 * - `@deepseek-ai/dsh-cua-macos` / `@deepseek-ai/dsh-cua-windows` 在 `blockSystemInput`
 *   未显式配置时默认补 `true`（在原生 provider 层阻止请求系统键鼠输入）。
 *
 * 钩子仅在字段值为 `undefined` 时补默认值，不覆盖用户或管理员显式写入的值，也不改写其他字段。
 *
 * 必须排在内置 `internal/config` 校验监听之后（不可用 `prepend`）：内置监听先调用
 * `next()` 再执行 schema 校验，因此本钩子拿到原始配置、补值后再由 schema 生成默认值；
 * 若前置，拿到的是已填好 `enabled: true`（Volatile）的校验结果，默认关闭不会生效。
 */
export function applyCuaDefaults(ctx) {
  ctx.on('internal/config', (fiber, next) => {
    const config = next();
    const entry = fiber?.entry;
    const pluginName = entry?.options?.name;
    if (!pluginName) return config;
    // 子 fiber 可能继承同一个 Loader entry；仅对拥有该 entry 的根 fiber 补默认值。
    if (fiber.parent?.fiber?.entry === entry) return config;

    if (pluginName === CUA_PLUGIN) {
      if (config !== null && typeof config === 'object' && config.enabled !== undefined) {
        return config;
      }
      return { ...(config ?? {}), enabled: false };
    }

    if (CUA_NATIVE_PROVIDERS.has(pluginName)) {
      if (config !== null && typeof config === 'object' && config.blockSystemInput !== undefined) {
        return config;
      }
      return { ...(config ?? {}), blockSystemInput: true };
    }

    return config;
  }, { global: true });
}

export { CUA_NATIVE_PROVIDERS, CUA_PLUGIN };
