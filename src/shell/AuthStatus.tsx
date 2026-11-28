import { useEffect, useRef, useState, type JSX } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useAuth } from '../auth';

export function AuthStatus(): JSX.Element | null {
  const { user, ready, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [signingOut, setSigningOut] = useState(false);
  // 失敗した画面にいる間だけ alert を出す。共通シェルに残り続けると、移った先のページの alert と取り違えやすい。
  const [signOutFailedKey, setSignOutFailedKey] = useState<string | null>(null);
  // 画面を移ったら失敗の表示を消す。戻る操作では同じ key に戻るので、key の一致だけでは消えない。
  const [renderedKey, setRenderedKey] = useState(location.key);
  if (renderedKey !== location.key) {
    setRenderedKey(location.key);
    setSignOutFailedKey(null);
  }
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  if (!ready) return null;

  if (!user) {
    return (
      <Link to="/login" className="btn btn-sm" data-testid="sign-in-link">
        Sign in
      </Link>
    );
  }

  const initial = user.slice(0, 1).toUpperCase();

  async function handleSignOut(): Promise<void> {
    const startedKey = location.key;
    setSigningOut(true);
    // 再試行のたびに alert を消して出し直す。同じ要素が残ると、2 回目の失敗が読み上げられない。
    setSignOutFailedKey(null);
    try {
      await logout();
      if (mountedRef.current) {
        void navigate('/');
      }
    } catch {
      if (mountedRef.current) {
        setSignOutFailedKey(startedKey);
      }
    } finally {
      if (mountedRef.current) {
        setSigningOut(false);
      }
    }
  }

  return (
    <>
      <div className="auth-identity">
        <span className="auth-avatar" aria-hidden="true">
          {initial}
        </span>
        <p className="auth-user">
          Signed in as <strong>{user}</strong>
        </p>
      </div>
      <button type="button" className="btn-sm" data-testid="sign-out" disabled={signingOut} onClick={() => void handleSignOut()}>
        Sign out
      </button>
      {signOutFailedKey === location.key ? (
        <p role="alert" className="error" data-testid="sign-out-error">
          Could not sign out
        </p>
      ) : null}
    </>
  );
}
