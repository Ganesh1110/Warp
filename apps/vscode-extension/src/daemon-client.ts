import WebSocket from "ws";

interface Pending {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
}

export class DaemonClient {
  private ws?: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private listeners: ((event: unknown) => void)[] = [];

  constructor(
    private readonly url: string,
    private readonly token: string,
  ) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const target = this.token ? `${this.url}?token=${encodeURIComponent(this.token)}` : this.url;
      const ws = new WebSocket(target);
      this.ws = ws;
      ws.on("open", () => resolve());
      ws.on("error", (err) => reject(err instanceof Error ? err : new Error(String(err))));
      ws.on("close", () => this.pending.clear());
      ws.on("message", (data) => {
        let payload: { kind?: string; event?: unknown; id?: number; result?: unknown; error?: { message: string } };
        try {
          payload = JSON.parse(data.toString());
        } catch {
          return;
        }
        if (payload.kind === "event") {
          for (const listener of this.listeners) listener(payload.event);
          return;
        }
        if (typeof payload.id === "number" && this.pending.has(payload.id)) {
          const pending = this.pending.get(payload.id)!;
          this.pending.delete(payload.id);
          if (payload.error) pending.reject(new Error(payload.error.message));
          else pending.resolve(payload.result);
        }
      });
    });
  }

  onEvent(listener: (event: unknown) => void): void {
    this.listeners.push(listener);
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error("Not connected to daemon"));
        return;
      }
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    this.ws?.close();
  }
}
