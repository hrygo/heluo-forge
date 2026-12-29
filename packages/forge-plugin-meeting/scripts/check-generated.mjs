import { join } from 'node:path';
import { checkGeneratedArtifacts } from '@heluo/forge-ui/build';
import { buildPlugin, packageRoot } from './build.mjs';

// The bundle in `lib` is what ships: it has to be what the source builds, or a
// change to the source would not reach the package.
const generated = await checkGeneratedArtifacts({
  buildFn: (outDir) => buildPlugin(outDir),
  trackedDir: join(packageRoot, 'lib'),
  tempPrefix: 'forge-meeting-generated-',
  label: '@heluo/forge-plugin-meeting',
});
console.log(`forge-meeting: ${generated.length} generated files match source`);
