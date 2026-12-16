/**
 * Code Agent — Centralized Application State
 */
(function (global) {
  const CA = (global.CodeAgent = global.CodeAgent || {});

  CA.state = {
    // Connection
    daemonUrl: CA.storage.get("daemonUrl", "ws://127.0.0.1:4319"),
    daemonToken: CA.storage.get("daemonToken", ""),
    connectionStatus: "disconnected",

    // Layout & Theme
    theme: CA.storage.get("theme", "dark"),
    sidebarCollapsed: CA.storage.get("sidebarCollapsed", false),
    rightCollapsed: CA.storage.get("rightCollapsed", false),
    terminalCollapsed: CA.storage.get("terminalCollapsed", true),
    sidebarSection: "chat", // chat | sessions | explorer | search | approvals
    viewMode: "home", // home | agent | split | editor | projects | control | changes | knowledge | models | mcp | skills | history

    // Workspace & Projects
    projects: [],
    activeProject: null,
    projectKnowledge: null, // { meta, files, symbols, memories }
    projectTree: [], // entries from project.tree
    gitStatus: null, // { isRepo, branch, clean, entries }
    checkpoints: [], // from project.checkpoints
    editorEditMode: false,
    workspaces: [],
    recentWorkspaces: CA.storage.get("recentWorkspaces", []),
    activeWorkspaceId: CA.storage.get("activeWorkspaceId", null),

    // Providers & Models
    providers: [],
    providerHealth: {},
    modelsByProvider: {},
    activeProviderId: CA.storage.get("activeProviderId", ""),
    activeModelId: CA.storage.get("activeModelId", ""),
    agentMode: CA.storage.get("agentMode", "build"), // build | plan
    policyMode: CA.storage.get("policyMode", "review"), // review | auto | turbo

    // Sessions & Chat
    sessions: [],
    activeSessionId: null,
    taskStatus: "idle", // idle | running | awaiting_approval | completed | failed | cancelled
    agentFocus: "",
    agentSteps: [], // [{ title, status }]
    streamingAssistantId: null,
    timeline: [], // [{ id, kind: 'user'|'assistant'|'thought'|'error'|'tool', ... }]
    toolCalls: new Map(), // callId -> tool item
    codeBlocks: new Map(), // blockId -> { id, lang, code }
    attachedFiles: [], // paths attached in composer
    attachedImages: [], // [{ id, name, mimeType, dataUrl }]
    attachedDocuments: [], // [{ id, name, mimeType, dataBase64 }]

    // Context & Files
    referencedFiles: new Set(),
    modifiedFiles: new Set(),
    codeChanges: [], // [{ id, path, tool, kind: 'patch'|'write'|'diff', before, after, diffText, added, removed, ts, reviewed }]
    openFiles: [], // [{ path, name, content, lang }]
    activeFilePath: null,
    activeChangeId: null,

    // Model Intelligence
    compatReports: {}, // `${providerId}::${modelId}` -> report
    compatRunningKey: null,
    selectedCompatKey: null,
    compatBatchRunning: false,

    // Approvals
    pendingApprovals: [], // [{ sessionId, callId, reason, tool, arguments, receivedAt }]
    approvalHistory: [],

    // Terminal
    terminalStreams: new Map(), // processId -> { processId, output, status, startedAt }
    activeTerminalId: null,
    terminalAutoScroll: true,
  };

  CA.getActiveWorkspace = () =>
    CA.state.workspaces.find((w) => w.id === CA.state.activeWorkspaceId) || null;

  CA.getActiveProvider = () =>
    CA.state.providers.find((p) => p.id === CA.state.activeProviderId) || null;

  CA.getActiveSession = () =>
    CA.state.sessions.find((s) => s.id === CA.state.activeSessionId) || null;
})(window);
