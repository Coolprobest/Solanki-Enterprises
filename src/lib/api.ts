import { readSheet } from 'read-excel-file/browser';
import writeXlsxFile from 'write-excel-file/browser';

// Session token held strictly in JavaScript memory (never localStorage/sessionStorage)
let memoryAuthToken: string | null = null;
let onUnauthorizedCallback: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  memoryAuthToken = token;
}

export function getAuthToken(): string | null {
  return memoryAuthToken;
}

export function setUnauthorizedHandler(cb: (() => void) | null): void {
  onUnauthorizedCallback = cb;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  details?: any;

  constructor(message: string, status: number, code?: string, details?: any) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function apiRequest<T = any>(
  path: string,
  options: {
    method?: string;
    body?: any;
    headers?: Record<string, string>;
  } = {}
): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.headers || {}),
  };

  if (memoryAuthToken) {
    headers['Authorization'] = `Bearer ${memoryAuthToken}`;
  }

  let bodyStr: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    bodyStr = JSON.stringify(options.body);
  }

  const res = await fetch(`/api${path}`, {
    method: options.method || 'GET',
    headers,
    body: bodyStr,
  });

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();

  if (!res.ok) {
    if (res.status === 401 && memoryAuthToken && onUnauthorizedCallback) {
      memoryAuthToken = null;
      onUnauthorizedCallback();
    }
    const msg = typeof data === 'object' && data?.error ? data.error : `Request failed (${res.status})`;
    throw new ApiError(msg, res.status, typeof data === 'object' ? data?.code : undefined, data);
  }

  return data as T;
}

export async function downloadInvoicePdf(invoiceId: number, fallbackFilename?: string): Promise<void> {
  const headers: Record<string, string> = {};
  if (memoryAuthToken) {
    headers['Authorization'] = `Bearer ${memoryAuthToken}`;
  }

  const res = await fetch(`/api/invoices/${invoiceId}/pdf`, { headers });
  if (!res.ok) {
    let msg = 'Failed to download PDF.';
    try {
      const err = await res.json();
      if (err?.error) msg = err.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }

  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') || '';
  const match = /filename="([^"]+)"/.exec(disposition);
  const filename = match?.[1] || fallbackFilename || `Solanki_Tax_Invoice_${invoiceId}.pdf`;

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportRowsToExcel(
  rows: Record<string, any>[],
  filename: string,
  sheetName = 'Data'
): void {
  if (!rows || rows.length === 0) return;
  const headers = Object.keys(rows[0]);
  const sheetData: any[][] = [
    headers.map((h) => ({ value: h, fontWeight: 'bold' as const })),
    ...rows.map((r) =>
      headers.map((h) => {
        const v = r[h];
        if (typeof v === 'number' && Number.isFinite(v)) {
          return { type: Number, value: v };
        }
        return { type: String, value: v === null || v === undefined ? '' : String(v) };
      })
    ),
  ];

  void writeXlsxFile(sheetData, {
    sheet: sheetName.slice(0, 31),
  }).toFile(filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`);
}

function escapeCsvCell(val: any): string {
  const str = val === null || val === undefined ? '' : String(val);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportRowsToCsv(rows: Record<string, any>[], filename: string): void {
  if (!rows || rows.length === 0) return;
  const headers = Object.keys(rows[0]);
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((r) => headers.map((h) => escapeCsvCell(r[h])).join(',')),
  ];
  const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function parseCsvText(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell !== ''));
}

export async function parseSpreadsheetFile(file: File): Promise<Record<string, any>[]> {
  const lower = file.name.toLowerCase();
  let grid: any[][];

  if (lower.endsWith('.csv')) {
    const text = await file.text();
    grid = parseCsvText(text);
  } else {
    grid = await readSheet(file);
  }

  if (grid.length < 2) return [];
  const headers = grid[0].map((h) => String(h ?? '').trim());
  const out: Record<string, any>[] = [];

  for (let r = 1; r < grid.length; r++) {
    const line = grid[r];
    if (!line || line.every((cell) => cell === null || cell === undefined || String(cell).trim() === '')) {
      continue;
    }
    const obj: Record<string, any> = {};
    headers.forEach((h, idx) => {
      if (!h) return;
      const val = line[idx];
      if (val instanceof Date) {
        obj[h] = val.toISOString().slice(0, 10);
      } else {
        obj[h] = val === null || val === undefined ? '' : val;
      }
    });
    out.push(obj);
  }

  return out;
}
