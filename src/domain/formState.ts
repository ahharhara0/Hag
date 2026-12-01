import type { PerformanceModeId, PuzzleSource, SearchStrategy } from './models';
import type { ValidationOutcome } from './validation';

export interface ConfigureFormState {
  label: string;
  address: string;
  startHex: string;
  endHex: string;
  source: PuzzleSource;
  mode: PerformanceModeId;
  strategy: SearchStrategy;
  workerCount: number;
  useWebGpu: boolean;
  authorizationConfirmed: boolean;
  validation: ValidationOutcome;
}
