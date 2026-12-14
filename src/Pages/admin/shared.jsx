import { useEffect, useState } from 'react';
import { Sheet, Spinner } from '../../Components/ui';

/**
 * Confirmation sheet for anything that moves money or tells a player "no".
 * confirm = { title, body, cta, tone, note: 'optional' | 'required' | undefined, notePlaceholder, onConfirm(note) }
 */
export function ConfirmSheet({ confirm, onClose }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setNote(''); setBusy(false); }, [confirm]);
  if (!confirm) return null;
  const needsNote = confirm.note === 'required' && note.trim().length < 3;
  const go = async () => {
    setBusy(true);
    const ok = await confirm.onConfirm(note.trim());
    setBusy(false);
    if (ok !== false) onClose();
  };
  return (
    <Sheet open onClose={busy ? undefined : onClose} label={confirm.title}>
      <h2>{confirm.title}</h2>
      {confirm.body && <div className="small muted mt8" style={{ lineHeight: 1.5 }}>{confirm.body}</div>}
      {confirm.note && (
        <div className="field mt16">
          <label htmlFor="adm-note">{confirm.note === 'required' ? 'Reason (the player sees this)' : 'Note (optional)'}</label>
          <div className="input"><input id="adm-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder={confirm.notePlaceholder || ''} /></div>
        </div>
      )}
      <button className={`btn ${confirm.tone || 'primary'} mt16`} onClick={go} disabled={busy || needsNote}>
        {busy && <Spinner />}{confirm.cta}
      </button>
      <button className="btn text mt8" onClick={onClose} disabled={busy}>Cancel</button>
    </Sheet>
  );
}

export function StatusSeg({ value, onChange, options }) {
  return (
    <div className="seg mt12">
      {options.map(([v, label]) => (
        <button key={v} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>{label}</button>
      ))}
    </div>
  );
}
