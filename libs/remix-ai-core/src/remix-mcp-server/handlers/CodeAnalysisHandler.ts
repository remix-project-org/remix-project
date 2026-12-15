/**
 * Code Analysis Tool Handlers for Remix MCP Server
 */

import { endpointUrls } from "@remix-endpoints-helper"
import { IMCPToolResult } from '../../types/mcp';
import { getRemixAuthHeader } from '../../inferencers/auth';
import { BaseToolHandler } from '../registry/RemixToolRegistry';
import {
  ToolCategory,
  RemixToolDefinition
} from '../types/mcpTools';
import { Plugin } from '@remixproject/engine';
import { CompilerAbstract } from "@remix-project/remix-solidity";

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

      // Call external Slither endpoint. The MCP gateway only lets signed-in
      // users run Slither, so the user's bearer token must go with it.
      const response = await fetch(endpointUrls.mcpCorsProxy + '/slither/analyze', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getRemixAuthHeader()
        },
        body: JSON.stringify({
          sources: { [args.filePath]: { content: flattened } },
          version: compilerConfig?.currentVersion
        })
      });

      if (response.status === 401) {
        throw new Error('Sign in to Remix to run Slither.');
      }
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
    }
  ];
}
