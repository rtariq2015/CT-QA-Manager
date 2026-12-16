export function sha256(value: string): string;
export function readHeaderModel(value: string): "drive" | "flash" | "edge" | "xcite" | undefined;
export function validatePrintedIdentity(
  identity: unknown,
  scanner?: string,
  pageCount?: number,
): void;
export function folderPathKey(path: string): string;
export function validateConfig(value: unknown): unknown;
export function fromSettingsJson(value: string): unknown;
export function toSettingsJson(value: unknown): string;
export function inferLegacyModel(source: {
  name: string;
  path: string;
}): "xcite" | "flash" | "edge" | "drive" | undefined;
export function validateAssignmentEvidence(
  report: { scanner: string; pages?: number; identity?: { printed?: unknown } },
  unit: { id: string; model?: string; serial?: string; systemId?: string },
  units: { id: string; model?: string; serial?: string; systemId?: string }[],
  mappings?: { unitId: string; model?: string; kind: string; value: string; status: string }[],
): void;

export function folderPathsOverlap(a: string, b: string): boolean;
export function archiveRootFor(
  unitId: string,
  naming: { version: 1; nameAtCreation: string; locationAtCreation?: string },
): string;
export function identifierAliases(
  unit: { id: string },
  mappings: { unitId: string; kind: string; status: string; value: string }[],
): { serial?: string; systemId?: string };
export function validateUnitTransition(
  previous: { units: unknown[]; identifierMappings?: unknown[] },
  next: { units: unknown[]; identifierMappings?: unknown[] },
): void;
