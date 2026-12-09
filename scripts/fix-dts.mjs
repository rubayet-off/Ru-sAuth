// TypeScript rewrites ".ts" imports to ".js" in emitted JavaScript but not in
// declaration files. Rewrite them so published types resolve in every setup.
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2] ?? "dist";
let changed = 0;

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (path.endsWith(".d.ts")) {
      const before = readFileSync(path, "utf8");
      const after = before.replace(/(from\s+["']|import\(["'])(\.{1,2}\/[^"']+)\.ts(["'])/g, "$1$2.js$3");
      if (after !== before) {
        writeFileSync(path, after);
        changed += 1;
      }
    }
  }
}

walk(root);
console.log(`fix-dts: updated ${changed} declaration file(s) in ${root}`);
