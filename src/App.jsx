import React, { useEffect, useState, Suspense } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { ToastContainer } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';

import TopBar from './Components/layout/TopBar';
import BottomTabs from './Components/layout/BottomTabs';
import Auth from './Components/Auth';
import ProtectedRoute from './Components/ProtectedRoute';
import SplashScreen from './Components/SplashScreen';
import { PageLoader } from './Components/ui';

// Pages are code-split
const Hero = React.lazy(() => import('./Pages/Hero'));
const Support = React.lazy(() => import('./Pages/Support'));
const KycPage = React.lazy(() => import('./Pages/Kyc'));
const PlayGames = React.lazy(() => import('./Pages/PlayGames'));
const Wallet = React.lazy(() => import('./Pages/Wallet'));
const History = React.lazy(() => import('./Pages/History'));
const MatchVerification = React.lazy(() => import('./Pages/Matchverfication'));
const ReferPage = React.lazy(() => import('./Pages/Refer'));
const AboutUs = React.lazy(() => import('./Pages/AboutUs'));
const Account = React.lazy(() => import('./Components/Profile'));
const ForgotPassword = React.lazy(() => import('./Pages/ForgotPassword'));
const AdminDashboard = React.lazy(() => import('./Pages/admin/AdminDashboard'));

// Full-screen flows that hide the top bar and tab bar.
const BARE_ROUTES = ['/auth', '/forgot-password'];

function App() {
  const [showSplash, setShowSplash] = useState(true);
  const [splashFading, setSplashFading] = useState(false);
  const { pathname } = useLocation();

  useEffect(() => {
    const fade = setTimeout(() => setSplashFading(true), 1800);
    const hide = setTimeout(() => setShowSplash(false), 2300);
    return () => { clearTimeout(fade); clearTimeout(hide); };
  }, []);

  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);

  const bare = BARE_ROUTES.includes(pathname);

  return (
    <div className="app">
      {showSplash && <SplashScreen fading={splashFading} />}
      {!bare && <TopBar />}

      <main className={`app-main ${bare ? 'no-tabs' : ''}`} key={pathname}>
        <Suspense fallback={<PageLoader />}>
          <Routes>
            <Route path="/" element={<Hero />} />
            <Route path="/auth" element={<Auth />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/support" element={<Support />} />
            <Route path="/aboutus" element={<AboutUs />} />
            <Route path="/profile" element={<ProtectedRoute><Account /></ProtectedRoute>} />
            <Route path="/playgames" element={<ProtectedRoute><PlayGames /></ProtectedRoute>} />
            <Route path="/wallet" element={<ProtectedRoute><Wallet /></ProtectedRoute>} />
            <Route path="/history" element={<ProtectedRoute><History /></ProtectedRoute>} />
            <Route path="/kyc" element={<ProtectedRoute><KycPage /></ProtectedRoute>} />
            <Route path="/match-verification" element={<ProtectedRoute><MatchVerification /></ProtectedRoute>} />
            <Route path="/refer" element={<ProtectedRoute><ReferPage /></ProtectedRoute>} />
            <Route path="/admin" element={<ProtectedRoute><AdminDashboard /></ProtectedRoute>} />
            <Route path="/admin/password-resets" element={<Navigate to="/admin?tab=resets" replace />} />
            {/* Share was merged into Refer & Earn */}
            <Route path="/share" element={<Navigate to="/refer?share=1" replace />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </main>

      {!bare && <BottomTabs />}

      <ToastContainer
        position="top-center"
        autoClose={3500}
        newestOnTop
        closeOnClick
        pauseOnFocusLoss={false}
        theme="dark"
        limit={3}
      />
    </div>
  );
}

export default App;
