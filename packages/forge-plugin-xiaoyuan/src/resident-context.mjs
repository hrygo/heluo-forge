/**
 * Pure side-effect-free resident context declaration for @heluo/forge-plugin-xiaoyuan.
 * Single source of truth shared with `src/file-delivery.mjs`.
 */
export const DELIVER_FILE_PARAMETERS = Object.freeze({
  type: 'object',
  properties: { path: { type: 'string', description: '工作区内的成品文件路径' } },
  required: ['path'],
  additionalProperties: false,
});

export const DELIVER_FILE_TOOL_SPEC = Object.freeze({
  name: 'deliver_file',
  description: '上传成品文件，并在小原AI助手的最终回复中交付。',
  parameters: DELIVER_FILE_PARAMETERS,
});

export function describeResidentContext() {
  return {
    schemaVersion: 1,
    package: '@heluo/forge-plugin-xiaoyuan',
    tools: [
      {
        name: DELIVER_FILE_TOOL_SPEC.name,
        description: DELIVER_FILE_TOOL_SPEC.description,
        parameters: DELIVER_FILE_TOOL_SPEC.parameters,
        loadingTier: 'resident',
        registrationMode: 'static',
        sourceFile: 'packages/forge-plugin-xiaoyuan/src/file-delivery.mjs',
      },
    ],
  };
}
