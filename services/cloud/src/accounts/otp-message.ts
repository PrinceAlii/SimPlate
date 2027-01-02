import { OTP } from "./otp-limits";
import type { Purpose } from "./identity";

/**
 * The email that carries a one-time code. Plain text, labels first, no greeting. The first line names what the
 * code is for, so a code read out to a caller cannot be taken for another purpose. Deleting the account also
 * says what it deletes. The code appears once. The mailer adapter sends it as given
 * (docs/UI_AND_COPY_RULES.md).
 */
export interface OtpMessage {
  to: string;
  subject: string;
  text: string;
}

const WORDING: Readonly<Record<Purpose, { subject: string; label: string; consequence?: string }>> = {
  sign_in: { subject: "SimPlate sign-in code", label: "sign-in code" },
  link: { subject: "SimPlate code to add a sign-in method", label: "code to add a sign-in method" },
  unlink: { subject: "SimPlate code to remove a sign-in method", label: "code to remove a sign-in method" },
  delete: {
    subject: "SimPlate code to delete your account",
    label: "code to delete your account",
    consequence: "Entering it deletes your account and all synced data.",
  },
};

export function otpMessage(to: string, code: string, purpose: Purpose): OtpMessage {
  const { subject, label, consequence } = WORDING[purpose];
  const minutes = OTP.ttlMs / 60_000;
  return {
    to,
    subject,
    text: [
      `Your SimPlate ${label} is ${code}.`,
      `${consequence === undefined ? "" : `${consequence} `}It expires in ${minutes} minutes.`,
      "If you did not ask for it, ignore this email. Do not share it.",
    ].join("\n"),
  };
}
