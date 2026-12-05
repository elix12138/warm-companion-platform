import { useState } from "react";
import { LoaderCircle, LogOut } from "lucide-react";
import { api, type AuthUser } from "./api";

export interface AuthenticatedPageProps {
  onNavigate: (path: string) => void;
  currentUser: AuthUser;
  onLogout: () => void;
}

export function AccountControls({ user, onLogout, className = "" }: {
  user: AuthUser;
  onLogout: () => void;
  className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const initial = [...user.displayName.trim()][0] ?? "暖";

  const logout = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api.logout();
      onLogout();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "退出失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  };

  return <div className={`account-controls ${className}`}>
    <span className="user-avatar" aria-hidden="true">{initial}</span>
    <span className="account-identity" title={user.email ?? user.id}>
      <strong>{user.displayName}</strong>
      <small>{user.email ?? user.id}</small>
    </span>
    <button type="button" className="account-logout" disabled={busy} onClick={() => void logout()} aria-label={`退出当前账号 ${user.displayName}`} title="退出登录">
      {busy ? <LoaderCircle className="auth-spinner" size={14} /> : <LogOut size={14} />}<span>退出</span>
    </button>
    {error && <p className="account-error" role="alert">{error}</p>}
  </div>;
}
