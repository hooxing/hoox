import type { BlobStore } from "@hoox/persistence/blob";
import { describe, expect, it, vi } from "vitest";
import { demoDownloadBlobsByHost } from "./file-delivery.js";

describe("Demo 下载域名", () => {
  const publicOrigin = "https://hoox.example.com";
  const alias = "https://app.example.com";

  it("按可信别名创建并复用签名客户端", () => {
    const aliasBlobs = {} as BlobStore;
    const create = vi.fn(() => aliasBlobs);
    const lookup = demoDownloadBlobsByHost({
      publicEndpoint: publicOrigin,
      publicOrigin,
      trustedOrigins: [publicOrigin, alias],
      create,
    });
    expect(lookup("unknown.example.com")).toBeUndefined();
    expect(lookup("hoox.example.com")).toBeUndefined();
    expect(lookup("app.example.com")).toBe(aliasBlobs);
    expect(lookup("app.example.com")).toBe(aliasBlobs);
    expect(create).toHaveBeenCalledExactlyOnceWith(`${alias}/`);
  });

  it("独立对象存储仍使用原有签名入口", () => {
    const create = vi.fn();
    const lookup = demoDownloadBlobsByHost({
      publicEndpoint: "https://objects.example.com",
      publicOrigin,
      trustedOrigins: [publicOrigin, alias],
      create,
    });
    expect(lookup("app.example.com")).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
  });
});
