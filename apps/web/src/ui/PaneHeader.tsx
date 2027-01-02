import type { ReactNode } from "react";

/** The title row of a pane, side panel or dialog, with its tools on the right. */
export function PaneHeader({ title, titleId, children }: { title: string; titleId?: string; children?: ReactNode }) {
  return (
    <div className="pane-head">
      <h2 id={titleId}>{title}</h2>
      {children ? <div className="pane-tools">{children}</div> : null}
    </div>
  );
}
