import type { ReactNode } from "react";
import { cx } from "./cx";
import { Icon, type IconName } from "./Icon";

interface EmptyStateProps {
  icon?: IconName;
  title: string;
  /** Further state, such as what is safe. Keep it to one line. */
  children?: ReactNode;
  actions?: ReactNode;
  role?: "alert";
  /** `cover` lays the state over a positioned parent, such as the plate viewer. */
  cover?: boolean;
}

/** What a pane shows when it has no content, with the way forward. */
export function EmptyState({ icon, title, children, actions, role, cover }: EmptyStateProps) {
  return (
    <div className={cx("empty-state", cover && "empty-state-cover")} role={role}>
      {icon ? <Icon name={icon} /> : null}
      <p className="empty-title">{title}</p>
      {children}
      {actions ? <div className="button-row">{actions}</div> : null}
    </div>
  );
}
