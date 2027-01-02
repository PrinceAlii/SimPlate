import type { ReactNode } from "react";
import { cx } from "./cx";

interface ListRowProps {
  title: string;
  /** Tooltip for a title that may be cut off. */
  tooltip?: string;
  /** Lines under the title. */
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
  titleClassName?: string;
}

/** A named item with its actions, inside a `ul`. */
export function ListRow({ title, tooltip, children, actions, className, titleClassName }: ListRowProps) {
  return (
    <li className={cx("list-row", className)}>
      <div className="list-main">
        <span className={cx("list-title", titleClassName)} title={tooltip}>
          {title}
        </span>
        {children}
      </div>
      {actions ? <div className="list-actions">{actions}</div> : null}
    </li>
  );
}
