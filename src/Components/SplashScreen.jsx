import { BrandLogo } from './ui';

export default function SplashScreen({ fading }) {
  return (
    <div className={`splash ${fading ? 'fading' : ''}`} aria-hidden="true">
      <div className="rings">
        <i style={{ width: 220, height: 220 }} />
        <i style={{ width: 340, height: 340, opacity: 0.5 }} />
        <i style={{ width: 470, height: 470, opacity: 0.25 }} />
      </div>
      <div style={{ position: 'relative' }}>
        <BrandLogo size={200} />
        <p className="muted small mt8">Play Ludo. Win real cash.</p>
        <div className="dots"><i /><i /><i /></div>
      </div>
      <p className="foot xs faint">18+ only · Skill gaming · India</p>
    </div>
  );
}
