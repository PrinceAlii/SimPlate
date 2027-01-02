/** One labelled value inside a `dl`. */
export function Readout({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="value-pair">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
