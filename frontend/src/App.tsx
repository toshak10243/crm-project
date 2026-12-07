import PermissionSync from './components/PermissionSync';
import { useAuthStore } from './store/auth.store';
import { useState, useEffect, Suspense, useMemo } from 'react';
import { RouterProvider } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { router } from './router';
import { SessionExpiredModal } from './components/common/SessionExpiredModal';
import { SESSION_EXPIRED_EVENT } from './lib/api';

// React Query client setup - configured for instant live sync without manual browser refreshes
const createQueryClient = () => new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: true, // Auto-refetch when tab is focused
      refetchOnMount: 'always',   // Always fetch fresh data on navigation across all pages
      staleTime: 0,               // 0ms stale time: never serve stale cached data when user enters new records
    },
  },
});

function App() {
  const identity = useAuthStore(state => `${state.user?.companySlug || 'public'}:${state.user?.id || 'public'}`);
  const queryClient = useMemo(() => { void identity; return createQueryClient(); }, [identity]);
  const [showExpiredModal, setShowExpiredModal] = useState(false);

  useEffect(() => {
    const handleExpired = () => {
      if (window.location.pathname !== '/login') setShowExpiredModal(true);
    };

    const unsubscribe = router.subscribe(state => { if (state.location.pathname === '/login') setShowExpiredModal(false); });
    const unsubscribeAuth = useAuthStore.subscribe(state => { if (state.accessToken) setShowExpiredModal(false); });
    window.addEventListener(SESSION_EXPIRED_EVENT, handleExpired);
    return () => {
      unsubscribe();
      unsubscribeAuth();
      window.removeEventListener(SESSION_EXPIRED_EVENT, handleExpired);
    };
  }, []);

  const handleLoginAgain = () => {
    setShowExpiredModal(false);
    window.location.href = '/login';
  };

  return (
    <QueryClientProvider client={queryClient}>
      <PermissionSync/><Suspense fallback={<div role="status" className="min-h-screen flex items-center justify-center text-sm text-slate-500">Loading workspace…</div>}><RouterProvider router={router} /></Suspense>
      <SessionExpiredModal
        isOpen={showExpiredModal && window.location.pathname !== '/login'}
        onLoginAgain={handleLoginAgain}
      />
    </QueryClientProvider>
  );
}

export default App;
