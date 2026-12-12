/**
 * 零 DSH 共享内核包清单。
 *
 * 这类包不随 DSH 宿主装配（融合态与独立态都直接引用），因此不适用
 * `@heluo/forge-*` 命名、`engines.dsh` 与 bundle 闭包规则；反过来必须证明
 * 零 DSH、零原生 keychain 依赖。设计依据：docs/design/coremail-dual-mode/03-iam-gate-and-native-coremail-auth.md §1.1。
 *
 * 新增条目需同时满足：有独立设计登记、零 `@deepseek-ai/*` 与 keychain 直接依赖、
 * 不被任何 bundle 的 cordis 补丁装配。
 */
export const SHARED_CORE_PACKAGES = new Set(['iam-core']);

/** 共享内核的包名集合（`@heluo/<dir>`），供闭包规则判定哪些运行时依赖不是 DSH bundle。 */
export const SHARED_CORE_PACKAGE_NAMES = new Set([...SHARED_CORE_PACKAGES].map((name) => `@heluo/${name}`));

/** 共享内核包禁止直接依赖的模块（零 DSH / 零原生 keychain）。 */
export const SHARED_CORE_FORBIDDEN_DEPENDENCIES = /^@deepseek-ai\/|^keytar$|^@heluo\/forge-core-credentials-keychain$/u;
