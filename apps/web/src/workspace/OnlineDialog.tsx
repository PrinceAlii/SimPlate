import { useState } from "react";
import { Button } from "../ui/Button";
import { Field } from "../ui/Field";
import { StatusText } from "../ui/StatusText";
import { t } from "../i18n/strings";
import { normalizeServiceUrl } from "../online/config";
import { Modal } from "../ui/Modal";

const REASON = { empty: "online.empty", invalid: "online.invalid", insecure: "online.insecure", not_plain: "online.notPlain" } as const;

/** The address of the SimPlate service that provides weather and network data. It is kept on this device. */
export function OnlineDialog({ current, onSave, onRemove, onClose }: { current: string | null; onSave: (url: string) => void; onRemove: () => void; onClose: () => void }) {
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
          {current !== null ? <Button onClick={onRemove}>{t("online.remove")}</Button> : null}
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant="primary" onClick={save}>
            {t("online.save")}
          </Button>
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
        <Field label={t("online.address")} error={error ? t(REASON[error]) : null} errorRole="alert">
          {(control) => (
            <input
              {...control}
              type="text"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://"
              value={value}
              onChange={(event) => {
                setValue(event.target.value);
                setError(null);
              }}
            />
          )}
        </Field>
        <StatusText>{t("online.disclosure")}</StatusText>
      </form>
    </Modal>
  );
}
