import { Center } from '@mantine/core';
import { CATEGORIES } from '@railtally/shared';
import { useEffect } from 'react';
import { createBrowserRouter, createRoutesFromElements, Navigate, Outlet, Route, RouterProvider } from 'react-router';
import { PickPasswordPage } from './components/Account.tsx';
import { Loading } from './components/Loading.tsx';
import { RouteAnnouncer } from './components/RouteAnnouncer.tsx';
import { Shell } from './components/Shell.tsx';
import { applyLanguage } from './i18n/index.ts';
import { lastCollection, useAuthStatus, useCollections } from './lib/auth.ts';
import { CATEGORY_SLUGS } from './lib/labels.ts';
import { usePreferences } from './lib/queries.ts';
import { BulkEditPage } from './pages/BulkEditPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { ImportPage } from './pages/ImportPage.tsx';
import { InsurancePage } from './pages/InsurancePage.tsx';
import { InvitePage } from './pages/InvitePage.tsx';
import { ItemDetailPage } from './pages/ItemDetailPage.tsx';
import { ItemFormPage } from './pages/ItemFormPage.tsx';
import { ItemsPage } from './pages/ItemsPage.tsx';
import { ListsPage } from './pages/ListsPage.tsx';
import { LocationsPage } from './pages/LocationsPage.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { NewSetPage } from './pages/NewSetPage.tsx';
import { NotFoundPage } from './pages/NotFoundPage.tsx';
import { OrderDetailPage } from './pages/OrderDetailPage.tsx';
import { OrderFormPage } from './pages/OrderFormPage.tsx';
import { OrdersPage } from './pages/OrdersPage.tsx';
import { PhoneSetupPage } from './pages/PhoneSetupPage.tsx';
import { ReportsPage } from './pages/ReportsPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { ShowModePage } from './pages/ShowModePage.tsx';
import { TrackPage } from './pages/TrackPage.tsx';

/** Follows the signed-in person's language choice (Settings → Account). */
function LanguageSync() {
  const preferences = usePreferences();
  const chosen = preferences.data?.['display.language'];
  const loaded = preferences.isSuccess;
  useEffect(() => {
    if (loaded) applyLanguage(chosen);
  }, [loaded, chosen]);
  return null;
}

export function App() {
  const status = useAuthStatus();
  // Invite links work signed in or not (decided 2026-11-28).
  if (window.location.pathname.startsWith('/invite/')) return <InvitePage />;
  // The desktop app's phone setup page (5.2): before the phone signs in or trusts anything.
  if (window.location.pathname === '/phone-setup') return <PhoneSetupPage />;
  if (status.isPending) return <FullScreenLoader />;
  // A demo install (railtally.app) shows visitors the sign-in page with "Try the demo" instead.
  if (status.data?.setupRequired && !status.data.demo?.enabled) {
    window.location.replace('/setup');
    return <FullScreenLoader />;
  }
  // Opened without signing in: /login still lets someone else sign in as themselves.
  // A single sign-on sign-in waiting to be linked shows there too.
  const switching =
    Boolean(status.data?.openedAs) && (window.location.pathname === '/login' || Boolean(status.data?.pendingLink));
  if (!status.data?.user || switching) return <LoginPage status={status.data ?? null} error={status.error} />;
  if (status.data.user.mustChangePassword) return <PickPasswordPage user={status.data.user} />;
  return <RouterProvider router={appRouter()} />;
}

/** `/` opens the collection used last on this browser, or the first one. */
function Home() {
  const collections = useCollections(true);
  if (collections.isPending) return <FullScreenLoader />;
  const list = collections.data ?? [];
  const pick = list.find((c) => c.id === lastCollection()) ?? list[0];
  if (!pick) return <NotFoundPage message="You're not a member of any collection yet." />;
  return <Navigate to={`/c/${pick.id}`} replace />;
}

export function FullScreenLoader() {
  return (
    <Center h="100vh">
      <Loading />
    </Center>
  );
}

// A data router (not <BrowserRouter>), so forms can warn before an in-app page change or the
// back button throws away unsaved changes (useBlocker; web design audit WD-7, 2026-12-12).
// Made once, the first time a signed-in person gets past the checks in App.
let router: ReturnType<typeof createBrowserRouter> | null = null;
function appRouter() {
  router ??= createBrowserRouter(
    createRoutesFromElements(
      <Route element={<Root />}>
        <Route path="/" element={<Home />} />
        {/* Show mode is full screen, outside the app shell (3.3). */}
        <Route path="/c/:collectionId/show" element={<ShowModePage />} />
        <Route path="/c/:collectionId" element={<ShellRoute />}>
          <Route index element={<DashboardPage />} />
          <Route path="items" element={<ItemsPage />} />
          {CATEGORIES.filter((c) => c !== 'track').map((c) => (
            <Route key={c} path={CATEGORY_SLUGS[c]} element={<ItemsPage key={c} category={c} />} />
          ))}
          <Route path="items/new" element={<ItemFormPage />} />
          <Route path="items/bulk" element={<BulkEditPage />} />
          <Route path="sets/new" element={<NewSetPage />} />
          <Route path="items/:itemId" element={<ItemDetailPage />} />
          <Route path="items/:itemId/edit" element={<ItemFormPage />} />
          <Route path="track" element={<TrackPage />} />
          <Route path="orders" element={<OrdersPage />} />
          <Route path="orders/new" element={<OrderFormPage />} />
          <Route path="orders/:orderId" element={<OrderDetailPage />} />
          <Route path="orders/:orderId/edit" element={<OrderFormPage key="edit" />} />
          <Route path="lists" element={<ListsPage />} />
          <Route path="locations" element={<LocationsPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="import" element={<ImportPage />} />
          <Route path="insurance" element={<InsurancePage />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Route>,
    ),
  );
  return router;
}

/** Everything every page has: the language follows the person's choice, page changes are read out. */
function Root() {
  return (
    <>
      <LanguageSync />
      <RouteAnnouncer />
      <Outlet />
    </>
  );
}

/** The app shell, with the signed-in person (App shows the router only once there is one). */
function ShellRoute() {
  const user = useAuthStatus().data?.user;
  return user ? <Shell user={user} /> : null;
}
