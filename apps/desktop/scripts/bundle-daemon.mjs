import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(__dirname, "..");
const repoRoot = resolve(desktopDir, "..", "..");
const outDir = join(desktopDir, "resources");

mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [join(repoRoot, "services", "local-daemon", "src", "index.ts")],
  outfile: join(outDir, "daemon.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["node:sqlite"],
  banner: {
    js: [
      'import { createRequire as __createRequire } from "node:module";',
      'import { fileURLToPath as __fileURLToPath } from "node:url";',
      'import { dirname as __pathDirname } from "node:path";',
      'const require = __createRequire(import.meta.url);',
      'const __filename = __fileURLToPath(import.meta.url);',
      'const __dirname = __pathDirname(__filename);',
    ].join(" "),
  },
});

copyFileSync(
  join(repoRoot, "database", "schema.sql"),
  join(outDir, "schema.sql"),
);

console.log("[bundle-daemon] bundled daemon.mjs and schema.sql into apps/desktop/resources/");
