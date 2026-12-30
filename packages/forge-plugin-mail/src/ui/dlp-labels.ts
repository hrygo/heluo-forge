/**
 * Shared human-readable labels for DLP / sensitive content rules.
 */
export const DLP_RULE_LABELS: Record<string, string> = {
  'BUILTIN-PRIVATE-KEY': '疑似私钥内容',
  'BUILTIN-CLOUD-ACCESS-KEY': '疑似云服务密钥',
  'BUILTIN-CREDENTIAL-URL': '含凭据的连接地址',
  'BUILTIN-TOKEN': '疑似访问令牌',
  'BUILTIN-ENV-COMMIT': '疑似环境配置提交',
  'BUILTIN-INTERNAL-ADDRESS': '内部网络地址',
  'BUILTIN-ABSOLUTE-HOME': '本机用户目录路径',
  'BUILTIN-LONG-BASE64': '疑似长编码凭据',
  'BUILTIN-ENV-FILE': '疑似环境配置文件',
  'SECRET': '疑似敏感凭据',
  'CREDENTIAL': '疑似账号凭据',
  'PII': '疑似个人敏感信息',
};

export function formatDlpRuleLabel(ruleId: string): string {
  return DLP_RULE_LABELS[ruleId] ?? ruleId;
}
