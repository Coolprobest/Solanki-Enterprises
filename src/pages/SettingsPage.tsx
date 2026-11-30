import React, { useCallback, useEffect, useState } from 'react';
import { Save, UserPlus, KeyRound, ShieldCheck, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { INDIAN_STATES } from '../shared/gst.ts';
import type { BusinessSettings, UserPermissions, UserProfile, UserRole } from '../shared/types.ts';

interface SettingsPageProps {
  user: UserProfile;
  settings: BusinessSettings;
  onSettingsUpdated: (s: BusinessSettings) => void;
  notify: (type: 'success' | 'error', text: string) => void;
}

const DEFAULT_EMP_PERMS: UserPermissions = {
  canManageCustomers: true,
  canManageProducts: false,
  canRecordPurchases: true,
  canCancelInvoices: false,
  canEditInvoiceNumber: false,
  canAdjustStock: false,
  canViewReports: true,
};

const PERMISSION_LABELS: Array<{ key: keyof UserPermissions; label: string }> = [
  { key: 'canManageCustomers', label: 'Add / Edit Customers' },
  { key: 'canManageProducts', label: 'Add / Edit Products' },
  { key: 'canRecordPurchases', label: 'Record Purchases / Stock In' },
  { key: 'canCancelInvoices', label: 'Cancel Finalized Invoices' },
  { key: 'canEditInvoiceNumber', label: 'Manual Invoice Number Entry' },
  { key: 'canAdjustStock', label: 'Manual Stock Adjustments' },
  { key: 'canViewReports', label: 'View Business Reports' },
];

export const SettingsPage: React.FC<SettingsPageProps> = ({
  user,
  settings: initialSettings,
  onSettingsUpdated,
  notify,
}) => {
  const isAdmin = user.role === 'ADMIN';
  const [tab, setTab] = useState<'business' | 'bank' | 'employees' | 'audit'>('business');
  const [form, setForm] = useState<BusinessSettings>(initialSettings);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [savingSettings, setSavingSettings] = useState(false);

  // Add / Edit Employee modal
  const [empModalOpen, setEmpModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<UserProfile | null>(null);
  const [empForm, setEmpForm] = useState({
    name: '',
    email: '',
    password: '',
    role: 'EMPLOYEE' as UserRole,
    is_active: true,
    permissions: { ...DEFAULT_EMP_PERMS },
  });
  const [savingEmp, setSavingEmp] = useState(false);
  const [issuedResetCode, setIssuedResetCode] = useState<{ email: string; code: string } | null>(null);

  const loadSettingsData = useCallback(async () => {
    try {
      const res = await apiRequest<{
        settings: BusinessSettings;
        users: UserProfile[];
        auditLogs: any[];
      }>('/settings');
      setForm(res.settings);
      setUsers(res.users || []);
      setAuditLogs(res.auditLogs || []);
    } catch (err: any) {
      notify('error', err?.message || 'Failed to load settings.');
    }
  }, [notify]);

  useEffect(() => {
    loadSettingsData();
  }, [loadSettingsData]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setSavingSettings(true);
    try {
      const res = await apiRequest<{ settings: BusinessSettings }>('/settings', {
        method: 'PUT',
        body: form,
      });
      setForm(res.settings);
      onSettingsUpdated(res.settings);
      notify('success', 'Business settings updated. Future invoices will reflect these details.');
    } catch (err: any) {
      notify('error', err?.message || 'Failed to update settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const openAddEmployee = () => {
    setEditingUser(null);
    setEmpForm({
      name: '',
      email: '',
      password: '',
      role: 'EMPLOYEE',
      is_active: true,
      permissions: { ...DEFAULT_EMP_PERMS },
    });
    setEmpModalOpen(true);
  };

  const openEditEmployee = (u: UserProfile) => {
    setEditingUser(u);
    setEmpForm({
      name: u.name,
      email: u.email,
      password: '',
      role: u.role,
      is_active: u.is_active,
      permissions: { ...u.permissions },
    });
    setEmpModalOpen(true);
  };

  const handleSaveEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingEmp(true);
    try {
      if (editingUser) {
        await apiRequest(`/users/${editingUser.id}`, {
          method: 'PUT',
          body: {
            name: empForm.name,
            role: empForm.role,
            is_active: empForm.is_active,
            permissions: empForm.permissions,
          },
        });
        notify('success', `Updated permissions for ${empForm.name}.`);
      } else {
        await apiRequest('/users', {
          method: 'POST',
          body: empForm,
        });
        notify('success', `Employee account created for ${empForm.name}.`);
      }
      setEmpModalOpen(false);
      loadSettingsData();
    } catch (err: any) {
      notify('error', err?.message || 'Failed to save employee.');
    } finally {
      setSavingEmp(false);
    }
  };

  const handleIssueResetCode = async (u: UserProfile) => {
    try {
      const res = await apiRequest<{ resetCode: string; email: string }>(`/users/${u.id}/reset-code`, {
        method: 'POST',
      });
      setIssuedResetCode({ email: res.email, code: res.resetCode });
      notify('success', `One-time password reset code generated for ${u.name}.`);
    } catch (err: any) {
      notify('error', err?.message || 'Failed to generate reset code.');
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Settings &amp; Business Profile</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Manage Solanki Enterprises invoice details, banking credentials, employee roles, and audit records
        </p>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 border-b border-slate-200 flex items-center gap-2 overflow-x-auto">
          <button
            type="button"
            onClick={() => setTab('business')}
            className={`px-3.5 py-3 text-xs font-medium border-b-2 whitespace-nowrap ${
              tab === 'business'
                ? 'border-blue-700 text-blue-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            Business Profile
          </button>
          <button
            type="button"
            onClick={() => setTab('bank')}
            className={`px-3.5 py-3 text-xs font-medium border-b-2 whitespace-nowrap ${
              tab === 'bank'
                ? 'border-blue-700 text-blue-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            Bank &amp; Invoice Policy
          </button>
          {isAdmin && (
            <>
              <button
                type="button"
                onClick={() => setTab('employees')}
                className={`px-3.5 py-3 text-xs font-medium border-b-2 whitespace-nowrap ${
                  tab === 'employees'
                    ? 'border-blue-700 text-blue-700'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                Employees &amp; Roles ({users.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('audit')}
                className={`px-3.5 py-3 text-xs font-medium border-b-2 whitespace-nowrap ${
                  tab === 'audit'
                    ? 'border-blue-700 text-blue-700'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                Audit Logs
              </button>
            </>
          )}
        </div>

        <div className="p-6">
          {(tab === 'business' || tab === 'bank') && (
            <form onSubmit={handleSaveSettings} className="max-w-3xl space-y-5">
              {!isAdmin && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-600">
                  Read-only view. Only an Administrator can modify company settings, tax numbers, or bank details.
                </div>
              )}

              {tab === 'business' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">Business Name</label>
                    <input
                      type="text"
                      disabled={!isAdmin}
                      value={form.business_name}
                      onChange={(e) => setForm({ ...form, business_name: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Invoice Header Subtitle
                    </label>
                    <input
                      type="text"
                      disabled={!isAdmin}
                      value={form.subtitle}
                      onChange={(e) => setForm({ ...form, subtitle: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">Full Address</label>
                    <textarea
                      rows={2}
                      disabled={!isAdmin}
                      value={form.address}
                      onChange={(e) => setForm({ ...form, address: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Phone Numbers</label>
                    <input
                      type="text"
                      disabled={!isAdmin}
                      value={form.phone}
                      onChange={(e) => setForm({ ...form, phone: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono disabled:bg-slate-50"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
                    <input
                      type="email"
                      disabled={!isAdmin}
                      value={form.email}
                      onChange={(e) => setForm({ ...form, email: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">GSTIN No.</label>
                    <input
                      type="text"
                      disabled={!isAdmin}
                      value={form.gstin}
                      onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono uppercase disabled:bg-slate-50"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Company PAN</label>
                    <input
                      type="text"
                      disabled={!isAdmin}
                      value={form.pan}
                      onChange={(e) => setForm({ ...form, pan: e.target.value.toUpperCase() })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono uppercase disabled:bg-slate-50"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Business State</label>
                    <select
                      disabled={!isAdmin}
                      value={form.state}
                      onChange={(e) => setForm({ ...form, state: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white disabled:bg-slate-50"
                    >
                      {INDIAN_STATES.map((s) => (
                        <option key={s.code} value={s.name}>
                          {s.code} - {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">PIN Code</label>
                    <input
                      type="text"
                      disabled={!isAdmin}
                      value={form.pin_code}
                      onChange={(e) => setForm({ ...form, pin_code: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono disabled:bg-slate-50"
                    />
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Bank Name</label>
                    <input
                      type="text"
                      disabled={!isAdmin}
                      value={form.bank_name}
                      onChange={(e) => setForm({ ...form, bank_name: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Branch Display Line</label>
                    <input
                      type="text"
                      disabled={!isAdmin}
                      value={form.bank_branch}
                      onChange={(e) => setForm({ ...form, bank_branch: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Current A/c No.</label>
                    <input
                      type="text"
                      disabled={!isAdmin}
                      value={form.bank_account_no}
                      onChange={(e) => setForm({ ...form, bank_account_no: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono disabled:bg-slate-50"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">IFSC Code</label>
                    <input
                      type="text"
                      disabled={!isAdmin}
                      value={form.bank_ifsc}
                      onChange={(e) => setForm({ ...form, bank_ifsc: e.target.value.toUpperCase() })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono uppercase disabled:bg-slate-50"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Starting Invoice Number
                    </label>
                    <input
                      type="number"
                      min={1}
                      disabled={!isAdmin}
                      value={form.starting_invoice_number}
                      onChange={(e) =>
                        setForm({ ...form, starting_invoice_number: Math.max(1, Number(e.target.value) || 1) })
                      }
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono disabled:bg-slate-50"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Numbering Policy</label>
                    <select
                      disabled={!isAdmin}
                      value={form.numbering_policy}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          numbering_policy: e.target.value as 'CONTINUOUS' | 'FINANCIAL_YEAR',
                        })
                      }
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white disabled:bg-slate-50"
                    >
                      <option value="CONTINUOUS">Continuous (1, 2, 3...)</option>
                      <option value="FINANCIAL_YEAR">Financial Year Policy</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Default Payment Terms
                    </label>
                    <input
                      type="text"
                      disabled={!isAdmin}
                      value={form.default_payment_terms}
                      onChange={(e) => setForm({ ...form, default_payment_terms: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Business Timezone</label>
                    <input
                      type="text"
                      disabled={!isAdmin}
                      value={form.timezone}
                      onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono disabled:bg-slate-50"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Invoice Declaration Text
                    </label>
                    <textarea
                      rows={2}
                      disabled={!isAdmin}
                      value={form.declaration}
                      onChange={(e) => setForm({ ...form, declaration: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                    />
                  </div>
                </div>
              )}

              {isAdmin && (
                <div className="pt-2">
                  <button
                    type="submit"
                    disabled={savingSettings}
                    className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {savingSettings ? 'Saving...' : 'Save Settings'}
                  </button>
                </div>
              )}
            </form>
          )}

          {tab === 'employees' && isAdmin && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Employee Accounts &amp; RBAC</h2>
                  <p className="text-xs text-slate-500">
                    All role checks and permissions are strictly enforced on the backend API
                  </p>
                </div>
                <button
                  type="button"
                  onClick={openAddEmployee}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800"
                >
                  <UserPlus className="w-4 h-4" />
                  Add Employee
                </button>
              </div>

              {issuedResetCode && (
                <div className="p-3.5 bg-blue-50 border border-blue-200 rounded-md flex items-center justify-between gap-4 text-xs">
                  <div>
                    Password reset code for <strong>{issuedResetCode.email}</strong>:{' '}
                    <span className="font-mono font-bold text-blue-900 bg-white px-2 py-0.5 border border-blue-200 rounded">
                      {issuedResetCode.code}
                    </span>{' '}
                    (Valid 24h. Share privately with the employee to reset their password on the Sign In screen.)
                  </div>
                  <button
                    type="button"
                    onClick={() => setIssuedResetCode(null)}
                    className="text-blue-700 hover:text-blue-900"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              <div className="border border-slate-200 rounded-md overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="py-2.5 px-4 text-left">Name</th>
                      <th className="py-2.5 px-4 text-left">Email</th>
                      <th className="py-2.5 px-4 text-left">Role</th>
                      <th className="py-2.5 px-4 text-left">Status</th>
                      <th className="py-2.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {users.map((u) => (
                      <tr key={u.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-medium text-slate-900">{u.name}</td>
                        <td className="py-2.5 px-4 font-mono text-slate-600">{u.email}</td>
                        <td className="py-2.5 px-4">
                          <span className="inline-flex items-center gap-1 font-semibold text-slate-800">
                            {u.role === 'ADMIN' && <ShieldCheck className="w-3.5 h-3.5 text-blue-700" />}
                            {u.role}
                          </span>
                        </td>
                        <td className="py-2.5 px-4">
                          <span className={u.is_active ? 'text-emerald-700 font-medium' : 'text-red-700 font-medium'}>
                            {u.is_active ? 'Active' : 'Disabled'}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-right space-x-2">
                          <button
                            type="button"
                            onClick={() => handleIssueResetCode(u)}
                            className="inline-flex items-center gap-1 text-slate-600 hover:text-blue-700 font-medium"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            Reset Code
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditEmployee(u)}
                            className="text-blue-700 hover:underline font-medium"
                          >
                            Edit Role
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {tab === 'audit' && isAdmin && (
            <div className="border border-slate-200 rounded-md overflow-x-auto">
              <table className="w-full text-xs border-collapse tabular-nums">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-2 px-3 text-left">Timestamp (UTC)</th>
                    <th className="py-2 px-3 text-left">User</th>
                    <th className="py-2 px-3 text-left">Action</th>
                    <th className="py-2 px-3 text-left">Entity</th>
                    <th className="py-2 px-3 text-left">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="py-2 px-3 font-mono text-slate-500 whitespace-nowrap">{log.created_at}</td>
                      <td className="py-2 px-3 font-medium text-slate-900">{log.user_name}</td>
                      <td className="py-2 px-3 font-mono text-slate-800">{log.action}</td>
                      <td className="py-2 px-3 text-slate-600">
                        {log.entity_type} #{log.entity_id}
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-500 max-w-md truncate">
                        {log.details_json}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Add / Edit Employee Modal */}
      {empModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold text-slate-900">
                {editingUser ? `Edit ${editingUser.name}` : 'Add Employee Account'}
              </h3>
              <button
                type="button"
                onClick={() => setEmpModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveEmployee} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Full Name *</label>
                <input
                  type="text"
                  required
                  value={empForm.name}
                  onChange={(e) => setEmpForm({ ...empForm, name: e.target.value })}
                  className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                />
              </div>

              {!editingUser && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Email *</label>
                    <input
                      type="email"
                      required
                      value={empForm.email}
                      onChange={(e) => setEmpForm({ ...empForm, email: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Initial Password (min 6 chars) *
                    </label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={empForm.password}
                      onChange={(e) => setEmpForm({ ...empForm, password: e.target.value })}
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                    />
                  </div>
                </>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Role</label>
                  <select
                    value={empForm.role}
                    onChange={(e) => setEmpForm({ ...empForm, role: e.target.value as UserRole })}
                    className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm bg-white"
                  >
                    <option value="EMPLOYEE">EMPLOYEE</option>
                    <option value="ADMIN">ADMIN</option>
                  </select>
                </div>

                {editingUser && (
                  <div className="flex items-end pb-1.5">
                    <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={empForm.is_active}
                        onChange={(e) => setEmpForm({ ...empForm, is_active: e.target.checked })}
                      />
                      Account Active
                    </label>
                  </div>
                )}
              </div>

              {empForm.role === 'EMPLOYEE' && (
                <div className="pt-2 border-t border-slate-200 space-y-2">
                  <div className="text-xs font-medium text-slate-700">Employee Permissions</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {PERMISSION_LABELS.map((p) => (
                      <label
                        key={p.key}
                        className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={empForm.permissions[p.key]}
                          onChange={(e) =>
                            setEmpForm({
                              ...empForm,
                              permissions: {
                                ...empForm.permissions,
                                [p.key]: e.target.checked,
                              },
                            })
                          }
                        />
                        {p.label}
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setEmpModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEmp}
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
                >
                  {savingEmp ? 'Saving...' : editingUser ? 'Save Changes' : 'Create Employee'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
