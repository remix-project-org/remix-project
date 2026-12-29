/**
 * Types and interfaces for Remix Web3 MCP Resources
 */

import { IMCPResource, IMCPResourceContent } from '../../types/mcp';
import { Plugin } from '@remixproject/engine';

/**
 * Base interface for all Remix MCP resource providers
 */
export interface RemixResourceProvider {
  name: string;
  description: string;
  getResources(plugin: Plugin): Promise<IMCPResource[]>;
  getResourceContent(uri: string, plugin: Plugin): Promise<IMCPResourceContent>;
  canHandle(uri: string): boolean;
  getMetadata?(): any;
}

/**
 * Categories of Remix resources
 */
export enum ResourceCategory {
  PROJECT_FILES = 'project_files',
  CODE = 'CODE',
  COMPILATION_RESULTS = 'compilation_results',
  TUTORIALS = 'tutorials',
  DEPLOYMENT_DATA = 'deployment_data',
  DEBUG_SESSIONS = 'debug_sessions',
  ANALYSIS_REPORTS = 'analysis_reports',
  DOCUMENTATION = 'documentation',
  TEMPLATES = 'templates',
  CONFIGURATION = 'configuration',
  TRANSACTION_HISTORY = 'transaction_history',
  ANALYSIS = 'analysis'
}

/**
 * Resource metadata interface
 */
export interface ResourceMetadata {
  category: ResourceCategory;
  lastModified: Date;
  size: number;
  encoding?: string;
  language?: string;
  version?: string;
  author?: string;
  tags?: string[];
  dependencies?: string[];
}

/**
 * Resource update event
 */
export interface ResourceUpdateEvent {
  type: 'created' | 'updated' | 'deleted';
  resource: IMCPResource;
  timestamp: Date;
  provider: string;
}

/**
 * Resource query interface
 */
export interface ResourceQuery {
  category?: ResourceCategory;
  tags?: string[];
  keywords?: string[];
  dateRange?: {
    from: Date;
    to: Date;
  };
  size?: {
    min?: number;
    max?: number;
  };
  language?: string;
  limit?: number;
  offset?: number;
  sortBy?: 'name' | 'date' | 'size' | 'relevance';
  sortOrder?: 'asc' | 'desc';
}

/**
 * Resource search result
 */
export interface ResourceSearchResult {
  resources: IMCPResource[];
  total: number;
  hasMore: boolean;
  query: ResourceQuery;
}

/**
 * Resource provider registry interface
 */
export interface ResourceProviderRegistry {
  register(provider: RemixResourceProvider): void;
  unregister(name: string): void;
  get(name: string): RemixResourceProvider | undefined;
  list(): RemixResourceProvider[];
  getResources(query?: ResourceQuery): Promise<ResourceSearchResult>;
  getResourceContent(uri: string): Promise<IMCPResourceContent>;
  subscribe(callback: (event: ResourceUpdateEvent) => void): void;
  unsubscribe(callback: (event: ResourceUpdateEvent) => void): void;
}