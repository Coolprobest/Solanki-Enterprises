// One physical pack occupies one rack/number position. Preserve custom rack labels.
export interface RackPosition { rack: string; number: number }
export function parseRackPositions(value: unknown, quantity: number): RackPosition[] {
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100000) throw new Error('Stock quantity must be a positive whole number of packs (max 100,000).');
  const positions: RackPosition[] = [];
  const seen = new Set<string>();
  for (const segment of String(value ?? '').split(';')) {
    const match = segment.trim().match(/^(.+?)\s+(\d+)(?:\s+to\s+(\d+))?$/i);
    if (!match) throw new Error('Enter rack and pack numbers, e.g. C-1 1 to 5; C-2 10.');
    const rack = match[1].trim().replace(/\s+/g, ' ').toUpperCase();
    const start = Number(match[2]), end = Number(match[3] ?? match[2]);
    if (!rack || rack.length > 120 || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end - start + 1 > quantity || positions.length + end - start + 1 > quantity) throw new Error('Invalid rack number range or quantity mismatch.');
    for (let number = start; number <= end; number++) {
      const key = JSON.stringify([rack, number]);
      if (seen.has(key)) throw new Error('Duplicate rack position: ' + rack + ' ' + number);
      seen.add(key); positions.push({ rack, number });
    }
  }
  if (positions.length !== quantity) throw new Error('The number of rack positions must equal the stock quantity.');
  return positions;
}
export function rackRange(rack: string, start: number, quantity: number): string {
  return rack.trim() && Number.isSafeInteger(start) && start > 0 && Number.isSafeInteger(quantity) && quantity > 0
    ? rack.trim() + ' ' + start + (quantity > 1 ? ' to ' + (start + quantity - 1) : '') : '';
}
export function formatRackPositions(positions: RackPosition[]): string {
  const groups = new Map<string, Set<number>>();
  for (const p of positions) {
    if (!groups.has(p.rack)) groups.set(p.rack, new Set());
    groups.get(p.rack)!.add(p.number);
  }
  const ranges: string[] = [];
  for (const [rack, nums] of groups) {
    const sorted = [...nums].sort((a, b) => a-b);
    let start = sorted[0], end = start;
    for (const n of sorted.slice(1)) {
      if (n === end + 1) end = n;
      else { ranges.push(rackRange(rack, start, end-start+1)); start = end = n; }
    }
    if (start !== undefined) ranges.push(rackRange(rack, start, end-start+1));
  }
  return ranges.join('; ');
}
export function parseReferencePrice(value: unknown): { price: number | null; por: number } {
  const raw = String(value ?? '').trim();
  if (!raw) return {price:null, por:0};
  if (raw.toUpperCase() === 'POR') return {price:null, por:1};
  const price = Number(raw.replace(/,/g, '').replace(/^₹\s*/, ''));
  if (!Number.isFinite(price) || price < 0) throw new Error('Reference price must be a non-negative number, POR, or blank.');
  return {price:Math.round(price*100)/100, por:0};
}
export function stockRegisterKey(row: Record<string, any>): string {
  return JSON.stringify(['name','packing','grade','manufacturer','hsn_code','gst_rate'].map(k => String(row[k] ?? '').trim().replace(/\s+/g,' ').toUpperCase()));
}

/** Stable preferred-rack ordering, retaining FEFO ordering within each group. */
export function preferRack<T>(positions: T[], rack: string | null | undefined, key: (position: T) => string | null): T[] {
  const preferred = String(rack ?? '').trim().toUpperCase();
  return preferred ? [...positions.filter(p => key(p)?.toUpperCase() === preferred), ...positions.filter(p => key(p)?.toUpperCase() !== preferred)] : positions;
}
export function selectRackPositions(positions: RackPosition[], quantity: number, preferred?: string | null): RackPosition[] {
  return Number.isSafeInteger(quantity) && quantity > 0 ? preferRack(positions, preferred, p => p.rack).slice(0, quantity) : [];
}
