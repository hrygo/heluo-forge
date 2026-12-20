import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { writeHostTestBundles } from '../../tests/support/forge-enterprise-host-bundles.mjs';

function main() {
  const args = process.argv.slice(2);
  if (args.length !== 1) throw new Error('usage: prepare-host-test-bundles.mjs <destination>');
  const destination = resolve(args[0]);
  const bundles = writeHostTestBundles(destination);
  console.log(`prepared ${Object.keys(bundles).length} host test bundles in ${destination}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error) {
    console.error(`prepare host test bundles failed: ${error.message}`);
    process.exitCode = 1;
  }
}
