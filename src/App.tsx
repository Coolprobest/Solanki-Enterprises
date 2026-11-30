import React, { useCallback, useEffect, useState } from 'react';
import {
  LayoutDashboard,
  FilePlus2,
  FileText,
  Users,
  Package,
  PackagePlus,
  BarChart3,
  Settings,
  LogOut,
  Menu,
  X,
  FlaskConical,
} from 'lucide-react';
import { apiRequest, setAuthToken, setUnauthorizedHandler } from './lib/api.ts';
import type { BusinessSettings, InvoiceRecord, UserProfile } from './shared/types.ts';
import { AuthScreen } from './components/AuthScreen.tsx';
import { ToastContainer, type ToastMessage } from './components/Toast.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { CreateInvoicePage } from './pages/CreateInvoicePage.tsx';
import { InvoiceHistoryPage } from './pages/InvoiceHistoryPage.tsx';
import { CustomersPage } from './pages/CustomersPage.tsx';
import { ProductsPage } from './pages/ProductsPage.tsx';
import { PurchasesPage } from './pages/PurchasesPage.tsx';
import { ReportsPage } from './pages/ReportsPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';

type NavKey =
  | 'dashboard'
  | 'create-invoice'
  | 'invoice-history'
  | 'customers'
  | 'products'
  | 'purchases'
  | 'reports'
  | 'settings';

export default function App() {
  const [booting, setBooting] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [businessName, setBusinessName] = useState('SOLANKI ENTERPRISES');
  const [user, setUser] = useState<UserProfile | null>(null);
  const [settings, setSettings] = useState<BusinessSettings | null>(null);

  const [activeNav, setActiveNav] = useState<NavKey>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  // Cross-page contextual handoffs
  const [draftToEdit, setDraftToEdit] = useState<InvoiceRecord | null>(null);
  const [openInvoiceId, setOpenInvoiceId] = useState<number | null>(null);
  const [openCustomerId, setOpenCustomerId] = useState<number | null>(null);

  const notify = useCallback((type: 'success' | 'error', text: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev, { id, type, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5000);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const checkAuthStatus = useCallback(async () => {
    try {
      const res = await apiRequest<{ needsSetup: boolean; businessName: string }>('/auth/status');
      setNeedsSetup(res.needsSetup);
      setBusinessName(res.businessName || 'SOLANKI ENTERPRISES');
    } catch {
      // ignore
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    checkAuthStatus();
    setUnauthorizedHandler(() => {
      setUser(null);
      setSettings(null);
      notify('error', 'Your session has expired. Please sign in again.');
    });
    return () => setUnauthorizedHandler(null);
  }, [checkAuthStatus, notify]);

  const handleAuthenticated = async (loggedInUser: UserProfile) => {
    setUser(loggedInUser);
    setNeedsSetup(false);
    try {
      const meRes = await apiRequest<{ user: UserProfile; settings: BusinessSettings }>('/auth/me');
      setSettings(meRes.settings);
      setBusinessName(meRes.settings.business_name);
    } catch {
      // ignore
    }
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setAuthToken(null);
    setUser(null);
    setSettings(null);
    setActiveNav('dashboard');
    checkAuthStatus();
  };

  const handleNavigate = (page: string, payload?: any) => {
    setOpenInvoiceId(null);
    setOpenCustomerId(null);
    if (page === 'invoice-history' && payload?.openInvoiceId) {
      setOpenInvoiceId(payload.openInvoiceId);
    }
    if (page === 'customers' && payload?.customerId) {
      setOpenCustomerId(payload.customerId);
    }
    if (page !== 'create-invoice') {
      setDraftToEdit(null);
    }
    setActiveNav(page as NavKey);
    setMobileMenuOpen(false);
  };

  if (booting) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-600">
        Loading Solanki Enterprises Billing System...
      </div>
    );
  }

  if (!user || !settings) {
    return (
      <>
        <AuthScreen
          needsSetup={needsSetup}
          businessName={businessName}
          onAuthenticated={handleAuthenticated}
        />
        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  // Exact 8 requested navigation sections (NO Inventory Management or Batch Management page)
  const navItems: Array<{ key: NavKey; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { key: 'create-invoice', label: 'Create GST Invoice', icon: FilePlus2 },
    { key: 'invoice-history', label: 'Invoice History', icon: FileText },
    { key: 'customers', label: 'Customers', icon: Users },
    { key: 'products', label: 'Products', icon: Package },
    { key: 'purchases', label: 'Purchase / Stock In', icon: PackagePlus },
    ...(user.role === 'ADMIN' || user.permissions.canViewReports
      ? [{ key: 'reports' as NavKey, label: 'Reports', icon: BarChart3 }]
      : []),
    { key: 'settings', label: 'Settings', icon: Settings },
  ];

  const activeLabel = navItems.find((n) => n.key === activeNav)?.label || 'Dashboard';

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Desktop Sidebar */}
      <aside className="no-print hidden lg:flex lg:flex-col w-60 bg-slate-900 text-slate-200 shrink-0">
        <div className="px-5 py-5 border-b border-slate-800 flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-md bg-blue-700 text-white flex items-center justify-center shrink-0">
            <FlaskConical className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold text-white tracking-tight truncate">
              {settings.business_name}
            </div>
            <div className="text-[11px] text-slate-400 truncate">Pune · GST Billing</div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => handleNavigate(item.key)}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-md text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800">
          <div className="text-xs font-medium text-white truncate">{user.name}</div>
          <div className="text-[11px] text-slate-400 truncate">
            {user.role} · {user.email}
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="mt-3 w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-300 bg-slate-800 hover:bg-slate-700 hover:text-white rounded-md transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="no-print fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-900/60" onClick={() => setMobileMenuOpen(false)} />
          <div className="relative w-64 max-w-[80vw] bg-slate-900 text-slate-200 flex flex-col z-10">
            <div className="px-4 py-4 border-b border-slate-800 flex items-center justify-between">
              <span className="text-sm font-bold text-white truncate">{settings.business_name}</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="text-slate-400 hover:text-white p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeNav === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => handleNavigate(item.key)}
                    className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-md text-sm font-medium ${
                      active ? 'bg-blue-700 text-white' : 'text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-800">
              <div className="text-xs font-medium text-white truncate">{user.name}</div>
              <button
                type="button"
                onClick={handleLogout}
                className="mt-2 w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs text-slate-300 bg-slate-800 rounded-md"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Viewport */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar */}
        <header className="no-print h-14 bg-white border-b border-slate-200 px-4 lg:px-6 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 hover:text-slate-900"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-xs text-slate-500 flex items-center gap-1.5 truncate">
              <span className="font-medium text-slate-700 truncate">{settings.business_name}</span>
              <span aria-hidden="true">/</span>
              <span className="text-slate-900 font-semibold truncate">{activeLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {activeNav !== 'create-invoice' && (
              <button
                type="button"
                onClick={() => handleNavigate('create-invoice')}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 whitespace-nowrap"
              >
                <FilePlus2 className="w-3.5 h-3.5" />
                New GST Bill
              </button>
            )}
          </div>
        </header>

        {/* Page Container */}
        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">
          {activeNav === 'dashboard' && (
            <DashboardPage onNavigate={handleNavigate} notify={notify} />
          )}

          {activeNav === 'create-invoice' && (
            <CreateInvoicePage
              user={user}
              settings={settings}
              draftToEdit={draftToEdit}
              onDraftCleared={() => setDraftToEdit(null)}
              notify={notify}
            />
          )}

          {activeNav === 'invoice-history' && (
            <InvoiceHistoryPage
              user={user}
              initialOpenInvoiceId={openInvoiceId}
              onEditDraft={(draft) => {
                setDraftToEdit(draft);
                setActiveNav('create-invoice');
              }}
              onViewCustomer={(custId) => handleNavigate('customers', { customerId: custId })}
              notify={notify}
            />
          )}

          {activeNav === 'customers' && (
            <CustomersPage
              user={user}
              initialCustomerId={openCustomerId}
              onViewInvoice={(invId) => handleNavigate('invoice-history', { openInvoiceId: invId })}
              notify={notify}
            />
          )}

          {activeNav === 'products' && <ProductsPage user={user} notify={notify} />}

          {activeNav === 'purchases' && <PurchasesPage user={user} notify={notify} />}

          {activeNav === 'reports' && <ReportsPage notify={notify} />}

          {activeNav === 'settings' && (
            <SettingsPage
              user={user}
              settings={settings}
              onSettingsUpdated={(s) => {
                setSettings(s);
                setBusinessName(s.business_name);
              }}
              notify={notify}
            />
          )}
        </main>
      </div>

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
