import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { basename, resolve } from "node:path";

export interface Workspace {
  id: string;
  path: string;
  name: string;
}

export class WorkspaceManager {
  private readonly workspaces = new Map<string, Workspace>();

  async open(path: string): Promise<Workspace> {
    const resolved = resolve(path);
    const stat = await fs.stat(resolved);
    if (!stat.isDirectory()) throw new Error(`Not a directory: ${resolved}`);
    const id = createHash("sha1").update(resolved).digest("hex").slice(0, 12);
    const workspace: Workspace = { id, path: resolved, name: basename(resolved) };
    this.workspaces.set(id, workspace);
    return workspace;
  }

  get(id: string): Workspace | undefined {
    return this.workspaces.get(id);
  }

  require(id: string): Workspace {
    const ws = this.workspaces.get(id);
    if (!ws) throw new Error(`Unknown workspace: ${id}`);
    return ws;
  }

  list(): Workspace[] {
    return [...this.workspaces.values()];
  }
}
