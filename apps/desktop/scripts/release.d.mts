export interface ReleaseArgs {
  version: string | null;
  dryRun: boolean;
  noPush: boolean;
  help: boolean;
}

export function parseReleaseArgs(argv: string[]): ReleaseArgs;
export function parseSemver(raw: unknown): [number, number, number] | null;
export function compareSemver(a: string, b: string): number;
export function validateReleaseVersion(raw: string, current: string): string;
export function tagName(version: string): string;
