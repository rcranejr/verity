import type { z } from "zod";

export type PhotoType = "image/jpeg" | "image/png" | "image/webp" | "image/gif";
export interface Photo { type: PhotoType; /** Base64. */ data: string }
export type MessagePart = { type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: PhotoType; data: string } };

/** The minimal slice of the Anthropic SDK the gateway uses, so tests can swap in a fake. */
export interface ModelClient {
  messages: {
    create(req: {
      model: string;
      max_tokens: number;
      system: string;
      messages: { role: "user" | "assistant"; content: string | MessagePart[] }[];
    }): Promise<{
      content: Array<{ type: string; text?: string }>;
      usage: { input_tokens: number; output_tokens: number };
    }>;
  };
}

/** A versioned prompt. Changing a prompt means adding a new version, never editing an old one. */
export interface PromptDef<I, O> {
  id: string;
  version: number;
  maxTokens: number;
  system: string;
  render(input: I): string;
  output: z.ZodType<O>;
}

/** Data the AI is about to read. Every source names the deal it belongs to, so permissions can be checked. */
export interface SourceRef {
  dealId: string;
  ref: string; // e.g. "call:abc@12:41" or "email:<message-id>"
}

export interface GatewayConfig {
  model: string;
  inputUsdPerMTok: number;
  outputUsdPerMTok: number;
}
