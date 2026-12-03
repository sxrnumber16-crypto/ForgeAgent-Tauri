import { detectDiagnostics } from "./diagnostics.js";
import { getTool } from "../tools/registry.js";
import { runTool, type ToolContext } from "../tools/types.js";
import type { DiagnosticsState } from "../tools/types.js";

export interface DiagnosticsRunResult extends DiagnosticsState {
  /** How the check was detected (absent when no check was detected). */
  source?: string;
  /** package.json script presence found during detection. */
  scripts?: { typecheck: boolean; lint: boolean; test: boolean };
  /** Tail of the check output (the lines that carry the errors). */
  outputTail?: string;
  /** The run_command tool refused/failed before executing (e.g. approval denied). */
  toolError?: { code: string; message: string };
}

/** Counts error-looking lines in check output (tsc/eslint style). */
export function countErrorLines(output: string): number {
  let n = 0;
  for (const line of output.split("\n")) {
    if (/error TS\d+/.test(line) || /^\s*\d+:\d+\s+error\b/.test(line) || /\berror\b/i.test(line)) {
      n++;
    }
  }
  return n;
}

/**
 * Runs the workspace's detected diagnostics check ONCE through the real
 * run_command tool (v1.4) — so the run goes through the exact command
 * machinery: classifier, smart approval policy (a plain typecheck/lint
 * is workspace-local and auto-approves; strict mode asks), sandbox cwd,
 * env stripping, timeout and output caps. The outcome is recorded on
 * the tool context (`ctx.diagnostics`) so the agent loop and the UI can
 * show "Diagnostics: N errors / clean" without re-running anything.
 *
 * When no check is detected this returns an honest `detected: false`
 * result and runs nothing.
 */
export async function runProjectDiagnostics(ctx: ToolContext): Promise<DiagnosticsRunResult> {
  const detection = await detectDiagnostics(ctx.workspace);
  if (!detection.check) {
    const state: DiagnosticsState = {
      detected: false,
      status: "no_check",
      errorCount: 0,
      checkedAt: new Date().toISOString(),
    };
    ctx.diagnostics = state;
    return { ...state, scripts: detection.scripts };
  }
  const tool = getTool("run_command");
  if (!tool) {
    const state: DiagnosticsState = {
      detected: true,
      label: detection.check.label,
      status: "failed",
      errorCount: 0,
      checkedAt: new Date().toISOString(),
    };
    ctx.diagnostics = state;
    return {
      ...state,
      source: detection.check.source,
      scripts: detection.scripts,
      toolError: { code: "INTERNAL", message: "run_command tool is not registered." },
    };
  }
  const result = await runTool(tool, ctx, {
    command: detection.check.command,
    args: detection.check.args,
    reason: "project_diagnostics: automatic project check",
  });
  const checkedAt = new Date().toISOString();
  if (!result.ok) {
    const state: DiagnosticsState = {
      detected: true,
      label: detection.check.label,
      status: "failed",
      errorCount: 0,
      checkedAt,
    };
    ctx.diagnostics = state;
    return {
      ...state,
      source: detection.check.source,
      scripts: detection.scripts,
      toolError: result.error,
    };
  }
  const data = result.data as {
    exitCode: number | null;
    timedOut: boolean;
    stdout: string;
    stderr: string;
  };
  const output = `${data.stdout}\n${data.stderr}`;
  const passed = data.exitCode === 0 && !data.timedOut;
  const errorCount = passed ? 0 : Math.max(1, countErrorLines(output));
  const state: DiagnosticsState = {
    detected: true,
    label: detection.check.label,
    status: passed ? "clean" : "errors",
    errorCount,
    exitCode: data.exitCode,
    checkedAt,
  };
  ctx.diagnostics = state;
  const tail = output.trim().split("\n").slice(-30).join("\n");
  return {
    ...state,
    source: detection.check.source,
    scripts: detection.scripts,
    ...(tail ? { outputTail: tail } : {}),
  };
}
