import { createExpertToolBridge, EXPERT_TOOL_NAMES } from './tool.mjs';

export const nativeToolName = (name) => name.replaceAll('.', '_');

export function nativeParameters(schema) {
  const { minLength: _minLength, minimum: _minimum, properties, items, ...supported } = schema;
  return {
    ...supported,
    ...(properties ? { properties: Object.fromEntries(Object.entries(properties)
      .map(([name, property]) => [name, nativeParameters(property)])) } : {}),
    ...(items ? { items: nativeParameters(items) } : {}),
  };
}

export const NATIVE_DELEGATE_PARAMETERS = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['selectionToken', 'taskPrompt'],
  properties: {
    selectionToken: { type: 'string', description: 'Single-use selection from this user turn.' },
    taskPrompt: { type: 'string', description: 'Complete task for the expert, with only necessary context. Sent verbatim.' },
  },
});

export const WAIT_RESULT_TOOL_SPEC = Object.freeze({
  name: 'forge_experts_wait_result',
  description: 'Wait for an accepted task and return its authorized result. Use once instead of polling or sleeping.',
});

/**
 * Pure side-effect-free resident context declaration for @heluo/forge-plugin-experts.
 * Declares the worst-case full set of conditional native tools registered via `native-host.mjs`.
 */
export function describeResidentContext() {
  const noop = async () => ({});
  const expertTools = createExpertToolBridge(new Proxy({}, { get: (_t, k) => (k === 'isDispatchEnabled' ? () => true : noop) }));

  const tools = [];
  for (const def of expertTools.getToolDefinitions()) {
    const parameters = def.name === EXPERT_TOOL_NAMES.DELEGATE
      ? NATIVE_DELEGATE_PARAMETERS
      : nativeParameters(def.inputSchema);
    tools.push({
      name: nativeToolName(def.name),
      description: def.description,
      parameters,
      loadingTier: 'conditional',
      registrationMode: 'conditional',
      sourceFile: 'packages/forge-plugin-experts/src/tool.mjs',
    });
    if (def.name === EXPERT_TOOL_NAMES.RESULT) {
      tools.push({
        name: WAIT_RESULT_TOOL_SPEC.name,
        description: WAIT_RESULT_TOOL_SPEC.description,
        parameters,
        loadingTier: 'conditional',
        registrationMode: 'conditional',
        sourceFile: 'packages/forge-plugin-experts/src/native-host.mjs',
      });
    }
  }

  return {
    schemaVersion: 1,
    package: '@heluo/forge-plugin-experts',
    tools,
  };
}
