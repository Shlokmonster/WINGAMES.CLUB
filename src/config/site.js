// Single source of truth for business copy and rules shown in the UI.
// Change a value here and every page picks it up.

export const SITE = {
  name: 'WinGames.club',
  domain: 'wingames.club',

  // Placeholder support number — one number everywhere until the real one is decided.
  supportPhone: '+91 99999 88888',
  supportPhoneHref: 'tel:+919999988888',
  supportWhatsAppHref: 'https://wa.me/919999988888',
  supportEmail: 'wingameshelp@gmail.com',
  developerEmail: 'info@wingames.club',
  // Placeholders carried over from the old Support page — replace with the real handles.
  telegramHref: 'https://t.me/+919999988888',
  instagramHref: 'https://instagram.com/youraccount',

  upiId: '2004sharmamohiit0123@gmail.com',
};

export const RULES = {
  minBattle: 50,
  minDeposit: 100,
  minWithdrawal: 150,
  prizeMultiplier: 2,       // prize = entry × 2 (server/index.cjs createBattle)
  referralPercent: 2,       // referrer earns 2% of a referred friend's winnings
  signupBonus: 50,          // every new account gets ₹50
  kycRequiredAbove: 500,    // a single withdrawal above this needs approved KYC (lib/httpApi.cjs)
  roomCodeSeconds: 180,
  reconnectSeconds: 30,
  restrictedStates: ['Assam', 'Odisha', 'Sikkim', 'Nagaland', 'Telangana', 'Andhra Pradesh', 'Tamil Nadu', 'Karnataka'],
};

export const STAKES = [50, 100, 250, 500, 1000]; // preset buttons; any amount can still be typed
export const DEPOSIT_CHIPS = [100, 500, 1000, 2000, 5000];
export const WITHDRAW_CHIPS = [150, 500, 1000, 2000, 5000];
