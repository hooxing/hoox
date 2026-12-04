export interface DevelopmentStartOptions {
  skipBuild: boolean;
  coreOnly: boolean;
  includeSkill: boolean;
  noBrowser: boolean;
}

export function parseArgs(args: string[]): DevelopmentStartOptions;
