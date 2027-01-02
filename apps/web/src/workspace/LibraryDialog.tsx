import { useMemo, useState } from "react";
import { t, pagesLabel } from "../i18n/strings";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { Field } from "../ui/Field";
import { ListRow } from "../ui/ListRow";
import { StatusText } from "../ui/StatusText";
import { displayName, type LibraryItem } from "../storage/libraryStore";

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

interface LibraryDialogProps {
  items: LibraryItem[];
  /**
   * Set when the pilot searches for a plate to link to a named slot. Each row then offers a link,
   * and rows the matcher supports are marked and listed first.
   */
  linkTo?: { label: string; suggests: (item: LibraryItem) => boolean };
  onOpen: (item: LibraryItem) => void;
  onImport: () => void;
  onClose: () => void;
}

export function LibraryDialog({ items, linkTo, onOpen, onImport, onClose }: LibraryDialogProps) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matching = q ? items.filter((i) => i.name.toLowerCase().includes(q)) : items;
    if (!linkTo) return matching;
    // Stable sort: suggested rows first, then the existing newest-first order.
    return [...matching].sort((a, b) => Number(linkTo.suggests(b)) - Number(linkTo.suggests(a)));
  }, [items, query, linkTo]);

  return (
    <Modal
      title={linkTo ? t("library.findFor", linkTo.label) : t("library.title")}
      onClose={onClose}
      wide
      footer={
        <Button icon="upload" onClick={onImport}>
          {t("strip.import")}
        </Button>
      }
    >
      <Field label={t("library.search")}>
        {(control) => <input {...control} type="search" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />}
      </Field>
      {items.length === 0 ? (
        <StatusText>{t("library.empty")}</StatusText>
      ) : shown.length === 0 ? (
        <StatusText>{t("library.noMatch")}</StatusText>
      ) : (
        <ul className="library-list">
          {shown.map((item) => (
            <ListRow
              key={item.sha256}
              className="library-row"
              titleClassName="library-name"
              title={displayName(item.name)}
              tooltip={item.name}
              actions={
                <Button
                  aria-label={linkTo ? t("library.linkNamed", displayName(item.name), linkTo.label) : t("library.openNamed", displayName(item.name))}
                  onClick={() => onOpen(item)}
                >
                  {linkTo ? t("library.link") : t("library.open")}
                </Button>
              }
            >
              {linkTo?.suggests(item) ? <span className="library-suggested">{t("library.suggested")}</span> : null}
              <span className="list-meta">
                {pagesLabel(item.pageCount)} · {formatSize(item.size)} · {t("library.imported", dateFormat.format(new Date(item.importedAt)))}
              </span>
            </ListRow>
          ))}
        </ul>
      )}
    </Modal>
  );
}
