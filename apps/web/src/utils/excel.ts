import type { buildReplayExcelBlob, ReplayExcelPayload } from "../features/replay/tradeExcel";

type ReplayOptions = Parameters<typeof buildReplayExcelBlob>[0];
type LedgerRows = (string | number | null)[][];
export type ExcelJob =
  | { kind: "export"; options: ReplayOptions }
  | { kind: "import"; file: File }
  | { kind: "ledger"; rows: LedgerRows };

export type ExcelResult = { value: Blob | ReplayExcelPayload } | { error: string };

function run(job: Extract<ExcelJob, { kind: "import" }>): Promise<ReplayExcelPayload>;
function run(job: Exclude<ExcelJob, { kind: "import" }>): Promise<Blob>;
function run(job: ExcelJob): Promise<Blob | ReplayExcelPayload> {
  // One job per worker releases the workbook and its buffers as soon as processing ends.
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./excel.worker.ts", import.meta.url), { type: "module" });
    const fail = () => {
      worker.terminate();
      reject(new Error("Excel 处理失败，请重试"));
    };
    worker.onerror = fail;
    worker.onmessageerror = fail;
    worker.onmessage = ({ data }: MessageEvent<ExcelResult>) => {
      worker.terminate();
      if ("error" in data) reject(new Error(data.error));
      else resolve(data.value);
    };
    try {
      worker.postMessage(job);
    } catch {
      fail();
    }
  });
}

export const exportReplay = (options: ReplayOptions) => run({ kind: "export", options });
export const importReplay = (file: File) => run({ kind: "import", file });
export const exportLedger = (rows: LedgerRows) => run({ kind: "ledger", rows });

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function buildReplayExcelFilename(code: string, fullBackup: boolean) {
  const stamp = new Date().toISOString().slice(0, 10);
  return `复盘_${fullBackup ? "完整备份" : "可见记录"}_${code}_${stamp}.xlsx`;
}
