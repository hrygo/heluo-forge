import { readFile, readdir } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * The package a bundled file belongs to: the nearest enclosing directory named
 * after the package. A nested manifest does not count — `socket.io-client`
 * ships one under `build/esm-debug` that names an older version of itself.
 */
async function packageOf(root, input) {
  let directory = dirname(resolve(root, input));
  while (true) {
    try {
      const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
      const folder = basename(directory);
      if (manifest.name && manifest.version && (manifest.name === folder || manifest.name.endsWith(`/${folder}`))) return { manifest, directory };
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const parent = dirname(directory);
    if (parent === directory) throw new Error(`Bundled dependency manifest is missing: ${input}`);
    directory = parent;
  }
}

/** The licences of the dependencies that contributed bytes to esbuild's output, and of no others. */
export async function bundledNotices(metafiles, root) {
  const packages = new Map();
  for (const metadata of metafiles) for (const output of Object.values(metadata.outputs)) {
    for (const [input, contribution] of Object.entries(output.inputs)) {
      if (!contribution.bytesInOutput || !input.replaceAll('\\', '/').includes('node_modules/')) continue;
      const { manifest, directory } = await packageOf(root, input);
      const id = `${manifest.name}@${manifest.version}`;
      if (packages.has(id)) continue;
      const names = (await readdir(directory)).filter(name => /^(?:licen[sc]e|copying|notice)(?:[.-].*)?$/i.test(name)).sort();
      if (!names.some(name => /^(?:licen[sc]e|copying)/i.test(name))) throw new Error(`Bundled dependency has no license file: ${id}`);
      const texts = await Promise.all(names.map(async name => {
        const raw = (await readFile(join(directory, name), 'utf8')).replaceAll('\r\n', '\n').trimEnd();
        // Third-party authors' addresses are theirs: the notices keep the licences, not the contacts.
        const redacted = raw.replaceAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu, '[email redacted]');
        return `${name}\n${redacted}\n`;
      }));
      packages.set(id, `${id}\nLicense: ${typeof manifest.license === 'string' ? manifest.license : 'See original text below'}\n\n${texts.join('\n')}`);
    }
  }
  return 'Third-party notices for code bundled in this plugin\n\n' + [...packages].sort(([a], [b]) => a.localeCompare(b, 'en')).map(([, text]) => text).join('\n------------------------------------------------------------\n\n');
}
