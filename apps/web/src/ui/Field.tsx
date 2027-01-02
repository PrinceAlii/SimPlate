import { useId, type ReactNode } from "react";
import { cx } from "./cx";
import { StatusText } from "./StatusText";

/** Spread onto the input, select or textarea so the label and the error belong to it. */
export interface FieldControl {
  id: string;
  "aria-invalid": true | undefined;
  "aria-describedby": string | undefined;
}

interface FieldProps {
  label: string;
  /** Authored message. Its presence marks the control invalid. */
  error?: string | null | undefined;
  /** `alert` announces the error when it appears. */
  errorRole?: "alert";
  /** Only when code has to find the control by id. */
  id?: string;
  className?: string;
  children: (control: FieldControl) => ReactNode;
}

export function Field({ label, error, errorRole, id, className, children }: FieldProps) {
  const generated = useId();
  const controlId = id ?? generated;
  const errorId = `${controlId}-error`;
  return (
    <div className={cx("field", className)}>
      <label htmlFor={controlId}>{label}</label>
      {children({ id: controlId, "aria-invalid": error ? true : undefined, "aria-describedby": error ? errorId : undefined })}
      {error ? (
        <StatusText tone="problem" id={errorId} role={errorRole}>
          {error}
        </StatusText>
      ) : null}
    </div>
  );
}
