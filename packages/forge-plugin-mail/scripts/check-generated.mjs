import { join } from 'node:path';
import { checkGeneratedArtifacts } from '@heluo/forge-ui/build';
import { buildPlugin, packageRoot } from './build.mjs';

const generated = await checkGeneratedArtifacts({
  buildFn: (outDir) => buildPlugin(outDir),
  trackedDir: join(packageRoot, 'lib'),
  tempPrefix: 'forge-mail-generated-',
  label: '@heluo/forge-plugin-mail',
});
console.log(`forge-plugin-mail: ${generated.length} generated files match source`);
