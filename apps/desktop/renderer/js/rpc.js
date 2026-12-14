/**
 * Code Agent — WebSocket JSON-RPC Client
 */
(function (global) {
  const CA = (global.CodeAgent = global.CodeAgent || {});

  class DaemonRpcClient {
    constructor() {
      this.ws = null;
      this.nextId = 1;
      this.pending = new Map();
      this.listeners = new Set();
      this.statusListeners = new Set();
      this.authErrorListeners = new Set();
      this.status = "disconnected"; // disconnected | connecting | connected
      this.url = "";
      this.token = "";
      this.reconnectTimer = null;
      this.manualClose = false;
    }

    onEvent(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    }

    onStatus(fn) {
      this.statusListeners.add(fn);
      return () => this.statusListeners.delete(fn);
    }

    onAuthError(fn) {
      this.authErrorListeners.add(fn);
      return () => this.authErrorListeners.delete(fn);
    }

    setStatus(status) {
      this.status = status;
      for (const fn of this.statusListeners) {
        try {
          fn(status);
        } catch (err) {
          console.error("Status listener error:", err);
        }
      }
    }

    connect(url, token) {
      this.url = url;
      this.token = token || "";
      this.manualClose = false;
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.disconnect(false);
      this.setStatus("connecting");

      const wsUrl = this.token
        ? `${url}${url.includes("?") ? "&" : "?"}token=${encodeURIComponent(this.token)}`
        : url;

      let ws;
      try {
        ws = new WebSocket(wsUrl);
      } catch (err) {
        this.setStatus("disconnected");
        return Promise.reject(err);
      }

      this.ws = ws;

      return new Promise((resolve, reject) => {
        let settled = false;

        ws.onopen = () => {
          settled = true;
          this.setStatus("connected");
          resolve();
        };

        ws.onerror = () => {
          if (!settled) {
            settled = true;
            this.setStatus("disconnected");
            reject(new Error(`Failed to connect to ${url}`));
          }
        };

        ws.onclose = (ev) => {
          this.ws = null;
          this.rejectAllPending(new Error(ev.code === 4001 ? "Unauthorized: invalid or missing daemon token" : "Daemon connection closed"));
          this.setStatus("disconnected");
          if (ev.code === 4001) {
            this.manualClose = true;
            for (const fn of this.authErrorListeners) {
              try {
                fn();
              } catch (err) {
                console.error("Auth error listener error:", err);
              }
            }
          }
          if (!settled) {
            settled = true;
            if (!this.manualClose && ev.code !== 4001) {
              this.scheduleReconnect();
            }
            reject(new Error(ev.code === 4001 ? "Unauthorized: invalid or missing daemon token" : `Connection closed (${url})`));
          } else if (!this.manualClose) {
            this.scheduleReconnect();
          }
        };

        ws.onmessage = (msg) => {
          let payload;
          try {
            payload = JSON.parse(msg.data);
          } catch {
            return;
          }

          if (payload && payload.kind === "event" && payload.event) {
            for (const fn of this.listeners) {
              try {
                fn(payload.event);
              } catch (err) {
                console.error("Event listener error:", err);
              }
            }
            return;
          }

          if (payload && payload.id !== undefined && payload.id !== null && this.pending.has(payload.id)) {
            const entry = this.pending.get(payload.id);
            this.pending.delete(payload.id);
            if (payload.error) {
              entry.reject(new Error(payload.error.message || "RPC error"));
            } else {
              entry.resolve(payload.result);
            }
          }
        };
      });
    }

    scheduleReconnect() {
      if (this.reconnectTimer || !this.url) return;
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        if (!this.manualClose && this.status === "disconnected") {
          this.connect(this.url, this.token).catch(() => {
            this.scheduleReconnect();
          });
        }
      }, 1500);
    }

    disconnect(manual = true) {
      this.manualClose = manual;
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      if (this.ws) {
        try {
          this.ws.close();
        } catch {
          // Ignore close errors
        }
        this.ws = null;
      }
      this.rejectAllPending(new Error("Disconnected"));
      if (manual) this.setStatus("disconnected");
    }

    rejectAllPending(err) {
      for (const entry of this.pending.values()) {
        entry.reject(err);
      }
      this.pending.clear();
    }

    call(method, params = {}) {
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
  }

  CA.rpc = new DaemonRpcClient();
})(window);
