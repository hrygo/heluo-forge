import { writeFileSync } from 'node:fs';

export const name = 'forge-coremail-s0-native-disabled';

export function apply() {
  writeFileSync(process.env.FORGE_COREMAIL_S0_DISABLED_MARKER, 'synthetic disabled module executed');
}
