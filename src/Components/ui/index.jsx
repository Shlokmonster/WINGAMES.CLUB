import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { LuChevronLeft, LuCopy, LuCheck, LuX } from 'react-icons/lu';
import { avatarColor, initial } from '../../lib/format';
import { useCopy } from '../../lib/useCopy';

/** The WinGames eagle emblem (from the original logo), in a rounded tile. */
export function LogoMark({ size }) {
  return <img className={`logo-mark ${size || ''}`} src="/brand/emblem-256.jpg" alt="" width="34" height="34" />;
}

/** The full WinGames.club logo (eagle + wordmark). */
export function BrandLogo({ size = 160, className = '' }) {
  return (
    <img
      className={`brand-logo ${className}`}
      src="/brand/logo-640.jpg"
      alt="WinGames.club"
      width={size}
      height={size}
      style={{ width: size, height: size }}
    />
  );
}

export function Avatar({ name = '', src, size, online, offline, unknown }) {
  if (unknown) return <span className={`av q ${size || ''}`}>?</span>;
  return (
    <span className={`av ${avatarColor(name)} ${size || ''} ${offline ? 'off' : ''}`}>
      {src ? <img src={src} alt="" /> : initial(name)}
      {online && <span className="on-dot" />}
    </span>
  );
}

export function Spinner({ large }) {
  return <span className={`spinner ${large ? 'lg' : ''}`} aria-label="Loading" />;
}

export function PageLoader() {
  return <div className="page-loader"><div className="dots"><i /><i /><i /></div></div>;
}

export function PageBar({ title, back = true, right, onBack }) {
  const navigate = useNavigate();
  return (
    <div className="pagebar">
      {back && (
        <button className="icon-btn" aria-label="Back" onClick={onBack || (() => navigate(-1))}>
          <LuChevronLeft />
        </button>
      )}
      <h1>{title}</h1>
      {right}
    </div>
  );
}

export function EmptyState({ icon, title, children }) {
  return (
    <div className="empty">
      <div className="ico lg accent">{icon}</div>
      <b>{title}</b>
      {children && <small>{children}</small>}
    </div>
  );
}

export function Sheet({ open, onClose, children, label }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="sheet" role="dialog" aria-modal="true" aria-label={label}>
        <div className="grab" />
        {children}
      </div>
    </>
  );
}

export function Lightbox({ src, onClose }) {
  if (!src) return null;
  return (
    <div className="lightbox" onClick={onClose} role="dialog" aria-modal="true">
      <button className="icon-btn" aria-label="Close" onClick={onClose}><LuX /></button>
      <img src={src} alt="" onClick={(e) => e.stopPropagation()} />
    </div>
  );
}

export function CopyButton({ text, label = 'Copy', className = 'btn ghost sm' }) {
  const [copied, copy] = useCopy();
  return (
    <button type="button" className={className} onClick={() => copy(text)}>
      {copied ? <LuCheck /> : <LuCopy />}{copied ? 'Copied' : label}
    </button>
  );
}

/** Small step indicator: steps = ['Amount','Pay','Confirm'], current = index */
export function MiniSteps({ steps, current }) {
  return (
    <div className="mini-steps">
      {steps.map((s, i) => (
        <FragmentStep key={s} label={s} index={i} current={current} last={i === steps.length - 1} />
      ))}
    </div>
  );
}
function FragmentStep({ label, index, current, last }) {
  const state = index < current ? 'done' : index === current ? 'on' : '';
  return (
    <>
      <span className={state}><i>{index < current ? '✓' : index + 1}</i>{label}</span>
      {!last && <b />}
    </>
  );
}
