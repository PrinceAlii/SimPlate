// Runs the OPFS synchronous access handle probe. That API exists only in workers.
import { checksum, describeError, makeBytes } from "./data.js";

self.onmessage = async (event) => {
  const { bytes, name } = event.data;
  try {
    if (!navigator.storage || !("getDirectory" in navigator.storage)) {
      self.postMessage({ outcome: "unsupported", detail: "navigator.storage.getDirectory is missing" });
      return;
    }
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(name, { create: true });
    if (typeof handle.createSyncAccessHandle !== "function") {
      self.postMessage({ outcome: "unsupported", detail: "createSyncAccessHandle is missing" });
      return;
    }
    const data = makeBytes(bytes, 7);
    const expected = checksum(data);
    const access = await handle.createSyncAccessHandle();
    try {
      access.truncate(0);
      const written = access.write(data, { at: 0 });
      access.flush();
      const back = new Uint8Array(data.byteLength);
      const read = access.read(back, { at: 0 });
      const ok = written === data.byteLength && read === data.byteLength && checksum(back) === expected;
      self.postMessage({ outcome: ok ? "pass" : "fail", detail: `wrote ${written}, read ${read}, checksum ${ok ? "matches" : "differs"}` });
    } finally {
      access.close();
      await root.removeEntry(name).catch(() => {});
    }
  } catch (error) {
    self.postMessage({ outcome: "fail", error: describeError(error) });
  }
};
