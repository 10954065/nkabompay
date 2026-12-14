import { BrowserRouter, Route, Routes } from 'react-router';
import { DemoInbox } from './components/DemoInbox';
import { MerchantLayout } from './components/Shell';
import { ToastProvider } from './components/ui';
import { SessionProvider } from './hooks/useSession';
import { NotFound } from './pages/NotFound';
import { Onboarding } from './pages/Onboarding';
import { Overview } from './pages/Overview';
import { SignIn } from './pages/SignIn';
import { SignOut } from './pages/SignOut';
import { SignUp } from './pages/SignUp';
import { OpsHome, Upcoming } from './pages/Upcoming';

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
            <Route path="/ops/*" element={<OpsHome />} />
            <Route element={<MerchantLayout />}>
              <Route index element={<Overview />} />
              <Route path="transactions/*" element={<Upcoming title="Transactions" icon="transactions" summary="Search and filter every payment, open its full timeline, and issue refunds." />} />
              <Route path="customers" element={<Upcoming title="Customers" icon="customers" summary="See who pays you, how often, and which customers have not come back." />} />
              <Route path="payments" element={<Upcoming title="Payment links & QR" icon="link" summary="Create payment links and counter QR codes customers can pay with." />} />
              <Route path="settlements" element={<Upcoming title="Settlements" icon="bank" summary="Every payout batch, what is in it, and any differences under review." />} />
              <Route path="reports" element={<Upcoming title="Reports" icon="reports" summary="Download statements and set up scheduled reports for your accountant." />} />
              <Route path="outlets" element={<Upcoming title="Outlets" icon="outlets" summary="Compare outlets and manage counters and their QR codes." />} />
              <Route path="support" element={<Upcoming title="Support & disputes" icon="support" summary="Raise and follow cases with NkabomPay and its partners, and answer disputes." />} />
              <Route path="developers" element={<Upcoming title="Developers" icon="code" summary="API keys, webhooks, request logs and test payments." />} />
              <Route path="settings" element={<Upcoming title="Settings" icon="settings" summary="Business profile, team members and roles, and settlement account." />} />
            </Route>
            <Route path="*" element={<NotFound />} />
          </Routes>
          <DemoInbox />
        </SessionProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}
