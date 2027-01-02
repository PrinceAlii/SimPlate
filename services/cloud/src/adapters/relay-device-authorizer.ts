import type { CallerAuthorizer, CallerDecision } from "../match/ports";
import { DEVICE_ID, PAIR_ID, TOKEN, sha256Hex } from "../relay/protocol";

interface DeviceVerifier {
  verifyDevice(deviceId: string, token: string): Promise<boolean>;
}

const denied: CallerDecision = { ok: false };

/**
 * Authorizes a caller that holds the current credential of a device enrolled in a relay pair. No account is
 * involved. The caller sends:
 *
 *   Authorization: Bearer <device credential>
 *   X-SimPlate-Pair: <pair id>
 *   X-SimPlate-Device: <device id>
 *
 * The pair's Durable Object compares a hash, so a revoked, replaced or expired credential stops working at
 * once. A malformed header is refused without reaching a Durable Object. The caller is named by a hash of the
 * pair id (a pair cannot multiply its allowance by adding devices), which carries no identifier.
 *
 * Anyone can create a pair and enroll a device in it, so this keeps out anonymous traffic and gives the budget
 * a caller to count. It does not bound spending. The shared cap does.
 */
export function relayDeviceAuthorizer(namespace: DurableObjectNamespace): CallerAuthorizer {
  return {
    async authorize(request: Request): Promise<CallerDecision> {
      const pairId = request.headers.get("x-simplate-pair");
      const deviceId = request.headers.get("x-simplate-device");
      const auth = request.headers.get("authorization");
      const token = auth === null ? undefined : /^Bearer (\S+)$/.exec(auth)?.[1];
      if (pairId === null || deviceId === null || token === undefined) return denied;
      if (!PAIR_ID.test(pairId) || !DEVICE_ID.test(deviceId) || !TOKEN.test(token)) return denied;

      const stub = namespace.get(namespace.idFromName(pairId)) as unknown as DeviceVerifier;
      if (!(await stub.verifyDevice(deviceId, token))) return denied;
      return { ok: true, caller: (await sha256Hex(`simplate-match-caller:${pairId}`)).slice(0, 32) };
    },
  };
}
