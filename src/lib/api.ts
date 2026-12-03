import { readSheet } from 'read-excel-file/browser';
import writeXlsxFile from 'write-excel-file/browser';
const AUTH_TOKEN_KEY = 'solanki-enterprises-auth-token';

export function getStoredAuthToken(): string | null {
  return localStorage.getItem(AUTH_TOKEN_KEY);
}

export function storeAuthToken(token: string): void {
  localStorage.setItem(AUTH_TOKEN_KEY, token);
}

export function clearStoredAuthToken(): void {
  localStorage.removeItem(AUTH_TOKEN_KEY);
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
  options: { method?: string; body?: any; headers?: Record<string, string> } = {}
): Promise<T> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const token = getStoredAuthToken();
  if (token && !headers.Authorization) headers.Authorization = `Bearer ${token}`;

  let response: Response;
  try {
    response = await fetch(`/api${path.startsWith('/') ? path : `/${path}`}`, {
      method: options.method || 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new ApiError('Cannot connect to the local billing server. Please ensure the application is running on this computer.', 0, 'LOCAL_SERVER_UNAVAILABLE');
  }

  const contentType = response.headers.get('content-type') || '';
  const payload = contentType.includes('application/json') ? await response.json().catch(() => ({})) : null;
  if (!response.ok) {
    if (response.status === 401 && path !== '/auth/login' && path !== '/auth/setup-admin') clearStoredAuthToken();
    throw new ApiError(payload?.error || `Request failed with status ${response.status}.`, response.status, payload?.code, payload?.details);
  }
  return payload as T;
}

export async function downloadInvoicePdf(invoiceId: number, fallbackFilename?: string): Promise<void> {
  const token = getStoredAuthToken();
  if (!token) throw new Error('Please sign in to download invoice PDFs.');
  let response: Response;
  try {
    response = await fetch(`/api/invoices/${invoiceId}/pdf`, { headers: { Authorization: `Bearer ${token}` } });
  } catch {
    throw new Error('Cannot connect to the local billing server.');
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload?.error || 'Failed to download PDF.');
  }
  const blob = await response.blob();
  const disposition = response.headers.get('content-disposition') || '';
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

export async function downloadInvoiceRevisionPdf(
  invoiceId: number,
  revisionId: number,
  fallbackFilename?: string
): Promise<void> {
  const token = getStoredAuthToken();
  if (!token) throw new Error('Please sign in to download invoice PDFs.');
  let response: Response;
  try {
    response = await fetch(`/api/invoices/${invoiceId}/revisions/${revisionId}/pdf`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    throw new Error('Cannot connect to the local billing server.');
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload?.error || 'Failed to download the previous invoice PDF.');
  }
  const blob = await response.blob();
  const disposition = response.headers.get('content-disposition') || '';
  const match = /filename="([^"]+)"/.exec(disposition);
  const filename = match?.[1] || fallbackFilename || `Solanki_Tax_Invoice_${invoiceId}_revision_${revisionId}.pdf`;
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

export async function parseSpreadsheetFile(file: File, headerRow = 0): Promise<Record<string, any>[]> {
  const lower = file.name.toLowerCase();
  let grid: any[][];

  if (lower.endsWith('.csv')) {
    const text = await file.text();
    grid = parseCsvText(text);
  } else {
    grid = await readSheet(file);
  }

  if (headerRow < 0 || headerRow >= grid.length - 1) return [];
  grid = grid.slice(headerRow);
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
