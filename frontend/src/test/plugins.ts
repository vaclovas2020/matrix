// Turns on the built-in Claude Code plugin for a test, as the app does at launch.
import { createAPI } from "../plugins/api";
import claudeCode from "../plugins/claude-code";
import { removeContributions } from "../plugins/registry";

/** Activates Claude Code; returns what deactivates it, for beforeEach to call after the test. */
export function withClaudeCode() {
  void claudeCode.activate(createAPI("claude-code", []));
  return () => removeContributions("claude-code");
}
