/**
 * TypeScript 值班台与纯 ESM 查错核心（src/shared/*.mjs）之间的桥接。
 * 核心逻辑只有一份，Node CLI/验收/服务端与浏览器值班台共用。
 */
export {
  createMapIndex,
  resolveStackWithIndex,
  evaluateBatch,
  evaluateReceipt,
  parsePublicReceipt,
  normalizeAuthorization,
  isAuthorized,
  formatVerdict,
  formatLocation,
  detectReleaseInText,
  parseStackFrames,
  normalizeSourcePath,
  scopeKey,
} from "../shared/lookup-core.mjs";

export type ReceiptVerdict =
  | {
      state: "locatable";
      receipt: Record<string, unknown>;
      scope: string;
      authorized: boolean;
      reason: string;
      lookup: unknown;
      ticketRecord?: unknown;
    }
  | {
      state: "missing-materials" | "unauthorized" | "invalid-receipt";
      receipt: Record<string, unknown> | null;
      scope: string | null;
      authorized: boolean;
      reason: string;
      lookup: unknown;
    };

export interface MapEntry {
  mapPath?: string;
  mapFileName?: string;
  chunkFile?: string;
  map: Record<string, unknown>;
}
