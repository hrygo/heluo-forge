import { registerHostCliBindingTests } from './support/forge-enterprise-host-cli.mjs';

registerHostCliBindingTests([
  { name: 'managed desktop', profile: 'heluo-desktop', overlay: 'foundation', bound: true },
  { name: 'managed desktop with optional extension bundles and runtime home writes', profile: 'heluo-desktop', overlay: 'foundation', installed: ['forge-engineering-bundle', 'forge-plugin-experts'], allowTelemetry: true, bound: true },
  { name: 'desktop with an unrelated overlay', profile: 'heluo-desktop', overlay: 'other', bound: false },
]);
