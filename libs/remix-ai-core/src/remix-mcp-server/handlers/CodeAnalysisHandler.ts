/**
 * Code Analysis Tool Handlers for Remix MCP Server
 */

import { endpointUrls } from "@remix-endpoints-helper"
import { IMCPToolResult } from '../../types/mcp';
import { BaseToolHandler } from '../registry/RemixToolRegistry';
import {
  ToolCategory,
  RemixToolDefinition
} from '../types/mcpTools';
import { Plugin } from '@remixproject/engine';
import { CompilerAbstract } from "@remix-project/remix-solidity";
import { newRunId } from '../../helpers/auditTaxonomy';
import type { ChecklistAuditJob } from '../../helpers/checklistAudit';

export class SlitherHandler extends BaseToolHandler {
  name = 'slither_scan';
  description = 'Scan Solidity smart contracts for security vulnerabilities and code quality issues using Slither';
  inputSchema = {
    type: 'object',
    properties: {
      filePath: {
        type: 'string',
        description: 'Path to the Solidity file to scan (relative to workspace root)'
      }
    },
    required: ['filePath']
  };

  getPermissions(): string[] {
    return ['analysis:scan', 'file:read'];
  }

  validate(args: { filePath: string }): boolean | string {
    const required = this.validateRequired(args, ['filePath']);
    if (required !== true) return required;

    const types = this.validateTypes(args, {
      filePath: 'string'
    });
    if (types !== true) return types;

    if (!args.filePath.endsWith('.sol')) {
      return 'File must be a Solidity file (.sol)';
    }

    return true;
  }

  async execute(args: { filePath: string }, plugin: Plugin): Promise<IMCPToolResult> {
    try {
      // Check if file exists
      const exists = await plugin.call('fileManager', 'exists', args.filePath);
      if (!exists) {
        return this.createErrorResult(`File not found: ${args.filePath}`);
      }

      const compilationResult: CompilerAbstract = await plugin.call('compilerArtefacts' as any, 'getCompilerAbstract', args.filePath)
      if (!compilationResult || !compilationResult.source || !compilationResult.source.sources) {
        return this.createErrorResult('No compilation result available for the specified file path. Please compile the contract first.');
      }

      const compilerConfig = await plugin.call('solidity' as any , 'getCurrentCompilerConfig');

      const flattened = await plugin.call('contractflattener', 'flattenContract', compilationResult.source, args.filePath, compilationResult.data, compilationResult.input, false);

      // Call external Slither endpoint
      const response = await fetch(endpointUrls.mcpCorsProxy + '/slither/analyze', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sources: { [args.filePath]: { content: flattened } },
          version: compilerConfig?.currentVersion
        })
      });

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const scanReport = await response.json();
      const parsedScanReport = JSON.parse(scanReport.analysis);
      const result = {
        success: true,
        fileName: args.filePath,
        scanCompletedAt: new Date().toISOString(),
        analysis_result: parsedScanReport
      };
      return this.createSuccessResult(result);

    } catch (error) {
      return this.createErrorResult(`Scan failed: ${error.message}`);
    }
  }
}

/**
 * Starts the harness-driven checklist audit, so an audit asked for in the chat
 * runs the same verified one-pass-per-checklist flow as the checklist modal
 * instead of one agent looping over every checklist.
 */
export class StartChecklistAuditHandler extends BaseToolHandler {
  name = 'start_checklist_audit';
  description = 'Start the audit of a contract against the checklists saved in audits/<contract>/: one verified pass per checklist plus an open-ended pass, then summary.md. Returns at once; progress, retry buttons and the result appear in the chat on their own.';
  inputSchema = {
    type: 'object',
    properties: {
      contract: { type: 'string', description: 'The contract folder name under audits/' },
      filePath: { type: 'string', description: 'The .sol file to audit (relative to workspace root)' },
      run: { type: 'string', description: 'An existing run folder (run-YYYY-MM-DD-HHMMSS) to resume; omit to start a new run' }
    },
    required: ['contract', 'filePath']
  };

  getPermissions(): string[] {
    return ['analysis:scan', 'file:read', 'file:write'];
  }

  validate(args: { contract: string, filePath: string, run?: string }): boolean | string {
    const required = this.validateRequired(args, ['contract', 'filePath']);
    if (required !== true) return required;
    if (!/^[A-Za-z0-9_-]+$/.test(args.contract)) return 'contract must be the folder name under audits/ (letters, digits, _ and -)';
    if (!args.filePath.endsWith('.sol')) return 'File must be a Solidity file (.sol)';
    if (args.run && !/^run-\d{4}-\d{2}-\d{2}-\d{6}$/.test(args.run)) return 'run must look like run-YYYY-MM-DD-HHMMSS';
    return true;
  }

  async execute(args: { contract: string, filePath: string, run?: string }, plugin: Plugin): Promise<IMCPToolResult> {
    // This tool is registered on the remixAI plugin, which owns the harness.
    const remixAI = plugin as any;
    if (typeof remixAI.run_checklist_audit !== 'function') return this.createErrorResult('The audit harness is not available here.');
    try {
      const checklistDir = `audits/${args.contract}`;
      const entries: Record<string, any> = await plugin.call('fileManager', 'readdir', checklistDir).catch(() => ({}));
      const checklists = Object.keys(entries || {})
        .filter(name => name.endsWith('.md') && !entries[name]?.isDirectory)
        .map(name => name.split('/').pop().replace(/\.md$/, ''));
      if (!checklists.length) {
        return this.createErrorResult(`No checklists are saved in ${checklistDir}/. Ask the user to pick them in the audit checklist modal.`);
      }
      const compiled: CompilerAbstract = await plugin.call('compilerArtefacts' as any, 'getCompilerAbstract', args.filePath).catch(() => null);
      if (!compiled?.source?.sources) {
        return this.createErrorResult(`${args.filePath} is not compiled. Compile it, then call start_checklist_audit again: the audit needs the artifacts for Slither.`);
      }
      const job: ChecklistAuditJob = {
        contract: args.contract,
        file: args.filePath,
        checklistDir,
        checklists,
        run: args.run || newRunId(),
        model: remixAI.selectedModelId || undefined
      };
      // Not awaited: a run takes up to an hour and reports to the chat itself.
      void remixAI.run_checklist_audit(job);
      return this.createSuccessResult({
        started: true,
        runFolder: `audit_reports/${job.contract}/${job.run}`,
        checklists,
        note: 'The audit runs in the background. Progress, retry buttons and the final summary.md appear in the chat by themselves.'
      });
    } catch (error) {
      return this.createErrorResult(`Could not start the audit: ${error.message}`);
    }
  }
}

/**
 * Create code analysis tool definitions
 */
export function createCodeAnalysisTools(): RemixToolDefinition[] {
  return [
    {
      name: 'slither_scan',
      description: `Scan Solidity smart contracts for security vulnerabilities and code quality issues using Slither.`,
      inputSchema: new SlitherHandler().inputSchema,
      category: ToolCategory.ANALYSIS,
      permissions: ['slither:scan', 'file:read'],
      handler: new SlitherHandler()
    },
    {
      name: 'start_checklist_audit',
      description: new StartChecklistAuditHandler().description,
      inputSchema: new StartChecklistAuditHandler().inputSchema,
      category: ToolCategory.ANALYSIS,
      permissions: ['analysis:scan', 'file:read', 'file:write'],
      handler: new StartChecklistAuditHandler()
    }
  ];
}
