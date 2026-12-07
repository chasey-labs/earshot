import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  ActionResult, AppSnapshot, CapturePhase, ExportFormat, PermissionState, PlaybackState,
  PrivacyPane, RealtimeStatus, SessionDetail, SessionSummary, TranscriptSearchHit,
} from "../shared/types";
import appIcon from "../../assets/earshot-icon-ui.png";
import { DictationPermission, DictationSettings } from "./Dictation";
import {
  anchorPopover, formatDurationLong, formatDurationShort, formatListWhen, formatStartTime,
  voiceRegistrationMessage, workBarMessage, workFeedback,
} from "./helpers";
import { HotwordSettings } from "./HotwordSettings";
import { PlaybackBar } from "./PlaybackBar";
import { RealtimeNotice, RecordingClock, StopRecording } from "./RecordingControls";
import { SessionList } from "./SessionList";
import { DeletionNotices, SessionTitle } from "./SessionRow";
import { SessionSharing } from "./SessionSharing";
import { TranscriptEditor } from "./TranscriptEditor";
import { TranscriptView, type ReadingPositions } from "./TranscriptView";
import { ActionButton, MicIcon, NameEditor, PauseIcon, PlayIcon, ScreenIcon, SettingSwitch, useAction } from "./ui";
import { UsageSettings } from "./UsageSettings";

type ExportNotice = { text: string; saved?: { id: string; path: string } };
type NameUndo = { id: string; expiresAt: number; to: string; count: number; sessionId: string; anchor: HTMLElement | null };
type Asking = "mic" | "screen" | null;
type RightPane = "session" | "settings";

const dictationBusy = (snap: AppSnapshot) => ["preparing", "listening", "transcribing"].includes(snap.dictation?.phase ?? "idle");
const captureBusy = (snap: AppSnapshot) => Boolean(snap.audioImport) || Boolean(snap.recording) || Boolean(snap.capturePhase && snap.capturePhase !== "idle");

function startWhy(snap: AppSnapshot): string | null {
  if (snap.audioImport) return "请先完成或取消录音导入";
  if (dictationBusy(snap)) return "请先结束语音输入";
  if (snap.permissions.microphone !== "granted") return "请先允许麦克风访问";
  if (snap.permissions.screen !== "granted") return "请先允许屏幕录制，以录下系统声音";
  if (!snap.hasApiKey) return "请先保存百炼 API 密钥";
  return null;
}

function startError(result: ActionResult): string {
  if (result.ok) return "";
  const map: Record<string, string> = {
    no_key: "请先保存百炼 API 密钥",
    no_mic: "请先允许麦克风访问",
    no_screen: "请先允许屏幕录制，以录下系统声音",
  };
  return (result.code && map[result.code]) || result.error;
}

export function Library({ snap, refresh, syncError }: {
  snap: AppSnapshot;
  refresh: () => Promise<void>;
  syncError?: string | null;
}) {
  const first = snap.sessions.length === 0;
  const [pane, setPane] = useState<RightPane>("session");
  const [listNavigation, setListNavigation] = useState<{ id: string | null } | null>(null);
  const [keyDraft, setKeyDraft] = useState("");
  const [keySaved, setKeySaved] = useState(false);
  const keyAction = useAction();
  const [asking, setAsking] = useState<Asking>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [nameUndo, setNameUndo] = useState<NameUndo | null>(null);
  const startAction = useAction();
  const importAction = useAction();
  const askedSelect = useRef<string | null>(null);
  const hadSessions = useRef(!first);
  const readingPositions = useRef<ReadingPositions>(new Map());
  const navigationRequest = useRef(0);
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = snap.selected?.id ?? null;
  const [pendingSearch, setPendingSearch] = useState<{ hit: TranscriptSearchHit; request: number } | null>(null);
  const [focusTurn, setFocusTurn] = useState<{ sessionId: string; turnId: string; request: number } | null>(null);

  // Exclude live durationSec ticks so active recording does not continuously re-run full-library search.
  const searchRefreshKey = JSON.stringify([
    snap.sessions.map(s => [s.id, s.title, s.status, s.jobs.refined, s.jobs.speakers]),
    snap.selected?.turns.map(turn => [turn.id, turn.correction?.revision]),
    snap.selected?.transcriptToolsError,
  ]);

  function openPane(next: RightPane) {
    navigationRequest.current += 1;
    setPendingSearch(null);
    setFocusTurn(null);
    setPane(next);
  }
  function selectFromList(id: string) {
    openPane("session");
    const request = navigationRequest.current;
    void window.earshot.selectSession(id).catch(() => {
      if (request === navigationRequest.current) setActionError("无法打开会话，请重试");
    });
  }
  function openSession(id: string) {
    setListNavigation({ id });
    selectFromList(id);
  }
  async function searchSelect(hit: TranscriptSearchHit) {
    const request = ++navigationRequest.current;
    setPane("session");
    setFocusTurn(null);
    setPendingSearch({ hit, request });
    setActionError(null);
    try { await window.earshot.selectSession(hit.sessionId); await refresh(); }
    catch { if (request === navigationRequest.current) { setPendingSearch(null); setActionError("无法打开搜索结果，请重试"); } }
  }

  useEffect(() => {
    if (!pendingSearch || pendingSearch.request !== navigationRequest.current || snap.selected?.id !== pendingSearch.hit.sessionId || pane !== "session") return;
    const { hit, request } = pendingSearch;
    setPendingSearch(null);
    if (hit.turnId === null) return;
    const turn = snap.selected.turns.find(row => row.id === hit.turnId);
    if (!turn || (hit.revision && turn.correction?.revision !== hit.revision)) {
      setActionError("这条搜索结果的转写已更新，请重新搜索");
      return;
    }
    setFocusTurn({ sessionId: hit.sessionId, turnId: turn.id, request });
    if (snap.selected.kind === "dictation" || captureBusy(snap)) return;
    void window.earshot.seekPlayback({ sessionId: hit.sessionId, positionSec: turn.tStartMs / 1000, resume: true }).then(result => {
      if (!result.ok && navigationRequest.current === request) setActionError(result.error);
    }).catch(() => { if (navigationRequest.current === request) setActionError("已找到文字，回听暂时不可用"); });
  }, [pendingSearch, snap.selected, snap.recording, snap.audioImport, snap.capturePhase, pane]);

  useEffect(() => { if (snap.libraryRequest) { setListNavigation({ id: snap.selectedId ?? snap.selected?.id ?? null }); openPane("session"); } }, [snap.libraryRequest]);
  useEffect(() => { if (snap.settingsRequest) openPane("settings"); }, [snap.settingsRequest]);
  useEffect(() => { if (!hadSessions.current && !first) setPane("session"); hadSessions.current = !first; }, [first]);
  useEffect(() => {
    if (first || pane === "settings" || snap.selectedId || snap.selected) return;
    const firstSession = snap.sessions[0];
    if (!firstSession || askedSelect.current === firstSession.id) return;
    askedSelect.current = firstSession.id;
    openSession(firstSession.id);
  }, [first, pane, snap.selected, snap.selectedId, snap.sessions]);
  useEffect(() => { setActionError(null); }, [snap.selectedId, pane]);

  async function importAudio() {
    setActionError(null);
    await importAction.run(async () => {
      const result = await window.earshot.importAudio();
      if (!result.ok) { setActionError(result.error); return { ok: true }; }
      if (!result.canceled && result.sessionId) { openSession(result.sessionId); await refresh(); }
      return { ok: true };
    });
    if (importAction.error) setActionError("录音导入未完成，请重试");
  }

  async function persistKey() {
    const draft = keyDraft.trim();
    if (!draft) return;
    setKeySaved(false);
    const ok = await keyAction.run(async () => {
      const res = await window.earshot.saveKey(draft);
      return res.ok ? { ok: true } : { ok: false, error: "密钥没保存，请重试" };
    }, "密钥没保存，请重试");
    if (ok) { setKeyDraft(""); setKeySaved(true); await refresh(); }
  }

  async function begin() {
    setActionError(null);
    await startAction.run(async () => {
      try {
        const result = await window.earshot.start();
        if (!result.ok) setActionError(startError(result));
      } catch (err) {
        setActionError(err instanceof Error && err.message ? err.message : "操作未完成，请重试");
      }
      return { ok: true };
    });
  }

  async function ask(kind: "mic" | "screen") {
    setAsking(kind);
    try { await (kind === "mic" ? window.earshot.requestMic() : window.earshot.requestScreen()); }
    catch { setActionError("未能打开权限申请，请在系统设置中允许 Earshot 后重试"); }
    finally { setAsking(null); await refresh(); }
  }

  const selected = snap.selected;
  const selectedSummary = snap.sessions.find(row => row.id === (snap.selectedId ?? selected?.id)) ?? selected;
  const blockWhy = startWhy(snap);
  const ready = !captureBusy(snap) && !blockWhy && !startAction.busy;
  const why = actionError ?? (first ? blockWhy : null);
  const listBlockWhy = !first && !snap.recording && !ready && !actionError ? blockWhy : null;
  const denied = snap.permissions.microphone === "denied" || snap.permissions.screen === "denied";
  const settingsOpen = pane === "settings";
  const keyProps = {
    keyDraft, keyError: keyAction.error, keyBusy: keyAction.busy, keySaved, asking,
    onKeyDraft: (value: string) => { setKeyDraft(value); setKeySaved(false); keyAction.setError(null); },
    onKeySave: () => void persistKey(),
    onAsk: ask,
  };

  return (
    <div className={`window${snap.recording ? " recording" : ""}${snap.playback ? " has-playback" : ""}${nameUndo ? " has-name-undo" : ""}`}>
      <header className="titlebar">
        <span className="tb-title">Earshot</span>
        <div className="grow" />
        <button
          type="button"
          className="btn ghost import-audio-button"
          disabled={importAction.busy || captureBusy(snap) || dictationBusy(snap)}
          onClick={() => void importAudio()}
        >
          {importAction.busy ? "导入中…" : "导入录音"}
        </button>
        {snap.recording ? (
          <>
            <RecordingClock recording={snap.recording} />
            {(settingsOpen || selected?.id !== snap.recording.sessionId) ? (
              <button type="button" className="btn text" onClick={() => openSession(snap.recording!.sessionId)}>返回当前录制</button>
            ) : null}
            <ActionButton className="btn ghost" action={window.earshot.showGlance} failure="未能打开浮窗，请重试">浮窗</ActionButton>
            <StopRecording recording={snap.recording} />
          </>
        ) : first ? (
          <button
            type="button"
            className={`btn ghost${settingsOpen ? " on" : ""}`}
            aria-pressed={settingsOpen}
            onClick={() => openPane(settingsOpen ? "session" : "settings")}
          >
            设置
          </button>
        ) : (
          <>
            {listBlockWhy ? (
              <span className="tb-block">
                <span className={`tb-block-why${denied ? " bad" : ""}`}>{listBlockWhy}</span>
                <button type="button" className="btn text" onClick={() => openPane("settings")}>设置</button>
              </span>
            ) : null}
            <button type="button" className="btn start" disabled={!ready} onClick={() => void begin()}>
              {startAction.busy || snap.capturePhase === "starting" ? "启动中…" : "开始录制"}
            </button>
          </>
        )}
      </header>
      {snap.audioImport ? (
        <div className="audio-import-progress" role="status">
          <span>{snap.audioImport.message}</span>
          {snap.audioImport.percent !== undefined && <progress aria-label="录音导入进度" max={100} value={snap.audioImport.percent} />}
          <button type="button" className="btn text" onClick={() => void window.earshot.cancelAudioImport().catch(() => setActionError("取消导入未完成，请重试"))}>
            取消导入
          </button>
        </div>
      ) : null}
      {syncError && <div className="app-feedback" role="alert">{syncError}<button type="button" className="btn text" onClick={() => void refresh()}>重新加载</button></div>}
      {snap.recording ? <RealtimeNotice recording={snap.recording} /> : null}
      {settingsOpen && actionError ? <div className="app-feedback" role="alert">{actionError}<button type="button" className="btn text" onClick={() => setActionError(null)}>关闭提示</button></div> : null}
      <div className={`body${first ? " solo" : ""}`}>
        {first ? null : (
          <SessionList
            sessions={snap.sessions}
            selectedId={pane === "session" ? snap.selectedId ?? selected?.id ?? null : null}
            navigation={listNavigation}
            settingsOn={settingsOpen}
            onSelect={selectFromList}
            onSearchSelect={hit => void searchSelect(hit)}
            searchRefreshKey={searchRefreshKey}
            onSettings={() => openPane("settings")}
          />
        )}
        {settingsOpen ? (
          <SettingsPane snap={snap} {...keyProps} />
        ) : first ? (
          <PrepBoard snap={snap} {...keyProps} why={why} whyBad={Boolean(actionError) || denied} ready={ready} onStart={() => void begin()} />
        ) : selected?.kind === "dictation" ? (
          <DictationDetail key={selected.id} detail={selected} editingBlocked={Boolean(snap.audioImport)} actionError={actionError} />
        ) : (
          <SessionPane
            summary={selectedSummary}
            detail={selected}
            playback={snap.playback ?? null}
            editingBlocked={Boolean(snap.audioImport)}
            bookmarkPositionMs={selected?.id === snap.recording?.sessionId ? Math.round((snap.recording?.elapsedSec ?? 0) * 1000) : snap.playback?.sessionId === selected?.id ? Math.round(snap.playback!.positionSec * 1000) : undefined}
            focusTurn={focusTurn && focusTurn.sessionId === selected?.id ? focusTurn : undefined}
            playbackBlocked={captureBusy(snap)}
            readingPositions={readingPositions.current}
            connection={selected?.id === snap.recording?.sessionId ? snap.recording?.connection : undefined}
            capturePhase={selected?.id === snap.recording?.sessionId ? snap.recording?.phase : undefined}
            actionError={actionError}
            onActionError={setActionError}
            onNameUndo={setNameUndo}
            refresh={refresh}
            onPlay={async (id) => {
              setActionError(null);
              try {
                const result = await window.earshot.playSession(id);
                if (!result.ok) setActionError(result.error);
              } catch (err) {
                setActionError(err instanceof Error && err.message ? err.message : "操作未完成，请重试");
              }
            }}
          />
        )}
      </div>
      <DeletionNotices values={snap.deletions ?? []} />
      {nameUndo ? (
        <NameUndoNotice
          key={nameUndo.id}
          value={nameUndo}
          onDismiss={() => setNameUndo(value => value?.id === nameUndo.id ? null : value)}
          onUndone={async () => {
            await refresh();
            if (selectedIdRef.current === nameUndo.sessionId) requestAnimationFrame(() => nameUndo.anchor?.isConnected && nameUndo.anchor.focus());
          }}
        />
      ) : null}
      {snap.playback ? <PlaybackBar playback={snap.playback} blocked={captureBusy(snap)} onOpen={openSession} /> : null}
    </div>
  );
}

function PermissionRight({ state, asking, pane, pendingLabel, onAllow }: {
  state: PermissionState;
  asking: boolean;
  pane: PrivacyPane;
  pendingLabel?: string;
  onAllow: () => void;
}) {
  if (asking) return <span className="st wait">请在系统提示中允许</span>;
  if (pendingLabel) return <span className="st pending">{pendingLabel}</span>;
  if (state === "granted") return <span className="st ok">已允许</span>;
  return (
    <div className="g-side">
      {state !== "denied" && <button type="button" className="btn ghost" onClick={onAllow}>允许</button>}
      {(state === "denied" || pane === "screen") && (
        <ActionButton className="btn ghost" action={() => window.earshot.openPrivacy(pane)} failure="未能打开系统设置，请重试">
          打开系统设置
        </ActionButton>
      )}
    </div>
  );
}

type KeyFieldProps = {
  keyDraft: string;
  keyError: string | null;
  keyBusy: boolean;
  keySaved: boolean;
  onKeyDraft: (value: string) => void;
  onKeySave: () => void;
};

function KeyField({ hasKey, keyDraft, keyError, keyBusy, keySaved, onKeyDraft, onKeySave }: KeyFieldProps & { hasKey: boolean }) {
  return (
    <div className="field">
      <div className="field-head">
        <label htmlFor="api-key">百炼 API 密钥</label>
        <ActionButton className="field-link" action={window.earshot.openKeyPage} failure="未能打开控制台，请重试">打开百炼控制台</ActionButton>
      </div>
      <input
        id="api-key"
        aria-invalid={Boolean(keyError)}
        aria-describedby="key-save-status"
        onKeyDown={event => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing && !keyBusy && keyDraft.trim().length >= 8) {
            event.preventDefault();
            onKeySave();
          }
        }}
        type="password"
        autoComplete="off"
        spellCheck={false}
        placeholder={hasKey ? "sk-········" : "sk-…"}
        value={keyDraft}
        onChange={event => onKeyDraft(event.target.value)}
        disabled={keyBusy}
      />
      <div className="field-save">
        <button type="button" className="btn ghost" disabled={keyBusy || keyDraft.trim().length < 8} onClick={onKeySave}>
          {keyBusy ? "保存中…" : hasKey ? "更换密钥" : "保存密钥"}
        </button>
        <span id="key-save-status" role="status">
          {keySaved ? "已保存，下次转写时验证连接" : hasKey ? "密钥已保存" : "填入密钥后即可使用云端转写"}
        </span>
      </div>
      {keyError ? <p className="field-err" role="alert">{keyError}</p> : null}
    </div>
  );
}

function PrepBoard({ snap, asking, why, whyBad, ready, onAsk, onStart, ...key }: KeyFieldProps & {
  snap: AppSnapshot;
  asking: Asking;
  why: string | null;
  whyBad: boolean;
  ready: boolean;
  onAsk: (kind: "mic" | "screen") => void;
  onStart: () => void;
}) {
  const { microphone: mic, screen } = snap.permissions;
  const micReady = mic === "granted" || asking === "mic";
  return (
    <div className="prep">
      <div className="prep-mark" aria-hidden><img src={appIcon} alt="" className="app-icon" /></div>
      <h2>开始第一段录音</h2>
      <p className="prep-intro">录下麦克风和系统声音，边说边转写。</p>
      <div className="board">
        <div className="grant">
          <div className="g-ico near"><MicIcon /></div>
          <div><b>麦克风</b><p className="why">录下你的声音</p></div>
          <PermissionRight state={mic} asking={asking === "mic"} pane="microphone" onAllow={() => onAsk("mic")} />
        </div>
        <div className={`grant${micReady ? "" : " grant-wait"}`}>
          <div className="g-ico far"><ScreenIcon /></div>
          <div>
            <b>屏幕录制</b>
            <p className="why">录下会议的系统声音，不保存画面</p>
            {screen !== "granted" && <p className="why">在系统设置中允许 Earshot；如提示重新打开，请按提示操作。</p>}
          </div>
          <PermissionRight
            state={screen}
            asking={asking === "screen"}
            pane="screen"
            pendingLabel={!micReady && screen === "undetermined" ? "请先允许麦克风" : undefined}
            onAllow={() => onAsk("screen")}
          />
        </div>
        <div className="board-key"><KeyField hasKey={snap.hasApiKey} {...key} /></div>
        <div className="board-foot">
          {why ? <p className={`why${whyBad ? " bad" : ""}`}>{why}</p> : <span />}
          <button type="button" className="btn primary" disabled={!ready} onClick={onStart}>开始录制</button>
        </div>
      </div>
    </div>
  );
}

function SettingsPane({ snap, asking, onAsk, ...key }: KeyFieldProps & {
  snap: AppSnapshot;
  asking: Asking;
  onAsk: (kind: "mic" | "screen") => void;
}) {
  return (
    <div className="pane">
      <div className="settings-content">
        <h2>设置</h2>
        <div className="set-stack">
          <DictationSettings status={snap.shortcuts} />
          <HotwordSettings subscribe={window.earshot.onChange} load={window.earshot.hotwordStatus} save={window.earshot.saveHotwords} sync={window.earshot.syncHotwords} />
          <section className="settings-section" aria-labelledby="recording-heading">
            <h3 id="recording-heading">录制</h3>
            <div className="set-card">
              <SettingSwitch label="自动区分说话人" description="录音结束后，按声音区分说话人。" enabled={snap.autoDiarize} save={window.earshot.setAutoDiarize} />
              <SettingSwitch label="共用麦克风" description="多人共用麦克风时开启，配合自动区分，识别现场不同的说话人。" enabled={Boolean(snap.sharedMicrophone)} save={window.earshot.setSharedMicrophone} />
              <SettingSwitch
                className="auto-title-setting"
                descriptionId="auto-title-description"
                label="自动生成录音标题"
                description="转写完成后，用千问为新录音提炼简短标题。"
                enabled={Boolean(snap.autoTitle)}
                save={window.earshot.setAutoTitle}
              >
                <details className="settings-caption settings-note auto-title-note">
                  <summary>生成规则与费用</summary>
                  <p>录音至少 1 分钟，转写至少 200 个文字或数字。每场只尝试一次，手动名称会保留。</p>
                  <p>使用 Qwen Flash，将最多 6,000 字转写发送到百炼，按 Token 计费。生成失败时保留原名。</p>
                </details>
              </SettingSwitch>
            </div>
            <p className="settings-caption">录制选项从下一次录制生效；关闭自动标题会立即停止生成。</p>
          </section>
          <section className="settings-section" aria-labelledby="cloud-heading">
            <h3 id="cloud-heading">云端服务</h3>
            <div className="set-card"><KeyField hasKey={snap.hasApiKey} {...key} /></div>
            <p className="settings-caption">密钥保存在本机，费用由你的百炼账户结算。</p>
          </section>
          <UsageSettings load={window.earshot.usageSummary} openBilling={window.earshot.openBilling} />
          <section className="settings-section" aria-labelledby="permission-heading">
            <h3 id="permission-heading">系统权限</h3>
            <div className="set-card">
              <div className="set-row">
                <div>麦克风<p className="why">录下你的声音</p></div>
                <PermissionRight state={snap.permissions.microphone} asking={asking === "mic"} pane="microphone" onAllow={() => onAsk("mic")} />
              </div>
              <div className="set-row">
                <div>屏幕录制<p className="why">录下系统声音，不保存画面</p></div>
                <PermissionRight state={snap.permissions.screen} asking={asking === "screen"} pane="screen" onAllow={() => onAsk("screen")} />
              </div>
              <DictationPermission status={snap.shortcuts} />
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function SessionPane({
  summary, detail, playback, playbackBlocked, editingBlocked, bookmarkPositionMs, focusTurn,
  readingPositions, connection, capturePhase, actionError, onActionError, onNameUndo, refresh, onPlay,
}: {
  summary: SessionSummary | SessionDetail | null | undefined;
  detail: SessionDetail | null;
  playback: PlaybackState | null;
  playbackBlocked: boolean;
  editingBlocked: boolean;
  bookmarkPositionMs?: number;
  focusTurn?: { turnId: string; request: number };
  readingPositions: ReadingPositions;
  connection?: RealtimeStatus;
  capturePhase?: CapturePhase;
  actionError: string | null;
  onActionError: (error: string | null) => void;
  onNameUndo: (undo: NameUndo) => void;
  refresh: () => Promise<void>;
  onPlay: (id: string) => void;
}) {
  const [revealError, setRevealError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<ExportFormat | null>(null);
  const [exportNotice, setExportNotice] = useState<ExportNotice | null>(null);
  const [jobPending, setJobPending] = useState<Record<string, string>>({});
  const [renameFrom, setRenameFrom] = useState<string | null>(null);
  const [renameTo, setRenameTo] = useState("");
  const [renameAnchor, setRenameAnchor] = useState<DOMRect | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const exportBusy = useRef(false);
  const jobInFlight = useRef(new Set<string>());
  const renameAnchorEl = useRef<HTMLElement | null>(null);
  const renameAttempt = useRef(0);
  const renameSaving = useRef(false);
  const currentId = useRef<string | null>(null);
  currentId.current = detail?.id ?? null;

  useEffect(() => {
    renameAttempt.current += 1;
    renameSaving.current = false;
    setRenameBusy(false);
    setRenameError(null);
    setRenameFrom(null);
    setRenameAnchor(null);
    setExportNotice(null);
    setRevealError(null);
  }, [summary?.id]);
  useEffect(() => setRevealError(null), [exportNotice]);

  const handleRenameOpen = useCallback((speaker: string, anchor: HTMLElement) => {
    renameAttempt.current += 1;
    renameSaving.current = false;
    setRenameBusy(false);
    setRenameError(null);
    onActionError(null);
    renameAnchorEl.current = anchor;
    setRenameFrom(speaker);
    setRenameTo(speaker === "对方" || /^小\s?[A-Za-z]$/.test(speaker) ? "" : speaker);
    setRenameAnchor(anchor.getBoundingClientRect());
  }, [onActionError]);

  const handleRenameClose = useCallback(() => {
    if (renameSaving.current) return;
    renameAttempt.current += 1;
    const anchor = renameAnchorEl.current;
    setRenameFrom(null);
    setRenameAnchor(null);
    renameAnchorEl.current = null;
    anchor?.focus();
  }, []);

  if (!summary) return <div className="col" />;

  async function runJob(job?: "refined" | "speakers") {
    if (!detail || jobInFlight.current.has(detail.id)) return;
    const id = detail.id;
    jobInFlight.current.add(id);
    setJobPending(value => ({ ...value, [id]: job ? "提交中…" : "取消中…" }));
    onActionError(null);
    try {
      const result = job ? await window.earshot.retryJob({ sessionId: id, job }) : await window.earshot.cancelJob(id);
      if (!result.ok && currentId.current === id) onActionError("操作未完成，请重试");
    } catch {
      if (currentId.current === id) onActionError("操作未完成，请重试");
    } finally {
      jobInFlight.current.delete(id);
      setJobPending(value => { const next = { ...value }; delete next[id]; return next; });
    }
  }

  async function exportCurrent(format: ExportFormat) {
    if (!detail || exportBusy.current) return;
    const sessionId = detail.id;
    exportBusy.current = true;
    setExporting(format);
    onActionError(null);
    setExportNotice(null);
    try {
      const result = await window.earshot.exportTranscript({ sessionId, format });
      if (currentId.current !== sessionId) return;
      if (!result.ok) onActionError(result.error);
      else if (!result.canceled) setExportNotice({ text: `${format.toUpperCase()} 已导出`, saved: result.saved });
    } catch {
      if (currentId.current === sessionId) onActionError("导出未完成，请重试");
    } finally {
      exportBusy.current = false;
      setExporting(null);
    }
  }

  async function saveRename() {
    if (!detail || !renameFrom || renameSaving.current) return;
    const to = renameTo.trim();
    if (!to) return;
    const attempt = ++renameAttempt.current;
    const sessionId = detail.id;
    const anchor = renameAnchorEl.current;
    renameSaving.current = true;
    setRenameBusy(true);
    setRenameError(null);
    try {
      const result = await window.earshot.renameSpeaker({ sessionId, from: renameFrom, to });
      if (renameAttempt.current !== attempt || currentId.current !== sessionId) return;
      if (!result.ok) { setRenameError(result.error); return; }
      setRenameFrom(null);
      setRenameAnchor(null);
      renameAnchorEl.current = null;
      if (result.undoId && result.expiresAt) {
        onNameUndo({ id: result.undoId, expiresAt: result.expiresAt, to, count: result.changedTurns ?? 0, sessionId, anchor });
      }
      await refresh();
      if (currentId.current === sessionId) requestAnimationFrame(() => anchor?.isConnected && anchor.focus());
    } catch {
      if (renameAttempt.current === attempt) setRenameError("名字没能保存，请重试");
    } finally {
      if (renameAttempt.current === attempt) { renameSaving.current = false; setRenameBusy(false); }
    }
  }

  async function pause() {
    onActionError(null);
    try {
      const result = await window.earshot.pausePlayback(detail!.id);
      if (!result.ok) onActionError(result.error);
    } catch (err) { onActionError(err instanceof Error && err.message ? err.message : "操作未完成，请重试"); }
  }

  async function seek(positionMs: number) {
    if (!detail) return;
    onActionError(null);
    try {
      const result = await window.earshot.seekPlayback({ sessionId: detail.id, positionSec: positionMs / 1000, resume: true });
      if (!result.ok) onActionError(result.error);
    } catch { onActionError("无法回听，请重试"); }
  }

  const jobs = detail?.jobs ?? summary.jobs;
  const working = jobs.refined === "running" || jobs.speakers === "running";
  const currentPlayback = playback?.sessionId === summary.id ? playback : null;
  const playing = currentPlayback?.status === "playing";
  const hasExportText = Boolean(detail?.turns.some(turn => !turn.partial && turn.text.trim()));
  const exportWhy = summary.status === "recording" ? "停止录音后即可导出"
    : !hasExportText ? "暂无可导出的文字"
      : working ? "导出当前文本，后续处理结果不会更新已导出的文件" : "导出当前文字";
  const captureOwned = capturePhase !== undefined && capturePhase !== "idle";
  const canExport = !captureOwned && summary.status !== "recording" && hasExportText;
  const pendingLabel = detail ? jobPending[detail.id] : undefined;

  return (
    <div className="col">
      <div className="sess-head">
        <div className="grow">
          <SessionTitle key={summary.id} sessionId={summary.id} title={summary.title} titleSource={summary.titleSource} titleRevision={summary.titleRevision} disabled={captureOwned || summary.status === "recording"} />
          <p className="sess-meta">
            {formatListWhen(summary.startedAt)} {formatStartTime(summary.startedAt)} · {formatDurationLong(summary.durationSec)}
          </p>
        </div>
        <div className="sess-actions">
          <button
            type="button"
            className={`btn ghost play${playing ? " on" : ""}`}
            title={playbackBlocked ? "录制中无法回听，以免录入播放的声音" : playing ? "暂停回听" : "播放录音"}
            aria-label={playing ? "暂停回听" : "播放录音"}
            aria-pressed={playing}
            disabled={playbackBlocked || summary.status === "recording"}
            onClick={() => (playing ? void pause() : onPlay(summary.id))}
          >
            {playing ? <PauseIcon /> : <PlayIcon />}
          </button>
          <SessionSharing key={summary.id} sessionId={summary.id} available={canExport} why={exportWhy.replaceAll("导出", "复制或导出")} exporting={exporting} onExport={f => void exportCurrent(f)} />
        </div>
      </div>
      {exportNotice ? (
        <p className="export-notice" role="status">
          {exportNotice.text}
          {exportNotice.saved ? (
            <>
              <span className="export-path">{exportNotice.saved.path}</span>
              <button
                type="button"
                className="btn ghost"
                onClick={async () => {
                  const res = await window.earshot.revealExport(exportNotice.saved!.id).catch(() => ({ ok: false as const, error: "无法打开文件位置" }));
                  setRevealError(res.ok ? null : res.error);
                }}
              >
                在访达中显示
              </button>
            </>
          ) : null}
          {revealError && <span className="field-err" role="alert">{revealError}</span>}
        </p>
      ) : null}
      {working && jobs.refined !== "canceling" && jobs.speakers !== "canceling" ? (
        <div className="work-bar" aria-live="polite">
          {workBarMessage(jobs)}
          <button type="button" className="btn text" disabled={Boolean(pendingLabel)} onClick={() => void runJob()}>
            {pendingLabel ?? "取消处理"}
          </button>
        </div>
      ) : null}
      {workFeedback(jobs).map((notice, index) => (
        <div key={index} className={notice.kind === "failed" ? "fail-bar" : "work-bar"} role="status">
          <span>{notice.text}</span>
          {notice.retry ? (
            <button type="button" className="btn text" disabled={Boolean(pendingLabel)} onClick={() => void runJob(notice.retry)}>
              {pendingLabel ?? `${notice.kind === "canceled" ? "继续" : "重试"}${notice.retry === "speakers" ? "区分" : "处理"}`}
            </button>
          ) : null}
          <span className="fail-reassure">原始录音和已有文本都保留</span>
        </div>
      ))}
      {actionError ? <div className="fail-bar" aria-live="polite">{actionError}</div> : null}
      {detail ? (
        <TranscriptView
          key={detail.id}
          detail={detail}
          positions={readingPositions}
          connection={connection}
          capturePhase={capturePhase}
          editable={!editingBlocked && !captureOwned && summary.status !== "recording"}
          bookmarkPositionMs={bookmarkPositionMs}
          focusTurn={focusTurn}
          onSeek={!playbackBlocked && summary.status !== "recording" ? pos => void seek(pos) : undefined}
          playbackPositionMs={currentPlayback ? currentPlayback.positionSec * 1000 : undefined}
          onRename={editingBlocked || captureOwned || summary.status === "recording" ? undefined : handleRenameOpen}
        />
      ) : <div className="scroll" />}
      {renameFrom && renameAnchor ? (
        <RenamePop
          from={renameFrom}
          anchor={renameAnchor}
          value={renameTo}
          busy={renameBusy}
          error={renameError}
          count={detail?.turns.filter(t => !t.correction?.speakerOverridden && t.speaker !== "你" && t.speaker === renameFrom).length ?? 0}
          people={(detail?.people ?? []).filter(name => name !== renameFrom)}
          voiceMessage={voiceRegistrationMessage(detail?.voiceRegistrations, renameFrom)}
          retryVoice={detail?.voiceRegistrations?.some(row => row.name === renameFrom && row.status === "unavailable") ?? false}
          onChange={value => { setRenameTo(value); setRenameError(null); }}
          onClose={handleRenameClose}
          onSave={() => void saveRename()}
        />
      ) : null}
    </div>
  );
}

function RenamePop({
  from, anchor, value, busy, count, people, voiceMessage, retryVoice, error, onChange, onClose, onSave,
}: {
  from: string;
  anchor: DOMRect;
  value: string;
  busy: boolean;
  count: number;
  people: string[];
  voiceMessage?: string;
  retryVoice: boolean;
  error?: string | null;
  onChange: (value: string) => void;
  onClose: () => void;
  onSave: () => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [point, setPoint] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const { width, height } = box.getBoundingClientRect();
    setPoint(anchorPopover(anchor, { width, height }, { width: window.innerWidth, height: window.innerHeight }));
  }, [anchor, from, people.length, value, voiceMessage, error, busy]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); onClose(); }
      if (event.key === "Tab") {
        const controls = Array.from(boxRef.current?.querySelectorAll<HTMLElement>("input:not(:disabled), button:not(:disabled)") ?? []);
        const first = controls[0];
        const last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    const onPointer = (event: MouseEvent) => { if (boxRef.current && !boxRef.current.contains(event.target as Node)) onClose(); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onPointer);
    window.addEventListener("scroll", onClose, { capture: true, once: true });
    window.addEventListener("resize", onClose, { once: true });
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onPointer);
      window.removeEventListener("scroll", onClose, { capture: true });
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  return (
    <div
      className="pop"
      role="dialog"
      aria-modal="true"
      aria-label="给说话人起名"
      ref={boxRef}
      style={point ? { left: `${point.left}px`, top: `${point.top}px` } : undefined}
    >
      <NameEditor
        label="说话人姓名"
        value={value}
        original={from}
        maxLength={80}
        busy={busy}
        error={error}
        hint={`将修改本场「${from}」的 ${count} 段发言`}
        allowUnchanged={retryVoice}
        saveLabel={retryVoice && value.trim() === from ? "重试记住声音" : "保存"}
        onChange={onChange}
        onSave={onSave}
        onCancel={onClose}
      >
        {voiceMessage ? <p className="hint" role="status">{voiceMessage}</p> : null}
        {people.length > 0 ? (
          <div className="pop-people">
            {people.map(name => (
              <button key={name} type="button" className="btn ghost" disabled={busy} onClick={() => onChange(name)}>
                {name}
              </button>
            ))}
          </div>
        ) : null}
        {value.trim() && people.includes(value.trim())
          ? <p className="hint">这 {count} 段发言将归到已有的「{value.trim()}」</p>
          : <p className="hint">起名后会尝试记住清晰的声音片段，供以后的录音识别。</p>}
      </NameEditor>
    </div>
  );
}

function NameUndoNotice({ value, onDismiss, onUndone }: { value: NameUndo; onDismiss: () => void; onUndone: () => Promise<void> }) {
  const { busy, error, run } = useAction(value.id);
  useEffect(() => {
    if (busy || error) return;
    const timer = setTimeout(onDismiss, Math.max(0, value.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [value.expiresAt, onDismiss, busy, error]);
  return (
    <div className="name-undo">
      <p role="status">{error ?? `已将本场 ${value.count} 段发言命名为「${value.to}」`}</p>
      <button
        type="button"
        className="btn ghost"
        disabled={busy}
        onClick={() => void run(async () => {
          const result = await window.earshot.undoSpeakerRename(value.id);
          if (result.ok) { await onUndone(); onDismiss(); }
          return result;
        }, "撤销未完成，请重试")}
      >
        {busy ? "撤销中…" : "撤销"}
      </button>
      {error && <button type="button" className="btn text" onClick={onDismiss}>关闭提示</button>}
    </div>
  );
}

function DictationDetail({ detail, editingBlocked, actionError }: {
  detail: SessionDetail;
  editingBlocked: boolean;
  actionError: string | null;
}) {
  const [message, setMessage] = useState("");
  const [editing, setEditing] = useState(false);
  const turn = detail.turns[0];
  const text = detail.dictation?.text ?? "";
  return (
    <div className="col">
      <div className="sess-head">
        <div className="grow">
          <SessionTitle sessionId={detail.id} title={detail.title} titleSource={detail.titleSource} titleRevision={detail.titleRevision} />
          <p className="sess-meta">语音输入 · {formatListWhen(detail.startedAt)} {formatStartTime(detail.startedAt)} · {formatDurationShort(detail.durationSec)}</p>
        </div>
      </div>
      <div className="dictation-document">
        {actionError && <p className="tool-error" role="alert">{actionError}</p>}
        {detail.transcriptToolsError && <p className="tool-error" role="status">{detail.transcriptToolsError}</p>}
        <p className="dictation-copy">{text}</p>
        {editing && !editingBlocked && turn?.correction && (
          <TranscriptEditor
            key={`${detail.id}:${turn.id}`}
            sessionId={detail.id}
            turn={turn}
            onSave={window.earshot.correctTurn}
            onUndo={window.earshot.undoTurnCorrection}
            onReset={window.earshot.resetTurnCorrection}
            onClose={() => setEditing(false)}
          />
        )}
        <div className="document-tools">
          <button
            type="button"
            className="btn ghost"
            onClick={async () => {
              try { await navigator.clipboard.writeText(text); setMessage("已复制"); }
              catch { setMessage("复制未完成，请选中文字手动复制"); }
            }}
          >
            复制文字
          </button>
          {turn?.correction && (
            <button type="button" className="btn ghost" disabled={editingBlocked} aria-expanded={editing} onClick={() => setEditing(v => !v)}>
              修改文字
            </button>
          )}
          <span className="why">{turn?.correction?.edited ? "已手动修改" : detail.dictation?.polishModel ? "已整理" : "原始转写"}</span>
        </div>
        {detail.dictation && (detail.dictation.polishModel || turn?.correction?.edited) && (
          <details className="raw-text"><summary>查看原始转写</summary><p>{detail.dictation.rawText}</p></details>
        )}
        {detail.dictation?.warning && <p className="why">{detail.dictation.warning}</p>}
        <p className="why" role="status">{message}</p>
        <p className="document-foot">文字保存在本机</p>
      </div>
    </div>
  );
}
