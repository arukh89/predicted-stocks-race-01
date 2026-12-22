// Sandbox entrypoint: copy the bind-by-receipt file to /output.
// The live bot runs outside the sandbox (node/bot.mjs); nothing else
// written here is scored, and no secrets are read.
import { copyFileSync, mkdirSync } from 'node:fs';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
mkdirSync(outDir, { recursive: true });
copyFileSync(new URL('./PREDICTED.json', import.meta.url), `${outDir}/PREDICTED.json`);
