import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { DemoInbox } from './components/DemoInbox';
import { OpsLayout } from './components/OpsShell';
import { MerchantLayout } from './components/Shell';
import { ToastProvider } from './components/ui';
import { SessionProvider } from './hooks/useSession';
import { ApiGuide } from './pages/ApiGuide';
import { AppHome } from './pages/app/AppHome';
import { AppReports, AppSettlements } from './pages/app/AppMoney';
import { AppLinks, AppNotifications, AppSupport } from './pages/app/AppMore';
import { AppPayment, AppPayments } from './pages/app/AppPayments';
import { AppReceive } from './pages/app/AppReceive';
import { AppLayout } from './pages/app/AppShell';
import { AppTap } from './pages/app/AppTap';
import { Checkout } from './pages/Checkout';
import { Customers } from './pages/Customers';
import { Developers } from './pages/Developers';
import { NotFound } from './pages/NotFound';
import { Join } from './pages/Join';
import { Onboarding } from './pages/Onboarding';
import { Outlets } from './pages/Outlets';
import { Overview } from './pages/Overview';
import { Payments } from './pages/Payments';
import { SignIn } from './pages/SignIn';
import { SignOut } from './pages/SignOut';
import { Reports } from './pages/Reports';
import { Settings } from './pages/Settings';
import { Settlements } from './pages/Settlements';
import { Support } from './pages/Support';
import { SignUp } from './pages/SignUp';
import { TransactionDetail } from './pages/TransactionDetail';
import { Transactions } from './pages/Transactions';
import { ControlRoom } from './pages/ops/ControlRoom';
import { OnboardingProcess } from './pages/ops/OnboardingProcess';
import { IncidentsProcess, PaymentsProcess, SettlementProcess, SupportProcess } from './pages/ops/ProcessPages';

export function App() {
  return (
    <BrowserRouter>
      <ToastProvider>
        <SessionProvider>
          <Routes>
            <Route path="/signin" element={<SignIn />} />
            <Route path="/signout" element={<SignOut />} />
            <Route path="/signup" element={<SignUp />} />
            <Route path="/onboarding" element={<Onboarding />} />
            <Route path="/join/:token" element={<Join />} />
            <Route path="/ops" element={<OpsLayout />}>
              <Route index element={<ControlRoom />} />
              <Route path="onboarding" element={<OnboardingProcess />} />
              <Route path="payments" element={<PaymentsProcess />} />
              <Route path="settlement" element={<SettlementProcess />} />
              <Route path="support" element={<SupportProcess />} />
              <Route path="incidents" element={<IncidentsProcess />} />
              <Route path="*" element={<NotFound />} />
            </Route>
            <Route path="/app" element={<AppLayout />}>
              <Route index element={<AppHome />} />
              <Route path="payments" element={<AppPayments />} />
              <Route path="payments/:reference" element={<AppPayment />} />
              <Route path="receive" element={<AppReceive />} />
              <Route path="tap" element={<AppTap />} />
              <Route path="links" element={<AppLinks />} />
              <Route path="reports" element={<AppReports />} />
              <Route path="settlements" element={<AppSettlements />} />
              <Route path="support" element={<AppSupport />} />
              <Route path="notifications" element={<AppNotifications />} />
              <Route path="*" element={<Navigate to="/app" replace />} />
            </Route>
            <Route path="/pay/c/:code" element={<Checkout />} />
            <Route path="/pay/:slug" element={<Checkout />} />
            <Route element={<MerchantLayout />}>
              <Route index element={<Overview />} />
              <Route path="transactions" element={<Transactions />} />
              <Route path="transactions/:reference" element={<TransactionDetail />} />
              <Route path="customers" element={<Customers />} />
              <Route path="payments" element={<Payments />} />
              <Route path="settlements" element={<Settlements />} />
              <Route path="reports" element={<Reports />} />
              <Route path="outlets" element={<Outlets />} />
              <Route path="support" element={<Support />} />
              <Route path="developers" element={<Developers />} />
              <Route path="developers/guide" element={<ApiGuide />} />
              <Route path="settings" element={<Settings />} />
            </Route>
            <Route path="*" element={<NotFound />} />
          </Routes>
          <DemoInbox />
        </SessionProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}
