import React, { useState } from 'react';
import { FlaskConical, Lock, KeyRound, UserPlus } from 'lucide-react';
import { apiRequest, setAuthToken } from '../lib/api.ts';
import type { UserProfile } from '../shared/types.ts';

interface AuthScreenProps {
  needsSetup: boolean;
  businessName: string;
  onAuthenticated: (user: UserProfile) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  needsSetup,
  businessName,
  onAuthenticated,
}) => {
  const [mode, setMode] = useState<'login' | 'setup' | 'reset'>(needsSetup ? 'setup' : 'login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setLoading(true);

    try {
      if (mode === 'setup') {
        if (password !== confirmPassword) {
          setError('Passwords do not match.');
          setLoading(false);
          return;
        }
        const data = await apiRequest<{ token: string; user: UserProfile }>('/auth/setup-admin', {
          method: 'POST',
          body: { name, email, password },
        });
        setAuthToken(data.token);
        onAuthenticated(data.user);
      } else if (mode === 'login') {
        const data = await apiRequest<{ token: string; user: UserProfile }>('/auth/login', {
          method: 'POST',
          body: { email, password },
        });
        setAuthToken(data.token);
        onAuthenticated(data.user);
      } else {
        if (password !== confirmPassword) {
          setError('New passwords do not match.');
          setLoading(false);
          return;
        }
        await apiRequest('/auth/reset-password', {
          method: 'POST',
          body: { email, resetCode, newPassword: password },
        });
        setInfo('Password updated successfully. Please sign in with your new password.');
        setPassword('');
        setConfirmPassword('');
        setResetCode('');
        setMode('login');
      }
    } catch (err: any) {
      setError(err?.message || 'Authentication request failed.');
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
            <div className="text-lg font-bold tracking-tight text-slate-900 leading-tight">
              {businessName || 'SOLANKI ENTERPRISES'}
            </div>
            <div className="text-xs text-slate-500">Chemical Billing &amp; GST Management · Pune</div>
          </div>
        </div>
      </div>

      <div className="mt-4 sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-white border border-slate-200 rounded-lg px-8 py-8">
          <div className="mb-6">
            <h1 className="text-xl font-semibold text-slate-900">
              {mode === 'setup'
                ? 'Initial Administrator Setup'
                : mode === 'reset'
                ? 'Reset Account Password'
                : 'Employee Sign In'}
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              {mode === 'setup'
                ? 'Create the primary administrator account to secure the billing workspace. You can add employee accounts later in Settings.'
                : mode === 'reset'
                ? 'Enter your email and the one-time reset code provided by your administrator.'
                : 'Sign in with your Solanki Enterprises account to access invoices, customers, and stock.'}
            </p>
          </div>

          {error && (
            <div className="mb-4 p-3 rounded-md bg-red-50 border border-red-200 text-sm text-red-700">
              {error}
            </div>
          )}

          {info && (
            <div className="mb-4 p-3 rounded-md bg-emerald-50 border border-emerald-200 text-sm text-emerald-700">
              {info}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'setup' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g., Vatsal Solanki"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Email Address</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@solankienterprises.in"
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
              />
            </div>

            {mode === 'reset' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Reset Code</label>
                <input
                  type="text"
                  required
                  value={resetCode}
                  onChange={(e) => setResetCode(e.target.value.toUpperCase())}
                  placeholder="8-character code"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono uppercase focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {mode === 'reset' ? 'New Password' : 'Password'}
              </label>
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 6 characters"
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
              />
            </div>

            {(mode === 'setup' || mode === 'reset') && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Confirm Password</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 transition-colors"
            >
              {mode === 'setup' ? (
                <>
                  <UserPlus className="w-4 h-4" />
                  {loading ? 'Creating Administrator...' : 'Create Admin Account & Sign In'}
                </>
              ) : mode === 'reset' ? (
                <>
                  <KeyRound className="w-4 h-4" />
                  {loading ? 'Updating Password...' : 'Update Password'}
                </>
              ) : (
                <>
                  <Lock className="w-4 h-4" />
                  {loading ? 'Signing In...' : 'Sign In'}
                </>
              )}
            </button>
          </form>

          {!needsSetup && (
            <div className="mt-5 pt-4 border-t border-slate-200 text-center text-xs text-slate-600">
              {mode === 'login' ? (
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setInfo(null);
                    setMode('reset');
                  }}
                  className="text-blue-700 hover:underline font-medium"
                >
                  Have a password reset code? Reset password
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setInfo(null);
                    setMode('login');
                  }}
                  className="text-blue-700 hover:underline font-medium"
                >
                  Back to Sign In
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
