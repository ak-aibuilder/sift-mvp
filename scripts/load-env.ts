// Loads .env.local for the CLI scripts. A missing file is fine (defaults apply);
// anything else is an error, so a custom DATABASE_PATH or key is never silently ignored.

import fs from 'node:fs';

export function loadLocalEnv(file = '.env.local'): void {
  try {
    fs.statSync(file);
  } catch (e) {
    // Only a missing file means "use defaults"; EACCES and the like must surface.
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw e;
  }
  if (typeof process.loadEnvFile !== 'function') {
    throw new Error(`Node ${process.version} cannot load ${file}: process.loadEnvFile needs Node 20.12 or newer.`);
  }
  process.loadEnvFile(file);
}
