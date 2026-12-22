import { Center, Container } from '@mantine/core';
import { CATEGORIES } from '@railtally/shared';
import { lazy, Suspense, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  createBrowserRouter,
  createRoutesFromElements,
  Navigate,
  Outlet,
  Route,
  RouterProvider,
  useLocation,
} from 'react-router';
import { PickPasswordPage } from './components/Account.tsx';
import { LoadError } from './components/LoadError.tsx';
import { Loading } from './components/Loading.tsx';
import { RouteAnnouncer } from './components/RouteAnnouncer.tsx';
import { RouteError } from './components/RouteError.tsx';
import { Shell } from './components/Shell.tsx';
import { applyLanguage } from './i18n/index.ts';
import { lastCollection, useAuthStatus, useCollections } from './lib/auth.ts';
import { CATEGORY_SLUGS } from './lib/labels.ts';
import { updateOnNavigation } from './lib/pwa.ts';
import { usePreferences } from './lib/queries.ts';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { InvitePage } from './pages/InvitePage.tsx';
import { ItemsPage } from './pages/ItemsPage.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { NotFoundPage } from './pages/NotFoundPage.tsx';
import { PhoneSetupPage } from './pages/PhoneSetupPage.tsx';

// Pages most visits don't open load on first use, so a phone reads less script before the
// first screen (React audit RP-1, 2026-12-12). The service worker still precaches every file,
// so they open offline too. Home and the item lists stay in the first download.
const BulkEditPage = lazy(() => import('./pages/BulkEditPage.tsx').then((m) => ({ default: m.BulkEditPage })));
const ImportPage = lazy(() => import('./pages/ImportPage.tsx').then((m) => ({ default: m.ImportPage })));
const InsurancePage = lazy(() => import('./pages/InsurancePage.tsx').then((m) => ({ default: m.InsurancePage })));
const ItemDetailPage = lazy(() => import('./pages/ItemDetailPage.tsx').then((m) => ({ default: m.ItemDetailPage })));
const ItemFormPage = lazy(() => import('./pages/ItemFormPage.tsx').then((m) => ({ default: m.ItemFormPage })));
const ListsPage = lazy(() => import('./pages/ListsPage.tsx').then((m) => ({ default: m.ListsPage })));
const LocationsPage = lazy(() => import('./pages/LocationsPage.tsx').then((m) => ({ default: m.LocationsPage })));
const NewSetPage = lazy(() => import('./pages/NewSetPage.tsx').then((m) => ({ default: m.NewSetPage })));
const OrderDetailPage = lazy(() => import('./pages/OrderDetailPage.tsx').then((m) => ({ default: m.OrderDetailPage })));
const OrderFormPage = lazy(() => import('./pages/OrderFormPage.tsx').then((m) => ({ default: m.OrderFormPage })));
const OrdersPage = lazy(() => import('./pages/OrdersPage.tsx').then((m) => ({ default: m.OrdersPage })));
const ReportsPage = lazy(() => import('./pages/ReportsPage.tsx').then((m) => ({ default: m.ReportsPage })));
const SeriesDetailPage = lazy(() => import('./pages/SeriesPage.tsx').then((m) => ({ default: m.SeriesDetailPage })));
const ServicePage = lazy(() => import('./pages/ServicePage.tsx').then((m) => ({ default: m.ServicePage })));
const SeriesListPage = lazy(() => import('./pages/SeriesPage.tsx').then((m) => ({ default: m.SeriesListPage })));
const SpendingDetailPage = lazy(() =>
  import('./pages/SpendingDetailPage.tsx').then((m) => ({ default: m.SpendingDetailPage })),
);
const SettingsPage = lazy(() => import('./pages/SettingsPage.tsx').then((m) => ({ default: m.SettingsPage })));
const ShowModePage = lazy(() => import('./pages/ShowModePage.tsx').then((m) => ({ default: m.ShowModePage })));
const TrackPage = lazy(() => import('./pages/TrackPage.tsx').then((m) => ({ default: m.TrackPage })));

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
  const { t } = useTranslation('shell');
  const collections = useCollections(true);
  if (collections.isPending) return <FullScreenLoader />;
  // A failed request isn't "no collections" (pre-beta review): say why, with Try again.
  if (!collections.data) {
    return (
      <Container size="sm" py="xl">
        <LoadError error={collections.error} retry={() => collections.refetch()} />
      </Container>
    );
  }
  const list = collections.data;
  const pick = list.find((c) => c.id === lastCollection()) ?? list[0];
  if (!pick) return <NotFoundPage message={t('noCollections')} />;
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
      <Route element={<Root />} errorElement={<RouteError />}>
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
          <Route path="service" element={<ServicePage />} />
          <Route path="series" element={<SeriesListPage />} />
          <Route path="series/:seriesId" element={<SeriesDetailPage key="series" />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="import" element={<ImportPage />} />
          <Route path="insurance" element={<InsurancePage />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="reports/spending/:year" element={<SpendingDetailPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Route>,
    ),
  );
  return router;
}

/** Everything every page has: the language follows the person's choice, page changes are read out. */
/** Moving to another page is a safe moment to take a waiting new version (lib/pwa.ts). */
function UpdateOnNavigation() {
  const { pathname } = useLocation();
  const last = useRef(pathname);
  useEffect(() => {
    if (last.current === pathname) return; // the first page, not a move
    last.current = pathname;
    updateOnNavigation();
  }, [pathname]);
  return null;
}

function Root() {
  return (
    <>
      <UpdateOnNavigation />
      <LanguageSync />
      <RouteAnnouncer />
      <Suspense fallback={<FullScreenLoader />}>
        <Outlet />
      </Suspense>
    </>
  );
}

/** The app shell, with the signed-in person (App shows the router only once there is one). */
function ShellRoute() {
  const user = useAuthStatus().data?.user;
  return user ? <Shell user={user} /> : null;
}
