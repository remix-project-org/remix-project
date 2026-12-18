import { ChatAttachment } from '../types/types'

/**
 * Storage abstraction layer for RemixAI chat history persistence.
 * Supports pluggable backends (IndexedDB, S3, etc.)
 */

import type { AIFileChangeRecord } from '../types/humanInTheLoop'

/**
 * Chat message structure
 */
/**
 * Todo item from DeepAgent's write_todos tool
 */
export interface TodoItem {
  id?: string
  content?: string // DeepAgents uses 'content' field
  task?: string // Alternative field name for compatibility
  status: 'pending' | 'in_progress' | 'completed' | 'failed' | 'stopped'
}

/** Payload for a generative UI component produced by the render_ui MCP tool */
export interface GenerativeUIPayload {
  tree: Record<string, any>
  title?: string
}

/** One tool call of an answer, as shown in its activity lines. */
export interface ToolStep {
  label: string
  status: 'running' | 'done' | 'failed'
  /** 'decision': the user accepted or rejected a tool call; shown on its own line, not counted as a tool */
  kind?: 'decision'
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'editor_code_analysis'
  content: string
  /** Compact text shown while a programmatic prompt is collapsed. */
  displayContent?: string
  timestamp: number
  sentiment?: 'none' | 'like' | 'dislike'
  isExecutingTools?: boolean
  executingToolName?: string
  executingToolArgs?: Record<string, any>
  executingToolUIString?: string
  /**
   * The tools this answer ran, in order. Optional: conversations saved
   * before it was added load without it.
   */
  toolSteps?: ToolStep[]
  currentTask?: string
  taskStatus?: 'running' | 'completed'
  activeSubagent?: string
  subagentTask?: string
  isIntermediateContent?: boolean
  todos?: TodoItem[]
  currentTodoIndex?: number
  isSubagentStreaming?: boolean
  streamingSubagentName?: string
  /** Post-update review data for DApp updates */
  dappUpdateReview?: DAppUpdateReview
  /**
   * Images the user attached to this turn. Only the thumbnail survives
   * persistence — see `stripAttachmentPayloads`.
   */
  attachments?: ChatAttachment[]
  /** Generative UI component tree rendered inline by the render_ui MCP tool */
  uiComponent?: GenerativeUIPayload
  /** Files the agent changed while writing this answer (AI mode changes panel) */
  fileChanges?: AIFileChangeRecord[]
  /**
   * The component has been answered or superseded. Kept in the transcript
   * for the record but rendered inert — a live control the model has moved
   * past would restart a finished exchange if clicked again.
   */
  uiComponentStale?: boolean
  /** A harness (e.g. an audit run) is still working on this message: the chat shows its working dots under it */
  working?: boolean
  /** The request failed while writing this answer; shown under the partial answer */
  error?: string
  /** The user stopped this answer */
  stopped?: boolean
}

/**
 * Drops attachment payloads before a message is written to storage, keeping
 * only what the history view needs: the name, the kind, and an image
 * thumbnail. A few screenshots at full resolution, or a couple of large source
 * files, would otherwise add megabytes to IndexedDB per conversation.
 */
export function stripAttachmentPayloads<T extends ChatMessage>(message: T): T {
  if (!message.attachments || message.attachments.length === 0) return message
  return {
    ...message,
    attachments: message.attachments.map(({ dataUrl, textContent, ...rest }) => rest)
  }
}

/**
 * Data for reviewing DApp file changes after update.
 * Files are already written; user can accept or revert.
 */
export interface DAppUpdateReview {
  workspaceName: string
  /** Updated file contents (new versions, already written to disk) */
  files: Record<string, string>
  /** Original file contents before update (for revert) */
  backups: Record<string, string>
  /** Review status */
  status: 'pending' | 'accepted' | 'reverted'
}

/**
 * Metadata for a conversation thread
 */
export interface ConversationMetadata {
  id: string
  title: string // Auto-generated from first prompt (max 50 chars)
  createdAt: number
  updatedAt: number
  lastAccessedAt: number // For auto-archive logic
  archived: boolean
  archivedAt?: number // When it was archived
  messageCount: number
  preview: string // First 100 chars of first message
}

/**
 * Chat message with conversation association for persistence
 */
export interface PersistedChatMessage extends ChatMessage {
  conversationId: string
  // Inherits from ChatMessage:
  // - id: string
  // - role: 'user' | 'assistant'
  // - content: string
  // - timestamp: number
  // - sentiment?: 'none' | 'like' | 'dislike'
}

/**
 * Result of a sync operation
 */
export interface SyncResult {
  success: boolean
  conversationsSynced: number
  messagesSynced: number
  errors?: string[]
  timestamp: number
}

/**
 * Sync operation for queuing
 */
export interface SyncOperation {
  type: 'conversation' | 'message'
  action: 'create' | 'update' | 'delete'
  data: any
  timestamp: number
}

/**
 * Cloud index file structure
 */
export interface CloudIndex {
  conversations: ConversationMetadata[]
  lastUpdated: number
  messageIndexVersion?: number // Track if message index exists
}

/**
 * Complete conversation data for cloud storage
 */
export interface ConversationData {
  metadata: ConversationMetadata
  messages: ChatMessage[]
}

/**
 * Message location index for efficient sentiment updates
 * Maps messageId → conversationId for O(1) lookup
 */
export interface MessageIndex {
  version: number // Schema version (start with 1)
  lastUpdated: number // Timestamp of last update
  messageMap: Record<string, string> // messageId → conversationId
}

/**
 * Index rebuild status for monitoring
 */
export interface IndexRebuildStatus {
  inProgress: boolean
  conversationsProcessed: number
  totalConversations: number
  messagesIndexed: number
  errors: string[]
}

/**
 * Base interface for all storage backends
 */
export interface IChatHistoryBackend {
  name: string

  // Initialization
  init(): Promise<void>
  isAvailable(): Promise<boolean>

  // Conversation operations
  saveConversation(metadata: ConversationMetadata): Promise<void>
  getConversations(archived?: boolean): Promise<ConversationMetadata[]>
  getConversation(id: string): Promise<ConversationMetadata | null>
  updateConversation(id: string, updates: Partial<ConversationMetadata>): Promise<void>
  deleteConversation(id: string): Promise<void>

  // Message operations
  saveMessage(message: PersistedChatMessage): Promise<void>
  saveBatch(conversationId: string, messages: ChatMessage[]): Promise<void>
  getMessages(conversationId: string): Promise<ChatMessage[]>
  getMessage?(messageId: string): Promise<PersistedChatMessage | null>
  updateMessageSentiment?(messageId: string, sentiment: 'like' | 'dislike' | 'none'): Promise<void>

  // Optional convenience methods
  searchConversations?(query: string): Promise<ConversationMetadata[]>
  autoArchiveOldConversations?(daysThreshold: number): Promise<string[]>
  touchConversation?(id: string): Promise<void>
  clearAll?(): Promise<void>

  // Sync operations (for cloud backends)
  supportsSync(): boolean
  queueSync?(operation: SyncOperation): void
  push?(): Promise<SyncResult>
  pull?(): Promise<SyncResult>
  getLastSyncTime?(): Promise<number | null>
}

/**
 * Configuration for S3 cloud backend
 */
export interface S3Config {
  bucketName: string
  region: string
  userId: string
  credentials: {
    accessKeyId: string
    secretAccessKey: string
  }
}

/**
 * Error types for storage operations
 */
export class StorageError extends Error {
  constructor(message: string, public readonly code: string) {
    super(message)
    this.name = 'StorageError'
  }
}

export class QuotaExceededError extends StorageError {
  constructor(message: string) {
    super(message, 'QUOTA_EXCEEDED')
  }
}

export class SyncError extends StorageError {
  constructor(message: string) {
    super(message, 'SYNC_ERROR')
  }
}
