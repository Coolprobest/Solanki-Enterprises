import { apiRequest, parseSpreadsheetFile } from './api.ts';
import { stockRowsFromSheets } from '../shared/stockWorkbookRows.ts';
export { stockRowsFromSheets } from '../shared/stockWorkbookRows.ts';

export async function parseStockWorkbook(file: File): Promise<Record<string, any>[]> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.csv')) {
    const rows = await parseSpreadsheetFile(file);
    if (!rows.length) throw new Error('No stock rows found.');
    const headers = Object.keys(rows[0]);
    return stockRowsFromSheets([headers,...rows.map(r=>headers.map(h=>r[h]))]);
  }
  if (!name.endsWith('.xlsx')) throw new Error('Save the stock workbook as an Excel .xlsx file before importing.');
  if (file.size > 6 * 1024 * 1024) throw new Error('Workbook is larger than 6 MB. Save a smaller .xlsx file.');
  // Read Excel on the offline local Node server rather than browser workers.
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const result = await apiRequest<{ rows: Record<string, any>[] }>('/products/import-master/preview', {
    method: 'POST', body: { workbook: btoa(binary) },
  });
  return result.rows;
}
