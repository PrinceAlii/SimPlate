import { afterEach, beforeEach, vi } from "vitest";

/** Tests pass their own fetch. Any use of the global fetch fails the test, so no test can reach a live provider. */
export const globalFetchSpy = vi.fn((): never => {
  throw new Error("Live network call attempted in a test");
});

beforeEach(() => {
  vi.stubGlobal("fetch", globalFetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
  globalFetchSpy.mockClear();
});
