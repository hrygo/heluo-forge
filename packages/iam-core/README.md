# @heluo/iam-core

状态：可用

零 DSH 的企业 IAM 共享内核：OIDC Discovery、Authorization Code + PKCE S256、临时 Loopback 回调、令牌刷新与撤销探针、会话身份断言，以及可插拔 `TokenStore` 接口。融合态（小原 Work）与公网独立 APP 形态共用同一实现，区别只在注入的适配器：

- 融合态经 `DshHttpIamAdapter` 复用 DSH Host 的 `/api/forge-iam/*`；
- 独立态经 `EmbeddedIamAdapter` 直调本包，用 Electron `safeStorage` 实现 `TokenStore`。

设计依据：[子方案 3：企业 IAM 强门禁与原生 Coremail 认证](../../docs/design/coremail-dual-mode/03-iam-gate-and-native-coremail-auth.md)。

## 边界

- **零 DSH**：不声明 `engines.dsh`，不依赖 `@deepseek-ai/*`；本包不参与任何 bundle 的 `cordis.patch.yml` 装配。
- **零原生 keychain**：不直接依赖 `keytar` 或 `@heluo/forge-core-credentials-keychain`；持久化由调用方经 `TokenStore` 注入。
- **不发起网络请求策略决策**：只提供 OIDC 协议实现与状态机，重试、提示与门禁判定留在调用方。

## 结构

| 模块 | 职责 |
| --- | --- |
| `src/oidc.mjs` | Discovery 文档解析、授权码 + PKCE 交换、令牌刷新与撤销 |
| `src/loopback.mjs` | 临时 Loopback 回调监听与端口回收 |
| `src/session-identity.mjs` | 会话身份断言与员工身份比对 |
| `src/errors.mjs` / `src/error-contract.mjs` | 错误分类与对外错误契约 |
| `src/token-store.mjs` | `TokenStore` 接口（由宿主注入实现） |

## 测试

```bash
pnpm --filter @heluo/iam-core test
```

仅使用 Node 内置测试运行器，不依赖 DSH 运行时或原生模块。
