import React, { useState } from 'react';
import { Download, Upload, AlertTriangle, ShieldCheck } from 'lucide-react';
import { getStoredAuthToken } from '../lib/api.ts';

interface BackupPanelProps {
  notify: (type: 'success' | 'error', text: string) => void;
}

export const BackupPanel: React.FC<BackupPanelProps> = ({ notify }) => {
  const [creating, setCreating] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const createBackup = async () => {
    const token = getStoredAuthToken();
    if (!token) {
      notify('error', 'Please sign in again before creating a backup.');
      return;
    }
    setCreating(true);
    try {
      const response = await fetch('/api/backup/download', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error || 'Could not create the backup.');
      }
      const blob = await response.blob();
      const disposition = response.headers.get('content-disposition') || '';
      const filename = /filename="([^"]+)"/.exec(disposition)?.[1] || 'solanki-enterprises-backup.db';
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      notify('success', 'Database backup created and downloaded. Store a copy somewhere safe, separate from this computer.');
    } catch (err: any) {
      notify('error', err?.message || 'Backup creation failed.');
    } finally {
      setCreating(false);
    }
  };

  const restoreBackup = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.db')) {
      notify('error', 'Choose a Solanki Enterprises .db backup file.');
      return;
    }
    if (file.size > 100 * 1024 * 1024) {
      notify('error', 'Backup files must be 100 MB or smaller.');
      return;
    }
    const confirmed = window.confirm(
      'Restore this backup? The current database will first be backed up automatically. The application will then stop and must be restarted. Any changes made after the selected backup was created will be replaced.'
    );
    if (!confirmed) return;

    const token = getStoredAuthToken();
    if (!token) {
      notify('error', 'Please sign in again before restoring a backup.');
      return;
    }
    setRestoring(true);
    try {
      const response = await fetch('/api/backup/restore', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/octet-stream',
        },
        body: file,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Backup restore failed.');
      notify('success', 'Backup restored. The local server is stopping now. Restart it with npm.cmd start, then reopen the application.');
    } catch (err: any) {
      notify('error', err?.message || 'Backup restore failed.');
      setRestoring(false);
    }
  };

  return (
    <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
      <div>
        <h2 className="text-sm font-semibold text-slate-900">Database Backup &amp; Restore</h2>
        <p className="text-xs text-slate-500 mt-1">
          Create an offline copy of your complete billing database, or restore a previous copy.
        </p>
      </div>
      <div className="flex flex-col sm:flex-row gap-3">
        <button
          type="button"
          onClick={createBackup}
          disabled={creating || restoring}
          className="inline-flex items-center justify-center gap-2 rounded-md bg-blue-700 px-4 py-2.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
        >
          <Download className="h-4 w-4" />
          {creating ? 'Creating backup...' : 'Create & Download Backup'}
        </button>
        <label className={`inline-flex items-center justify-center gap-2 rounded-md border border-slate-300 px-4 py-2.5 text-xs font-medium text-slate-700 cursor-pointer hover:bg-slate-50 ${restoring || creating ? 'opacity-50 pointer-events-none' : ''}`}>
          <Upload className="h-4 w-4" />
          {restoring ? 'Restoring...' : 'Restore from Backup'}
          <input type="file" accept=".db,application/octet-stream" className="hidden" disabled={restoring || creating} onChange={restoreBackup} />
        </label>
      </div>
      <div className="rounded-md border border-slate-200 bg-slate-50 p-3 space-y-2">
        <p className="flex items-center gap-2 text-xs font-medium text-slate-700">
          <ShieldCheck className="h-4 w-4 text-green-700" />
          Backup includes customers, products, purchases, stock batches, invoices, saved invoice PDFs, settings and audit logs.
        </p>
        <p className="flex items-start gap-2 text-xs text-slate-600">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
          Keep downloaded backups on a separate drive or secure location. Restoring replaces current data with the selected backup; the current database is automatically backed up first, and the application must be restarted.
        </p>
      </div>
    </section>
  );
};
