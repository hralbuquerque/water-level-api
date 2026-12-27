/** A row of single-choice chips (radio group). `options` are { id, label }. */
export default function ChipGroup({ label, options, value, onChange, className = '' }) {
  return (
    <div className={`hx-chips ${className}`} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          className="hx-chip"
          onClick={() => onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
