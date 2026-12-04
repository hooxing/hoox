export interface DevelopmentStartOptions {
  skipBuild: boolean;
  coreOnly: boolean;
  noBrowser: boolean;
}

export function parseArgs(args: string[]): DevelopmentStartOptions;
