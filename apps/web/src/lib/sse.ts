import { ApiError, refreshSessionOnce } from "./api";

export interface ParsedSseEvent {
  readonly seq: number;
  readonly event: string;
  readonly payload: Record<string, unknown>;
}

export class SseFrameParser {
  private buffer = "";
  private highWaterSeq = 0;

  constructor(initialLastEventId = 0) {
    this.highWaterSeq = initialLastEventId;
  }

  public get lastSequence(): number {
    return this.highWaterSeq;
  }

  public push(chunk: string): ParsedSseEvent[] {
    this.buffer += chunk.replace(/\r\n/g, "\n");
    const events: ParsedSseEvent[] = [];

    let delimiterIdx = this.buffer.indexOf("\n\n");
    while (delimiterIdx !== -1) {
      const rawBlock = this.buffer.slice(0, delimiterIdx);
      this.buffer = this.buffer.slice(delimiterIdx + 2);
      const parsed = this.parseBlock(rawBlock);
      if (parsed) {
        events.push(parsed);
      }
      delimiterIdx = this.buffer.indexOf("\n\n");
    }

    return events;
  }

  public flush(): ParsedSseEvent[] {
    if (!this.buffer.trim()) {
      this.buffer = "";
      return [];
    }
    const parsed = this.parseBlock(this.buffer);
    this.buffer = "";
    return parsed ? [parsed] : [];
  }

  private parseBlock(raw: string): ParsedSseEvent | null {
    const lines = raw.split("\n");
    let idStr = "";
    let eventName = "message";
    const dataLines: string[] = [];

    for (const line of lines) {
      if (!line || line.startsWith(":")) continue;
      const colonIdx = line.indexOf(":");
      const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
      const rawVal = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
      const value = rawVal.startsWith(" ") ? rawVal.slice(1) : rawVal;

      if (field === "id") idStr = value;
      else if (field === "event") eventName = value;
      else if (field === "data") dataLines.push(value);
    }

    if (dataLines.length === 0) return null;

    const seq = Number.parseInt(idStr, 10);
    if (Number.isFinite(seq)) {
      if (seq <= this.highWaterSeq) {
        return null;
      }
      this.highWaterSeq = seq;
    }

    const rawData = dataLines.join("\n");
    let payload: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(rawData) as unknown;
      payload = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : { value: parsed };
    } catch {
      payload = { text: rawData };
    }

    return {
      seq: Number.isFinite(seq) ? seq : this.highWaterSeq + 1,
      event: eventName,
      payload,
    };
  }
}

export async function consumeSseStream(params: {
  readonly url: string;
  readonly method: "GET" | "POST";
  readonly body?: unknown;
  readonly idempotencyKey?: string;
  readonly lastEventId?: number;
  readonly signal?: AbortSignal;
  readonly onEvent: (ev: ParsedSseEvent) => void;
}): Promise<{ readonly lastSequence: number }> {
  const exec = () =>
    fetch(params.url, {
      method: params.method,
      credentials: "include",
      signal: params.signal,
      headers: {
        Accept: "text/event-stream",
        ...(params.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(params.idempotencyKey ? { "Idempotency-Key": params.idempotencyKey } : {}),
        ...(params.lastEventId !== undefined && params.lastEventId > 0
          ? { "Last-Event-ID": String(params.lastEventId) }
          : {}),
      },
      ...(params.body !== undefined ? { body: JSON.stringify(params.body) } : {}),
    });

  let res = await exec();
  if (res.status === 401) {
    const refreshed = await refreshSessionOnce();
    if (refreshed) {
      res = await exec();
    }
  }

  if (!res.ok) {
    let errBody: { error?: { code?: string; message?: string; correlationId?: string } } | null = null;
    try {
      errBody = (await res.json()) as {
        error?: { code?: string; message?: string; correlationId?: string };
      };
    } catch {
      errBody = null;
    }
    const errInfo = errBody?.error;
    throw new ApiError({
      status: res.status,
      code: errInfo?.code ?? `HTTP_${res.status}`,
      message: errInfo?.message ?? "Failed to open generation stream.",
      correlationId: errInfo?.correlationId,
    });
  }

  if (!res.body) {
    throw new ApiError({
      status: 500,
      code: "STREAM_UNSUPPORTED",
      message: "Browser response body stream is unavailable.",
    });
  }

  const parser = new SseFrameParser(params.lastEventId ?? 0);
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      for (const ev of parser.push(chunk)) {
        params.onEvent(ev);
      }
    }
    const tailChunk = decoder.decode();
    if (tailChunk) {
      for (const ev of parser.push(tailChunk)) {
        params.onEvent(ev);
      }
    }
    for (const ev of parser.flush()) {
      params.onEvent(ev);
    }
  } finally {
    reader.releaseLock();
  }

  return { lastSequence: parser.lastSequence };
}
