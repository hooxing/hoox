export interface ComposeConfigValidationResult {
  readonly status: "passed" | "skipped" | "failed";
  readonly message: string;
}

export interface ComposeConfigValidationOptions {
  readonly spawn?: (
    command: string,
    args: readonly string[],
    options: {
      readonly cwd: string;
      readonly env: Readonly<Record<string, string | undefined>>;
      readonly stdio: "ignore" | readonly ["ignore", "ignore", "pipe"];
    },
  ) => { readonly status: number | null; readonly error?: NodeJS.ErrnoException };
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cwd?: string;
}

export function isCiEnvironment(env?: Readonly<Record<string, string | undefined>>): boolean;
export function validateComposeConfig(
  options?: ComposeConfigValidationOptions,
): ComposeConfigValidationResult;
export function validateComposePostgresBootstrap(source: string): string[];
export function validateExampleSource(source: string): string[];
