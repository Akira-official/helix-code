import fsp from "node:fs/promises";
import path from "node:path";
import type { ToolDef } from "../types.js";
import { resolveInside } from "./fsTools.js";
import { allModels } from "../providers/index.js";

/**
 * Tools that use *other models* as instruments: a second opinion from a
 * different family, and pulling images or audio into the conversation so a
 * multimodal model can actually look and listen.
 */

const MEDIA: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".gif": "image/gif", ".bmp": "image/bmp", ".svg": "image/svg+xml",
  ".wav": "audio/wav", ".mp3": "audio/mp3", ".m4a": "audio/mp4", ".ogg": "audio/ogg", ".flac": "audio/flac",
  ".pdf": "application/pdf",
};

export const readMedia: ToolDef<{ path: string; note?: string }> = {
  name: "read_media",
  description: "Load an image, screenshot, audio file or PDF into the conversation so you can actually see or hear it. Requires a multimodal model.",
  guidance:
    "Use this on design references the user points at, screenshots of a bug, a mockup you are asked to match, or a voice note. The file comes back as real image/audio content, not a description.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Workspace-relative path to the media file." },
      note: { type: "string", description: "What you are looking for in it." },
    },
    required: ["path"],
  },
  summarize: (i) => `Look at ${i.path}`,
  async run(input, ctx) {
    const abs = resolveInside(ctx.cwd, input.path);
    const ext = path.extname(abs).toLowerCase();
    const mediaType = MEDIA[ext];
    if (!mediaType) return { output: `Unsupported media type "${ext}". Supported: ${Object.keys(MEDIA).join(", ")}`, isError: true };

    const stat = await fsp.stat(abs).catch(() => null);
    if (!stat) return { output: `No such file: ${input.path}`, isError: true };
    if (stat.size > 18_000_000) return { output: `${input.path} is ${(stat.size / 1e6).toFixed(1)}MB — too large to inline (max ~18MB).`, isError: true };

    const spec = allModels().find((m) => m.id === ctx.modelId);
    const kind = mediaType.startsWith("image") ? "image" : mediaType.startsWith("audio") ? "audio" : "document";
    if (kind === "image" && spec && spec.supportsVision === false)
      return { output: `${spec.label} cannot see images. Switch to a vision model (Gemma 4 31B and the Gemini Flash family all work).`, isError: true };
    if (kind === "audio" && spec && !spec.supportsAudio)
      return { output: `${spec.label} cannot process audio. Gemma 4 31B and Gemini 2.5/3.x Flash can.`, isError: true };

    const data = (await fsp.readFile(abs)).toString("base64");
    return {
      output: `Attached ${input.path} (${kind}, ${(stat.size / 1024).toFixed(0)}KB).${input.note ? ` Looking for: ${input.note}` : ""} It follows this message.`,
      images: [{ mediaType, data, label: input.path }],
      detail: { kind: "media", path: input.path, mediaType, bytes: stat.size },
    };
  },
};

export const consultModel: ToolDef<{ question: string; model?: string; context?: string; role?: string }> = {
  name: "consult_model",
  description: "Ask a different model for a second opinion — a design critique, a bug hypothesis you cannot settle, or a sanity check on an approach. It sees only what you send it.",
  guidance:
    "Worth it when you are genuinely torn between two designs, when a bug has survived two fix attempts, or before a large irreversible change. Include the concrete code or error in `context`; a vague question gets a vague answer. It has no tools and cannot see your workspace.",
  parameters: {
    type: "object",
    properties: {
      question: { type: "string", description: "The specific question." },
      context: { type: "string", description: "Code, errors, constraints — everything it needs, since it cannot look for itself." },
      model: { type: "string", description: "Model id. Defaults to a strong model from a different family than yours." },
      role: { type: "string", description: "How it should answer, e.g. \"a staff engineer reviewing for race conditions\"." },
    },
    required: ["question"],
  },
  summarize: (i) => `Consult ${i.model ?? "another model"}`,
  async run(input, ctx) {
    const models = allModels().filter((m) => m.available !== false && !m.live);
    const mine = models.find((m) => m.id === ctx.modelId);
    const chosen =
      models.find((m) => m.id === input.model) ??
      models.find((m) => m.provider !== mine?.provider && (m.tags ?? []).some((t) => t === "frontier" || t === "architect")) ??
      models.find((m) => m.provider !== mine?.provider) ??
      models.find((m) => m.id !== ctx.modelId);
    if (!chosen) return { output: "No second model is configured. Add another provider key in Settings.", isError: true };

    const system = `You are ${input.role ?? "a senior engineer giving a focused second opinion"}. You cannot run code or read files — reason only from what you are given. Be direct and specific: state your answer, the reasoning that supports it, and what would change your mind. If the information given is insufficient to answer, say exactly what is missing instead of guessing.`;
    const prompt = input.context ? `${input.question}\n\n--- context ---\n${input.context.slice(0, 60_000)}` : input.question;

    const answer = await ctx.consult({ modelId: chosen.id, system, prompt });
    return {
      output: `${chosen.label} says:\n\n${answer}`,
      detail: { kind: "consult", model: chosen.label },
    };
  },
};

export const modelTools = [readMedia, consultModel];
