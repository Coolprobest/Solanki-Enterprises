import React, { useCallback, useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import { BackupPanel } from '../components/BackupPanel.tsx';
import { apiRequest } from '../lib/api.ts';
import { INDIAN_STATES } from '../shared/gst.ts';
import type { BusinessSettings, UserProfile } from '../shared/types.ts';

interface SettingsPageProps {
  user: UserProfile;
  settings: BusinessSettings;
  onSettingsUpdated: (s: BusinessSettings) => void;
  notify: (type: 'success' | 'error', text: string) => void;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({
  user,
  settings: initialSettings,
  onSettingsUpdated,
  notify,
}) => {
  const isAdmin = user.role === 'ADMIN';
  const [tab, setTab] = useState<'business' | 'bank' | 'audit'>('business');
  const [form, setForm] = useState<BusinessSettings>(initialSettings);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [savingSettings, setSavingSettings] = useState(false);

  const loadSettingsData = useCallback(async () => {
    try {
      const res = await apiRequest<{
        settings: BusinessSettings;
        auditLogs: any[];
      }>('/settings');
      setForm(res.settings);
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

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Settings &amp; Business Profile</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Manage Solanki Enterprises invoice details, banking credentials, and audit records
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

      {isAdmin && <BackupPanel notify={notify} />}
    </div>
  );
};
