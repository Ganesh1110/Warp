import { existsSync, realpathSync } from "node:fs";
import { dirname, extname, relative, resolve, sep } from "node:path";
import ts from "typescript";

export interface DiagnosticItem {
  file: string;
  line: number;
  column: number;
  severity: "error" | "warning";
  code: number;
  message: string;
}

export interface DiagnosticsResult {
  diagnostics: DiagnosticItem[];
  errorCount: number;
  warningCount: number;
  checkedFiles: number;
  truncated: boolean;
}

const CHECKABLE_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mts", ".cts"]);

export function isDiagnosticSupportedFile(filePath: string): boolean {
  return CHECKABLE_EXTS.has(extname(filePath).toLowerCase());
}

/**
 * Run TypeScript syntactic + semantic diagnostics for a workspace or specific target files.
 */
export function getWorkspaceDiagnostics(
  workspacePath: string,
  targetFiles?: string[],
  maxItems = 30,
): DiagnosticsResult {
  const root = existsSync(resolve(workspacePath)) ? realpathSync(resolve(workspacePath)) : resolve(workspacePath);
  const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`;
  const resolvedTargets = (targetFiles ?? [])
    .map((f) => {
      const candidate = resolve(root, f);
      if (!existsSync(candidate)) return "";
      try {
        return realpathSync(candidate);
      } catch {
        return candidate;
      }
    })
    .filter((f) => f && (f === root || f.startsWith(rootPrefix)) && isDiagnosticSupportedFile(f));

  if (targetFiles && targetFiles.length > 0 && resolvedTargets.length === 0) {
    return { diagnostics: [], errorCount: 0, warningCount: 0, checkedFiles: 0, truncated: false };
  }

  const searchDir = resolvedTargets[0] ? dirname(resolvedTargets[0]) : root;
  const configPath =
    ts.findConfigFile(searchDir, ts.sys.fileExists, "tsconfig.json") ??
    ts.findConfigFile(root, ts.sys.fileExists, "tsconfig.json") ??
    ts.findConfigFile(root, ts.sys.fileExists, "tsconfig.base.json");

  let options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    allowJs: true,
    checkJs: false,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
  };
  let rootNames: string[] = resolvedTargets;

  if (configPath) {
    const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
    if (!configFile.error) {
      const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, dirname(configPath));
      options = { ...parsed.options, noEmit: true, skipLibCheck: true };
      if (resolvedTargets.length > 0) {
        rootNames = Array.from(new Set([...parsed.fileNames, ...resolvedTargets]));
      } else {
        rootNames = parsed.fileNames;
      }
    }
  }

  if (rootNames.length === 0) {
    return { diagnostics: [], errorCount: 0, warningCount: 0, checkedFiles: 0, truncated: false };
  }

  const program = ts.createProgram({ rootNames, options });
  const targetSet = resolvedTargets.length > 0 ? new Set(resolvedTargets.map((f) => resolve(f))) : null;
  const sourceFiles = program
    .getSourceFiles()
    .filter((sf) => !sf.isDeclarationFile && (!targetSet || targetSet.has(resolve(sf.fileName))));

  const items: DiagnosticItem[] = [];
  let errorCount = 0;
  let warningCount = 0;
  let truncated = false;

  for (const sf of sourceFiles) {
    const diags = [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)];
    for (const d of diags) {
      const severity: "error" | "warning" =
        d.category === ts.DiagnosticCategory.Warning ? "warning" : "error";
      if (severity === "error") errorCount += 1;
      else warningCount += 1;

      if (items.length < maxItems) {
        const pos = d.start !== undefined ? sf.getLineAndCharacterOfPosition(d.start) : { line: 0, character: 0 };
        items.push({
          file: relative(root, sf.fileName).replace(/\\/g, "/"),
          line: pos.line + 1,
          column: pos.character + 1,
          severity,
          code: d.code,
          message: ts.flattenDiagnosticMessageText(d.messageText, "\n"),
        });
      } else {
        truncated = true;
      }
    }
  }

  return {
    diagnostics: items,
    errorCount,
    warningCount,
    checkedFiles: sourceFiles.length,
    truncated,
  };
}
