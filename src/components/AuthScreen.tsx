import React, { useEffect, useState } from 'react';
import { FlaskConical, LockKeyhole } from 'lucide-react';
import { apiRequest, storeAuthToken } from '../lib/api.ts';
import type { BusinessSettings, UserProfile } from '../shared/types.ts';

interface AuthScreenProps {
  businessName: string;
  onAuthenticated: (session: { user: UserProfile; settings: BusinessSettings }) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ businessName, onAuthenticated }) => {
  const [needsSetup, setNeedsSetup] = useState(false);
  const [checking, setChecking] = useState(true);
  const [loading, setLoading] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiRequest<{ needsSetup: boolean }>('/auth/status')
      .then((result) => { if (active) setNeedsSetup(result.needsSetup); })
      .catch((err: any) => { if (active) setError(err?.message || 'Could not connect to the local billing server.'); })
      .finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, []);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const result = await apiRequest<{ token: string }> (needsSetup ? '/auth/setup-admin' : '/auth/login', {
        method: 'POST',
        body: needsSetup ? { name, email, password } : { email, password },
      });
      storeAuthToken(result.token);
      const session = await apiRequest<{ user: UserProfile; settings: BusinessSettings }>('/auth/me');
      onAuthenticated(session);
    } catch (err: any) {
      setError(err?.message || 'Sign in failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <div className="flex items-center justify-center gap-2.5 mb-4">
          <div className="w-10 h-10 rounded-lg bg-slate-900 text-white flex items-center justify-center">
            <FlaskConical className="w-5 h-5" />
          </div>
          <div className="text-left">
            <div className="text-lg font-bold tracking-tight text-slate-900 leading-tight">{businessName || 'SOLANKI ENTERPRISES'}</div>
            <div className="text-xs text-slate-500">Chemical Billing &amp; GST Management · Local Edition</div>
          </div>
        </div>
      </div>
      <div className="mt-4 sm:mx-auto sm:w-full sm:max-w-md">
        <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-lg px-8 py-8 space-y-5">
          <div>
            <h1 className="text-xl font-semibold text-slate-900">{checking ? 'Checking local setup…' : needsSetup ? 'Set Up Administrator' : 'Administrator Sign In'}</h1>
            <p className="text-sm text-slate-600 mt-1">{needsSetup ? 'Create the administrator account for this computer. This account protects your local billing data.' : 'Sign in to access invoices, customers, products and reports stored on this computer.'}</p>
          </div>
          {error && <div className="p-3 rounded-md bg-red-50 border border-red-200 text-sm text-red-700">{error}</div>}
          {needsSetup && (
            <label className="block text-sm font-medium text-slate-700">Administrator name
              <input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} autoComplete="name" className="mt-1 w-full border border-slate-300 rounded-md px-3 py-2 text-sm" />
            </label>
          )}
          <label className="block text-sm font-medium text-slate-700">Email address
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="username" className="mt-1 w-full border border-slate-300 rounded-md px-3 py-2 text-sm" />
          </label>
          <label className="block text-sm font-medium text-slate-700">Password
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={6} autoComplete={needsSetup ? 'new-password' : 'current-password'} className="mt-1 w-full border border-slate-300 rounded-md px-3 py-2 text-sm" />
          </label>
          <button type="submit" disabled={checking || loading} className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50">
            <LockKeyhole className="w-4 h-4" />
            {checking || loading ? 'Please wait…' : needsSetup ? 'Create Administrator Account' : 'Sign In'}
          </button>
          <p className="text-xs text-slate-500 text-center">Your billing records are stored on this computer, not in a cloud workspace.</p>
        </form>
      </div>
    </div>
  );
};
