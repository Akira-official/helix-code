/**
 * Voice link to the harness.
 *
 * Capture: microphone -> AudioWorklet -> 16 kHz mono PCM16 -> base64 -> server.
 * Playback: 24 kHz PCM16 from Gemini Live -> scheduled AudioBuffers, gapless.
 *
 * Both directions run in their own AudioContext because the two rates differ
 * and resampling twice would cost quality for no reason.
 */

const CAPTURE_RATE = 16_000;
const PLAYBACK_RATE = 24_000;

/** Worklet that hands raw mono frames back to the main thread. */
const WORKLET = `
class Capture extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch && ch.length) this.port.postMessage(new Float32Array(ch));
    return true;
  }
}
registerProcessor('helix-capture', Capture);
`;

function floatToPcm16Base64(frames: Float32Array): string {
  const buf = new ArrayBuffer(frames.length * 2);
  const view = new DataView(buf);
  for (let i = 0; i < frames.length; i++) {
    const s = Math.max(-1, Math.min(1, frames[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  let binary = "";
  const bytes = new Uint8Array(buf);
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(binary);
}

function base64ToFloat32(b64: string): Float32Array<ArrayBuffer> {
  const binary = atob(b64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  const out = new Float32Array(new ArrayBuffer(bytes.length * 2));
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 0x8000;
  return out;
}

export type VoiceState = "idle" | "connecting" | "listening" | "speaking" | "error";

export interface VoiceHandlers {
  onState(state: VoiceState, detail?: string): void;
  onTranscript(who: "user" | "helix", text: string): void;
  onDelegate(instruction: string): void;
  onLevel(level: number): void;
}

export class VoiceLink {
  private ws?: WebSocket;
  private micCtx?: AudioContext;
  private micStream?: MediaStream;
  private playCtx?: AudioContext;
  private playHead = 0;
  private muted = false;
  private stopped = false;

  constructor(private handlers: VoiceHandlers) {}

  get isOpen() { return this.ws?.readyState === WebSocket.OPEN; }

  async start(sessionId: string, modelId?: string, voice?: string) {
    this.stopped = false;
    this.handlers.onState("connecting");

    const proto = location.protocol === "https:" ? "wss" : "ws";
    const url = import.meta.env.DEV ? `${proto}://${location.hostname}:7777/live` : `${proto}://${location.host}/live`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => ws.send(JSON.stringify({ type: "start", sessionId, modelId, voice }));
    ws.onerror = () => this.handlers.onState("error", "Could not reach the voice endpoint.");
    ws.onclose = () => { if (!this.stopped) this.handlers.onState("idle"); };
    ws.onmessage = (e) => {
      let m: any;
      try { m = JSON.parse(e.data); } catch { return; }
      switch (m.type) {
        case "ready":
          this.handlers.onState("listening", `${m.model} · ${m.voice}`);
          void this.openMic();
          break;
        case "audio":
          this.play(m.data);
          this.handlers.onState("speaking");
          break;
        case "transcript":
          this.handlers.onTranscript(m.who, m.text);
          break;
        case "delegated":
          this.handlers.onDelegate(m.instruction);
          break;
        case "turn_end":
          this.handlers.onState("listening");
          break;
        case "interrupted":
          this.flushPlayback();
          break;
        case "error":
          this.handlers.onState("error", m.message);
          break;
        case "closed":
          this.handlers.onState("idle", m.reason);
          break;
      }
    };
  }

  private async openMic() {
    if (this.micCtx) return;
    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (err: any) {
      this.handlers.onState("error", `Microphone blocked: ${err?.message ?? "permission denied"}`);
      return;
    }

    const ctx = new AudioContext({ sampleRate: CAPTURE_RATE });
    this.micCtx = ctx;
    const blob = new Blob([WORKLET], { type: "application/javascript" });
    const moduleUrl = URL.createObjectURL(blob);
    await ctx.audioWorklet.addModule(moduleUrl);
    URL.revokeObjectURL(moduleUrl);

    const source = ctx.createMediaStreamSource(this.micStream);
    const node = new AudioWorkletNode(ctx, "helix-capture");
    let pending: Float32Array[] = [];
    let pendingLen = 0;

    node.port.onmessage = (ev) => {
      const frames = ev.data as Float32Array;

      let peak = 0;
      for (let i = 0; i < frames.length; i += 4) peak = Math.max(peak, Math.abs(frames[i]));
      this.handlers.onLevel(peak);

      if (this.muted || !this.isOpen) return;
      pending.push(frames);
      pendingLen += frames.length;
      // ~100ms per send keeps latency low without flooding the socket.
      if (pendingLen < CAPTURE_RATE / 10) return;
      const merged = new Float32Array(pendingLen);
      let at = 0;
      for (const p of pending) { merged.set(p, at); at += p.length; }
      pending = [];
      pendingLen = 0;
      this.ws?.send(JSON.stringify({ type: "audio", data: floatToPcm16Base64(merged) }));
    };

    source.connect(node);
    // The worklet produces no output; a zero-gain sink keeps the graph alive.
    const sink = ctx.createGain();
    sink.gain.value = 0;
    node.connect(sink).connect(ctx.destination);
  }

  private play(b64: string) {
    this.playCtx ??= new AudioContext({ sampleRate: PLAYBACK_RATE });
    const ctx = this.playCtx;
    if (ctx.state === "suspended") void ctx.resume();

    const samples = base64ToFloat32(b64);
    if (!samples.length) return;
    const buffer = ctx.createBuffer(1, samples.length, PLAYBACK_RATE);
    buffer.copyToChannel(samples, 0);

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);

    const now = ctx.currentTime;
    if (this.playHead < now) this.playHead = now + 0.04;
    src.start(this.playHead);
    this.playHead += buffer.duration;
  }

  /** Barge-in: drop anything queued so the model stops mid-sentence. */
  private flushPlayback() {
    if (!this.playCtx) return;
    void this.playCtx.close();
    this.playCtx = undefined;
    this.playHead = 0;
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    for (const t of this.micStream?.getAudioTracks() ?? []) t.enabled = !muted;
  }

  sendText(text: string) {
    if (this.isOpen) this.ws!.send(JSON.stringify({ type: "text", text }));
  }

  stop() {
    this.stopped = true;
    if (this.isOpen) this.ws!.send(JSON.stringify({ type: "stop" }));
    this.ws?.close();
    this.ws = undefined;
    for (const t of this.micStream?.getTracks() ?? []) t.stop();
    this.micStream = undefined;
    void this.micCtx?.close();
    this.micCtx = undefined;
    this.flushPlayback();
    this.handlers.onState("idle");
  }
}
