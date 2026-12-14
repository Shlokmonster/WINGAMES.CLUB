import { createContext, useContext } from 'react';

/** Signed-in user, profile and live wallet balance — provided by <SessionProvider> (lib/session.jsx). */
export const SessionContext = createContext(null);

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside <SessionProvider>');
  return ctx;
}
