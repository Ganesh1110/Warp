const $ = (id) => document.getElementById(id);

const state = {
  ws: null,
  nextId: 1,
  pending: new Map(),
  sessionId: null,
  workspaceId: null,
  approvalCallId: null,
  assistantEl: null,
};

function wsUrl() {
  const base = $("url").value.trim() || "ws://127.0.0.1:4319";
  const token = $("token").value.trim();
  return token ? `${base}?token=${encodeURIComponent(token)}` : base;
}

function setConnected(connected) {
  $("status-dot").classList.toggle("connected", connected);
}

function rpc(method, params = {}) {
  return new Promise((resolve, reject) => {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      reject(new Error("Not connected"));
      return;
    }
    const id = state.nextId++;
    state.pending.set(id, { resolve, reject });
    state.ws.send(JSON.stringify({ id, method, params }));
  });
}

function logMessage(role, text) {
  const el = document.createElement("div");
  el.className = `msg ${role}`;
  el.textContent = text;
  $("log").appendChild(el);
  $("log").scrollTop = $("log").scrollHeight;
  return el;
}

function appendAssistantDelta(text) {
  if (!state.assistantEl) {
    state.assistantEl = logMessage("assistant", "");
  }
  state.assistantEl.textContent += text;
  $("log").scrollTop = $("log").scrollHeight;
}

function addToolEvent(text) {
  const li = document.createElement("li");
  li.textContent = text;
  $("tools").prepend(li);
}

function appendTerminal(chunk) {
  const term = $("terminal");
  term.textContent += chunk;
  term.scrollTop = term.scrollHeight;
}

function handleEvent(event) {
  switch (event.event) {
    case "agent.started":
      state.assistantEl = null;
      logMessage("assistant", "Working…");
      break;
    case "agent.output.delta":
      appendAssistantDelta(event.text);
      break;
    case "agent.tool.started":
      addToolEvent(`→ ${event.tool} ${JSON.stringify(event.arguments).slice(0, 120)}`);
      break;
    case "agent.tool.finished":
      addToolEvent(`✓ ${event.tool} [${event.status}] ${event.durationMs ?? 0}ms`);
      break;
    case "agent.awaiting_approval":
      state.approvalCallId = event.callId;
      $("approval-reason").textContent = event.reason;
      $("approval").classList.remove("hidden");
      break;
    case "terminal.output":
      appendTerminal(event.chunk);
      break;
    case "agent.completed":
      logMessage("assistant", event.summary);
      state.assistantEl = null;
      hideApproval();
      break;
    case "agent.error":
      logMessage("error", `Error: ${event.message}`);
      state.assistantEl = null;
      hideApproval();
      break;
  }
}

function hideApproval() {
  state.approvalCallId = null;
  $("approval").classList.add("hidden");
}

function connect() {
  if (state.ws) state.ws.close();
  const ws = new WebSocket(wsUrl());
  state.ws = ws;
  ws.onopen = () => {
    setConnected(true);
    logMessage("assistant", "Connected to daemon.");
  };
  ws.onclose = () => {
    setConnected(false);
    logMessage("error", "Disconnected from daemon.");
  };
  ws.onerror = () => setConnected(false);
  ws.onmessage = (message) => {
    let payload;
    try {
      payload = JSON.parse(message.data);
    } catch {
      return;
    }
    if (payload.kind === "event") {
      handleEvent(payload.event);
      return;
    }
    if (payload.id !== undefined && state.pending.has(payload.id)) {
      const pending = state.pending.get(payload.id);
      state.pending.delete(payload.id);
      if (payload.error) pending.reject(new Error(payload.error.message));
      else pending.resolve(payload.result);
    }
  };
}

async function openWorkspace() {
  try {
    const ws = await rpc("workspace.open", { path: $("workspace-path").value.trim() });
    state.workspaceId = ws.id;
    $("workspace-info").textContent = `${ws.name} · ${ws.path} · ${ws.id}`;
  } catch (error) {
    $("workspace-info").textContent = `Error: ${error.message}`;
  }
}

async function listProviders() {
  try {
    const providers = await rpc("provider.list");
    const ul = $("providers");
    ul.innerHTML = "";
    for (const p of providers) {
      const li = document.createElement("li");
      li.textContent = `${p.id} · ${p.kind}`;
      ul.appendChild(li);
    }
  } catch (error) {
    addToolEvent(`provider.list failed: ${error.message}`);
  }
}

async function sendTask(event) {
  event.preventDefault();
  const message = $("message").value.trim();
  if (!message) return;
  if (!state.workspaceId) {
    logMessage("error", "Open a workspace first.");
    return;
  }
  logMessage("user", message);
  $("message").value = "";
  try {
    const result = await rpc("agent.start", {
      workspaceId: state.workspaceId,
      providerId: $("provider-id").value.trim(),
      model: $("model").value.trim(),
      message,
    });
    state.sessionId = result.sessionId;
  } catch (error) {
    logMessage("error", `agent.start failed: ${error.message}`);
  }
}

async function decide(approved) {
  if (!state.sessionId || !state.approvalCallId) return;
  try {
    await rpc("agent.approve", { sessionId: state.sessionId, callId: state.approvalCallId, approved });
  } finally {
    hideApproval();
  }
}

async function cancel() {
  if (!state.sessionId) return;
  try {
    await rpc("agent.cancel", { sessionId: state.sessionId });
  } catch (error) {
    logMessage("error", `cancel failed: ${error.message}`);
  }
}

async function init() {
  if (window.codeAgent) {
    const config = await window.codeAgent.getConfig();
    $("url").value = config.url;
    $("token").value = config.token;
  }
  $("connect").addEventListener("click", connect);
  $("open-workspace").addEventListener("click", openWorkspace);
  $("list-providers").addEventListener("click", listProviders);
  $("composer").addEventListener("submit", sendTask);
  $("approve").addEventListener("click", () => decide(true));
  $("deny").addEventListener("click", () => decide(false));
  $("cancel").addEventListener("click", cancel);
}

init();
