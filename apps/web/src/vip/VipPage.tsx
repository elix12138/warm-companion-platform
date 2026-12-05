import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft, ArrowRight, BadgeCheck, BookHeart, BriefcaseBusiness, CheckCircle2,
  CircleAlert, Cloud, GitPullRequestArrow, HeartHandshake, LoaderCircle, RefreshCw,
  ShieldCheck, Sparkles, XCircle
} from "lucide-react";
import type { CompanionMode, UserEntitlement } from "@warm/contracts";
import { vipApi } from "../shared/api";
import { AccountControls, type AuthenticatedPageProps } from "../shared/AccountControls";

const modeContent: Record<CompanionMode, { name: string; description: string; path: string; icon: typeof BookHeart }> = {
  work: { name: "日常公务", description: "授权来源、草稿审阅、任务评分与受控外发。", path: "/work", icon: BriefcaseBusiness },
  emotional: { name: "长期情感陪护", description: "版本化记忆、性格偏好与可追溯的 AI 注脚。", path: "/emotional", icon: BookHeart },
  elder: { name: "老人爱心陪伴", description: "照护授权、确定性 Incident 与真实语音 worker。", path: "/elder", icon: HeartHandshake }
};
const environmentText = { local: "本机环境", lan: "局域网环境", public: "公网环境" };
const statusText: Record<UserEntitlement["status"], string> = {
  active: "生效中", expired: "已到期", revoked: "已撤销"
};
const formatTime = (value: string) => new Date(value).toLocaleString("zh-CN");

function isActive(entitlement: UserEntitlement): boolean {
  const now = Date.now();
  return entitlement.status === "active"
    && new Date(entitlement.startsAt).getTime() <= now
    && (!entitlement.endsAt || new Date(entitlement.endsAt).getTime() > now);
}

export function VipPage({ onNavigate, currentUser, onLogout }: AuthenticatedPageProps) {
  const [data, setData] = useState<Awaited<ReturnType<typeof vipApi.overview>> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try { setData(await vipApi.overview()); setError(""); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "读取 VIP 总览失败"); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const activeEntitlements = data?.entitlements.filter(isActive) ?? [];
  const readyEnvironments = data?.environments.filter((item) => item.status === "ready").length ?? 0;

  return <main className="vip-page">
    <header className="vip-topbar">
      <button className="vip-brand" onClick={() => onNavigate("/companion")}><span className="brand-mark">暖</span><span><strong>暖伴 · VIP</strong><small>MODES & ENTITLEMENTS</small></span></button>
      <nav aria-label="VIP 页面操作">
        <button className="soft-button" disabled={loading} onClick={() => void load()}><RefreshCw size={14} />刷新真实状态</button>
        <AccountControls user={currentUser} onLogout={onLogout} />
        <button className="primary-button" onClick={() => onNavigate("/companion")}><ArrowLeft size={14} />返回陪伴端</button>
      </nav>
    </header>

    <div className="vip-content">
      <section className="vip-hero">
        <div><span className="eyebrow">REAL ACCESS · NO SIMULATED PURCHASES</span><h1>三种陪伴方式，<br />一份清楚的授权边界。</h1><p>套餐目录、用户授权与环境预检均来自当前服务端。这里不模拟购买、支付或部署结果。</p></div>
        <div className="vip-hero-actions">
          <span><ShieldCheck size={18} />{activeEntitlements.length} 条当前有效授权</span>
          <button className="primary-button" onClick={() => onNavigate("/studio/improvements")}><GitPullRequestArrow size={15} />查看 PDCA 改进中心<ArrowRight size={14} /></button>
        </div>
      </section>

      {error && <div className="vip-notice error" role="alert"><CircleAlert size={17} /><span>{error}</span><button onClick={() => void load()}>重试</button></div>}
      {loading && !data ? <div className="vip-loading"><LoaderCircle className="vip-spin" size={28} /><p>正在读取套餐、授权与环境状态…</p></div> : data && <>
        <section className="vip-section" aria-labelledby="vip-modes-title">
          <header className="vip-section-heading"><div><span className="eyebrow">YOUR MODES</span><h2 id="vip-modes-title">当前可用模式</h2></div><p>入口状态由有效授权实时计算</p></header>
          <div className="vip-mode-grid">{(Object.keys(modeContent) as CompanionMode[]).map((mode) => {
            const content = modeContent[mode];
            const allowed = activeEntitlements.some((item) => item.allowedModes.includes(mode));
            const Icon = content.icon;
            return <article className={`vip-mode-card ${allowed ? "allowed" : "blocked"}`} key={mode}>
              <div className="vip-mode-icon"><Icon size={23} /></div>
              <span className="vip-access-state">{allowed ? <BadgeCheck size={14} /> : <XCircle size={14} />}{allowed ? "已授权" : "未授权"}</span>
              <h3>{content.name}</h3><p>{content.description}</p>
              <button disabled={!allowed} onClick={() => onNavigate(content.path)}>{allowed ? "进入模式" : "尚无有效授权"}{allowed && <ArrowRight size={14} />}</button>
            </article>;
          })}</div>
        </section>

        <section className="vip-section" aria-labelledby="vip-plans-title">
          <header className="vip-section-heading"><div><span className="eyebrow">PLAN CATALOG</span><h2 id="vip-plans-title">套餐目录</h2></div><p>目录不等于已购买；当前未接入支付入口</p></header>
          <div className="vip-plan-grid">{data.plans.map((plan) => {
            const active = activeEntitlements.some((item) => item.planCode === plan.code);
            return <article className={`vip-plan-card ${active ? "current" : ""}`} key={plan.code}>
              <header><code>{plan.code}</code>{active && <span><CheckCircle2 size={13} />当前授权</span>}</header>
              <h3>{plan.name}</h3>
              <div className="vip-plan-price">{plan.priceCents === null ? <strong>尚未定价</strong> : <><small>目录价</small><strong>¥{(plan.priceCents / 100).toFixed(0)}</strong></>}</div>
              <div className="vip-plan-modes">{plan.allowedModes.map((mode) => <span key={mode}>{modeContent[mode].name}</span>)}</div>
              <footer>{plan.purchasable ? "目录标记为可购买 · 无支付操作" : "预留套餐 · 未开放购买"}</footer>
            </article>;
          })}</div>
        </section>

        <div className="vip-detail-grid">
          <section className="vip-panel" aria-labelledby="vip-entitlements-title">
            <header className="vip-section-heading"><div><span className="eyebrow">ENTITLEMENT RECORDS</span><h2 id="vip-entitlements-title">授权记录</h2></div><span className="count-badge">{data.entitlements.length}</span></header>
            <div className="vip-entitlement-list">{data.entitlements.length === 0 ? <div className="vip-empty"><ShieldCheck size={24} /><p>当前用户没有授权记录。</p></div> : data.entitlements.map((item) => <article key={item.id}>
              <header><div><strong>{data.plans.find((plan) => plan.code === item.planCode)?.name ?? item.planCode}</strong><code>{item.id}</code></div><span className={`vip-entitlement-state state-${item.status}`}>{statusText[item.status]}</span></header>
              <p>{item.allowedModes.map((mode) => modeContent[mode].name).join(" · ")}</p>
              <dl><div><dt>生效</dt><dd>{formatTime(item.startsAt)}</dd></div><div><dt>截止</dt><dd>{item.endsAt ? formatTime(item.endsAt) : "无截止日期"}</dd></div><div><dt>来源</dt><dd>{item.source}</dd></div></dl>
            </article>)}</div>
          </section>

          <section className="vip-panel" aria-labelledby="vip-environments-title">
            <header className="vip-section-heading"><div><span className="eyebrow">DEPLOYMENT PREFLIGHT</span><h2 id="vip-environments-title">环境预检</h2></div><span className="vip-ready-count">{readyEnvironments} / {data.environments.length} ready</span></header>
            <p className="vip-environment-note"><Cloud size={15} />ready 仅表示当前服务端配置检查通过，不代表该环境已经完成网络、浏览器或外部服务实测。</p>
            <div className="vip-environment-list">{data.environments.map((environment) => <article className={`state-${environment.status}`} key={environment.environment}>
              <header><div>{environment.status === "ready" ? <CheckCircle2 size={17} /> : <XCircle size={17} />}<strong>{environmentText[environment.environment]}</strong></div><code>{environment.status}</code></header>
              {environment.reasons.length === 0 ? <p>当前配置未发现阻断项；仍需执行对应环境的真实验收。</p> : <ul>{environment.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>}
            </article>)}</div>
          </section>
        </div>

        <section className="vip-pdca-callout">
          <div><Sparkles size={20} /><span><strong>能力改进也遵守同一套证据边界</strong><p>真实样本、同上下文评估、人工评审与 Act 审计共同决定 Skill 的去留。</p></span></div>
          <button className="soft-button" onClick={() => onNavigate("/studio/improvements")}>进入改进中心<ArrowRight size={14} /></button>
        </section>
      </>}
    </div>
  </main>;
}
