import { useId, useState } from "react";
import { t } from "../i18n/strings";
import { normalizeServiceUrl } from "../online/config";
import { Modal } from "../ui/Modal";

const REASON = { empty: "online.empty", invalid: "online.invalid", insecure: "online.insecure", not_plain: "online.notPlain" } as const;

/** The address of the SimPlate service that provides weather and network data. It is kept on this device. */
export function OnlineDialog({ current, onSave, onRemove, onClose }: { current: string | null; onSave: (url: string) => void; onRemove: () => void; onClose: () => void }) {
  const id = useId();
  const [value, setValue] = useState(current ?? "");
  const [error, setError] = useState<keyof typeof REASON | null>(null);

  const save = () => {
    const checked = normalizeServiceUrl(value);
    if (checked.ok) onSave(checked.url);
    else setError(checked.reason);
  };

  return (
    <Modal
      title={t("online.open")}
      onClose={onClose}
      footer={
        <>
          {current !== null ? (
            <button type="button" className="button" onClick={onRemove}>
              {t("online.remove")}
            </button>
          ) : null}
          <button type="button" className="button" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="button" className="button button-primary" onClick={save}>
            {t("online.save")}
          </button>
        </>
      }
    >
      <form
        className="online-form"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <div className="field">
          <label htmlFor={`${id}-url`}>{t("online.address")}</label>
          <input
            id={`${id}-url`}
            type="text"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://"
            value={value}
            aria-invalid={error !== null}
            aria-describedby={error ? `${id}-error` : undefined}
            onChange={(event) => {
              setValue(event.target.value);
              setError(null);
            }}
          />
        </div>
        {error ? (
          <p id={`${id}-error`} className="field-error" role="alert">
            {t(REASON[error])}
          </p>
        ) : null}
        <p className="list-status">{t("online.disclosure")}</p>
      </form>
    </Modal>
  );
}
