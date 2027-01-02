import type { ComponentPropsWithoutRef } from "react";
import { cx } from "./cx";

interface StatusTextProps extends ComponentPropsWithoutRef<"p"> {
  /** `muted` is supporting information. `problem` is something the pilot has to act on. */
  tone?: "muted" | "problem";
}

export function StatusText({ tone = "muted", className, ...rest }: StatusTextProps) {
  return <p className={cx("status-text", `status-${tone}`, className)} {...rest} />;
}
