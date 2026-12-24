import React, { useEffect, useMemo, useState } from 'react';
import { Upload, Download, X, AlertTriangle, CheckCircle2, Trash2 } from 'lucide-react';
import { exportRowsToExcel, parseSpreadsheetFile } from '../lib/api.ts';

export interface ImportColumnDef {
  key: string;
  label: string;
  required?: boolean;
  example: string;
}

interface ImportModalProps {
  open: boolean;
  title: string;
  description: string;
  columns: ImportColumnDef[];
  existingKeys: Set<string>;
  uniqueFieldKey: string;
  templateFilename: string;
  validateRow: (row: Record<string, any>, existingKeys: Set<string>, seenKeys: Set<string>) => string[];
  onCommit: (rows: Record<string, any>[]) => Promise<void>;
  onClose: () => void;
  headerRow?: number;
  previewLimit?: number;
  readRows?: (file:File) => Promise<Record<string, any>[]>;
  summarize?: (rows:Record<string, any>[]) => string;
  controls?: React.ReactNode;
  commitDisabled?: boolean;
  commitLabel?: string;
}

export const ImportModal: React.FC<ImportModalProps> = ({
  open,
  title,
  description,
  columns,
  existingKeys,
  uniqueFieldKey,
  templateFilename,
  validateRow,
  onCommit,
  onClose,
  headerRow = 0,
  previewLimit = 30,
  readRows, summarize, controls, commitDisabled, commitLabel,
}) => {
  const [rows, setRows] = useState<Record<string, any>[]>([]);
  const [fileName, setFileName] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [reading, setReading] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) { setRows([]); setFileName(''); setServerError(null); }
  }, [open]);
  const validationResults = useMemo(() => {
    const seen = new Set<string>();
    return rows.map((row) => {
      const errs = validateRow(row, existingKeys, seen);
      const uniqueVal = String(row[uniqueFieldKey] || '').trim().toLowerCase();
      if (uniqueVal) seen.add(uniqueVal);
      return errs;
    });
  }, [rows, existingKeys, uniqueFieldKey, validateRow]);

  const errorRowCount = validationResults.filter((e) => e.length > 0).length;

  if (!open) return null;

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setServerError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    setReading(true);
    try {
      setRows([]); setFileName('');
      const parsed = await (readRows ? readRows(file) : parseSpreadsheetFile(file, headerRow));
      // Map headers flexibly by column label or key
      const normalized = parsed.map((raw) => {
        const obj: Record<string, any> = {};
        for (const col of columns) {
          const val = raw[col.key] ?? raw[col.label] ?? raw[col.label.toLowerCase()] ?? '';
          obj[col.key] = val;
        }
        return obj;
      });
      setRows(normalized);
      setFileName(file.name);
    } catch (err: any) {
      setServerError(readRows ? err?.message || 'Could not read stock workbook.' : 'Could not read file. Upload a valid .xlsx or .csv spreadsheet.');
    } finally { setReading(false); }
    e.target.value = '';
  };

  const handleDownloadTemplate = () => {
    const sample: Record<string, any> = {};
    for (const col of columns) {
      sample[col.label] = col.example;
    }
    exportRowsToExcel([sample], templateFilename, 'Template');
  };

  const updateCell = (rowIdx: number, key: string, value: string) => {
    setRows((prev) => prev.map((r, i) => (i === rowIdx ? { ...r, [key]: value } : r)));
  };

  const removeRow = (rowIdx: number) => {
    setRows((prev) => prev.filter((_, i) => i !== rowIdx));
  };

  const handleCommit = async () => {
    if (rows.length === 0 || errorRowCount > 0 || reading || commitDisabled) return;
    setSubmitting(true);
    setServerError(null);
    try {
      await onCommit(rows);
      setRows([]);
      setFileName('');
      onClose();
    } catch (err: any) {
      setServerError(err?.message || 'Import failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div className="bg-white border border-slate-200 rounded-lg w-full max-w-5xl max-h-[90vh] flex flex-col">
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-slate-200">
          <div>
            <h3 className="text-base font-semibold text-slate-900">{title}</h3>
            <p className="text-xs text-slate-600 mt-0.5">{description}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={reading || submitting}
            className="text-slate-400 hover:text-slate-700 p-1"
            aria-label="Close import modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto flex-1 space-y-4">
          {controls}
          <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-md p-4">
            <div className="flex items-center gap-3">
              <label className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 cursor-pointer whitespace-nowrap">
                <Upload className="w-4 h-4" />
                {reading ? 'Reading workbook…' : 'Select Excel / CSV File'}
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleFile}
                  disabled={reading || submitting}
                  className="hidden"
                />
              </label>
              {fileName && (
                <span className="text-sm text-slate-700">
                  Loaded: <strong>{fileName}</strong> ({rows.length} rows)
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={handleDownloadTemplate}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Download Template (.xlsx)
            </button>
          </div>

          {serverError && (
            <div className="p-3 rounded-md bg-red-50 border border-red-200 text-sm text-red-700 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{serverError}</span>
            </div>
          )}

          {rows.length > 0 && (
            <>
              <div className="flex items-center justify-between text-xs">
                {errorRowCount > 0 ? (
                  <div className="flex items-center gap-1.5 text-red-700 font-medium">
                    <AlertTriangle className="w-4 h-4" />
                    <span>
                      {errorRowCount} of {rows.length} row(s) contain validation or duplicate errors. Edit cells directly or remove invalid rows before importing.
                    </span>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 text-emerald-700 font-medium">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>All {rows.length} row(s) passed validation and are ready to import.</span>
                  </div>
                )}
              </div>

              {summarize && <p className="font-medium text-xs">{summarize(rows)}</p>}
              {rows.length > previewLimit && <p className="text-xs text-slate-500">Showing up to {previewLimit} rows, with errors first. Validation covers all {rows.length} rows.</p>}
              <div className="border border-slate-200 rounded-md overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="py-2 px-2 text-left w-10">#</th>
                      {columns.map((c) => (
                        <th key={c.key} className="py-2 px-2 text-left whitespace-nowrap">
                          {c.label}
                          {c.required && <span className="text-red-600 ml-0.5">*</span>}
                        </th>
                      ))}
                      <th className="py-2 px-2 text-left">Validation</th>
                      <th className="py-2 px-2 w-10"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {rows.map((row, idx) => ({row, idx})).sort((a,b) => Number(validationResults[b.idx].length > 0) - Number(validationResults[a.idx].length > 0)).slice(0, previewLimit).map(({row, idx}) => {
                      const errs = validationResults[idx];
                      const hasErr = errs.length > 0;
                      return (
                        <tr key={idx} className={hasErr ? 'bg-red-50/50' : 'bg-white'}>
                          <td className="py-1.5 px-2 font-mono text-slate-500">{idx + 1}</td>
                          {columns.map((c) => (
                            <td key={c.key} className="py-1 px-1.5">
                              <input
                                type="text"
                                value={String(row[c.key] ?? '')}
                                onChange={(e) => updateCell(idx, c.key, e.target.value)}
                                className="w-full min-w-[90px] px-2 py-1 text-xs border border-slate-200 rounded bg-white focus:outline-none focus:border-blue-600"
                              />
                            </td>
                          ))}
                          <td className="py-1.5 px-2 min-w-[180px]">
                            {hasErr ? (
                              <span className="text-red-700 font-medium">{errs.join(' ')}</span>
                            ) : (
                              <span className="text-emerald-700">Valid</span>
                            )}
                          </td>
                          <td className="py-1.5 px-2 text-right">
                            <button
                              type="button"
                              onClick={() => removeRow(idx)}
                              className="text-slate-400 hover:text-red-600 p-1"
                              title="Remove row"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-200 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={reading || submitting}
            className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={rows.length === 0 || errorRowCount > 0 || reading || submitting || commitDisabled}
            onClick={handleCommit}
            className="px-4 py-2 text-sm font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
          >
            {submitting ? 'Importing...' : commitLabel || `Import ${rows.length} Record${rows.length === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>
    </div>
  );
};
