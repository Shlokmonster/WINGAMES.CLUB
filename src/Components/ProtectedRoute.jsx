import { Navigate, useLocation } from 'react-router-dom';
import { useSession } from '../lib/useSession';
import { PageLoader } from './ui';

export default function ProtectedRoute({ children }) {
  const { ready, user } = useSession();
  const location = useLocation();

  if (!ready) return <PageLoader />;
  if (!user) return <Navigate to="/auth" replace state={{ from: location.pathname }} />;
  return children;
}
