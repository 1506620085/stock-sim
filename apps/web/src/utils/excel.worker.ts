import ExcelJS from "exceljs";
import { buildReplayExcelBlob, parseReplayExcelFile } from "../features/replay/tradeExcel";
import type { ExcelJob, ExcelResult } from "./excel";

async function processJob(job: ExcelJob) {
  switch (job.kind) {
    case "export":
      return buildReplayExcelBlob(job.options);
    case "import":
      return parseReplayExcelFile(job.file);
    case "ledger": {
      const book = new ExcelJS.Workbook();
      book.addWorksheet("资金流水").addRows(job.rows);
      return new Blob([await book.xlsx.writeBuffer()], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      });
    }
  }
}

self.onmessage = async ({ data }: MessageEvent<ExcelJob>) => {
  let result: ExcelResult;
  try {
    result = { value: await processJob(data) };
  } catch (error) {
    result = { error: error instanceof Error ? error.message : "无法处理 Excel 文件" };
  }
  self.postMessage(result);
};
