/**
 * A 6-digit PIN field. Digits only, masked, numeric keyboard on mobile.
 * The value is always the raw digits; the parent validates length.
 */
export function PinInput({
  id,
  label,
  value,
  onChange,
  disabled,
  autoFocus,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  return (
    <div className="pin-field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="password"
        inputMode="numeric"
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        maxLength={6}
        pattern="[0-9]*"
        value={value}
        onChange={event => onChange(event.target.value.replace(/\D/g, '').slice(0, 6))}
        disabled={disabled}
        autoFocus={autoFocus}
        aria-label={label}
      />
    </div>
  );
}
