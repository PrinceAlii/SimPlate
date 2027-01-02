import { useId, type ReactNode } from "react";

/** A titled group inside a dialog or panel. The heading names the region. */
export function Section({ title, describedBy, children }: { title: string; describedBy?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="section" aria-labelledby={id} aria-describedby={describedBy}>
      <h3 id={id}>{title}</h3>
      {children}
    </section>
  );
}
