"""Python agent service (planning/orchestration stub).

This service is intentionally thin. Per the architecture, it must NOT execute
shell commands or touch the filesystem directly. When planning is promoted from
the Node daemon into this service, actions are requested through the daemon's
JSON-RPC execution runtime so the permission system is always enforced.

Run: uvicorn main:app --reload --port 4320
"""

from __future__ import annotations

from typing import Any

from fastapi import FastAPI
from pydantic import BaseModel

app = FastAPI(title="Code Agent Python Service", version="0.1.0")


class PlanRequest(BaseModel):
    task: str
    workspace_path: str


class PlanStep(BaseModel):
    id: str
    description: str
    suggested_tool: str | None = None


class PlanResponse(BaseModel):
    task: str
    steps: list[PlanStep]


@app.get("/health")
def health() -> dict[str, Any]:
    return {"ok": True, "service": "python-agent"}


@app.post("/plan", response_model=PlanResponse)
def plan(request: PlanRequest) -> PlanResponse:
    """Produce a coarse plan; execution is delegated to the Node daemon."""
    steps = [
        PlanStep(id="1", description="Explore the repository structure", suggested_tool="list_files"),
        PlanStep(id="2", description="Locate relevant files and symbols", suggested_tool="search_code"),
        PlanStep(id="3", description="Read and understand the affected code", suggested_tool="read_file"),
        PlanStep(id="4", description="Apply the required changes", suggested_tool="apply_patch"),
        PlanStep(id="5", description="Run tests/build and verify", suggested_tool="run_tests"),
    ]
    return PlanResponse(task=request.task, steps=steps)
