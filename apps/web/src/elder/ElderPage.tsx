import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle, ArrowLeft, Check, CheckCircle2, ChevronRight, Clock3, FileAudio,
  HeartHandshake, ListChecks, LoaderCircle, MessageCircle, Mic, PhoneCall, Plus,
  RefreshCw, Send, ShieldCheck, Sparkles, Square, Upload, UserRound, Users, Volume2, XCircle
} from "lucide-react";
import type {
  AvatarProfile, ConsentRecord, IncidentCandidateInput, IncidentResponseInput,
  MessageBlock, ProactiveSchedule, RunEvent, Session, SpeechArtifact
} from "@warm/contracts";
import {
  api, elderApi, proactiveApi, streamRun, type ElderIncident, type ElderProfile, type ElderTask,
  type RunDetail, type SpeechPreflight, type SpeechPreflightSection, type VoiceChallenge
} from "../shared/api";
import { AccountControls, type AuthenticatedPageProps } from "../shared/AccountControls";

const incidentStateText: Record<ElderIncident["state"], string> = {
  detected: "已收到候选", verifying: "正在核验", escalating: "正在升级",
  waiting_ack: "等待联系人接手", acknowledged: "照护成员已接手", resolved: "已解决"
};
const outboxStatusText: Record<ElderIncident["deliveries"][number]["status"], string> = {
  queued: "排队中，未发送", sending: "发送中，未确认", sent: "服务商已接受", retrying: "等待重试",
  dead: "投递失败", needs_reconciliation: "需要对账", cancelled: "已取消"
};
const speechStatusText: Record<SpeechArtifact["status"], string> = {
  queued: "排队中", processing: "处理中", succeeded: "已完成", failed: "失败", blocked: "blocked · 未就绪"
};
const errorText = (reason: unknown) => reason instanceof Error ? reason.message : "操作失败，请重试";
const formatTime = (value: string) => new Date(value).toLocaleString("zh-CN");

type PreparedAudio = { base64: string; durationMs: number; bytes: number };

function encodePcm16Wav(buffer: AudioBuffer): ArrayBuffer {
  const samples = buffer.getChannelData(0);
  const output = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(output);
  const write = (offset: number, text: string) => [...text].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)));
  write(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); write(8, "WAVE"); write(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, buffer.sampleRate, true); view.setUint32(28, buffer.sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); write(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let index = 0; index < samples.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, samples[index]!));
    view.setInt16(44 + index * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return output;
}

function base64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

async function preparePcm16Audio(blob: Blob): Promise<PreparedAudio> {
  const context = new AudioContext();
  let decoded: AudioBuffer;
  try { decoded = await context.decodeAudioData(await blob.arrayBuffer()); }
  catch { throw new Error("无法解码这段音频，请重新录音或选择有效 WAV 文件"); }
  finally { await context.close(); }
  if (decoded.duration < 1 || decoded.duration > 120) throw new Error("录音时长须在 1–120 秒之间");
  const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000);
  const source = offline.createBufferSource();
  source.buffer = decoded; source.connect(offline.destination); source.start();
  const rendered = await offline.startRendering();
  const wav = encodePcm16Wav(rendered);
  return { base64: base64(wav), durationMs: Math.round(rendered.duration * 1000), bytes: wav.byteLength };
}

function VoiceCapture({ onReady, disabled, resetToken }: {
  onReady: (audio: PreparedAudio | null) => void; disabled: boolean; resetToken: number;
}) {
  const [recording, setRecording] = useState(false);
  const [converting, setConverting] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState<PreparedAudio | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);

  useEffect(() => { setInfo(null); setError(""); }, [resetToken]);
  useEffect(() => () => {
    stream.current?.getTracks().forEach((track) => track.stop());
    if (recorder.current?.state === "recording") recorder.current.stop();
  }, []);

  const convert = async (blob: Blob) => {
    setConverting(true); setError("");
    try { const prepared = await preparePcm16Audio(blob); setInfo(prepared); onReady(prepared); }
    catch (reason) { setInfo(null); onReady(null); setError(errorText(reason)); }
    finally { setConverting(false); }
  };
  const start = async () => {
    setError(""); onReady(null); setInfo(null);
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") throw new Error("当前浏览器不支持录音，请改用 WAV 文件");
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      const mediaRecorder = new MediaRecorder(stream.current);
      recorder.current = mediaRecorder; chunks.current = [];
      mediaRecorder.ondataavailable = (event) => { if (event.data.size) chunks.current.push(event.data); };
      mediaRecorder.onstop = () => {
        stream.current?.getTracks().forEach((track) => track.stop());
        void convert(new Blob(chunks.current, { type: mediaRecorder.mimeType || "audio/webm" }));
      };
      mediaRecorder.start(); setRecording(true);
    } catch (reason) {
      stream.current?.getTracks().forEach((track) => track.stop());
      setError(reason instanceof DOMException && reason.name === "NotAllowedError" ? "未获得麦克风权限；可改用 WAV 文件" : errorText(reason));
    }
  };
  const stop = () => { if (recorder.current?.state === "recording") recorder.current.stop(); setRecording(false); };

  return <div className="voice-capture">
    <div className="voice-capture-actions">
      <button type="button" className={recording ? "elder-danger-button" : "soft-button"} disabled={disabled || converting} onClick={() => recording ? stop() : void start()}>
        {recording ? <Square size={15} /> : <Mic size={16} />}{recording ? "停止录音" : "开始录音"}
      </button>
      <label className={`soft-button voice-file-button ${disabled || converting || recording ? "is-disabled" : ""}`}>
        <Upload size={15} />选择 WAV 文件<input type="file" accept=".wav,audio/wav" disabled={disabled || converting || recording} onChange={(event) => {
          const file = event.target.files?.[0]; event.target.value = "";
          if (!file) return;
          if (!/\.wav$/i.test(file.name) && !["audio/wav", "audio/x-wav"].includes(file.type)) { setError("请选择 WAV 文件"); return; }
          onReady(null); setInfo(null); void convert(file);
        }} />
      </label>
      {converting && <span className="voice-converting"><LoaderCircle size={14} />正在转为真实 PCM16 WAV</span>}
    </div>
    {info && <p className="voice-file-info"><Check size={14} />16 kHz PCM16 WAV · {(info.durationMs / 1000).toFixed(1)} 秒 · {Math.ceil(info.bytes / 1024)} KB</p>}
    {error && <p className="elder-inline-error" role="alert">{error}</p>}
  </div>;
}

function PreflightState({ title, section }: { title: string; section?: SpeechPreflightSection }) {
  return <div className={`preflight-state state-${section?.status ?? "loading"}`}>
    <span>{section?.status === "ready" ? <CheckCircle2 size={16} /> : section?.status === "blocked" ? <XCircle size={16} /> : <LoaderCircle size={16} />}</span>
    <div><strong>{title} · {section?.status === "ready" ? "ready" : section?.status === "blocked" ? "blocked" : "检查中"}</strong>
      <small>{section?.errors?.join("；") || (section?.status === "ready" ? `真实 worker 可用${section.device ? ` · ${section.device}` : ""}` : section?.status === "blocked" ? "缺少模型、依赖或运行资源，未启动语音任务" : "正在读取独立语音 worker 预检")}</small>
    </div>
  </div>;
}

export function ElderPage({ onNavigate, currentUser, onLogout }: AuthenticatedPageProps) {
  const [profiles, setProfiles] = useState<ElderProfile[]>([]);
  const [profileId, setProfileId] = useState("");
  const [agents, setAgents] = useState<Awaited<ReturnType<typeof api.agents>>>([]);
  const [session, setSession] = useState<Session | null>(null);
  const [tasks, setTasks] = useState<ElderTask[]>([]);
  const [incidents, setIncidents] = useState<ElderIncident[]>([]);
  const [checkins, setCheckins] = useState<ProactiveSchedule[]>([]);
  const [checkinTime, setCheckinTime] = useState("08:30");
  const [artifacts, setArtifacts] = useState<SpeechArtifact[]>([]);
  const [avatars, setAvatars] = useState<AvatarProfile[]>([]);
  const [consents, setConsents] = useState<ConsentRecord[]>([]);
  const [incidentId, setIncidentId] = useState("");
  const [asrId, setAsrId] = useState("");
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState<MessageBlock[]>([]);
  const [activeRun, setActiveRun] = useState<RunDetail | null>(null);
  const [chatBusy, setChatBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [careLoading, setCareLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState<{ kind: "error" | "info"; text: string } | null>(null);
  const [newProfileName, setNewProfileName] = useState("");
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDue, setTaskDue] = useState("");
  const [candidateKind, setCandidateKind] = useState<IncidentCandidateInput["kind"]>("health_concern");
  const [candidateSummary, setCandidateSummary] = useState("");
  const [preflight, setPreflight] = useState<SpeechPreflight | null>(null);
  const [preflightError, setPreflightError] = useState("");
  const [asrAudio, setAsrAudio] = useState<PreparedAudio | null>(null);
  const [asrReset, setAsrReset] = useState(0);
  const [transcript, setTranscript] = useState("");
  const [challenge, setChallenge] = useState<VoiceChallenge | null>(null);
  const [voiceAudio, setVoiceAudio] = useState<PreparedAudio | null>(null);
  const [voiceReset, setVoiceReset] = useState(0);
  const [avatarId, setAvatarId] = useState("");
  const [ttsText, setTtsText] = useState("");
  const [audioUrl, setAudioUrl] = useState("");
  const cancelStream = useRef<(() => void) | null>(null);
  const messagesContainer = useRef<HTMLDivElement>(null);

  const profile = profiles.find((item) => item.id === profileId) ?? profiles[0];
  const isOwner = Boolean(profile && currentUser.id === profile.elderUserId);
  const selectedIncident = incidents.find((item) => item.id === incidentId)
    ?? incidents.find((item) => item.state !== "resolved") ?? incidents[0];
  const selectedAsr = artifacts.find((item) => item.id === asrId && item.kind === "asr")
    ?? artifacts.find((item) => item.kind === "asr");
  const activeAvatars = avatars.filter((item) => item.status === "active" && !item.revokedAt);
  const selectedAvatar = activeAvatars.find((item) => item.id === avatarId) ?? activeAvatars[0];
  const voiceConsent = challenge ? consents.find((item) => item.purpose === "voice_clone" && !item.revokedAt
    && item.evidence.challengeText === challenge.challengeText) : undefined;
  const latestAssistant = [...(session?.messages ?? [])].reverse().find((item) => item.sender === "assistant");

  const loadCare = useCallback(async (id: string, quiet = false) => {
    if (!quiet) setCareLoading(true);
    try {
      const [profileRow, taskRows, incidentRows, artifactRows, avatarRows, consentRows] = await Promise.all([
        elderApi.profile(id), elderApi.tasks(id), elderApi.incidents(id), elderApi.artifacts(id), elderApi.avatars(id), elderApi.consents(id)
      ]);
      setProfiles((rows) => rows.map((item) => item.id === id ? profileRow : item));
      setTasks(taskRows); setIncidents(incidentRows); setArtifacts(artifactRows); setAvatars(avatarRows); setConsents(consentRows);
      setIncidentId((current) => incidentRows.some((item) => item.id === current) ? current : incidentRows.find((item) => item.state !== "resolved")?.id ?? incidentRows[0]?.id ?? "");
      setAsrId((current) => artifactRows.some((item) => item.id === current && item.kind === "asr") ? current : artifactRows.find((item) => item.kind === "asr")?.id ?? "");
    } finally { if (!quiet) setCareLoading(false); }
  }, []);

  const loadPreflight = useCallback(async () => {
    setPreflightError("");
    try { setPreflight(await elderApi.preflight()); }
    catch (reason) { setPreflight(null); setPreflightError(errorText(reason)); }
  }, []);

  const load = useCallback(async () => {
    setLoading(true); setNotice(null); cancelStream.current?.();
    try {
      const [profileRows, sessionRows, agentRows, scheduleRows] = await Promise.all([
        elderApi.profiles(), api.sessions(), api.agents(), proactiveApi.list()
      ]);
      setProfiles(profileRows); setAgents(agentRows); setNewProfileName(currentUser.displayName);
      setCheckins(scheduleRows.filter((item) => item.purpose === "elder.checkin"));
      const own = profileRows.find((item) => item.elderUserId === currentUser.id) ?? profileRows[0];
      setProfileId(own?.id ?? "");
      if (own) await loadCare(own.id);
      const elderSession = sessionRows.find((item) => item.mode === "elder");
      setSession(elderSession ? await api.session(elderSession.id) : null);
      setStreaming([]); setActiveRun(null); setChatBusy(false);
    } catch (reason) { setNotice({ kind: "error", text: errorText(reason) }); }
    finally { setLoading(false); }
  }, [currentUser.displayName, currentUser.id, loadCare]);

  useEffect(() => { void load(); void loadPreflight(); return () => cancelStream.current?.(); }, [load, loadPreflight]);
  useEffect(() => { setTranscript(selectedAsr?.transcript ?? ""); }, [selectedAsr?.id, selectedAsr?.transcript]);
  useEffect(() => {
    const container = messagesContainer.current;
    if (container) container.scrollTop = container.scrollHeight;
  }, [session?.messages, streaming, chatBusy]);
  useEffect(() => () => { if (audioUrl) URL.revokeObjectURL(audioUrl); }, [audioUrl]);
  useEffect(() => {
    const shouldPoll = incidents.some((item) => item.state !== "resolved") || artifacts.some((item) => ["queued", "processing"].includes(item.status));
    if (!profileId || !shouldPoll) return;
    const timer = window.setInterval(() => { void loadCare(profileId, true).catch(() => undefined); }, 1800);
    return () => window.clearInterval(timer);
  }, [profileId, incidents, artifacts, loadCare]);

  async function runAction(key: string, operation: () => Promise<unknown>, message: string, refresh = true) {
    if (busy) return;
    setBusy(key); setNotice(null);
    try {
      await operation();
      if (refresh && profileId) await loadCare(profileId, true);
      setNotice({ kind: "info", text: message });
    } catch (reason) { setNotice({ kind: "error", text: errorText(reason) }); }
    finally { setBusy(""); }
  }

  const chooseProfile = async (id: string) => {
    setProfileId(id); setNotice(null); setChallenge(null); setVoiceAudio(null); setAsrAudio(null);
    setAudioUrl((current) => { if (current) URL.revokeObjectURL(current); return ""; });
    try { await loadCare(id); } catch (reason) { setNotice({ kind: "error", text: errorText(reason) }); }
  };
  const createSession = async () => {
    const elderAgent = agents.find((item) => item.mode === "elder");
    if (!elderAgent) { setNotice({ kind: "error", text: "当前账号没有可用的老人照护 Agent" }); return; }
    setBusy("session");
    try { const created = await api.createSession(elderAgent.id); setSession(await api.session(created.id)); }
    catch (reason) { setNotice({ kind: "error", text: errorText(reason) }); }
    finally { setBusy(""); }
  };

  const finishRun = useCallback(async (sessionId: string) => {
    try {
      setSession(await api.session(sessionId));
      if (profileId) await loadCare(profileId, true);
    } catch (reason) { setNotice({ kind: "error", text: errorText(reason) }); }
    finally { setStreaming([]); setChatBusy(false); setActiveRun(null); }
  }, [profileId, loadCare]);

  function watchRun(sessionId: string, runId: string) {
    cancelStream.current?.();
    cancelStream.current = streamRun(runId, {
      onEvent: (event: RunEvent) => {
        if (event.type === "message.delta") {
          const payload = event.payload as unknown as { blockIndex: number; block: MessageBlock; delta: string };
          setStreaming((blocks) => {
            const next = [...blocks]; const existing = next[payload.blockIndex];
            next[payload.blockIndex] = existing ? { ...existing, content: existing.content + payload.delta } : { ...payload.block, content: payload.delta };
            return next;
          });
        }
        if (["run.status", "tool.call", "tool.result", "approval.requested", "approval.resolved"].includes(event.type)) {
          void api.run(runId).then((detail) => { if (!["succeeded", "failed", "cancelled"].includes(detail.status)) setActiveRun(detail); }).catch(() => undefined);
        }
      },
      onError: (error) => { setNotice({ kind: "error", text: error.message }); setChatBusy(false); },
      onComplete: () => { void finishRun(sessionId); }
    });
  }

  const startRun = async (sessionId: string, runId: string) => {
    const [run] = await Promise.all([api.run(runId), api.session(sessionId).then(setSession)]);
    setActiveRun(run); watchRun(sessionId, runId);
  };
  const send = async () => {
    const content = input.trim();
    if (!session || !isOwner || chatBusy || !content) return;
    setChatBusy(true); setInput(""); setStreaming([]); setActiveRun(null); setNotice(null);
    try {
      const result = await api.sendMessage(session.id, content, crypto.randomUUID());
      await startRun(session.id, result.runId);
    } catch (reason) { setNotice({ kind: "error", text: errorText(reason) }); setChatBusy(false); }
  };

  const submitAsr = () => {
    if (!profile || !session || !asrAudio) return;
    void runAction("asr", async () => {
      const created = await elderApi.transcribe(profile.id, {
        audioBase64: asrAudio.base64, mimeType: "audio/wav", durationMs: asrAudio.durationMs, sessionId: session.id
      });
      setAsrId(created.id); setAsrAudio(null); setAsrReset((value) => value + 1);
    }, "ASR 产物已登记；以 queued / processing / succeeded / blocked 的实际状态为准");
  };
  const confirmTranscript = async () => {
    if (!selectedAsr || !session || selectedAsr.status !== "succeeded" || !transcript.trim()) return;
    setBusy("confirm"); setNotice(null);
    try {
      const result = await elderApi.confirmTranscript({ artifactId: selectedAsr.id, sessionId: session.id, transcript: transcript.trim() });
      setChatBusy(true); setStreaming([]); await startRun(session.id, result.runId);
      setNotice({ kind: "info", text: "已把你确认的转写发送到老人照护 Run" });
    } catch (reason) { setNotice({ kind: "error", text: errorText(reason) }); }
    finally { setBusy(""); }
  };
  const createVoiceChallenge = () => {
    if (!profile) return;
    void runAction("challenge", async () => {
      const created = await elderApi.challenge(profile.id); setChallenge(created); setVoiceAudio(null); setVoiceReset((value) => value + 1);
    }, "朗读挑战已生成，请在过期前完成本人授权和录音", false);
  };
  const grantVoiceConsent = () => {
    if (!profile || !challenge) return;
    void runAction("voice-consent", () => elderApi.grantConsent(profile.id, {
      subjectType: "user", subjectId: profile.elderUserId, purpose: "voice_clone", mode: "elder",
      scope: { careProfileId: profile.id, challengeText: challenge.challengeText },
      evidence: { statement: "声音主人本人明确授权，仅用于暖伴 AI 陪伴语音，并知晓合成声音不是本人实时发言", challengeText: challenge.challengeText }
    }), "本人声音授权已真实写入；尚未登记声音档案");
  };
  const createAvatar = () => {
    if (!profile || !challenge || !voiceConsent || !voiceAudio) return;
    void runAction("avatar", async () => {
      const created = await elderApi.createAvatar(profile.id, {
        consentRecordId: voiceConsent.id, challengeText: challenge.challengeText, referenceText: challenge.challengeText,
        referenceAudioBase64: voiceAudio.base64, mimeType: "audio/wav", voiceVersion: "CosyVoice-0.5B-zero-shot"
      }, challenge.challengeToken);
      setAvatarId(created.id); setChallenge(null); setVoiceAudio(null); setVoiceReset((value) => value + 1);
    }, "真实参考音频与授权关系已登记；TTS 是否可用仍取决于 preflight");
  };
  const requestTts = () => {
    if (!profile || !selectedAvatar || !ttsText.trim()) return;
    void runAction("tts", () => elderApi.tts(profile.id, { avatarProfileId: selectedAvatar.id, text: ttsText.trim() }), "TTS 任务已登记；只有 succeeded 后才能读取真实音频");
  };
  const loadAudio = (artifact: SpeechArtifact) => {
    void runAction(`audio-${artifact.id}`, async () => {
      const blob = await elderApi.audio(artifact.id);
      const url = URL.createObjectURL(blob);
      setAudioUrl((current) => { if (current) URL.revokeObjectURL(current); return url; });
    }, "已读取后端真实 WAV 音频，可使用播放器收听", false);
  };
  const respond = (incident: ElderIncident, action: IncidentResponseInput["action"]) => {
    void runAction(`${action}-${incident.id}`, () => elderApi.respond(incident.id, {
      expectedStateVersion: incident.stateVersion, action,
      reason: action === "safe" ? "老人本人在网页明确回复我没事" : action === "acknowledge" ? "授权照护成员在网页确认接手" : action === "resolve" ? "授权照护成员确认事件已解决" : "老人本人明确请求升级帮助"
    }), action === "safe" ? "已记录本人安全确认，事件已解决；未发送的通知已取消" : action === "acknowledge" ? "已记录照护成员接手" : action === "resolve" ? "已记录事件解决" : "已提交确定性升级，送达状态请核对 Outbox");
  };

  const createCheckin = () => {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(checkinTime)) return;
    void runAction("checkin-create", async () => {
      const created = await proactiveApi.create({ purpose: "elder.checkin", recurrenceRule: `daily:${checkinTime}` });
      setCheckins((rows) => [created, ...rows]);
    }, "定时追问已开启；到点将创建安全核验并写入追问 Outbox", false);
  };
  const toggleCheckin = (schedule: ProactiveSchedule) => {
    void runAction(`checkin-${schedule.id}`, async () => {
      const updated = await proactiveApi.update(schedule.id, { enabled: !schedule.enabled });
      setCheckins((rows) => rows.map((item) => item.id === updated.id ? updated : item));
    }, schedule.enabled ? "定时追问已暂停" : "定时追问已开启", false);
  };
  const removeCheckin = (schedule: ProactiveSchedule) => {
    if (!window.confirm("确定删除这条定时追问？已创建的安全事件不受影响。")) return;
    void runAction(`checkin-delete-${schedule.id}`, async () => {
      await proactiveApi.remove(schedule.id);
      setCheckins((rows) => rows.filter((item) => item.id !== schedule.id));
    }, "定时追问已删除", false);
  };

  const activeIncident = incidents.find((item) => item.state !== "resolved");
  const canHelp = isOwner && profile?.status === "active" && (!activeIncident || ["detected", "verifying"].includes(activeIncident.state));

  return <main className="elder-page">
    <header className="elder-topbar">
      <button className="elder-brand" onClick={() => onNavigate("/companion")}><span className="brand-mark">暖</span><span><strong>暖伴 · 老人照护</strong><small>CARE WITH CLARITY</small></span></button>
      <div className="elder-ai-disclosure"><Sparkles size={14} />AI 陪伴，不是真人；不替代医疗或急救服务</div>
      <nav>
        {profiles.length > 0 && <label className="elder-profile-select"><UserRound size={15} /><select aria-label="选择照护档案" value={profile?.id ?? ""} onChange={(event) => void chooseProfile(event.target.value)}>{profiles.map((item) => <option value={item.id} key={item.id}>{item.displayName}</option>)}</select></label>}
        <AccountControls user={currentUser} onLogout={onLogout} />
        <button className="soft-button" disabled={loading} onClick={() => { void load(); void loadPreflight(); }}><RefreshCw size={15} />刷新</button>
        <button className="soft-button" onClick={() => onNavigate("/studio")}>照护 Studio<ChevronRight size={14} /></button>
        <button className="primary-button" onClick={() => onNavigate("/companion")}><ArrowLeft size={15} />返回陪伴</button>
      </nav>
    </header>

    <div className="elder-layout">
      <aside className="elder-sidebar">
        <section className="elder-safety-card">
          <span className="eyebrow">确定性安全流程</span><h1>需要帮助时，<br />直接告诉我。</h1>
          <p>按钮不经过模型判断。只有写入 Outbox 且服务商接受后，才显示已通知。</p>
          <button className="elder-help-button" disabled={!canHelp || Boolean(busy)} onClick={() => profile && void runAction("help", async () => { const created = await elderApi.requestHelp(profile.id); setIncidentId(created.id); }, "安全事件已创建或升级；请联系人主动核实，实际送达以 Outbox 为准")}><PhoneCall size={25} /><span><strong>我需要帮助</strong><small>{activeIncident && !canHelp ? "已有安全事件进行中" : "创建或升级安全事件"}</small></span></button>
          <button className="elder-safe-button" disabled={!isOwner || !activeIncident || Boolean(busy)} onClick={() => activeIncident && respond(activeIncident, "safe")}><CheckCircle2 size={21} />我没事，结束当前核验</button>
          <p className="elder-emergency-note"><AlertTriangle size={15} />如有紧急危险，请立即联系当地 120 / 110，不要只等待应用通知。</p>
        </section>
        <section className="elder-side-summary">
          <header><HeartHandshake size={18} /><strong>{profile?.displayName ?? "老人照护"}</strong></header>
          <dl><div><dt>档案状态</dt><dd>{profile?.status ?? "—"}</dd></div><div><dt>策略版本</dt><dd>v{profile?.policyVersion ?? "—"}</dd></div><div><dt>照护成员</dt><dd>{profile?.memberships.filter((item) => !item.revokedAt).length ?? 0}</dd></div><div><dt>已授权联系人</dt><dd>{profile?.contacts.filter((item) => item.enabled && item.authorizationStatus === "authorized").length ?? 0}</dd></div></dl>
          <p>{isOwner ? "当前是老人本人视图，可以对话、录音和确认安全。" : "当前是照护成员视图，可以查看事件并确认接手或解决。"}</p>
        </section>
      </aside>

      <section className="elder-content">
        {notice && <div className={`elder-notice notice-${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"}>{notice.kind === "error" ? <XCircle size={18} /> : <ShieldCheck size={18} />}{notice.text}</div>}
        {loading ? <div className="elder-loading"><LoaderCircle size={30} /><h2>正在读取真实照护数据</h2></div> : !profile ? <section className="elder-empty-profile">
          <HeartHandshake size={40} /><h2>建立你的老人照护档案</h2><p>档案只保存照护策略与授权关系，不会自动添加联系人或发送通知。</p>
          <label>显示名称<input value={newProfileName} onChange={(event) => setNewProfileName(event.target.value)} placeholder="例如：林夏的照护档案" /></label>
          <button className="primary-button" disabled={!newProfileName.trim() || Boolean(busy)} onClick={() => void runAction("profile", async () => { const created = await elderApi.createProfile({ displayName: newProfileName.trim(), timezone: "Asia/Shanghai" }); setProfiles([created]); setProfileId(created.id); }, "照护档案已创建", false)}><Plus size={17} />创建真实档案</button>
        </section> : <>
          <section className="elder-chat-card">
            <header><div className="elder-chat-agent"><span className="role-avatar role-elder-companion">暖</span><div><span className="eyebrow">AI ELDER COMPANION</span><h2>{session?.agent?.name ?? "暖伴照护"}</h2><p>大字体陪伴 · 不提供诊断、剂量、停药或加药建议</p></div></div><span className="elder-session-state">{chatBusy ? "Agent 正在处理" : session ? "真实会话已连接" : "尚未建立会话"}</span></header>
            {isOwner ? <>
              <div className="elder-messages" ref={messagesContainer} aria-live="polite" aria-busy={chatBusy}>
                {session?.messages?.map((message) => <article className={`elder-message ${message.sender}`} key={message.id}>{message.sender === "assistant" && <span className="elder-message-avatar">AI</span>}<div><p>{message.content}</p><time>{formatTime(message.createdAt)}</time></div></article>)}
                {streaming.length > 0 && <article className="elder-message assistant"><span className="elder-message-avatar">AI</span><div><p>{streaming.map((block) => block.content).join("\n")}</p></div></article>}
                {chatBusy && streaming.length === 0 && <div className="elder-thinking"><LoaderCircle size={17} />正在等待真实模型与工具结果…</div>}
                {activeRun?.approvals.filter((item) => item.status === "pending").map((approval) => <section className="elder-approval" key={approval.id}><strong>这项操作需要确认</strong><p>{approval.reason}</p><div><button className="soft-button" disabled={Boolean(busy)} onClick={() => void runAction(`reject-${approval.id}`, () => api.decideApproval(approval.id, "rejected"), "已拒绝本次工具操作", false)}>拒绝</button><button className="primary-button" disabled={Boolean(busy)} onClick={() => void runAction(`approve-${approval.id}`, () => api.decideApproval(approval.id, "approved"), "已批准，等待真实执行结果", false)}>允许执行</button></div></section>)}
                {!session && <div className="elder-no-session"><MessageCircle size={34} /><h3>开始一段真实老人照护对话</h3><p>会创建 elder Session 和 Run，不使用预写回复。</p><button className="primary-button" disabled={Boolean(busy)} onClick={createSession}><Plus size={16} />建立照护会话</button></div>}
              </div>
              {chatBusy && activeRun && <div className="elder-run-control"><span>Run · {activeRun.status}</span><button onClick={() => void runAction("cancel-run", () => api.cancelRun(activeRun.id), "已请求停止本次 Run", false)}><Square size={12} />停止本次运行</button></div>}
              <form className="elder-composer" onSubmit={(event) => { event.preventDefault(); void send(); }}><label className="sr-only" htmlFor="elder-chat-input">给暖伴照护发送消息</label><textarea id="elder-chat-input" rows={2} maxLength={2000} value={input} disabled={!session || chatBusy} onChange={(event) => setInput(event.target.value)} placeholder="想说些什么？请慢慢输入…" /><button type="submit" disabled={!session || chatBusy || !input.trim()} aria-label="发送消息"><Send size={22} /></button></form>
              <p className="elder-chat-footnote">点击右侧按钮发送；Enter 可换行。AI 回复可能出错，请核对重要信息。</p>
            </> : <div className="elder-readonly-chat"><Users size={35} /><h3>照护成员视图</h3><p>只有老人本人可以发起对话、确认语音转写或点击“我没事”。你可以在下方处理安全事件。</p></div>}
          </section>

          <div className="elder-care-grid">
            <section className="elder-panel">
              <header className="elder-panel-heading"><div><span className="eyebrow">REMINDERS ONLY</span><h2><ListChecks size={21} />日常提醒</h2></div><span>{tasks.length} 项</span></header>
              {isOwner && <form className="elder-task-form" onSubmit={(event) => { event.preventDefault(); if (!taskTitle.trim()) return; void runAction("task", async () => { await elderApi.extractTask(profile.id, { title: taskTitle.trim(), dueAt: taskDue ? new Date(taskDue).toISOString() : null, timezone: profile.timezone, dedupeKey: crypto.randomUUID(), reason: "本人在老人照护网页明确创建的提醒" }); setTaskTitle(""); setTaskDue(""); }, "提醒已保存；不包含医疗诊断或药物剂量"); }}><label>提醒内容<input value={taskTitle} onChange={(event) => setTaskTitle(event.target.value)} placeholder="例如：按既有医嘱服药，或给家人打电话" /></label><label>提醒时间（可选）<input type="datetime-local" value={taskDue} onChange={(event) => setTaskDue(event.target.value)} /></label><button className="primary-button" disabled={!taskTitle.trim() || Boolean(busy)}><Plus size={16} />保存提醒</button><p>仅记录提醒；不要输入药物剂量、诊断、停药或加药指令。</p></form>}
              <div className="elder-task-list">{careLoading ? <p>正在读取提醒…</p> : tasks.length === 0 ? <div className="elder-inline-empty"><ListChecks size={24} /><p>还没有照护提醒。</p></div> : tasks.map((task) => <article className={task.done ? "is-done" : ""} key={task.id}><label><input type="checkbox" checked={task.done} disabled={!isOwner || Boolean(busy)} onChange={() => void runAction(`task-${task.id}`, () => api.patchTask(task.id, !task.done), task.done ? "已恢复为未完成" : "已完成这项提醒")} /><span><strong>{task.title}</strong><small>{task.timeLabel}</small></span></label>{task.assessments[0] && <details><summary>查看真实评分与理由</summary><p>总分 {task.assessments[0].totalScore} · 公式 {task.assessments[0].formulaVersion}</p><pre>{JSON.stringify(task.assessments[0].reasons, null, 2)}</pre></details>}</article>)}</div>
            </section>

            <section className="elder-panel">
              <header className="elder-panel-heading"><div><span className="eyebrow">REAL SPEECH WORKER</span><h2><Mic size={21} />语音转文字</h2></div><button className="icon-button" aria-label="重新检查语音环境" onClick={() => void loadPreflight()}><RefreshCw size={16} /></button></header>
              <PreflightState title="FunASR" section={preflight?.asr} />{preflightError && <p className="elder-inline-error">Preflight 读取失败：{preflightError}</p>}
              {isOwner ? <>
                <VoiceCapture onReady={setAsrAudio} disabled={Boolean(busy) || !session} resetToken={asrReset} />
                <button className="primary-button elder-wide-button" disabled={!asrAudio || !session || preflight?.asr.status !== "ready" || Boolean(busy)} onClick={submitAsr}><FileAudio size={17} />{busy === "asr" ? "正在提交真实 ASR…" : preflight?.asr.status === "blocked" ? "ASR blocked，未提交" : "提交真实 ASR 转写"}</button>
                <div className="elder-asr-result">{selectedAsr ? <><header><span className={`speech-status status-${selectedAsr.status}`}>{speechStatusText[selectedAsr.status]}</span><code>{selectedAsr.id}</code></header>{selectedAsr.error && <p className="elder-inline-error">{selectedAsr.error}</p>}{selectedAsr.status === "succeeded" ? <><label>请核对并修改转写<textarea value={transcript} onChange={(event) => setTranscript(event.target.value)} /></label><button className="primary-button elder-wide-button" disabled={!transcript.trim() || chatBusy || Boolean(busy)} onClick={() => void confirmTranscript()}><Send size={16} />确认转写并发送到对话</button><small>模型：{selectedAsr.model ?? "未返回"} · 设备：{selectedAsr.device ?? "未返回"} · 耗时：{selectedAsr.latencyMs ?? "未返回"} ms</small></> : <p>{selectedAsr.status === "blocked" ? "没有生成转写，不会向对话发送任何内容。" : "正在等待独立 worker 的真实结果…"}</p>}</> : <div className="elder-inline-empty"><Mic size={24} /><p>录音并提交后，真实转写会在这里等待你确认。</p></div>}</div>
              </> : <p className="elder-muted-copy">语音转写只能由老人本人确认到自己的会话。</p>}
            </section>
          </div>

          {isOwner && <section className="elder-panel">
            <header className="elder-panel-heading"><div><span className="eyebrow">SCHEDULED CHECK-IN</span><h2><Clock3 size={21} />定时健康追问</h2></div><span>{checkins.length} 条</span></header>
            <p className="elder-muted-copy">到点立即创建 verifying 安全事件并写入追问 Outbox；queued 不等于已送达。超时未确认安全，将按档案策略升级给已授权联系人。</p>
            <form className="elder-task-form" onSubmit={(event) => { event.preventDefault(); createCheckin(); }}>
              <label>每日追问时间<input type="time" required value={checkinTime} onChange={(event) => setCheckinTime(event.target.value)} /></label>
              <button className="primary-button" disabled={!checkinTime || profile.status !== "active" || Boolean(busy)}><Plus size={16} />新增每日追问</button>
            </form>
            <div className="elder-task-list">{checkins.length === 0 ? <div className="elder-inline-empty"><Clock3 size={24} /><p>还没有定时追问。</p></div> : checkins.map((schedule) => <article key={schedule.id}>
              <label><input type="checkbox" checked={schedule.enabled} disabled={Boolean(busy)} onChange={() => toggleCheckin(schedule)} /><span><strong>{schedule.recurrenceRule?.replace("daily:", "") ?? "—"} · {schedule.enabled ? "运行中" : "已暂停"}</strong><small>下次 {schedule.nextRunAt ? formatTime(schedule.nextRunAt) : "—"}{schedule.lastRunAt ? ` · 上次 ${formatTime(schedule.lastRunAt)}` : ""}</small></span></label>
              <button type="button" className="soft-button" disabled={Boolean(busy)} onClick={() => removeCheckin(schedule)}>删除</button>
            </article>)}</div>
          </section>}

          <section className="elder-panel elder-incident-panel">
            <header className="elder-panel-heading"><div><span className="eyebrow">DETERMINISTIC INCIDENT</span><h2><ShieldCheck size={22} />安全事件与真实投递</h2></div><span>{incidents.filter((item) => item.state !== "resolved").length} 进行中</span></header>
            {isOwner && <form className="elder-candidate-form" onSubmit={(event) => { event.preventDefault(); if (!candidateSummary.trim()) return; void runAction("candidate", async () => { await elderApi.createCandidate(profile.id, { kind: candidateKind, summary: candidateSummary.trim(), evidence: { submittedFrom: "elder_web", sensorReported: false }, dedupeKey: crypto.randomUUID() }); setCandidateSummary(""); }, "事件候选已进入确定性核验；这不代表联系人已收到通知"); }}><label>情况类型<select value={candidateKind} onChange={(event) => setCandidateKind(event.target.value)}><option value="possible_fall">可能跌倒</option><option value="no_response">持续无回应</option><option value="health_concern">健康担忧</option><option value="other">其他安全情况</option></select></label><label>具体描述<input value={candidateSummary} onChange={(event) => setCandidateSummary(event.target.value)} placeholder="只描述事实，不做医疗诊断" /></label><button className="soft-button" disabled={!candidateSummary.trim() || Boolean(busy)}>提交安全核验</button></form>}
            <div className="elder-incident-layout">
              <div className="elder-incident-list">{incidents.length === 0 ? <div className="elder-inline-empty"><ShieldCheck size={25} /><p>当前没有安全事件。</p></div> : incidents.map((incident) => <button key={incident.id} className={selectedIncident?.id === incident.id ? "active" : ""} onClick={() => setIncidentId(incident.id)}><span className={`incident-state state-${incident.state}`}>{incidentStateText[incident.state]}</span><strong>{incident.summary}</strong><small>v{incident.stateVersion} · {formatTime(incident.detectedAt)}</small></button>)}</div>
              <div className="elder-incident-detail">{selectedIncident ? <>
                <header><div><span className={`incident-state state-${selectedIncident.state}`}>{incidentStateText[selectedIncident.state]}</span><h3>{selectedIncident.summary}</h3></div><code>{selectedIncident.id}</code></header>
                <div className="elder-incident-actions">{isOwner && selectedIncident.state !== "resolved" && <button className="elder-safe-button" disabled={Boolean(busy)} onClick={() => respond(selectedIncident, "safe")}><Check size={17} />我没事</button>}{!isOwner && ["escalating", "waiting_ack"].includes(selectedIncident.state) && <button className="primary-button" disabled={Boolean(busy)} onClick={() => respond(selectedIncident, "acknowledge")}>确认由我接手</button>}{!isOwner && ["acknowledged", "waiting_ack"].includes(selectedIncident.state) && <button className="primary-button" disabled={Boolean(busy)} onClick={() => respond(selectedIncident, "resolve")}>确认事件已解决</button>}</div>
                <section><h4>状态迁移</h4><div className="incident-timeline">{selectedIncident.transitions.map((transition) => <article key={transition.id}><span>v{transition.stateVersion}</span><div><strong>{transition.fromState ? `${incidentStateText[transition.fromState]} → ` : ""}{incidentStateText[transition.toState]}</strong><p>{transition.reason}</p><small>{transition.actor} · {formatTime(transition.createdAt)}{transition.nextActionAt ? ` · 下次动作 ${formatTime(transition.nextActionAt)}` : ""}</small></div></article>)}</div></section>
                <section><h4>联系人 Outbox 与 attempts</h4>{selectedIncident.deliveries.length === 0 ? <p className="elder-muted-copy">尚无投递记录；候选、核验或 queued 均不等于已通知。</p> : selectedIncident.deliveries.map((delivery) => <article className="elder-delivery" key={delivery.id}><header><span className={`outbox-state status-${delivery.status}`}>{outboxStatusText[delivery.status]}</span><strong>{delivery.recipient}</strong></header><p>{delivery.lastError ?? "尚无服务商错误"}</p><small>重试 {delivery.retryCount} 次 · {delivery.sentAt ? `服务商接受：${formatTime(delivery.sentAt)}` : "尚无服务商接受时间"}</small>{delivery.attempts.length > 0 && <details><summary>{delivery.attempts.length} 次真实投递尝试</summary>{delivery.attempts.map((attempt) => <div key={attempt.id}>#{attempt.attemptNo} · {attempt.status} · {attempt.errorClass ?? "无错误类别"} · {attempt.providerMessageId ?? "无服务商消息 ID"}</div>)}</details>}</article>)}</section>
              </> : <div className="elder-inline-empty"><ShieldCheck size={28} /><p>选择事件查看状态证据。</p></div>}</div>
            </div>
          </section>

          <section className="elder-panel elder-avatar-panel">
            <header className="elder-panel-heading"><div><span className="eyebrow">CONSENTED AI VOICE</span><h2><Volume2 size={22} />本人声音档案与 AI 合成</h2></div><span className="elder-disclosure-badge">合成声音始终明确披露</span></header>
            <PreflightState title="CosyVoice TTS" section={preflight?.tts} />
            <div className="elder-avatar-grid">
              <div className="elder-avatar-setup">
                <h3>1. 本人挑战与授权</h3><p>朗读挑战用于约束授权流程，不声称完成声纹或身份识别。只有声音主人本人可以授权。</p>
                <button className="soft-button" disabled={!isOwner || Boolean(busy)} onClick={createVoiceChallenge}><ShieldCheck size={16} />获取新的朗读挑战</button>
                {challenge && <div className="voice-challenge"><span>请本人清晰朗读以下原文</span><strong>{challenge.challengeText}</strong><small><Clock3 size={13} />有效期至 {formatTime(challenge.expiresAt)}</small><button className="primary-button" disabled={Boolean(voiceConsent) || Boolean(busy)} onClick={grantVoiceConsent}>{voiceConsent ? <Check size={16} /> : <ShieldCheck size={16} />}{voiceConsent ? "本人授权已写入" : "本人明确授权本次声音档案"}</button></div>}
                <h3>2. 录音并登记参考声音</h3><VoiceCapture onReady={setVoiceAudio} disabled={!isOwner || !challenge || !voiceConsent || Boolean(busy)} resetToken={voiceReset} />
                <button className="primary-button elder-wide-button" disabled={!challenge || !voiceConsent || !voiceAudio || Boolean(busy)} onClick={createAvatar}><Plus size={16} />登记真实参考声音</button>
              </div>
              <div className="elder-tts-area">
                <h3>3. 请求真实 TTS</h3>
                {activeAvatars.length === 0 ? <div className="elder-inline-empty"><Volume2 size={25} /><p>尚未登记可用声音档案。即使登记完成，TTS blocked 时也不会生成音频。</p></div> : <>
                  <label>选择本人声音档案<select value={selectedAvatar?.id ?? ""} onChange={(event) => setAvatarId(event.target.value)}>{activeAvatars.map((avatar) => <option value={avatar.id} key={avatar.id}>{avatar.id} · {avatar.voiceVersion ?? "未命名版本"}</option>)}</select></label>
                  <label>需要合成的文字<textarea value={ttsText} onChange={(event) => setTtsText(event.target.value)} placeholder="输入明确要以 AI 合成声音播放的文字" /></label>
                  {latestAssistant && <button className="soft-button" onClick={() => setTtsText(latestAssistant.content)}>使用最近一条真实 AI 回应</button>}
                  <button className="primary-button elder-wide-button" disabled={!selectedAvatar || !ttsText.trim() || preflight?.tts.status !== "ready" || Boolean(busy)} onClick={requestTts}><Volume2 size={17} />{preflight?.tts.status === "blocked" ? "TTS blocked，未提交" : "提交真实 TTS 任务"}</button>
                </>}
                <div className="elder-artifact-list">{artifacts.filter((item) => item.kind === "tts").map((artifact) => <article key={artifact.id}><header><span className={`speech-status status-${artifact.status}`}>{speechStatusText[artifact.status]}</span><code>{artifact.id}</code></header>{artifact.error && <p className="elder-inline-error">{artifact.error}</p>}<small>{artifact.model ?? "尚无真实模型结果"}{artifact.latencyMs !== null ? ` · ${artifact.latencyMs} ms` : ""}</small>{artifact.status === "succeeded" && !artifact.deletedAt && <button className="soft-button" disabled={Boolean(busy)} onClick={() => loadAudio(artifact)}><FileAudio size={15} />读取真实 WAV</button>}</article>)}</div>
                {audioUrl && <audio className="elder-audio-player" controls src={audioUrl}>你的浏览器不支持音频播放。</audio>}
                <p className="elder-disclosure-copy">这是 AI 合成声音，不是本人实时播放。不得用于冒充本人或未经授权的用途。</p>
              </div>
            </div>
            <div className="elder-avatar-list">{avatars.map((avatar) => <article key={avatar.id}><span className={`speech-status status-${avatar.status}`}>{avatar.status}</span><div><strong>{avatar.id}</strong><small>{avatar.disclosureText} · 参考音频 SHA-256 {avatar.referenceAudioHash?.slice(0, 16) ?? "无"}…</small></div>{avatar.status === "active" && <button className="soft-button" disabled={Boolean(busy)} onClick={() => void runAction(`revoke-${avatar.id}`, () => elderApi.revokeAvatar(avatar.id), "声音档案及授权已撤销，相关音频已删除")}>撤销授权与档案</button>}</article>)}</div>
          </section>
        </>}
      </section>
    </div>
  </main>;
}
