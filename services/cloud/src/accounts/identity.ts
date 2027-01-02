/**
 * Identity verification sits behind one interface. A verifier takes a proof of control of an identity and
 * returns the identity, or null when the proof is wrong. It rejects with `IdentityUnavailableError` when it
 * cannot decide (no configuration, provider down). There is no password anywhere in this service.
 *
 * Deployed Workers build their verifiers in `src/routes/accounts.ts`, which has no test implementation to choose. The test
 * implementation lives under `test/support` and is not importable from `src` (a test checks the import graph).
 */
export type IdentityMethod = "vatsim_connect" | "email_otp";

/**
 * What a proof is for. The route fixes the purpose, never the request body, and a proof only counts for the
 * purpose it was issued for. An emailed code carries its purpose in the email and in its stored hash, so a
 * code read out to a caller for one purpose cannot be used for another.
 */
export const PURPOSES = ["sign_in", "link", "unlink", "delete"] as const;
export type Purpose = (typeof PURPOSES)[number];

export interface EmailProof {
  method: "email_otp";
  challengeId: string;
  code: string;
}

export interface VatsimProof {
  method: "vatsim_connect";
  authorizationCode: string;
  redirectUri: string;
  codeVerifier?: string;
}

export type Proof = EmailProof | VatsimProof;

/** `subject` is the VATSIM CID as text, or the email address in lower case. */
export interface VerifiedIdentity {
  method: IdentityMethod;
  subject: string;
}

export class IdentityUnavailableError extends Error {}

export interface IdentityVerifier<P extends Proof = Proof> {
  verify(proof: P, purpose: Purpose): Promise<VerifiedIdentity | null>;
}

export interface IdentityVerifiers {
  email_otp: IdentityVerifier<EmailProof>;
  vatsim_connect: IdentityVerifier<VatsimProof>;
}

/**
 * The verifier for a method that has no provider behind it yet. VATSIM Connect needs a production registration
 * and credentials (task 7.6). It always reports that it cannot decide, so no proof is ever accepted.
 */
export const unconfiguredVerifier: IdentityVerifier<never> = {
  verify(): Promise<never> {
    return Promise.reject(new IdentityUnavailableError("not configured"));
  },
};
