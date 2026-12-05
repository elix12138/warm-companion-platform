import { useState } from "react";
import { ArrowRight, HeartHandshake, LoaderCircle, ShieldCheck } from "lucide-react";
import { api, type AuthUser } from "./api";

type AuthMode = "login" | "register";

export function AuthPage({ onAuthenticated, notice }: {
  onAuthenticated: (user: AuthUser) => void;
  notice?: string;
}) {
  const [mode, setMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const switchMode = (next: AuthMode) => {
    if (busy || next === mode) return;
    setMode(next);
    setError("");
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    if (password.length < 12 || password.length > 128) {
      setError("密码必须为 12–128 个字符");
      return;
    }
    if (mode === "register" && !displayName.trim()) {
      setError("请填写显示名称");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = mode === "login"
        ? await api.login({ email: email.trim(), password })
        : await api.register({ email: email.trim(), password, displayName: displayName.trim() });
      onAuthenticated(result.user);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : mode === "login" ? "登录失败，请稍后重试" : "注册失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  };

  return <main className="auth-page">
    <section className="auth-intro" aria-label="暖伴介绍">
      <div className="auth-brand"><span className="brand-mark">暖</span><div><strong>暖伴</strong><small>WARMLY, EVERY DAY</small></div></div>
      <div className="auth-intro-copy">
        <span className="eyebrow">A QUIET PLACE FOR YOU</span>
        <h1>回来坐坐，<br />把今天慢慢说。</h1>
        <p>登录后，继续你的对话、记忆与照护。每一份陪伴，都只属于你的当前账号。</p>
      </div>
      <div className="auth-trust"><HeartHandshake size={19} /><span><strong>你的空间，等你回来</strong><small>使用安全的 Cookie 会话保存登录状态</small></span></div>
    </section>

    <section className="auth-card" aria-labelledby="auth-title">
      <div className="auth-card-heading">
        <span className="eyebrow">{mode === "login" ? "WELCOME BACK" : "A NEW BEGINNING"}</span>
        <h2 id="auth-title">{mode === "login" ? "登录暖伴" : "创建你的暖伴账号"}</h2>
        <p>{mode === "login" ? "欢迎回来，我们从上次的地方继续。" : "只需几分钟，为自己留一个安心的角落。"}</p>
      </div>

      <div className="auth-mode-switch" aria-label="认证方式">
        <button type="button" aria-pressed={mode === "login"} className={mode === "login" ? "active" : ""} disabled={busy} onClick={() => switchMode("login")}>登录</button>
        <button type="button" aria-pressed={mode === "register"} className={mode === "register" ? "active" : ""} disabled={busy} onClick={() => switchMode("register")}>注册</button>
      </div>

      {notice && <p className="auth-notice" role="status">{notice}</p>}
      {error && <p className="auth-error" role="alert">{error}</p>}

      <form className="auth-form" onSubmit={(event) => void submit(event)} aria-busy={busy}>
        {mode === "register" && <label>
          <span>显示名称</span>
          <input value={displayName} onChange={(event) => setDisplayName(event.target.value)} autoComplete="nickname" maxLength={80} required disabled={busy} placeholder="希望我们怎么称呼你" />
        </label>}
        <label>
          <span>邮箱</span>
          <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" maxLength={254} required disabled={busy} placeholder="name@example.com" />
        </label>
        <label>
          <span>密码</span>
          <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={12} maxLength={128} required disabled={busy} placeholder="请输入密码" aria-describedby="auth-password-hint" />
          <small id="auth-password-hint">密码需为 12–128 个字符</small>
        </label>
        <button className="primary-button auth-submit" type="submit" disabled={busy}>
          {busy ? <LoaderCircle className="auth-spinner" size={17} /> : <ArrowRight size={17} />}
          {busy ? mode === "login" ? "正在登录…" : "正在创建账号…" : mode === "login" ? "登录并继续" : "注册并进入暖伴"}
        </button>
      </form>

      <p className="auth-switch-copy">
        {mode === "login" ? "还没有账号？" : "已经有账号了？"}
        <button type="button" disabled={busy} onClick={() => switchMode(mode === "login" ? "register" : "login")}>{mode === "login" ? "立即注册" : "返回登录"}</button>
      </p>
      <p className="auth-privacy"><ShieldCheck size={14} />登录即表示你理解 AI 陪伴不替代专业心理、医疗或急救服务。</p>
    </section>
  </main>;
}
