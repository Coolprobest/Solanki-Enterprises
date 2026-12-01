import type { CalculatedInvoiceItem, DiscountType, InvoiceItemInput, TaxType } from './types.ts';

export const INDIAN_STATES: Array<{ code: string; name: string }> = [
  { code: '01', name: 'Jammu & Kashmir' },
  { code: '02', name: 'Himachal Pradesh' },
  { code: '03', name: 'Punjab' },
  { code: '04', name: 'Chandigarh' },
  { code: '05', name: 'Uttarakhand' },
  { code: '06', name: 'Haryana' },
  { code: '07', name: 'Delhi' },
  { code: '08', name: 'Rajasthan' },
  { code: '09', name: 'Uttar Pradesh' },
  { code: '10', name: 'Bihar' },
  { code: '11', name: 'Sikkim' },
  { code: '12', name: 'Arunachal Pradesh' },
  { code: '13', name: 'Nagaland' },
  { code: '14', name: 'Manipur' },
  { code: '15', name: 'Mizoram' },
  { code: '16', name: 'Tripura' },
  { code: '17', name: 'Meghalaya' },
  { code: '18', name: 'Assam' },
  { code: '19', name: 'West Bengal' },
  { code: '20', name: 'Jharkhand' },
  { code: '21', name: 'Odisha' },
  { code: '22', name: 'Chhattisgarh' },
  { code: '23', name: 'Madhya Pradesh' },
  { code: '24', name: 'Gujarat' },
  { code: '26', name: 'Dadra & Nagar Haveli and Daman & Diu' },
  { code: '27', name: 'Maharashtra' },
  { code: '29', name: 'Karnataka' },
  { code: '30', name: 'Goa' },
  { code: '31', name: 'Lakshadweep' },
  { code: '32', name: 'Kerala' },
  { code: '33', name: 'Tamil Nadu' },
  { code: '34', name: 'Puducherry' },
  { code: '35', name: 'Andaman & Nicobar Islands' },
  { code: '36', name: 'Telangana' },
  { code: '37', name: 'Andhra Pradesh' },
  { code: '38', name: 'Ladakh' },
];

/** Preserve fractional stock and billing quantities to 6 decimal places. Monetary values use round2. */
export function roundQuantity(value: number): number {
  if (!Number.isFinite(value)) return value;
  return Math.round((value + Number.EPSILON) * 1_000_000) / 1_000_000;
}

export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function normalizeStateCode(state?: string | null, gstin?: string | null): string {
  const cleanGstin = (gstin || '').trim().toUpperCase();
  if (/^\d{2}[A-Z0-9]{13}$/.test(cleanGstin)) {
    return cleanGstin.slice(0, 2);
  }
  const cleanState = (state || '').trim().toLowerCase();
  if (!cleanState) return '';
  const match = INDIAN_STATES.find(
    (s) => s.name.toLowerCase() === cleanState || s.code === cleanState
  );
  return match ? match.code : cleanState;
}

export function determineTaxType(
  supplierState: string,
  buyerState?: string | null,
  buyerGstin?: string | null,
  supplierGstin?: string | null
): TaxType {
  const supCode = normalizeStateCode(supplierState || 'Maharashtra', supplierGstin) || '27';
  const buyCode = normalizeStateCode(buyerState, buyerGstin);
  if (!buyCode) return 'INTRA_STATE';
  return supCode === buyCode ? 'INTRA_STATE' : 'INTER_STATE';
}

export function calculateLineItem(
  input: InvoiceItemInput,
  serialNo: number,
  taxType: TaxType
): CalculatedInvoiceItem {
  const quantity = Math.max(0, Number(input.quantity) || 0);
  const rate = Math.max(0, Number(input.rate) || 0);
  const gstRate = Math.max(0, Number(input.gst_rate) || 0);
  const discountType: DiscountType = input.discount_type === 'FIXED' ? 'FIXED' : 'PERCENT';
  const rawDiscount = Math.max(0, Number(input.discount_value) || 0);

  let discountPerUnit = 0;
  if (discountType === 'PERCENT') {
    const cappedPct = Math.min(100, rawDiscount);
    discountPerUnit = round2((rate * cappedPct) / 100);
  } else {
    discountPerUnit = round2(Math.min(rate, rawDiscount));
  }

  const discountedRate = round2(Math.max(0, rate - discountPerUnit));
  const taxableAmount = round2(quantity * discountedRate);
  const gstAmount = round2((taxableAmount * gstRate) / 100);

  let cgstAmount = 0;
  let sgstAmount = 0;
  let igstAmount = 0;

  if (taxType === 'INTRA_STATE') {
    cgstAmount = round2(gstAmount / 2);
    sgstAmount = round2(gstAmount - cgstAmount);
  } else {
    igstAmount = gstAmount;
  }

  const finalAmount = round2(taxableAmount + gstAmount);

  return {
    product_id: input.product_id ?? null,
    product_name: (input.product_name || '').trim(),
    hsn_code: (input.hsn_code || '').trim(),
    gst_rate: gstRate,
    quantity,
    rate: round2(rate),
    discount_type: discountType,
    discount_value: round2(rawDiscount),
    unit: (input.unit || 'Lit').trim(),
    serial_no: serialNo,
    discount_per_unit: discountPerUnit,
    discounted_rate: discountedRate,
    taxable_amount: taxableAmount,
    gst_amount: gstAmount,
    cgst_amount: cgstAmount,
    sgst_amount: sgstAmount,
    igst_amount: igstAmount,
    final_amount: finalAmount,
  };
}

export function calculateInvoiceTotals(items: InvoiceItemInput[], taxType: TaxType) {
  const calculatedItems = items.map((item, idx) => calculateLineItem(item, idx + 1, taxType));
  const totalTaxable = round2(calculatedItems.reduce((sum, i) => sum + i.taxable_amount, 0));
  const totalGst = round2(calculatedItems.reduce((sum, i) => sum + i.gst_amount, 0));

  let totalCgst = 0;
  let totalSgst = 0;
  let totalIgst = 0;

  if (taxType === 'INTRA_STATE') {
    totalCgst = round2(calculatedItems.reduce((sum, i) => sum + i.cgst_amount, 0));
    totalSgst = round2(calculatedItems.reduce((sum, i) => sum + i.sgst_amount, 0));
  } else {
    totalIgst = round2(calculatedItems.reduce((sum, i) => sum + i.igst_amount, 0));
  }

  const grandTotal = round2(totalTaxable + totalGst);

  return {
    items: calculatedItems,
    total_taxable: totalTaxable,
    total_cgst: totalCgst,
    total_sgst: totalSgst,
    total_igst: totalIgst,
    total_gst: totalGst,
    grand_total: grandTotal,
    amount_in_words: formatIndianRupeesInWords(grandTotal),
    cgst_in_words: formatIndianRupeesInWords(totalCgst),
    sgst_in_words: formatIndianRupeesInWords(totalSgst),
    igst_in_words: formatIndianRupeesInWords(totalIgst),
  };
}

const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];

const TENS = [
  '',
  '',
  'Twenty',
  'Thirty',
  'Forty',
  'Fifty',
  'Sixty',
  'Seventy',
  'Eighty',
  'Ninety',
];

function twoDigitsToWords(n: number): string {
  if (n === 0) return '';
  if (n < 20) return ONES[n];
  const ten = Math.floor(n / 10);
  const one = n % 10;
  return one ? `${TENS[ten]} ${ONES[one]}` : TENS[ten];
}

function threeDigitsToWords(n: number): string {
  if (n === 0) return '';
  const hundred = Math.floor(n / 100);
  const rest = n % 100;
  const parts: string[] = [];
  if (hundred > 0) parts.push(`${ONES[hundred]} Hundred`);
  if (rest > 0) parts.push(twoDigitsToWords(rest));
  return parts.join(' ');
}

export function integerToIndianWords(num: number): string {
  const n = Math.floor(Math.abs(num));
  if (n === 0) return 'Zero';

  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const remainder = n % 1000;

  const parts: string[] = [];
  if (crore > 0) {
    parts.push(`${integerToIndianWords(crore)} Crore`);
  }
  if (lakh > 0) {
    parts.push(`${twoDigitsToWords(lakh)} Lakh`);
  }
  if (thousand > 0) {
    parts.push(`${twoDigitsToWords(thousand)} Thousand`);
  }
  if (remainder > 0) {
    parts.push(threeDigitsToWords(remainder));
  }

  return parts.join(' ').trim();
}

export function formatIndianRupeesInWords(amount: number): string {
  const rounded = round2(Math.max(0, amount));
  const rupees = Math.floor(rounded);
  const paise = Math.round((rounded - rupees) * 100);

  const rupeeWords = integerToIndianWords(rupees);
  if (paise > 0) {
    const paiseWords = twoDigitsToWords(paise);
    return `Rs. ${rupeeWords} and Paisa ${paiseWords} only`;
  }
  return `Rs. ${rupeeWords} only`;
}

export function formatINR(amount: number, showSymbol = true): string {
  const val = round2(Number(amount) || 0);
  const formatted = val.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return showSymbol ? `₹${formatted}` : formatted;
}

export function formatCompactNumber(amount: number): string {
  const val = round2(Number(amount) || 0);
  if (Number.isInteger(val)) {
    return val.toLocaleString('en-IN');
  }
  return val.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function getTodayIST(): string {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const year = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

export function formatDateIN(isoDate?: string | null): string {
  if (!isoDate) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate.trim());
  if (!match) return isoDate;
  return `${match[3]}-${match[2]}-${match[1]}`;
}

export function getFinancialYearRange(referenceDate?: string): {
  start: string;
  end: string;
  label: string;
} {
  const iso = referenceDate || getTodayIST();
  const [yStr, mStr] = iso.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const fyStartYear = month >= 4 ? year : year - 1;
  const fyEndYear = fyStartYear + 1;
  return {
    start: `${fyStartYear}-04-01`,
    end: `${fyEndYear}-03-31`,
    label: `FY ${fyStartYear}-${String(fyEndYear).slice(-2)}`,
  };
}
