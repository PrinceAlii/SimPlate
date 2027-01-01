import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildYssy, YSSY_SOURCE_PATH } from "./yssy.ts";

export const YSSY_TESTDATA_DIR = fileURLToPath(new URL("../testdata/yssy/", import.meta.url));

const [command] = process.argv.slice(2);
const { outputs } = buildYssy(readFileSync(join(YSSY_TESTDATA_DIR, YSSY_SOURCE_PATH)));

if (command === "generate") {
  for (const o of outputs) {
    const p = join(YSSY_TESTDATA_DIR, o.path);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, o.data);
    console.log(`  ${o.path}`);
  }
} else if (command === "check") {
  const problems = outputs.flatMap((o) => {
    const p = join(YSSY_TESTDATA_DIR, o.path);
    return !existsSync(p) ? [`missing ${o.path}`] : readFileSync(p).equals(o.data) ? [] : [`differs ${o.path}`];
  });
  if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
  console.log(`YSSY test set matches the generator (${outputs.length} outputs)`);
} else {
  console.error("usage: yssy-cli.ts generate|check");
  process.exit(2);
}
