import React, { useState } from 'react';
import { signInWithPopup, signOut } from 'firebase/auth';
import { FlaskConical, LogOut, ShieldAlert } from 'lucide-react';
import { auth, googleProvider } from '../firebase.ts';

interface AuthScreenProps {
  businessName: string;
  unauthorizedEmail?: string | null;
  unauthorizedMessage?: string | null;
  onRetrySession?: () => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  businessName,
  unauthorizedEmail,
  unauthorizedMessage,
  onRetrySession,
}) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleGoogleSignIn = async () => {
    setError(null);
    setLoading(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err: any) {
      const code = err?.code || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setError(null);
      } else if (code === 'auth/popup-blocked') {
        setError('Sign-in popup was blocked by your browser. Please allow popups and try again.');
      } else {
        setError(err?.message || 'Google sign-in failed. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleSwitchAccount = async () => {
    setError(null);
    setLoading(true);
    try {
      await signOut(auth);
      await signInWithPopup(auth, googleProvider);
    } catch (err: any) {
      if (err?.code !== 'auth/popup-closed-by-user') {
        setError(err?.message || 'Could not switch Google account.');
      }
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
          {unauthorizedEmail ? (
            <div className="space-y-5">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-md bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center shrink-0 mt-0.5">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div>
                  <h1 className="text-lg font-semibold text-slate-900">Access Approval Required</h1>
                  <p className="text-sm text-slate-600 mt-1">
                    {unauthorizedMessage ||
                      `Your Google account (${unauthorizedEmail}) is not authorized to access Solanki Enterprises yet.`}
                  </p>
                </div>
              </div>

              <div className="p-3 rounded-md bg-slate-50 border border-slate-200 text-xs text-slate-600">
                Signed in as <span className="font-mono font-medium text-slate-900">{unauthorizedEmail}</span>.
                Ask your Administrator to add this email under{' '}
                <strong className="text-slate-800">Settings &rarr; Employees &amp; Roles</strong>, or sign in with an
                authorized Google account.
              </div>

              {error && (
                <div className="p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-700">
                  {error}
                </div>
              )}

              <div className="flex flex-col gap-2.5">
                {onRetrySession && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => onRetrySession()}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 transition-colors"
                  >
                    Check Access Again
                  </button>
                )}
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleSwitchAccount}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 transition-colors"
                >
                  <LogOut className="w-4 h-4" />
                  {loading ? 'Switching Account...' : 'Sign Out & Switch Google Account'}
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              <div>
                <h1 className="text-xl font-semibold text-slate-900">Workspace Sign In</h1>
                <p className="text-sm text-slate-600 mt-1">
                  Sign in with your authorized Google account to access GST billing, customers, products, and
                  synchronized cloud &amp; offline records.
                </p>
              </div>

              {error && (
                <div className="p-3 rounded-md bg-red-50 border border-red-200 text-sm text-red-700">
                  {error}
                </div>
              )}

              <button
                type="button"
                disabled={loading}
                onClick={handleGoogleSignIn}
                className="w-full inline-flex items-center justify-center gap-3 px-4 py-2.5 text-sm font-medium text-slate-900 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 transition-colors shadow-xs"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
                  />
                </svg>
                {loading ? 'Signing In...' : 'Continue with Google'}
              </button>

              <p className="text-xs text-slate-500 text-center">
                Authorized employees can work offline and sync automatically when connected.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
