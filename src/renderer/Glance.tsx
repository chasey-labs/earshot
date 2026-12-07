import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RecordingLive } from "../shared/types";
import { scrollBehavior, shouldStickToBottom } from "./helpers";
import { RealtimeNotice, RecordingClock, StopRecording } from "./RecordingControls";
import { Turns } from "./Turns";
import { ActionButton, CloseIcon } from "./ui";

export function Glance({ recording }: { recording: RecordingLive | null }) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const [reduced, setReduced] = useState(() =>
    typeof matchMedia !== "undefined" ? matchMedia("(prefers-reduced-motion: reduce)").matches : false,
  );
  const turns = recording?.turns ?? [];
  const tail = turns[turns.length - 1];

  useEffect(() => {
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const onScroll = () => {
      stickRef.current = shouldStickToBottom(el.scrollTop, el.scrollHeight, el.clientHeight);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (el && stickRef.current) el.scrollTo({ top: el.scrollHeight, behavior: scrollBehavior(reduced) });
  }, [turns.length, tail?.id, tail?.text, tail?.partial, reduced]);

  return (
    <div className="glance">
      <header className="glance-bar">
        <ActionButton
          type="button"
          className="glance-close"
          title={recording?.phase === "finalize_failed" ? "隐藏浮窗，稍后可打开 Earshot 重试保存" : "隐藏浮窗，录音继续"}
          aria-label="隐藏浮窗"
          action={window.earshot.hideGlance}
          failure="未能隐藏浮窗，请重试"
        >
          <CloseIcon />
        </ActionButton>
        <RecordingClock recording={recording} />
        <div className="grow" />
        <StopRecording recording={recording} />
      </header>
      <div className="glance-body" ref={bodyRef}>
        <Turns turns={turns} variant="glance" />
      </div>
      <footer className="glance-foot">
        {recording ? <RealtimeNotice recording={recording} compact /> : null}
        <ActionButton className="btn text" action={window.earshot.showLibrary} failure="未能打开会话，请重试">
          查看完整文字
        </ActionButton>
      </footer>
    </div>
  );
}
