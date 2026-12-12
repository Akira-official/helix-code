import WebSocket from "ws";
import type { ModelSpec } from "../types.js";
import { loadConfig } from "../store/config.js";
import { allModels } from "../providers/index.js";

/**
 * Voice link to Gemini's Live API (bidiGenerateContent over WebSocket).
 *
 * The live model is the *conversation*, not the engineer: it listens, talks
 * back, and when the user actually asks for work it calls `delegate_to_helix`,
 * which hands a precise instruction to the full agent loop with all its tools.
 * The spoken layer stays responsive while real work happens underneath.
 *
 * Protocol confirmed against the live endpoint:
 *   -> { setup: {...} }              <- { setupComplete: {} }
 *   -> { realtimeInput: { audio } }  <- { serverContent: { modelTurn.parts[].inlineData (audio/pcm;rate=24000),
 *                                          inputTranscription, outputTranscription, turnComplete } }
 *                                    <- { toolCall: { functionCalls: [...] } }
 *   -> { toolResponse: { functionResponses: [...] } }
 */

const ENDPOINT = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

export type LiveEvent =
  | { type: "ready"; model: string; voice: string }
  | { type: "audio"; data: string; mimeType: string }
  | { type: "transcript"; who: "user" | "helix"; text: string }
  | { type: "turn_end" }
  | { type: "interrupted" }
  | { type: "delegate"; instruction: string }
  | { type: "error"; message: string }
  | { type: "closed"; reason?: string };

const SYSTEM = `You are the voice of Helix, a coding harness. You are speaking with the engineer who owns this workspace.

Talk like a colleague on a call: short sentences, no lists, no markdown, no reading code aloud character by character. Contractions are good.

When they ask for actual engineering work — write this, fix that, look at the failing test, build a page — call \`delegate_to_helix\` with a single precise instruction, written the way you would write a ticket. Include any constraint they said out loud. Then say one short sentence telling them it is running. Do not narrate what the agent will do; you do not know yet.

When they ask a question you can answer conversationally — what did we just do, what do you think of this approach, remind me how X works — just answer, briefly.

When results come back from the agent, summarise them in one or two spoken sentences. Lead with the outcome. If something failed, say so first.`;

export interface LiveOptions {
  modelId?: string;
  voice?: string;
  onEvent: (ev: LiveEvent) => void;
}

export class LiveSession {
  private ws?: WebSocket;
  private spec!: ModelSpec;
  private ready = false;
  private queue: string[] = [];
  private closedByUs = false;

  constructor(private opts: LiveOptions) {}

  get isReady() { return this.ready; }

  async start() {
    const cfg = loadConfig();
    const gemini = cfg.providers.find((p) => p.kind === "gemini");
    if (!gemini?.apiKey) throw new Error("Voice needs a Gemini API key — add one in Settings.");

    const models = allModels();
    this.spec =
      models.find((m) => m.id === this.opts.modelId && m.live) ??
      models.find((m) => m.live && m.available !== false) ??
      (() => { throw new Error("No live-capable model is available."); })();

    const voice = this.opts.voice || "Charon";
    const ws = new WebSocket(`${ENDPOINT}?key=${encodeURIComponent(gemini.apiKey)}`);
    this.ws = ws;

    ws.on("open", () => {
      ws.send(JSON.stringify({
        setup: {
          model: `models/${this.spec.model}`,
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
          },
          systemInstruction: { parts: [{ text: SYSTEM }] },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          tools: [{
            functionDeclarations: [{
              name: "delegate_to_helix",
              description: "Hand an engineering task to the Helix coding agent, which has full access to the workspace and its tools.",
              parameters: {
                type: "object",
                properties: {
                  instruction: { type: "string", description: "A complete, self-contained instruction, written like a ticket." },
                },
                required: ["instruction"],
              },
            }],
          }],
        },
      }));
    });

    ws.on("message", (raw) => this.onMessage(raw.toString()));
    ws.on("error", (err: any) => this.opts.onEvent({ type: "error", message: err?.message ?? "live socket error" }));
    ws.on("close", (code, reason) => {
      this.ready = false;
      this.opts.onEvent({ type: "closed", reason: this.closedByUs ? undefined : `${code} ${reason.toString().slice(0, 200)}`.trim() });
    });
  }

  private onMessage(text: string) {
    let m: any;
    try { m = JSON.parse(text); } catch { return; }

    if (m.setupComplete) {
      this.ready = true;
      this.opts.onEvent({ type: "ready", model: this.spec.label, voice: this.opts.voice || "Charon" });
      for (const q of this.queue.splice(0)) this.ws?.send(q);
      return;
    }

    if (m.toolCall) {
      const calls = m.toolCall.functionCalls ?? [];
      for (const c of calls) {
        if (c.name === "delegate_to_helix" && c.args?.instruction) {
          this.opts.onEvent({ type: "delegate", instruction: String(c.args.instruction) });
        }
      }
      // Acknowledge immediately — the real work reports back later via speak().
      this.send({
        toolResponse: {
          functionResponses: calls.map((c: any) => ({ id: c.id, name: c.name, response: { result: "accepted — running now" } })),
        },
      });
      return;
    }

    const sc = m.serverContent;
    if (!sc) {
      if (m.goAway) this.opts.onEvent({ type: "error", message: "Live session is being closed by the server; reconnecting is required." });
      return;
    }
    if (sc.interrupted) this.opts.onEvent({ type: "interrupted" });
    if (sc.inputTranscription?.text) this.opts.onEvent({ type: "transcript", who: "user", text: sc.inputTranscription.text });
    if (sc.outputTranscription?.text) this.opts.onEvent({ type: "transcript", who: "helix", text: sc.outputTranscription.text });
    for (const p of sc.modelTurn?.parts ?? []) {
      if (p.inlineData?.data) this.opts.onEvent({ type: "audio", data: p.inlineData.data, mimeType: p.inlineData.mimeType ?? "audio/pcm;rate=24000" });
      else if (p.text) this.opts.onEvent({ type: "transcript", who: "helix", text: p.text });
    }
    if (sc.turnComplete) this.opts.onEvent({ type: "turn_end" });
  }

  private send(obj: unknown) {
    const payload = JSON.stringify(obj);
    if (this.ready && this.ws?.readyState === WebSocket.OPEN) this.ws.send(payload);
    else if (this.queue.length < 200) this.queue.push(payload);
  }

  /** 16 kHz mono PCM16, base64. */
  sendAudio(base64: string) {
    this.send({ realtimeInput: { audio: { data: base64, mimeType: "audio/pcm;rate=16000" } } });
  }

  /** Tell the model the user stopped talking (used for push-to-talk). */
  endAudioTurn() {
    this.send({ realtimeInput: { audioStreamEnd: true } });
  }

  /** Type instead of talk. */
  sendText(text: string) {
    this.send({ clientContent: { turns: [{ role: "user", parts: [{ text }] }], turnComplete: true } });
  }

  /** Feed a result back so the voice can report it out loud. */
  speak(update: string) {
    this.send({
      clientContent: {
        turns: [{ role: "user", parts: [{ text: `[system update from the coding agent — tell the engineer, briefly and out loud]\n${update.slice(0, 4000)}` }] }],
        turnComplete: true,
      },
    });
  }

  stop() {
    this.closedByUs = true;
    this.ready = false;
    try { this.ws?.close(); } catch { /* already closing */ }
    this.ws = undefined;
  }
}
