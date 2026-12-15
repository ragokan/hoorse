import "@hoorse/protocol/arktype.config";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type } from "arktype";

declare const HOORSE_VERSION: string;

interface ResolvePackageVersionParams {
  moduleUrl?: string;
  packageName: string;
}

const PackageJson = type({ "name?": "string", "version?": "string" }).narrow(
  (value, ctx) => !Array.isArray(value) || ctx.mustBe("an object"),
);
type PackageJson = typeof PackageJson.infer;

function parsePackageJson(raw: unknown): PackageJson | null {
  const result = PackageJson(raw);
  return result instanceof type.errors ? null : result;
}

export class PackageVersionResolutionError extends Error {
  constructor(params: { moduleUrl: string; packageName: string }) {
    super(`Unable to resolve ${params.packageName} version from module URL ${params.moduleUrl}.`);
    this.name = "PackageVersionResolutionError";
  }
}

function readMatchingPackageVersion(
  packageJsonPath: string,
  packageName: string,
  moduleUrl: string,
): string | null {
  let packageJson: PackageJson;
  try {
    const parsed = parsePackageJson(JSON.parse(readFileSync(packageJsonPath, "utf8")));
    if (!parsed) return null;
    packageJson = parsed;
  } catch {
    return null;
  }
  if (packageJson.name !== packageName) {
    return null;
  }
  if (typeof packageJson.version === "string" && packageJson.version.trim().length > 0) {
    return packageJson.version.trim();
  }
  throw new PackageVersionResolutionError({ moduleUrl, packageName });
}

export function resolvePackageVersion(params: ResolvePackageVersionParams): string {
  if (typeof HOORSE_VERSION !== "undefined") return HOORSE_VERSION;
  const moduleUrl = params.moduleUrl ?? import.meta.url;
  let currentDir = path.dirname(fileURLToPath(moduleUrl));

  while (true) {
    const packageJsonPath = path.join(currentDir, "package.json");
    if (existsSync(packageJsonPath)) {
      const version = readMatchingPackageVersion(packageJsonPath, params.packageName, moduleUrl);
      if (version !== null) {
        return version;
      }
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      break;
    }
    currentDir = parentDir;
  }

  throw new PackageVersionResolutionError({
    moduleUrl,
    packageName: params.packageName,
  });
}
