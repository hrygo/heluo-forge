import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { ASSETS_DIR, DSH_ENTRY_PARTS, PRIMARY_RUNTIME_PNPM_PARTS, STATUS_PAGE_PARTS, UPDATE_PAGE_PARTS, primaryRuntimeNodeParts } from '../../../services/forge-desktop/src/layout.mjs';

const [out, target, arch] = process.argv.slice(2);
const resources = resolve(out, 'resources');
const platform = { win: 'win32', mac: 'darwin', linux: 'linux' }[target];
function write(parts, content) {
  const path = join(resources, ...parts);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}
write(DSH_ENTRY_PARTS, [
  "import { createServer } from 'node:http';",
  "export async function runCli() {",
  "  const port = Number(process.argv[process.argv.indexOf('--port') + 1]);",
  "  if (!port || !process.env.DSH_HOME) throw new Error('Fixture requires isolated DSH_HOME and --port');",
  "  let mainRequests = 0;",
  "  createServer((request, response) => {",
  "    if (request.url === '/revision') { response.end(String(mainRequests)); return; }",
  "    if (request.url !== '/') { response.writeHead(404).end(); return; }",
  "    mainRequests++;",
  "    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });",
  "    response.end('<title>Installer Menu UAT</title><h1>Installer Menu UAT</h1><textarea id=\"editor\" autofocus></textarea>');",
  "  }).listen(port, '127.0.0.1', () => process.stdout.write('dsh web: http://127.0.0.1:' + port + '/\n'));",
  "}",
].join('\n').replace(" + '/\n'", " + '/\\n'"));
write([...DSH_ENTRY_PARTS.slice(0, -2), 'package.json'], '{"type":"module","name":"@deepseek-ai/dsh","version":"0.0.0"}');
write(primaryRuntimeNodeParts(platform), 'isolated fixture: package runner is unused\n');
write(PRIMARY_RUNTIME_PNPM_PARTS, '');
write(['primary-runtime', 'runtime.json'], JSON.stringify({ platform, arch }));
write([ASSETS_DIR, 'employee-manifest.json'], '{}');
for (const parts of [STATUS_PAGE_PARTS, UPDATE_PAGE_PARTS]) {
  mkdirSync(join(resources, parts[0]), { recursive: true });
  cpSync(join('services', 'forge-desktop', 'resources', parts[1]), join(resources, ...parts));
}
writeFileSync(join(out, 'identity.json'), JSON.stringify({
  schema: 'heluo-app-identity/1',
  appId: 'com.heluo.forge.menuuat',
  upgradeGuid: 'bdf032fe-eb70-4aad-adf6-273bde5419ad',
  productName: 'Heluo Menu UAT',
  executableName: 'heluo-menu-uat',
  displayName: '小原办公菜单验证',
  displayNameEn: 'Heluo Menu UAT',
}));
