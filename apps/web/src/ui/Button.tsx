import type { ComponentPropsWithRef } from "react";
import { cx } from "./cx";
import { Icon, type IconName } from "./Icon";

export type ButtonVariant = "primary" | "secondary" | "quiet" | "danger";

export interface ButtonProps extends ComponentPropsWithRef<"button"> {
  /** `quiet` is for toolbars and pane heads only. A button standing on its own is `secondary`. */
  variant?: ButtonVariant;
  /** 36 px by default. `sm` is 28 px, for toolbars, rows and banners. */
  size?: "md" | "sm";
  icon?: IconName;
  /**
   * May show the icon alone, keeping the label as the accessible name. It does so only inside a
   * container that sets `--collapse-labels: 0` in its own breakpoint (see components.css).
   */
  collapse?: boolean;
  /** Draws the pressed look where `aria-pressed` would not fit the label, such as Pin and Unpin. */
  selected?: boolean;
}

export function Button({ variant = "secondary", size = "md", icon, collapse, selected, className, type = "button", title, children, ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx("btn", `btn-${variant}`, size === "sm" && "btn-sm", collapse && "btn-collapse", selected && "is-selected", className)}
      title={title ?? (collapse && typeof children === "string" ? children : undefined)}
      {...rest}
    >
      {icon ? <Icon name={icon} /> : null}
      {icon ? <span className="btn-label">{children}</span> : children}
    </button>
  );
}

export interface IconButtonProps extends Omit<ButtonProps, "icon" | "collapse" | "selected" | "children"> {
  icon: IconName;
  /** The accessible name and the tooltip. */
  label: string;
}

export function IconButton({ icon, label, variant = "quiet", size = "md", className, type = "button", ...rest }: IconButtonProps) {
  return (
    <button type={type} className={cx("btn", `btn-${variant}`, size === "sm" && "btn-sm", "btn-icon", className)} aria-label={label} title={label} {...rest}>
      <Icon name={icon} />
    </button>
  );
}
