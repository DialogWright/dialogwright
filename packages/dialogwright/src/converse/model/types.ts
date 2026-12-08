/**
 * The model client of the converse runtime: one streaming, tool-calling interface over the Anthropic
 * Messages API and OpenAI-compatible chat completions (Inception, OpenRouter, Meta). A client never throws
 * while streaming: a failure is an `error` event, and the stream ends.
 */

export type ModelContent =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; id: string; name: string; args: Record<string, unknown> }
  | { type: 'tool_result'; id: string; content: string; isError?: boolean };

export interface ModelMessage {
  role: 'user' | 'assistant';
  content: ModelContent[];
}

export interface ModelTool {
  name: string;
  description: string;
  /** A JSON Schema object. */
  parameters: Record<string, unknown>;
}

export interface ModelRequest {
  system: string;
  messages: ModelMessage[];
  tools: ModelTool[];
  maxTokens: number;
  temperature?: number;
  /** How hard the model reasons (agent.yaml model.effort); each provider is sent it in its own form, and absent, its own default. */
  effort?: ModelEffort;
}

/**
 * The reasoning efforts agent.yaml may name. `off`: no reasoning at all, for an OpenRouter model only (its
 * `reasoning.effort` none; a hybrid model reasons at minimal, and its first word waits on it): decided 2026-12-08.
 */
export const MODEL_EFFORTS = ['off', 'minimal', 'low', 'medium', 'high'] as const;

/** The providers that take effort `off` (a model asked with it elsewhere is refused). */
export const EFFORT_OFF_PROVIDERS = ['openrouter'] as const;
export type ModelEffort = (typeof MODEL_EFFORTS)[number];

export type ModelEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; id: string; name: string; args: Record<string, unknown> }
  | { type: 'done'; stop: 'end' | 'tool' | 'length'; usage: { inputTokens: number; outputTokens: number } }
  /**
   * A failure. `rate_limited` is the provider's HTTP 429 (or its stream's rate-limit error), with how long it
   * asked to be left before the next request (`retryAfterMs`, from its Retry-After) where it said.
   */
  | { type: 'error'; kind: 'timeout' | 'filtered' | 'http' | 'invalid' | 'rate_limited'; detail: string; retryAfterMs?: number };

export interface ConverseModel {
  readonly id: string;
  stream(req: ModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent>;
}
