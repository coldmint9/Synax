import { createHash, randomUUID } from "node:crypto";
import type { RuntimeSidecarClient } from "../../../infrastructure/runtime/ipc/sidecar-client.js";
import { runtimeDataClient } from "../../../infrastructure/runtime/ipc/sidecar-connection.js";
import { decodeSidecarJson } from "../../../infrastructure/runtime/ipc/sidecar-json.js";
import type { RuntimeAsset } from "../content-parts.js";

export class RuntimeAssetRepository {
  constructor(private readonly clientFactory: () => RuntimeSidecarClient | null = runtimeDataClient) {}

  private async historyCommandGlobal<T>(input: {
    scopeId: string;
    requestId: string;
    operation: string;
    payload?: unknown;
  }): Promise<T> {
    const client = this.clientFactory();
    if (!client) throw new Error("Runtime sidecar client is not configured.");
    return decodeSidecarJson<T>(await client.historyCommandGlobal({
      sessionId: input.scopeId,
      requestId: input.requestId,
      operation: input.operation,
      payload: input.payload,
    }));
  }

  async listAssetsPage(after?: string, unboundBefore?: string): Promise<{ items: RuntimeAsset[]; next?: string }> {
    return this.historyCommandGlobal({
      scopeId: "assets",
      requestId: randomUUID(),
      operation: "asset_page",
      payload: { after, unboundBefore },
    });
  }

  async putAssetBlob(
    assetId: string,
    asset: RuntimeAsset,
    bytes: Uint8Array,
  ): Promise<void> {
    const scopeId = `asset:${assetId}`;
    const chunkSize = 256 * 1024;
    const total = Math.max(1, Math.ceil(bytes.length / chunkSize));
    const hex = (value: Uint8Array) => Buffer.from(value).toString("hex");
    for (let index = 0; index < total; index++) {
      const chunk = bytes.subarray(
        index * chunkSize,
        Math.min(bytes.length, (index + 1) * chunkSize),
      );
      await this.historyCommandGlobal({
        scopeId,
        requestId: `asset-blob-chunk:${assetId}:${index}`,
        operation: "put_blob_chunk",
        payload: { blobId: assetId, index, total, bytesHex: hex(chunk) },
      });
    }
    await this.historyCommandGlobal({
      scopeId,
      requestId: `asset-blob-manifest:${assetId}`,
      operation: "put_blob_manifest",
      payload: {
        blobId: assetId,
        total,
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
    });
    await this.historyCommandGlobal({
      scopeId: "assets",
      requestId: `asset-metadata:${assetId}:${createHash("sha256").update(JSON.stringify(asset)).digest("hex")}`,
      operation: "asset_put",
      payload: { asset },
    });
    await this.historyCommandGlobal({
      scopeId,
      requestId: `asset-object:${assetId}`,
      operation: "put_object",
      payload: { kind: "runtime.asset", value: asset },
    });
  }
  async getAssetMetadata(assetId: string): Promise<RuntimeAsset> {
    return this.historyCommandGlobal({
      scopeId: "assets",
      requestId: `asset-metadata-read:${randomUUID()}`,
      operation: "asset_get",
      payload: { assetId },
    });
  }
  async bindAsset(sessionId: string, assetId: string): Promise<void> {
    await this.historyCommandGlobal({
      scopeId: "assets",
      requestId: `asset-bind:${sessionId}:${assetId}`,
      operation: "asset_bind",
      payload: { sessionId, assetId },
    });
  }
  async unbindAsset(sessionId: string, assetId: string): Promise<void> {
    await this.historyCommandGlobal({
      scopeId: "assets",
      requestId: `asset-unbind:${sessionId}:${assetId}`,
      operation: "asset_unbind",
      payload: { sessionId, assetId },
    });
  }
  async hasAssetBinding(sessionId: string, assetId: string): Promise<boolean> {
    const result = (await this.historyCommandGlobal({
      scopeId: "assets",
      requestId: `asset-binding-read:${randomUUID()}`,
      operation: "asset_has_binding",
      payload: { sessionId, assetId },
    })) as {
      bound?: boolean;
    };
    return result.bound === true;
  }
  async listBoundAssets(sessionId: string): Promise<RuntimeAsset[]> {
    const result = (await this.historyCommandGlobal({
      scopeId: "assets",
      requestId: `asset-bindings-list:${randomUUID()}`,
      operation: "asset_list_bindings",
      payload: { sessionId },
    })) as {
      items?: RuntimeAsset[];
    };
    return result.items ?? [];
  }
  async deleteAssetMetadata(assetId: string): Promise<void> {
    await this.historyCommandGlobal({
      scopeId: "assets",
      requestId: `asset-delete:${assetId}`,
      operation: "asset_delete",
      payload: { assetId },
    });
  }
  async deleteAssetBlob(assetId: string): Promise<void> {
    await this.historyCommandGlobal({
      scopeId: `asset:${assetId}`,
      requestId: `asset-blob-delete:${assetId}`,
      operation: "delete_blob",
      payload: { blobId: assetId },
    });
  }
  async readAssetBlob(assetId: string): Promise<Uint8Array> {
    const scopeId = `asset:${assetId}`;
    const manifest = (await this.historyCommandGlobal({
      scopeId,
      requestId: `asset-blob-manifest-read:${randomUUID()}`,
      operation: "get_blob_manifest",
      payload: { blobId: assetId },
    })) as {
      total?: number;
      size?: number;
      sha256?: string;
    };
    const total = Number(manifest.total);
    if (!Number.isSafeInteger(total) || total < 1 || total > 2048)
      throw new Error("Invalid runtime asset blob manifest.");
    const parts: Buffer[] = [];
    for (let index = 0; index < total; index++) {
      const chunk = (await this.historyCommandGlobal({
        scopeId,
        requestId: `asset-blob-chunk-read:${randomUUID()}`,
        operation: "get_blob_chunk",
        payload: { blobId: assetId, index },
      })) as {
        bytesHex?: string;
      };
      parts.push(Buffer.from(chunk.bytesHex ?? "", "hex"));
    }
    const bytes = Buffer.concat(parts);
    if (manifest.size !== undefined && bytes.length !== manifest.size)
      throw new Error("Runtime asset blob size mismatch.");
    if (
      manifest.sha256 &&
      createHash("sha256").update(bytes).digest("hex") !== manifest.sha256
    )
      throw new Error("Runtime asset blob digest mismatch.");
    return bytes;
  }
  async releaseForkAssets(sessionId: string): Promise<void> {
    await this.historyCommandGlobal({ scopeId: "assets", requestId: `fork-assets-release:${sessionId}:${randomUUID()}`,
      operation: "asset_release_bindings", payload: { sessionId } });
  }
  async copySessionBindings(sourceSessionId: string, targetSessionId: string): Promise<void> {
    await this.historyCommandGlobal({
      scopeId: "assets",
      requestId: `fork-assets:${targetSessionId}:${randomUUID()}`,
      operation: "asset_copy_bindings",
      payload: { sourceSessionId, targetSessionId },
    });
  }
  async purgeSessionBindings(sessionId: string): Promise<string[]> {
    const result = await this.historyCommandGlobal<{ deletedAssetIds: string[] }>({
      scopeId: "assets",
      requestId: `purge-assets:${sessionId}`,
      operation: "asset_purge_session",
      payload: { sessionId },
    });
    return result.deletedAssetIds;
  }
}

export const runtimeAssets = new RuntimeAssetRepository();
