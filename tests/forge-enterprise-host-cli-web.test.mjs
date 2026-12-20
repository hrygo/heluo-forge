import { registerHostCliBindingTests } from './support/forge-enterprise-host-cli.mjs';

registerHostCliBindingTests([
  { name: 'Web before sign-in', profile: 'web', bound: true, verifyLocation: process.platform !== 'win32' },
  { name: 'Web with IAM disabled', profile: 'web', disabledIam: true, bound: false },
  { name: 'Web with an unusable generation path and custom store', profile: 'web', obstruct: true, bound: false, verifyLocation: process.platform !== 'win32' },
  { name: 'Web retries after a busy first activation', profile: 'web', busy: true, bound: true },
]);
