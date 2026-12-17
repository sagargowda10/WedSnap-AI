import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Lock, ShieldCheck, UserPlus } from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';
import { useAuth } from '../context/AuthContext';

export default function LoginPage() {
  const navigate = useNavigate();
  const { loginSuccess, user } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [needsInitialSignup, setNeedsInitialSignup] = useState(false);
  const [statusLoading, setStatusLoading] = useState(true);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (user) {
      navigate('/admin', { replace: true });
      return;
    }
    fetch('/api/auth/bootstrap-status')
      .then((r) => r.json())
      .then((d) => {
        setNeedsInitialSignup(Boolean(d.needsInitialSignup));
      })
      .catch(() => {})
      .finally(() => {
        setStatusLoading(false);
      });
  }, [user, navigate]);

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Sign in failed.');
      } else {
        loginSuccess(data.token, data.user);
        navigate('/admin', { replace: true });
      }
    } catch {
      setError('Unable to reach authentication server.');
    } finally {
      setLoading(false);
    }
  };

  const handleSignupAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const res = await fetch('/api/auth/signup-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Admin sign up failed.');
      } else {
        loginSuccess(data.token, data.user);
        navigate('/admin', { replace: true });
      }
    } catch {
      setError('Unable to reach server.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8F5FF] flex flex-col justify-center px-6 py-12">
      <div className="mx-auto w-full max-w-md">
        <div className="mb-6 flex items-center justify-between">
          <Link to="/" className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#4B20A5] hover:underline">
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to WedSnap AI
          </Link>
          <BrandLogo />
        </div>

        <div className="rounded-2xl border border-[#DFD4F8] bg-white p-7 shadow-sm">
          <div className="flex items-center gap-2.5 mb-2">
            <div className="w-9 h-9 rounded-xl bg-[#F3EEFF] text-[#4B20A5] flex items-center justify-center">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-display text-xl font-bold text-[#1E0B4B]">
                {needsInitialSignup ? 'Sign Up as Admin' : 'Admin Sign In'}
              </h1>
              <p className="text-xs text-[#6B5A96]">
                {needsInitialSignup
                  ? 'Single-admin setup for authorized owner access'
                  : 'Authorized single-admin access to WedSnap AI'}
              </p>
            </div>
          </div>

          {error && (
            <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800">
              {error}
            </div>
          )}

          {statusLoading ? (
            <div className="mt-6 py-8 text-center text-xs text-[#6B5A96]">
              Verifying administrator authentication status...
            </div>
          ) : needsInitialSignup ? (
            <form onSubmit={handleSignupAdmin} className="mt-5 space-y-4">
              <div className="rounded-xl border border-[#E5DCFA] bg-[#FAF8FF] p-3 text-xs text-[#4A3B76]">
                Only the single authorized administrator email can sign up and set the admin password. All other emails are blocked.
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#1E0B4B] mb-1">Authorized Admin Email</label>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Enter authorized admin email"
                  className="w-full rounded-xl border border-[#D7C9F7] px-3.5 py-2.5 text-sm outline-none focus:border-[#4B20A5]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#1E0B4B] mb-1">
                  Create Password (min 8 characters)
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Set your admin password"
                  className="w-full rounded-xl border border-[#D7C9F7] px-3.5 py-2.5 text-sm outline-none focus:border-[#4B20A5]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#1E0B4B] mb-1">Confirm Password</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your password"
                  className="w-full rounded-xl border border-[#D7C9F7] px-3.5 py-2.5 text-sm outline-none focus:border-[#4B20A5]"
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#4B20A5] py-2.5 text-sm font-semibold text-white hover:bg-[#3A1785] transition-colors disabled:opacity-60 cursor-pointer"
              >
                <UserPlus className="w-4 h-4" />
                {loading ? 'Creating Admin Account...' : 'Sign Up as Admin'}
              </button>
            </form>
          ) : (
            <form onSubmit={handlePasswordLogin} className="mt-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[#1E0B4B] mb-1">Admin Email</label>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Enter authorized admin email"
                  className="w-full rounded-xl border border-[#D7C9F7] px-3.5 py-2.5 text-sm outline-none focus:border-[#4B20A5]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#1E0B4B] mb-1">Password</label>
                <input
                  type="password"
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="w-full rounded-xl border border-[#D7C9F7] px-3.5 py-2.5 text-sm outline-none focus:border-[#4B20A5]"
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#4B20A5] py-2.5 text-sm font-semibold text-white hover:bg-[#3A1785] transition-colors disabled:opacity-60 cursor-pointer"
              >
                <Lock className="w-4 h-4" />
                {loading ? 'Signing In...' : 'Sign In as Admin'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
