export const WORKER_PROVIDERS = ["kimi"] as const;
export const VALIDATOR_PROVIDERS = ["codex"] as const;

export type WorkerProviderId = (typeof WORKER_PROVIDERS)[number];
export type ValidatorProviderId = (typeof VALIDATOR_PROVIDERS)[number];

export interface MissionProviderSelection {
  worker: WorkerProviderId;
  validator: ValidatorProviderId;
}

export const DEFAULT_MISSION_PROVIDER_SELECTION: MissionProviderSelection = {
  worker: "kimi",
  validator: "codex",
};
