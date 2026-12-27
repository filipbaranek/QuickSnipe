// Offscreen document: plays alert tones (generated with Web Audio, no sound files needed).

type Tone = [frequencyHz: number, seconds: number];
const TONES: Record<string, Tone[]> = {
  restock: [
    [880, 0.12],
    [1320, 0.2],
  ],
  readyToPay: [
    [660, 0.12],
    [880, 0.12],
    [1100, 0.22],
  ],
  success: [
    [880, 0.1],
    [1100, 0.28],
  ],
  failure: [
    [330, 0.18],
    [220, 0.35],
  ],
};

let ctx: AudioContext | undefined;

function play(kind: string): void {
  const seq = TONES[kind];
  if (!seq) return;
  ctx ??= new AudioContext();
  let t = ctx.currentTime + 0.02;
  for (const [freq, dur] of seq) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.35, t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.02);
    t += dur + 0.06;
  }
}

chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse) => {
  const m = msg as { target?: unknown; type?: unknown; sound?: unknown } | null;
  if (m?.target !== 'offscreen' || m.type !== 'play' || typeof m.sound !== 'string') return false;
  play(m.sound);
  sendResponse({ ok: true });
  return false;
});
