import { readSheet } from 'read-excel-file/browser';
import { parseSpreadsheetFile } from './api.ts';

// The original register uses formatting for crossed-out entries. The verification
// sheet carries their explicit status, keyed by the consolidated Excel row number.
export function stockRowsFromSheets(main: any[][], verification: any[][] = []): Record<string, any>[] {
  const key = (v: unknown) => String(v ?? '').trim().toLowerCase();
  const columns = main[0]?.map(key) || [];
  const lookup = (row: any[], ...labels:string[]) => {
    const i = columns.findIndex(v => labels.includes(v));
    return i < 0 ? '' : row[i] ?? '';
  };
  if (!columns.includes('chemical name (as written)') || !columns.includes('rack position') || !columns.includes('stock quantity')) {
    throw new Error('Use the Complete Stock Register sheet with Chemical Name (As Written), Rack Position and Stock Quantity headers.');
  }
  const statuses = new Map<number,Set<string>>();
  const verifiedLocations = new Map<number,string[]>();
  const normalizedLocations = (value:string) => value.split(';').map(v=>v.trim().replace(/\s+/g,' ').toUpperCase()).sort().join(';');
  const vHeaders = verification[0]?.map(key) || [];
  const vRow = vHeaders.indexOf('consolidated excel row'), vStatus = vHeaders.indexOf('current status'), vLocation = vHeaders.indexOf('original rack location');
  if (vRow >= 0 && vStatus >= 0) {
    for (const row of verification.slice(1)) {
      const n = Number(row[vRow]), status = String(row[vStatus] ?? '').trim();
      if (!Number.isInteger(n) || !status) continue;
      if (!statuses.has(n)) statuses.set(n,new Set());
      statuses.get(n)!.add(status.toUpperCase());
      if(vLocation>=0) { if(!verifiedLocations.has(n)) verifiedLocations.set(n,[]); verifiedLocations.get(n)!.push(String(row[vLocation]??'')); }
    }
  }
  return main.slice(1).flatMap((row,i) => {
    if (!row.some(v => v != null && String(v).trim() !== '')) return [];
    const explicit = String(lookup(row,'status','current status')).trim();
    const mapped = statuses.get(i+2);
    const locations = verifiedLocations.get(i+2);
    if (locations && normalizedLocations(locations.join(';')) !== normalizedLocations(String(lookup(row,'rack position')))) throw new Error(`Rack locations no longer match the verification sheet at Excel row ${i+2}. Keep the original worksheet order and rack entries aligned.`);
    if (mapped && (mapped.size !== 1 || (explicit && !mapped.has(explicit.toUpperCase())))) throw new Error(`Conflicting status for Excel row ${i+2}. Verify the workbook.`);
    const status = explicit || [...(mapped ?? [])][0];
    if (!status) throw new Error(`Missing stock status at Excel row ${i+2}. Keep the HSN & GST Verification sheet intact, or add an explicit Status column (Active / Crossed Out).`);
    return [{
      name:lookup(row,'chemical name (as written)'),
      packing:lookup(row,'packing / weight','packing'),
      grade:lookup(row,'grade'),
      manufacturer:lookup(row,'manufacturer'),
      rack_positions:lookup(row,'rack position'),
      quantity:lookup(row,'stock quantity'),
      hsn_code:lookup(row,'hsn code'),
      gst_rate:lookup(row,'gst %','gst%'),
      reference_price:lookup(row,'reference price','reference price (inr)','price (inr)','price'),
      status,
    }];
  });
}
export async function parseStockWorkbook(file: File): Promise<Record<string, any>[]> {
  if (file.name.toLowerCase().endsWith('.csv')) {
    const rows = await parseSpreadsheetFile(file);
    if (!rows.length) throw new Error('No stock rows found.');
    const headers = Object.keys(rows[0]);
    return stockRowsFromSheets([headers,...rows.map(r=>headers.map(h=>r[h]))]);
  }
  const main = await readSheet(file);
  let verification: any[][] = [];
  try { verification = await readSheet(file,'HSN & GST Verification'); } catch { /* Explicit Status is required if this sheet is absent. */ }
  return stockRowsFromSheets(main,verification);
}
