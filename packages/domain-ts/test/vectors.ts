import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CONTRACTS_DIR } from "./contractDerived";

/** Reads a shared golden vector file from contracts/testdata. */
export function readVectors<T>(relativePath: string): T {
  return JSON.parse(readFileSync(join(CONTRACTS_DIR, "testdata", relativePath), "utf8")) as T;
}
