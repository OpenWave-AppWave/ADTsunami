// The bundles beside the web server: worker, cli, migrate and the thread that draws PDF reports. `--outdir=` as in esbuild.
import { existsSync, realpathSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";

const { outdir } = parseArgs({ options: { outdir: { type: "string", default: "dist" } } }).values;

/** The folder of a package as the last one of `through` gets it, each found from the one before. */
function folderOf(name, ...through) {
  let from = fileURLToPath(import.meta.url);
  for (const step of [...through, name]) {
    let found;
    try {
      found = findPackageJSON(step, from);
    } catch (cause) {
      throw new Error(`build:server: ${step} is not among the packages of ${from}. The PDF library changed what it is made of: correct scripts/build-server.mjs.`, { cause });
    }
    // pnpm links packages: the ones a package may use lie beside its real folder.
    from = realpathSync(found);
  }
  return dirname(from);
}

const PDF = "@react-pdf/renderer";
// `helvetica.ts` gives its fonts to our copy of pdfkit, and the library draws with its own: they have to be the same one.
const own = folderOf("pdfkit");
for (const theirs of [folderOf("pdfkit", PDF), folderOf("pdfkit", PDF, "@react-pdf/font")])
  if (theirs !== own) throw new Error(`build:server: ${PDF} uses another copy of pdfkit (${theirs}) than package.json (${own}). Give "pdfkit" in package.json the version the library asks for.`);

// Its Node build reads the table from a file beside it, which a bundle has not; the browser's has it inside.
const trie = join(folderOf("unicode-properties", PDF, "@react-pdf/font", "fontkit"), "binaryTrie.browser.js");
if (!existsSync(trie)) throw new Error(`build:server: ${trie} is gone. unicode-properties changed: find what its "#binary-trie" import is now.`);

await build({
  entryPoints: { worker: "src/worker/index.ts", cli: "src/cli/index.ts", migrate: "src/db/migrate.ts", report: "src/lib/report/thread.ts" },
  outdir,
  bundle: true,
  loader: { ".ttf": "dataurl" },
  alias: { "#binary-trie": trie },
  platform: "node",
  target: "node24",
  format: "esm",
  outExtension: { ".js": ".mjs" },
  external: ["pg-native"],
  banner: { js: "import { createRequire as nodeRequire } from 'node:module'; const require = nodeRequire(import.meta.url);" },
  logLevel: "info",
});
