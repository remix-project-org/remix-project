/**
 * Compiler Events - Solidity compilation and related tracking events
 *
 * This file contains all compilation-related Matomo events.
 */

import { MatomoEventBase } from '../core/base-types';

export interface CompilerEvent extends MatomoEventBase {
  category: 'compiler';
  action:
    | 'compiled'
    | 'compilationResult'
    | 'compilerDetails';
}

export interface SolidityCompilerEvent extends MatomoEventBase {
  category: 'solidityCompiler';
  action:
    | 'runStaticAnalysis'
    | 'openPreDeployChecks'
    | 'solidityScan'
    | 'staticAnalysis'
    | 'initiate';
}

export interface CompilerContainerEvent extends MatomoEventBase {
  category: 'compilerContainer';
  action:
    | 'compile'
    | 'compileAndRun'
    | 'autoCompile'
    | 'includeNightlies'
    | 'hideWarnings'
    | 'optimization'
    | 'useConfigurationFile'
    | 'viaIR'
    | 'compilerSelection'
    | 'languageSelection'
    | 'evmVersionSelection'
    | 'addCustomCompiler'
    | 'viewLicense'
    | 'advancedConfigToggle'
    | 'loadAISkills'
    | 'startAIAudit'
    | 'startGasAudit'
    | 'dismissAIReviewCard'
    | 'compileWith'
    | 'copyDevRunScriptTag';
}

