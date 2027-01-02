import type { ReactNode } from "react";
import { cx } from "./cx";

interface BannerProps {
  tone?: "info" | "error";
  /** Defaults to `alert` for an error and `status` otherwise. */
  role?: "alert" | "status";
  actions?: ReactNode;
  children: ReactNode;
}

/** A full-width notice under the header about something that just happened or needs a decision. */
export function Banner({ tone = "info", role, actions, children }: BannerProps) {
  return (
    <div className={cx("banner", tone === "error" && "banner-error")} role={role ?? (tone === "error" ? "alert" : "status")}>
      <div className="banner-text">{children}</div>
      {actions}
    </div>
  );
}
