import { z } from 'zod'

export const SecurityCheckSchema = z.object({
  Answer: z
    .string()
    .describe('Whether the code contains major security vulnerabilities. Short answer, e.g. "Yes" or "No".'),
  Reason: z
    .array(z.string())
    .describe('Concise list of the vulnerabilities or risky patterns found. Empty when none.'),
  Suggestion: z
    .array(z.string())
    .describe('Concise list of recommendations to fix or mitigate the issues. Empty when none.'),
  Findings: z
    .array(z.object({
      title: z.string().describe('One line naming the issue.'),
      severity: z.enum(['critical', 'high', 'medium', 'low', 'info'])
        .describe('Impact if exploited: critical/high = funds can be stolen or locked, medium = limited loss or broken logic, low/info = hardening or style.'),
      exploitable: z.boolean()
        .describe('true only if an attacker can trigger it in this code as written. false when a guard, check or ordering already prevents it.'),
      location: z.string().optional().describe('The function (or state variable) it is in, e.g. "withdraw".')
    }))
    // required: left optional, models skip it and the panel can only guess severity from Yes/No
    .describe('Every issue behind Reason, one entry each, including ones you judged not exploitable. Empty when none.')
})
export type SecurityCheck = z.infer<typeof SecurityCheckSchema>

/** A single generated / modified source file. */
export const GeneratedFileSchema = z.object({
  fileName: z.string().describe('Workspace-relative file path, e.g. "contracts/MyToken.sol".'),
  content: z.string().describe('Full file content. Valid code only, no markdown fences.')
})
export type GeneratedFile = z.infer<typeof GeneratedFileSchema>

/** A full generated project (new-workspace generation). */
export const GeneratedProjectSchema = z.object({
  projectName: z.string().describe('Concise project name reflecting the contracts purpose.'),
  files: z.array(GeneratedFileSchema).describe('All files in the project. Keep the count minimal.'),
  threadID: z.string().optional().describe('Conversation/thread id, if continuing a prior generation.')
})
export type GeneratedProject = z.infer<typeof GeneratedProjectSchema>

/** A set of workspace edits (existing-workspace modification). */
export const WorkspaceEditSchema = z.object({
  files: z
    .array(GeneratedFileSchema)
    .describe('Only the files to create or modify. Omit unchanged files. Return full file content.')
})
export type WorkspaceEdit = z.infer<typeof WorkspaceEditSchema>
