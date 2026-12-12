import type { BlobStore } from "@hoox/persistence/blob";
import { ApiFailure } from "./service.js";

export function demoDownloadBlobsByHost(input: {
  readonly publicEndpoint: string;
  readonly publicOrigin: string;
  readonly trustedOrigins: readonly string[];
  readonly create: (publicEndpoint: string) => BlobStore;
}): (host: string | undefined) => BlobStore | undefined {
  const endpoint = new URL(input.publicEndpoint);
  const aliases = new Map(
    input.trustedOrigins
      .map((origin) => new URL(origin))
      .filter(
        (origin) => origin.origin !== input.publicOrigin && endpoint.origin === input.publicOrigin,
      )
      .map((origin) => [origin.host, origin] as const),
  );
  const stores = new Map<string, BlobStore>();
  return (host) => {
    if (host === undefined) return undefined;
    const origin = aliases.get(host);
    if (origin === undefined) return undefined;
    let store = stores.get(host);
    if (store === undefined) {
      const aliasEndpoint = new URL(endpoint);
      aliasEndpoint.host = origin.host;
      // SigV4 包含 Host，必须用浏览器访问的域名签名。
      store = input.create(aliasEndpoint.href);
      stores.set(host, store);
    }
    return store;
  };
}

export function validateFileDeliveryUrl(value: string): string {
  try {
    const url = new URL(value);
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      url.username ||
      url.password ||
      !url.host
    ) {
      throw new Error("invalid artifact URL");
    }
    return url.toString();
  } catch {
    throw new ApiFailure("dependency_unavailable");
  }
}

export function isInlineBinaryPreviewMediaType(value: string): boolean {
  const [rawBase, ...rawParameters] = value.split(";");
  const base = rawBase?.trim().toLowerCase();
  return (
    rawParameters.length === 0 &&
    new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"]).has(
      base ?? "",
    )
  );
}
