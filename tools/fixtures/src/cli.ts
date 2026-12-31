import { fileURLToPath } from "node:url";
import { checkAll, writeAll } from "./io.ts";
import { buildAll } from "./manifest.ts";

export const FIXTURES_DIR = fileURLToPath(new URL("../../../contracts/fixtures/", import.meta.url));

const [command, ...flags] = process.argv.slice(2);
const includeLarge = !flags.includes("--no-large");
const { outputs } = buildAll();

if (command === "generate") {
  const written = writeAll(FIXTURES_DIR, outputs, { includeLarge });
  console.log(`wrote ${written.length} files to ${FIXTURES_DIR}`);
  for (const w of written) console.log(`  ${w}`);
} else if (command === "check") {
  const problems = checkAll(FIXTURES_DIR, outputs, { includeLarge });
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log(`fixtures match the generator (${outputs.length} outputs${includeLarge ? "" : ", large file skipped"})`);
} else {
  console.error("usage: cli.ts generate|check [--no-large]");
  process.exit(2);
}
