import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, RouterProvider, useRouteError } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import './styles.css';
import { queryClient } from './api';
import { RequireAuth, useMe, nextRoute } from './auth';
import { ToastProvider, PageSkeleton, ErrorState } from './ui';
import { WorkspaceLayout } from './shell';
import { LoginPage, ConnectPage, ForgotPage, ResetPage, InvitePage, MfaPage, SelectWorkspacePage, NoAccessPage, DevMailPage } from './pages/public';
import { DashboardPage, NotificationsPage, ModuleStubPage, ProfilePage } from './pages/dashboard';
import { OnboardingPage } from './pages/onboarding';
import { OrganizationPage, SitesPage, TeamPage, RolesPage } from './pages/settings';
import { ClientsPage, ClientCardPage, BrokersPage, AuditPage } from './pages/directory';
import { PlatformLayout, PlatformOverviewPage, PlatformRequestsPage, PlatformTenantsPage, PlatformTenantPage, PlatformUsersPage, PlatformUserPage, PlatformAuditPage } from './pages/platform';
import { RailOverviewPage, WagonsPage, WagonCardPage, RequestsPage, CensusListPage, CensusPage, WeighingsPage, AgreementsPage } from './pages/rail';
import { BookingsPage } from './pages/bookings';
import { FinancePage } from './pages/finance';
import { ReportsPage, ProblemsPage } from './pages/reports';
import { ClientRequestsPage } from './pages/client-requests';
import {
  PortalIndex, PortalLayout, PortalHomePage, PortalCargoPage, PortalCargoCardPage, PortalWagonsPage, PortalBookingsPage, PortalRequestsPage,
  PortalDocumentsPage, PortalFinancePage, PortalTeamPage, PortalNotificationsPage, PortalInvitePage,
} from './pages/portal';
import { SvhOverviewPage, NewArrivalPage, ArrivalCardPage, ConsignmentCardPage } from './pages/svh';

function Home() {
  const me = useMe();
  if (me.isPending) return <PageSkeleton />;
  return <Navigate to={me.data?.user ? nextRoute(me.data) : '/login'} replace />;
}
function RouteError() {
  const e = useRouteError();
  return <div className="center-page"><ErrorState error={e} onRetry={() => window.location.reload()} /></div>;
}
const guard = (el: React.ReactNode) => <RequireAuth>{el}</RequireAuth>;

const router = createBrowserRouter([
  { path: '/', element: <Home />, errorElement: <RouteError /> },
  { path: '/login', element: <LoginPage /> },
  { path: '/connect', element: <ConnectPage /> },
  { path: '/forgot-password', element: <ForgotPage /> },
  { path: '/reset-password/:token', element: <ResetPage /> },
  { path: '/invite/:token', element: <InvitePage /> },
  { path: '/mfa', element: <MfaPage /> },
  // Этап F: кабинет клиента — отдельная раскладка и отдельный API; внутренний /app клиенту не открывается
  { path: '/portal/invite/:token', element: <PortalInvitePage /> },
  { path: '/portal', element: guard(<PortalIndex />) },
  {
    path: '/portal/:memberId', element: guard(<PortalLayout />), errorElement: <RouteError />,
    children: [
      { index: true, element: <PortalHomePage /> },
      { path: 'cargo', element: <PortalCargoPage /> },
      { path: 'cargo/:id', element: <PortalCargoCardPage /> },
      { path: 'wagons', element: <PortalWagonsPage /> },
      { path: 'bookings', element: <PortalBookingsPage /> },
      { path: 'requests', element: <PortalRequestsPage /> },
      { path: 'documents', element: <PortalDocumentsPage /> },
      { path: 'finance', element: <PortalFinancePage /> },
      { path: 'team', element: <PortalTeamPage /> },
      { path: 'notifications', element: <PortalNotificationsPage /> },
      { path: '*', element: <PortalHomePage /> },
    ],
  },
  { path: '/select-workspace', element: guard(<SelectWorkspacePage />) },
  { path: '/no-access', element: guard(<NoAccessPage />) },
  {
    path: '/platform-admin', element: guard(<PlatformLayout />),
    children: [
      { index: true, element: <PlatformOverviewPage /> },
      { path: 'requests', element: <PlatformRequestsPage /> },
      { path: 'tenants', element: <PlatformTenantsPage /> },
      { path: 'tenants/:id', element: <PlatformTenantPage /> },
      { path: 'users', element: <PlatformUsersPage /> },
      { path: 'users/:id', element: <PlatformUserPage /> },
      { path: 'audit', element: <PlatformAuditPage /> },
    ],
  },
  // Демо-почта: в production доступ проверяет сервер (только админ платформы с MFA при DEMO_MAILBOX=1)
  { path: '/dev/mail', element: <DevMailPage /> },
  {
    path: '/app/:tenantId',
    element: guard(<WorkspaceLayout />),
    errorElement: <RouteError />,
    children: [
      { index: true, element: <Navigate to="dashboard" replace /> },
      { path: 'dashboard', element: <DashboardPage /> },
      { path: 'onboarding', element: <OnboardingPage /> },
      { path: 'notifications', element: <NotificationsPage /> },
      { path: 'clients', element: <ClientsPage /> },
      { path: 'clients/:id', element: <ClientCardPage /> },
      { path: 'brokers', element: <BrokersPage /> },
      { path: 'client-requests', element: <ClientRequestsPage /> },
      { path: 'audit', element: <AuditPage /> },
      { path: 'profile', element: <ProfilePage /> },
      { path: 'module/:module', element: <ModuleStubPage /> },
      { path: 'rail', element: <RailOverviewPage /> },
      { path: 'rail/wagons', element: <WagonsPage /> },
      { path: 'rail/wagons/:id', element: <WagonCardPage /> },
      { path: 'rail/requests', element: <RequestsPage /> },
      { path: 'rail/reconciliation', element: <CensusListPage /> },
      { path: 'rail/reconciliation/:id', element: <CensusPage /> },
      { path: 'rail/weighings', element: <WeighingsPage /> },
      { path: 'rail/agreements', element: <AgreementsPage /> },
      { path: 'bookings', element: <BookingsPage /> },
      { path: 'finance', element: <FinancePage /> },
      { path: 'reports', element: <ReportsPage /> },
      { path: 'problems', element: <ProblemsPage /> },
      { path: 'svh', element: <SvhOverviewPage /> },
      { path: 'svh/arrivals/new', element: <NewArrivalPage /> },
      { path: 'svh/arrivals/:id', element: <ArrivalCardPage /> },
      { path: 'svh/consignments/:id', element: <ConsignmentCardPage /> },
      { path: 'settings', element: <Navigate to="organization" replace /> },
      { path: 'settings/organization', element: <OrganizationPage /> },
      { path: 'settings/sites', element: <SitesPage /> },
      { path: 'settings/team', element: <TeamPage /> },
      { path: 'settings/roles', element: <RolesPage /> },
      { path: '*', element: <Navigate to="dashboard" replace /> },
    ],
  },
  { path: '*', element: <Navigate to="/" replace /> },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
