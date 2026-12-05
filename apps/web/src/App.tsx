import { useEffect, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { CompanionPage } from "./companion/CompanionPage";
import { StudioPage } from "./studio/StudioPage";
import { WorkPage } from "./work/WorkPage";
import { ElderPage } from "./elder/ElderPage";
import { VipPage } from "./vip/VipPage";
import { AuthPage } from "./shared/AuthPage";
import { api, ApiError, AUTH_UNAUTHORIZED_EVENT, type AuthUser } from "./shared/api";

export function App() {
  const [path, setPath] = useState(window.location.pathname);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checking, setChecking] = useState(true);
  const [authNotice, setAuthNotice] = useState("");
  const currentUser = useRef<AuthUser | null>(null);

  useEffect(() => {
    const onUnauthorized = () => {
      if (currentUser.current) setAuthNotice("登录状态已失效，请重新登录。");
      currentUser.current = null;
      setUser(null);
      setChecking(false);
    };
    window.addEventListener(AUTH_UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(AUTH_UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);

  useEffect(() => {
    let active = true;
    void api.me().then(({ user: nextUser }) => {
      if (!active) return;
      currentUser.current = nextUser;
      setUser(nextUser);
      setAuthNotice("");
    }).catch((reason: unknown) => {
      if (!active) return;
      currentUser.current = null;
      setUser(null);
      if (!(reason instanceof ApiError && reason.status === 401)) {
        setAuthNotice(reason instanceof Error ? `暂时无法确认登录状态：${reason.message}` : "暂时无法确认登录状态，请稍后重试。");
      }
    }).finally(() => {
      if (active) setChecking(false);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const navigate = (next: string) => {
    window.history.pushState({}, "", next);
    setPath(next);
  };
  const authenticated = (nextUser: AuthUser) => {
    currentUser.current = nextUser;
    setUser(nextUser);
    setAuthNotice("");
  };
  const loggedOut = () => {
    currentUser.current = null;
    setUser(null);
    setAuthNotice("");
  };

  if (checking) return <main className="auth-page auth-boot">
    <section className="auth-card auth-boot-card" aria-busy="true">
      <span className="brand-mark">暖</span><LoaderCircle className="auth-spinner" size={24} />
      <h1>正在确认登录状态</h1><p>马上就好，你的空间正在打开。</p>
    </section>
  </main>;
  if (!user) return <AuthPage onAuthenticated={authenticated} notice={authNotice} />;

  const pageProps = { onNavigate: navigate, currentUser: user, onLogout: loggedOut };
  return path.startsWith("/studio")
    ? <StudioPage {...pageProps} />
    : path.startsWith("/work")
      ? <WorkPage {...pageProps} />
      : path.startsWith("/elder")
        ? <ElderPage {...pageProps} />
      : path.startsWith("/vip")
        ? <VipPage {...pageProps} />
      : path === "/" || path.startsWith("/emotional")
        ? <CompanionPage {...pageProps} />
        : <CompanionPage {...pageProps} />;
}
