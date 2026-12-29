import { useEffect, useRef, useState } from "react";
import { Icon } from "./ui";

interface Heard { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>; resultIndex: number }
interface Recognizer { continuous: boolean; interimResults: boolean; lang: string; onresult: (e: Heard) => void; onerror: (e: { error: string }) => void; onend: () => void; start: () => void; stop: () => void }
/** Speak instead of typing, where the browser can turn speech into text. The words go in the box to check; nothing is sent. */
export function Dictate({ onText, onProblem, label }: { /** Shown as a full button with these words, instead of only the icon. */ label?: string; onText: (t: string) => void; onProblem: (m: string) => void }) {
  const w = window as unknown as { SpeechRecognition?: new () => Recognizer; webkitSpeechRecognition?: new () => Recognizer };
  const Speech = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  const [on, setOn] = useState(false);
  const rec = useRef<Recognizer | null>(null);
  const tell = useRef({ onText, onProblem });
  tell.current = { onText, onProblem };
  useEffect(() => () => rec.current?.stop(), []);
  if (!Speech) return null;
  const toggle = () => {
    if (on) { rec.current?.stop(); return; }
    const r = new Speech();
    r.continuous = true; r.interimResults = false; r.lang = navigator.language || "en-US";
    r.onresult = (e) => { for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i]!.isFinal) tell.current.onText(e.results[i]![0]!.transcript.trim()); };
    r.onerror = (e) => { if (!["aborted", "no-speech"].includes(e.error)) tell.current.onProblem(e.error === "not-allowed" ? "Allow the microphone in your browser to dictate." : "Dictation stopped. You can type instead."); };
    r.onend = () => setOn(false);
    rec.current = r; r.start(); setOn(true);
  };
  return <button type="button" className={label ? "btn" : `mic${on ? " on" : ""}`} aria-label={on ? "Stop dictating" : "Dictate"} aria-pressed={on} title={on ? "Stop dictating" : "Dictate. Your browser turns the speech into text."} onClick={toggle}><Icon name="mic" />{label && (on ? "Stop" : label)}</button>;
}
