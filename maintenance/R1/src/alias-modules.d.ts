declare module "@edition-hours" {
  interface EditionHoursRow {
    weekday: string;
    weekend?: string;
  }
  interface EditionHoursTable {
    release: "R1" | "R2";
    label: string;
    printedBatch: string;
    notice: string;
    stores: Record<string, EditionHoursRow>;
  }
  const table: EditionHoursTable;
  export default table;
}

declare module "@qr-codes" {
  export interface QrCodeArtifact {
    key: string;
    release: "R1" | "R2";
    entryKind: "root" | "directory" | "R1" | "R2";
    outletId: string | null;
    payload: string;
    svgDataUrl: string;
  }
  export const QR_CODES: QrCodeArtifact[];
  export const QR_BY_KEY: Record<string, QrCodeArtifact>;
}

declare module "@release/hours" {
  export function weekdayHours(outletId: string, injectFault?: boolean): string;
  export function weekendHours(outletId: string): string | undefined;
}
