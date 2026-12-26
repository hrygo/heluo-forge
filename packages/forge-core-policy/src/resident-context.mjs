/**
 * Pure side-effect-free resident context declaration for @heluo/forge-core-policy.
 *
 * `installIamConsumerTools` only registers test-owned definitions supplied by callers;
 * this package registers 0 fixed production chat tools.
 */
export function describeResidentContext() {
  return {
    schemaVersion: 1,
    package: '@heluo/forge-core-policy',
    tools: [],
  };
}
