// Customer and staff accounts: the session, the forms and the pages behind emailed links.
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { ArrowLeft, X } from 'lucide-react';
import {
  getGetAuthSessionQueryKey, useGetAuthSession, useLogIn, useLogOut, useRequestPasswordReset,
  useResendVerification, useResetPassword, useSignUp, useVerifyEmail,
} from '@workspace/api-client-react';
import type { AuthSession } from '@workspace/api-client-react';
import { Link, useLocation } from 'wouter';

const DISMISSED_KEY = 'gadget-store-auth-dismissed';
const AUTH_PATHS = ['/sign-in', '/sign-up', '/forgot-password', '/reset-password', '/verify-email'];

export function useAuth() {
  const session = useGetAuthSession({ query: { queryKey: getGetAuthSessionQueryKey(), staleTime: 60_000 } });
  return { user: session.data?.user ?? null, isLoading: session.isLoading };
}

/** Everything cached belongs to whoever was signed in before, so fetch it again. */
function replaceSession(queryClient: QueryClient, session: AuthSession) {
  const sessionKey = getGetAuthSessionQueryKey();
  queryClient.setQueryData(sessionKey, session);
  void queryClient.resetQueries({ predicate: (query) => query.queryKey[0] !== sessionKey[0] });
}

export function useSignOut() {
  const queryClient = useQueryClient();
  const logOut = useLogOut();
  return () => logOut.mutate(undefined, { onSuccess: () => replaceSession(queryClient, { user: null }) });
}

function errorData(error: unknown): { error?: string; code?: string } {
  const data = (error as { data?: unknown } | null)?.data;
  return data && typeof data === 'object' ? data as { error?: string; code?: string } : {};
}

function ErrorNotice({ error }: { error: unknown }) {
  if (!error) return null;
  return <div role="alert" className="notice notice-error">{errorData(error).error ?? 'Something went wrong. Check your connection and try again.'}</div>;
}

function Success({ children }: { children: ReactNode }) {
  return <div role="status" className="notice notice-success" data-testid="notice-auth-success">{children}</div>;
}

function EmailField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <label className="field"><span>Email address</span><input type="email" name="email" autoComplete="email" required maxLength={254} value={value} onChange={(event) => onChange(event.target.value)} data-testid="input-auth-email" /></label>;
}

function PasswordField({ label, value, onChange, isNew }: { label: string; value: string; onChange: (value: string) => void; isNew?: boolean }) {
  return <label className="field"><span>{label}</span><input type="password" name="password" autoComplete={isNew ? 'new-password' : 'current-password'} required minLength={isNew ? 8 : 1} maxLength={128} value={value} onChange={(event) => onChange(event.target.value)} data-testid="input-auth-password" /></label>;
}

export function LoginForm({ onSignedIn }: { onSignedIn?: () => void }) {
  const queryClient = useQueryClient();
  const logIn = useLogIn();
  const resend = useResendVerification();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const unverified = errorData(logIn.error).code === 'email_not_verified';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    resend.reset();
    logIn.mutate({ data: { email, password } }, { onSuccess: (session) => { replaceSession(queryClient, session); onSignedIn?.(); } });
  };
  return <form className="auth-form" onSubmit={submit}>
    <EmailField value={email} onChange={setEmail} />
    <PasswordField label="Password" value={password} onChange={setPassword} />
    <ErrorNotice error={logIn.error} />
    {unverified && !resend.data && <button type="button" className="button button-light" disabled={resend.isPending} onClick={() => resend.mutate({ data: { email } })} data-testid="button-resend-verification">Send the verification email again</button>}
    <ErrorNotice error={resend.error} />
    {resend.data && <Success>{resend.data.message}</Success>}
    <button className="button button-dark button-wide" disabled={logIn.isPending} data-testid="button-log-in">{logIn.isPending ? 'Logging in…' : 'Log in'}</button>
    <Link href="/forgot-password" className="text-link" data-testid="link-forgot-password">Forgot your password?</Link>
  </form>;
}

export function SignUpForm() {
  const signUp = useSignUp();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  if (signUp.data) return <div className="auth-form"><Success>{signUp.data.message}</Success></div>;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    signUp.mutate({ data: { name, email, password } });
  };
  return <form className="auth-form" onSubmit={submit}>
    <label className="field"><span>Your name</span><input name="name" autoComplete="name" required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} data-testid="input-auth-name" /></label>
    <EmailField value={email} onChange={setEmail} />
    <PasswordField label="Password (at least 8 characters)" value={password} onChange={setPassword} isNew />
    <ErrorNotice error={signUp.error} />
    <button className="button button-dark button-wide" disabled={signUp.isPending} data-testid="button-sign-up">{signUp.isPending ? 'Creating account…' : 'Create account'}</button>
  </form>;
}

function ForgotPasswordForm() {
  const request = useRequestPasswordReset();
  const [email, setEmail] = useState('');
  if (request.data) return <div className="auth-form"><Success>{request.data.message}</Success></div>;
  return <form className="auth-form" onSubmit={(event) => { event.preventDefault(); request.mutate({ data: { email } }); }}>
    <EmailField value={email} onChange={setEmail} />
    <ErrorNotice error={request.error} />
    <button className="button button-dark button-wide" disabled={request.isPending} data-testid="button-request-reset">{request.isPending ? 'Sending…' : 'Email me a reset link'}</button>
  </form>;
}

/** Reads the token from an emailed link, then removes it from the address bar. */
function useLinkToken() {
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '');
  useEffect(() => {
    if (window.location.hash) window.history.replaceState(window.history.state, '', window.location.pathname);
  }, []);
  return token;
}

function VerifyEmailForm() {
  const token = useLinkToken();
  const verify = useVerifyEmail();
  if (verify.data) return <div className="auth-form"><Success>{verify.data.message}</Success><Link href="/sign-in" className="button button-dark button-wide">Log in</Link></div>;
  if (!token) return <div className="auth-form"><ErrorNotice error={{ data: { error: 'Open this page from the link in your verification email.' } }} /></div>;
  // A button rather than verifying on load: mail scanners open links.
  return <div className="auth-form">
    <ErrorNotice error={verify.error} />
    {verify.error && <Link href="/sign-in" className="text-link">Log in to request a new link</Link>}
    <button type="button" className="button button-dark button-wide" disabled={verify.isPending} onClick={() => verify.mutate({ data: { token } })} data-testid="button-verify-email">{verify.isPending ? 'Verifying…' : 'Verify my email'}</button>
  </div>;
}

function ResetPasswordForm() {
  const token = useLinkToken();
  const queryClient = useQueryClient();
  const reset = useResetPassword();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [mismatch, setMismatch] = useState(false);
  if (reset.data) return <div className="auth-form"><Success>{reset.data.message}</Success><Link href="/sign-in" className="button button-dark button-wide">Log in</Link></div>;
  if (!token) return <div className="auth-form"><ErrorNotice error={{ data: { error: 'Open this page from the link in your reset email.' } }} /><Link href="/forgot-password" className="text-link">Request a reset link</Link></div>;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setMismatch(password !== confirm);
    if (password === confirm) reset.mutate({ data: { token, password } }, { onSuccess: () => replaceSession(queryClient, { user: null }) });
  };
  return <form className="auth-form" onSubmit={submit}>
    <PasswordField label="New password (at least 8 characters)" value={password} onChange={setPassword} isNew />
    <PasswordField label="Repeat the new password" value={confirm} onChange={setConfirm} isNew />
    {mismatch && <div role="alert" className="notice notice-error">The two passwords do not match.</div>}
    <ErrorNotice error={reset.error} />
    {reset.error && <Link href="/forgot-password" className="text-link">Request a new link</Link>}
    <button className="button button-dark button-wide" disabled={reset.isPending} data-testid="button-reset-password">{reset.isPending ? 'Saving…' : 'Change password'}</button>
  </form>;
}

function AuthLayout({ eyebrow, headline, accent, blurb, title, children }: { eyebrow: string; headline: string; accent: string; blurb: string; title: string; children: ReactNode }) {
  return <div className="auth-layout"><div className="auth-brand-panel"><Link href="/" className="brand-lockup"><span className="brand-mark">G</span><span><b>Gadget Store</b><small>GOOD TECH. NO GUESSWORK.</small></span></Link><div><span className="eyebrow">{eyebrow}</span><h1>{headline}<br /><em>{accent}</em></h1><p>{blurb}</p></div><Link href="/" className="text-link">Back to the storefront <ArrowLeft size={14} /></Link></div><main className="auth-card-wrap"><section className="auth-card"><h2>{title}</h2>{children}</section></main></div>;
}

export function SignInPage() {
  const { user } = useAuth();
  const [, setLocation] = useLocation();
  return <AuthLayout eyebrow="For the people behind the store" headline="Run the shop." accent="Keep it honest." blurb="Sign in with your authorised team account to manage orders and the product catalog." title="Welcome back">
    {user ? <div className="auth-form"><Success>You are logged in as {user.email}.</Success><Link href={user.role === 'admin' ? '/admin' : '/'} className="button button-dark button-wide">{user.role === 'admin' ? 'Open the dashboard' : 'Continue shopping'}</Link></div>
      : <><LoginForm onSignedIn={() => setLocation('/')} /><Link href="/sign-up" className="text-link">New here? Create an account</Link></>}
  </AuthLayout>;
}

export function SignUpPage() {
  return <AuthLayout eyebrow="A store worth trusting" headline="Good tech." accent="Good people." blurb="Create your account to stay connected to the team and your orders." title="Create your account">
    <SignUpForm /><Link href="/sign-in" className="text-link">Already have an account? Log in</Link>
  </AuthLayout>;
}

const accountCopy = { eyebrow: 'Your account', headline: 'Locked out?', accent: 'Sorted.', blurb: 'We email you a single-use link to choose a new password.' };

export function ForgotPasswordPage() {
  return <AuthLayout {...accountCopy} title="Forgot your password?"><ForgotPasswordForm /><Link href="/sign-in" className="text-link">Back to log in</Link></AuthLayout>;
}

export function ResetPasswordPage() {
  return <AuthLayout {...accountCopy} title="Choose a new password"><ResetPasswordForm /></AuthLayout>;
}

export function VerifyEmailPage() {
  return <AuthLayout eyebrow="One last step" headline="Check." accent="Done." blurb="Confirming your email keeps your account yours." title="Verify your email"><VerifyEmailForm /></AuthLayout>;
}

export function VisitorAuthModal() {
  const { user, isLoading } = useAuth();
  const [location] = useLocation();
  const [open, setOpen] = useState(() => sessionStorage.getItem(DISMISSED_KEY) !== 'true');
  const [mode, setMode] = useState<'login' | 'signup'>('login');

  const dismiss = () => {
    sessionStorage.setItem(DISMISSED_KEY, 'true');
    setOpen(false);
  };

  useEffect(() => {
    if (user) dismiss();
  }, [user]);

  // Following a link out of the modal (forgot password) closes it for this visit.
  useEffect(() => {
    if (AUTH_PATHS.some((path) => location.startsWith(path))) dismiss();
  }, [location]);

  if (!open || isLoading || user) return null;

  return <div className="visitor-auth-backdrop" role="presentation">
    <section className="visitor-auth-modal" role="dialog" aria-modal="true" aria-labelledby="visitor-auth-title">
      <div className="visitor-auth-heading">
        <div><span className="eyebrow">Welcome to Gadget Store</span><h2 id="visitor-auth-title">Your account, your way.</h2></div>
        <button type="button" className="icon-button" onClick={dismiss} aria-label="Close login and signup" data-testid="button-close-auth-modal"><X /></button>
      </div>
      <div className="visitor-auth-tabs" role="tablist" aria-label="Account access">
        <button type="button" role="tab" aria-selected={mode === 'login'} onClick={() => setMode('login')}>Login</button>
        <button type="button" role="tab" aria-selected={mode === 'signup'} onClick={() => setMode('signup')}>Create account</button>
      </div>
      <p className="visitor-auth-hint">{mode === 'login' ? 'Log in with your email and password.' : 'Create an account with your email and password.'}</p>
      <div className="visitor-auth-form">
        {mode === 'login' ? <LoginForm /> : <SignUpForm />}
      </div>
      <div className="visitor-auth-actions">
        <button type="button" className="button button-light" onClick={dismiss} data-testid="button-cancel-auth-modal">Cancel and browse</button>
      </div>
    </section>
  </div>;
}
