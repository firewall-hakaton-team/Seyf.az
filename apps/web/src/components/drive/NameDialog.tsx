import { useEffect, useRef, useState, type ReactNode } from 'react';
import { validateName } from '../../lib/drive';
import { Banner, Button, Dialog } from '../ui';

export function NameDialog({
  open,
  title,
  icon,
  label,
  initial,
  submitLabel,
  onClose,
  onSubmit,
}: {
  open: boolean;
  title: string;
  icon: ReactNode;
  label: string;
  initial: string;
  submitLabel: string;
  onClose: () => void;
  onSubmit: (name: string) => Promise<string | null>;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setValue(initial);
    setError(null);
    setBusy(false);
    const t = window.setTimeout(() => {
      const el = input.current;
      if (!el) return;
      el.focus();
      const dot = initial.lastIndexOf('.');
      el.setSelectionRange(0, dot > 0 ? dot : initial.length);
    }, 0);
    return () => window.clearTimeout(t);
  }, [open, initial]);

  const submit = async () => {
    const invalid = validateName(value);
    if (invalid) {
      setError(invalid);
      return;
    }
    const name = value.trim();
    if (name === initial) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    const failure = await onSubmit(name);
    setBusy(false);
    if (failure) setError(failure);
  };

  return (
    <Dialog
      open={open}
      onClose={() => !busy && onClose()}
      title={title}
      icon={icon}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} onClick={() => void submit()}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <form
        className="field"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="field-label" htmlFor="drive-name">
          {label}
        </label>
        <input
          ref={input}
          id="drive-name"
          className={`input ${error ? 'invalid' : ''}`}
          value={value}
          maxLength={1024}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setValue(e.target.value)}
        />
        <span className="field-hint">Names are encrypted in this browser before they reach the server.</span>
      </form>
      {error ? <Banner tone="danger" title={error} /> : null}
    </Dialog>
  );
}
