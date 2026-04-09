import { KimiCliWorkerAdapter } from "../adapters/kimi-worker.js";
import { CodexAppServerValidatorAdapter } from "../adapters/codex-validator.js";
import type { StartValidationInput, ValidatorAdapter } from "../adapters/validator.js";
import type { WorkerAdapter } from "../adapters/worker.js";
import {
  DEFAULT_MISSION_PROVIDER_SELECTION,
  VALIDATOR_PROVIDERS,
  WORKER_PROVIDERS,
  type MissionProviderSelection,
  type ValidatorProviderId,
  type WorkerProviderId,
} from "../types/providers.js";

type ValidatorAdapterFactoryOptions = {
  runCodexValidationSession?: (input: StartValidationInput) => Promise<unknown>;
};

type WorkerAdapterFactoryOptions = {
  onKimiStdoutChunk?: (chunk: string) => void;
  onKimiStderrChunk?: (chunk: string) => void;
};

function isWorkerProvider(value: string): value is WorkerProviderId {
  return WORKER_PROVIDERS.includes(value as WorkerProviderId);
}

function isValidatorProvider(value: string): value is ValidatorProviderId {
  return VALIDATOR_PROVIDERS.includes(value as ValidatorProviderId);
}

export function normalizeMissionProviderSelection(
  selection?: Partial<MissionProviderSelection> | null
): MissionProviderSelection {
  const worker = selection?.worker ?? DEFAULT_MISSION_PROVIDER_SELECTION.worker;
  const validator = selection?.validator ?? DEFAULT_MISSION_PROVIDER_SELECTION.validator;

  if (!isWorkerProvider(worker)) {
    throw new Error(
      `unsupported worker provider: ${worker}. Available worker providers: ${WORKER_PROVIDERS.join(", ")}`
    );
  }
  if (!isValidatorProvider(validator)) {
    throw new Error(
      `unsupported validator provider: ${validator}. Available validator providers: ${VALIDATOR_PROVIDERS.join(", ")}`
    );
  }

  return {
    worker,
    validator,
  };
}

export function parseMissionProviderSelectionArgs(
  args: string[]
): MissionProviderSelection | null {
  if (args.length === 0) {
    return null;
  }
  if (args.length !== 2) {
    throw new Error("providers accepts either no arguments or `<worker> <validator>`.");
  }

  return normalizeMissionProviderSelection({
    worker: args[0]?.trim() as WorkerProviderId | undefined,
    validator: args[1]?.trim() as ValidatorProviderId | undefined,
  });
}

export function listWorkerProviders(): string {
  return WORKER_PROVIDERS.join(", ");
}

export function listValidatorProviders(): string {
  return VALIDATOR_PROVIDERS.join(", ");
}

export function createWorkerAdapter(
  provider: WorkerProviderId,
  options: WorkerAdapterFactoryOptions = {}
): WorkerAdapter {
  switch (provider) {
    case "kimi":
      return new KimiCliWorkerAdapter({
        onStdoutChunk: options.onKimiStdoutChunk,
        onStderrChunk: options.onKimiStderrChunk,
      });
  }
}

export function createValidatorAdapter(
  provider: ValidatorProviderId,
  options: ValidatorAdapterFactoryOptions = {}
): ValidatorAdapter {
  switch (provider) {
    case "codex":
      return new CodexAppServerValidatorAdapter({
        runSession: options.runCodexValidationSession,
      });
  }
}
