export interface SecretRedactor {
  push(chunk: Buffer | string): string;
  flush(): string;
}

export interface RedactedCommandWritable {
  write(chunk: string): unknown;
}

export interface RedactedCommandOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly secretValues?: readonly string[];
  readonly stdout?: RedactedCommandWritable;
  readonly stderr?: RedactedCommandWritable;
  readonly stdin?: "ignore" | "inherit" | "pipe";
  readonly shell?: boolean;
}

export declare function collectSecretValues(
  envMap: Readonly<Record<string, string | undefined>>,
  extraSecrets?: readonly string[],
): string[];

export declare function redactSecrets(text: string, secretValues: readonly string[]): string;

export declare function createSecretRedactor(secretValues: readonly string[]): SecretRedactor;

export declare function runCommandWithRedactedOutput(
  command: string,
  commandArgs: readonly string[],
  options?: RedactedCommandOptions,
): Promise<void>;
