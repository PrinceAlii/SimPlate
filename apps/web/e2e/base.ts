import { expect, test as base, type BrowserContext } from "@playwright/test";
import { fakeOpenFreeMap, type OpenFreeMapFake } from "./fakeProviders";

/**
 * Every test runs behind this guard. The app draws a map in every flight, so each test context
 * answers OpenFreeMap with a synthetic style and refuses every other host that is not local.
 * No test reaches a live service. Tests that open a context of their own call `guardContext`.
 */
export async function guardContext(context: BrowserContext): Promise<OpenFreeMapFake> {
  await context.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (route) => route.abort("blockedbyclient"));
  return fakeOpenFreeMap(context);
}

export const test = base.extend<{ openFreeMap: OpenFreeMapFake }>({
  openFreeMap: [
    async ({ context }, use) => {
      await use(await guardContext(context));
    },
    { auto: true },
  ],
});

export { expect };
