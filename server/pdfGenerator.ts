import PDFDocument from 'pdfkit';
import type { InvoiceRecord } from '../src/shared/types.ts';
import { formatCompactNumber, formatDateIN, round2 } from '../src/shared/gst.ts';

function fmtMoney(n: number): string {
  const val = round2(Number(n) || 0);
  if (Number.isInteger(val)) return String(val);
  return val.toFixed(2);
}

function fmtDiscount(type: 'PERCENT' | 'FIXED', value: number): string {
  const v = round2(Number(value) || 0);
  if (v === 0) return '0';
  return type === 'PERCENT' ? `${v}%` : `${v}`;
}

export async function generateInvoicePdfBuffer(invoice: InvoiceRecord): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 0,
      bufferPages: true,
      info: {
        Title: `TAX INVOICE #${invoice.invoice_number ?? 'DRAFT'} - ${invoice.supplier_snapshot.business_name}`,
        Author: invoice.supplier_snapshot.business_name,
        Subject: `GST Tax Invoice for ${invoice.buyer_name}`,
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageW = 595.28;
    const pageH = 841.89;
    const marginX = 28;
    const contentW = pageW - marginX * 2; // 539.28 pt
    const borderColor = '#111111';
    const sup = invoice.supplier_snapshot;

    // 12-column product grid widths summing strictly to contentW (539.28)
    const cols = [
      { key: 'no', label: 'No.', w: 22, align: 'center' as const },
      { key: 'name', label: 'Name of the Item', w: 128.28, align: 'left' as const },
      { key: 'hsn', label: 'HSN', w: 50, align: 'center' as const },
      { key: 'gst', label: 'GST', w: 25, align: 'center' as const },
      { key: 'qty', label: 'Qty', w: 28, align: 'right' as const },
      { key: 'rate', label: 'Rate', w: 40, align: 'right' as const },
      { key: 'dis', label: 'Dis', w: 28, align: 'right' as const },
      { key: 'disRate', label: 'Dis Rate', w: 42, align: 'right' as const },
      { key: 'amount', label: 'Amount', w: 46, align: 'right' as const },
      { key: 'gstAmt', label: 'GST\nAmount', w: 44, align: 'right' as const },
      { key: 'unit', label: 'Unit', w: 32, align: 'center' as const },
      { key: 'final', label: 'Final\nAmount', w: 54, align: 'right' as const },
    ];

    const colX: number[] = [];
    let runningX = marginX;
    for (const c of cols) {
      colX.push(runningX);
      runningX += c.w;
    }

    const drawWatermark = () => {
      if (invoice.status === 'CANCELLED' || invoice.status === 'DRAFT') {
        doc.save();
        doc.rotate(-35, { origin: [pageW / 2, pageH / 2] });
        doc
          .font('Helvetica-Bold')
          .fontSize(64)
          .fillColor(invoice.status === 'CANCELLED' ? '#DC2626' : '#64748B')
          .opacity(0.14)
          .text(invoice.status, 0, pageH / 2 - 32, { width: pageW, align: 'center' });
        doc.restore();
        doc.opacity(1).fillColor('#000000');
      }
    };

    const drawSupplierAndHeader = (isContinuationPage: boolean): number => {
      let y = 22;

      // Supplier centered block above outer border (matches Solanki bill)
      doc.fillColor('#000000').font('Helvetica-Bold').fontSize(12);
      doc.text(sup.business_name.toUpperCase(), marginX, y, { width: contentW, align: 'center' });
      y += 15;

      doc.font('Helvetica').fontSize(9.5);
      doc.text(sup.subtitle || 'Suppliers: All types of Laboratory Chemicals, Glasswares', marginX, y, {
        width: contentW,
        align: 'center',
      });
      y += 13;

      doc.font('Helvetica').fontSize(9);
      doc.text(sup.address, marginX, y, { width: contentW, align: 'center' });
      y += 12;

      doc.text(`Phone: ${sup.phone}   Email: ${sup.email}`, marginX, y, {
        width: contentW,
        align: 'center',
      });
      y += 16;

      // TAX INVOICE Title box
      const titleH = 22;
      doc.lineWidth(0.9).strokeColor(borderColor).rect(marginX, y, contentW, titleH).stroke();
      doc.font('Helvetica-Bold').fontSize(14);
      const titleText = isContinuationPage ? 'TAX INVOICE (Continued)' : 'TAX INVOICE';
      doc.text(titleText, marginX, y + 4, {
        width: contentW,
        align: 'center',
        underline: true,
      });
      y += titleH;

      if (isContinuationPage) {
        // Compact continuation strip
        const stripH = 18;
        doc.lineWidth(0.75).rect(marginX, y, contentW, stripH).stroke();
        doc.font('Helvetica-Bold').fontSize(8.5);
        doc.text(
          `Buyer: ${invoice.buyer_name}   |   Bill No.: ${invoice.invoice_number ?? 'DRAFT'}   |   Date: ${formatDateIN(invoice.invoice_date)}`,
          marginX + 6,
          y + 5,
          { width: contentW - 12 }
        );
        return y + stripH;
      }

      // Upper 2-column Buyer / Order & Bank Details section
      const leftW = Math.round(contentW * 0.46); // ~248 pt
      const rightW = contentW - leftW; // ~291 pt
      const rightX = marginX + leftW;
      const rowH = 16;
      const totalHeaderH = rowH * 6; // 96 pt (6 rows on right side matching bill)

      // Outer box for upper section
      doc.lineWidth(0.75).strokeColor(borderColor).rect(marginX, y, contentW, totalHeaderH).stroke();
      // Vertical divider between left (Buyer) and right (Order/Bank)
      doc.moveTo(rightX, y).lineTo(rightX, y + totalHeaderH).stroke();

      // Left Column: Buyer Info (rows 1-5 height = 80pt) + Buyer GSTIN sub-row (row 6 = 16pt)
      const buyerBodyH = rowH * 5;
      doc.moveTo(marginX, y + buyerBodyH).lineTo(rightX, y + buyerBodyH).stroke();

      doc.font('Helvetica-Bold').fontSize(8.5).text('Buyer', marginX + 4, y + 3, { width: leftW - 8 });
      doc.font('Helvetica').fontSize(8.5).text('To,', marginX + 4, y + 14, { width: leftW - 8 });
      doc.font('Helvetica-Bold').fontSize(9).text(invoice.buyer_name || '-', marginX + 4, y + 26, {
        width: leftW - 8,
        ellipsis: true,
      });

      const addrLines: string[] = [];
      if (invoice.buyer_address) addrLines.push(invoice.buyer_address);
      const cityStatePin = [invoice.buyer_city, invoice.buyer_state, invoice.buyer_pin]
        .filter((s) => s && s.trim())
        .join(', ');
      if (cityStatePin) addrLines.push(cityStatePin);

      doc.font('Helvetica').fontSize(8.2).text(addrLines.join('\n'), marginX + 4, y + 38, {
        width: leftW - 8,
        height: 40,
        ellipsis: true,
      });

      // Buyer GSTIN row
      doc.font('Helvetica-Bold').fontSize(8.5).text(
        invoice.buyer_gstin ? `GSTIN: ${invoice.buyer_gstin}` : 'GSTIN: Unregistered / N.A.',
        marginX + 4,
        y + buyerBodyH + 4,
        { width: leftW - 8, align: 'center' }
      );

      // Right Column: 6 exact rows
      const rSub1 = 84; // label col
      const rSub2 = 96; // value col
      const rSub3 = 38; // Date label col
      const rSub4 = rightW - rSub1 - rSub2 - rSub3; // Date value col (~73pt)

      for (let r = 1; r < 6; r++) {
        doc.moveTo(rightX, y + r * rowH).lineTo(marginX + contentW, y + r * rowH).stroke();
      }

      // Vertical dividers for Rows 1..3 (Order, Delivery Challan, Bill No)
      doc.moveTo(rightX + rSub1, y).lineTo(rightX + rSub1, y + rowH * 3).stroke();
      doc.moveTo(rightX + rSub1 + rSub2, y).lineTo(rightX + rSub1 + rSub2, y + rowH * 3).stroke();
      doc
        .moveTo(rightX + rSub1 + rSub2 + rSub3, y)
        .lineTo(rightX + rSub1 + rSub2 + rSub3, y + rowH * 3)
        .stroke();

      // Row 1: Your Order No | val | Date: | val
      doc.font('Helvetica').fontSize(8.2);
      doc.text('Your Order No', rightX + 4, y + 4, { width: rSub1 - 6 });
      doc.text(invoice.order_no || '', rightX + rSub1 + 4, y + 4, { width: rSub2 - 6 });
      doc.text('Date:', rightX + rSub1 + rSub2 + 4, y + 4, { width: rSub3 - 6 });
      doc.text(formatDateIN(invoice.order_date), rightX + rSub1 + rSub2 + rSub3 + 3, y + 4, {
        width: rSub4 - 6,
        align: 'center',
      });

      // Row 2: Delivery Challan: | val | Date: | val
      const yR2 = y + rowH;
      doc.text('Delivery Challan:', rightX + 4, yR2 + 4, { width: rSub1 - 6 });
      doc.text(invoice.delivery_challan_no || '', rightX + rSub1 + 4, yR2 + 4, { width: rSub2 - 6 });
      doc.text('Date:', rightX + rSub1 + rSub2 + 4, yR2 + 4, { width: rSub3 - 6 });
      doc.text(formatDateIN(invoice.delivery_challan_date), rightX + rSub1 + rSub2 + rSub3 + 3, yR2 + 4, {
        width: rSub4 - 6,
        align: 'center',
      });

      // Row 3: Bill No.: | val | Date | val
      const yR3 = y + rowH * 2;
      doc.font('Helvetica').fontSize(8.2).text('Bill No.:', rightX + 4, yR3 + 4, { width: rSub1 - 6 });
      doc.font('Helvetica-Bold').fontSize(9.5).text(
        invoice.invoice_number != null ? String(invoice.invoice_number) : 'DRAFT',
        rightX + rSub1 + 2,
        yR3 + 3.5,
        { width: rSub2 - 4, align: 'center' }
      );
      doc.font('Helvetica-Bold').fontSize(8.2).text('Date', rightX + rSub1 + rSub2 + 4, yR3 + 4, {
        width: rSub3 - 6,
        align: 'center',
      });
      doc.font('Helvetica-Bold').fontSize(8.5).text(
        formatDateIN(invoice.invoice_date),
        rightX + rSub1 + rSub2 + rSub3 + 2,
        yR3 + 4,
        { width: rSub4 - 4, align: 'center' }
      );

      // Row 4: Bank Details: HDFC Bank Camp Branch
      const yR4 = y + rowH * 3;
      const bankHeader = sup.bank_branch?.toLowerCase().includes(sup.bank_name.toLowerCase())
        ? sup.bank_branch
        : `${sup.bank_name} ${sup.bank_branch}`.trim();
      doc.font('Helvetica').fontSize(8.5).text(`Bank Details: ${bankHeader}`, rightX + 4, yR4 + 4, {
        width: rightW - 8,
        align: 'center',
      });

      // Row 5: Current A/c No.
      const yR5 = y + rowH * 4;
      doc.font('Helvetica').fontSize(8.5).text(`Current A/c No. ${sup.bank_account_no}`, rightX + 4, yR5 + 4, {
        width: rightW - 8,
      });

      // Row 6: IFSC Code
      const yR6 = y + rowH * 5;
      doc.font('Helvetica-Bold').fontSize(8.5).text(`IFSC Code: ${sup.bank_ifsc}`, rightX + 4, yR6 + 4, {
        width: rightW - 8,
      });

      return y + totalHeaderH;
    };

    const drawTableHeader = (y: number): number => {
      const headerH = 26;
      doc.lineWidth(0.75).strokeColor(borderColor).rect(marginX, y, contentW, headerH).stroke();
      doc.font('Helvetica-Bold').fontSize(7.6).fillColor('#000000');
      for (let i = 0; i < cols.length; i++) {
        if (i > 0) {
          doc.moveTo(colX[i], y).lineTo(colX[i], y + headerH).stroke();
        }
        const c = cols[i];
        const isMultiline = c.label.includes('\n');
        doc.text(c.label, colX[i] + 2, y + (isMultiline ? 4 : 9), {
          width: c.w - 4,
          align: c.align,
        });
      }
      return y + headerH;
    };

    const drawItemRow = (y: number, rowH: number, item: InvoiceRecord['items'][number] | null) => {
      doc.lineWidth(0.6).strokeColor(borderColor).rect(marginX, y, contentW, rowH).stroke();
      for (let i = 1; i < cols.length; i++) {
        doc.moveTo(colX[i], y).lineTo(colX[i], y + rowH).stroke();
      }
      if (!item) return;

      doc.font('Helvetica-Bold').fontSize(7.8).fillColor('#000000');
      const padY = 4;
      doc.text(String(item.serial_no), colX[0] + 1, y + padY, { width: cols[0].w - 2, align: 'center' });
      doc.text(item.product_name, colX[1] + 3, y + padY, {
        width: cols[1].w - 6,
        align: 'left',
      });
      doc.font('Helvetica').fontSize(7.6);
      doc.text(item.hsn_code || '', colX[2] + 1, y + padY, { width: cols[2].w - 2, align: 'center' });
      doc.text(`${formatCompactNumber(item.gst_rate)}%`, colX[3] + 1, y + padY, {
        width: cols[3].w - 2,
        align: 'center',
      });
      doc.text(formatCompactNumber(item.quantity), colX[4] + 1, y + padY, {
        width: cols[4].w - 3,
        align: 'right',
      });
      doc.text(fmtMoney(item.rate), colX[5] + 1, y + padY, { width: cols[5].w - 3, align: 'right' });
      doc.text(fmtDiscount(item.discount_type, item.discount_value), colX[6] + 1, y + padY, {
        width: cols[6].w - 3,
        align: 'right',
      });
      doc.text(fmtMoney(item.discounted_rate), colX[7] + 1, y + padY, {
        width: cols[7].w - 3,
        align: 'right',
      });
      doc.font('Helvetica-Bold').fontSize(7.6);
      doc.text(fmtMoney(item.taxable_amount), colX[8] + 1, y + padY, {
        width: cols[8].w - 3,
        align: 'right',
      });
      doc.text(fmtMoney(item.gst_amount), colX[9] + 1, y + padY, {
        width: cols[9].w - 3,
        align: 'right',
      });
      doc.font('Helvetica').fontSize(7.6);
      doc.text(item.unit || '', colX[10] + 1, y + padY, { width: cols[10].w - 2, align: 'center' });
      doc.font('Helvetica-Bold').fontSize(7.8);
      doc.text(fmtMoney(item.final_amount), colX[11] + 1, y + padY, {
        width: cols[11].w - 3,
        align: 'right',
      });
    };

    // Start rendering Page 1
    drawWatermark();
    let y = drawSupplierAndHeader(false);
    y = drawTableHeader(y);

    const gstGroups = new Map<string, {
      hsn: string;
      rate: number;
      taxable: number;
      cgst: number;
      sgst: number;
      igst: number;
      totalTax: number;
    }>();
    for (const item of invoice.items || []) {
      const key = `${item.hsn_code || 'N.A.'}|${Number(item.gst_rate) || 0}`;
      const group = gstGroups.get(key) || {
        hsn: item.hsn_code || 'N.A.',
        rate: Number(item.gst_rate) || 0,
        taxable: 0,
        cgst: 0,
        sgst: 0,
        igst: 0,
        totalTax: 0,
      };
      group.taxable += Number(item.taxable_amount) || 0;
      group.cgst += Number(item.cgst_amount) || 0;
      group.sgst += Number(item.sgst_amount) || 0;
      group.igst += Number(item.igst_amount) || 0;
      group.totalTax += Number(item.gst_amount) || 0;
      gstGroups.set(key, group);
    }
    const gstSummaryRows = Array.from(gstGroups.values()).sort((a, b) =>
      a.hsn.localeCompare(b.hsn) || a.rate - b.rate
    );
    const gstSummaryHeight = 15 + 14 + (gstSummaryRows.length + 1) * 14 + 4;
    const footerBlockHeight = (invoice.tax_type === 'INTRA_STATE' ? 148 : 130) + gstSummaryHeight;
    const minRowH = 16;
    const maxBodyYWithFooter = pageH - 28 - footerBlockHeight;
    const maxBodyYWithoutFooter = pageH - 36;

    const items = invoice.items || [];
    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      doc.font('Helvetica-Bold').fontSize(7.8);
      const textHeight = doc.heightOfString(item.product_name || '', { width: cols[1].w - 6 });
      const rowH = Math.max(minRowH, Math.ceil(textHeight) + 8);
      const isLastItem = idx === items.length - 1;
      const limitY = isLastItem ? maxBodyYWithFooter : maxBodyYWithoutFooter;

      if (y + rowH > limitY) {
        doc.addPage();
        drawWatermark();
        y = drawSupplierAndHeader(true);
        y = drawTableHeader(y);
      }

      drawItemRow(y, rowH, item);
      y += rowH;
    }

    // Pad with empty gridded rows so the invoice resembles the printed Solanki Enterprises bill
    while (y + minRowH <= maxBodyYWithFooter - 18) {
      drawItemRow(y, minRowH, null);
      y += minRowH;
    }

    // Subtotal row aligned directly beneath Amount, GST Amount, and Final Amount
    const subRowH = 18;
    doc.lineWidth(0.8).strokeColor(borderColor).rect(marginX, y, contentW, subRowH).stroke();
    for (let i = 1; i < cols.length; i++) {
      doc.moveTo(colX[i], y).lineTo(colX[i], y + subRowH).stroke();
    }
    doc.font('Helvetica-Bold').fontSize(8.2).fillColor('#000000');
    doc.text(fmtMoney(invoice.total_taxable), colX[8] + 1, y + 5, { width: cols[8].w - 3, align: 'right' });
    doc.text(fmtMoney(invoice.total_gst), colX[9] + 1, y + 5, { width: cols[9].w - 3, align: 'right' });
    doc.text(fmtMoney(invoice.grand_total), colX[11] + 1, y + 5, { width: cols[11].w - 3, align: 'right' });
    y += subRowH;

    // Totals + Words summary rows (matching attached reference invoice)
    const amtColW = cols[11].w + cols[10].w; // 86pt right numeric column
    const wordsColW = contentW - amtColW;

    const drawTotalWordRow = (label: string, words: string, numericValue: number) => {
      const h = 17;
      doc.lineWidth(0.75).strokeColor(borderColor).rect(marginX, y, contentW, h).stroke();
      doc.moveTo(marginX + wordsColW, y).lineTo(marginX + wordsColW, y + h).stroke();
      doc.font('Helvetica-Bold').fontSize(8.2).fillColor('#000000');
      doc.text(`${label}: ${words}`, marginX + 4, y + 4.5, { width: wordsColW - 8, ellipsis: true });
      doc.text(fmtMoney(numericValue), marginX + wordsColW + 2, y + 4.5, {
        width: amtColW - 5,
        align: 'right',
      });
      y += h;
    };

    drawTotalWordRow('Total Amount With GST', invoice.amount_in_words, invoice.grand_total);
    if (invoice.tax_type === 'INTRA_STATE') {
      drawTotalWordRow('Total Amount of CGST', invoice.cgst_in_words, invoice.total_cgst);
      drawTotalWordRow('Total Amount of SGST', invoice.sgst_in_words, invoice.total_sgst);
    } else {
      drawTotalWordRow('Total Amount of IGST', invoice.igst_in_words, invoice.total_igst);
    }

    // HSN/SAC-wise GST summary, grouped by HSN and tax rate.
    const summaryTitleH = 15;
    const summaryHeaderH = 14;
    const summaryRowH = 14;
    const summaryCols = invoice.tax_type === 'INTRA_STATE'
      ? [
          { label: 'HSN/SAC', width: 75, align: 'left' as const },
          { label: 'Taxable Value', width: 85, align: 'right' as const },
          { label: 'CGST Rate', width: 50, align: 'right' as const },
          { label: 'CGST Amount', width: 75, align: 'right' as const },
          { label: 'SGST Rate', width: 50, align: 'right' as const },
          { label: 'SGST Amount', width: 75, align: 'right' as const },
          { label: 'Total Tax', width: 129.28, align: 'right' as const },
        ]
      : [
          { label: 'HSN/SAC', width: 85, align: 'left' as const },
          { label: 'Taxable Value', width: 105, align: 'right' as const },
          { label: 'IGST Rate', width: 75, align: 'right' as const },
          { label: 'IGST Amount', width: 105, align: 'right' as const },
          { label: 'Total Tax Amount', width: 114.28, align: 'right' as const },
        ];
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#000000');
    doc.text('HSN/SAC-wise GST Summary', marginX + 2, y + 2, { width: contentW - 4 });
    y += summaryTitleH;
    const drawSummaryRow = (values: string[], isHeader: boolean) => {
      const h = isHeader ? summaryHeaderH : summaryRowH;
      doc.lineWidth(0.6).strokeColor(borderColor).rect(marginX, y, contentW, h).stroke();
      let x = marginX;
      summaryCols.forEach((col, index) => {
        if (index > 0) doc.moveTo(x, y).lineTo(x, y + h).stroke();
        doc.font(isHeader ? 'Helvetica-Bold' : 'Helvetica').fontSize(isHeader ? 6.8 : 7.2);
        doc.text(values[index] || '', x + 2, y + 3.5, {
          width: col.width - 4,
          align: col.align,
          ellipsis: true,
        });
        x += col.width;
      });
      y += h;
    };
    drawSummaryRow(summaryCols.map((col) => col.label), true);
    for (const group of gstSummaryRows) {
      const values = invoice.tax_type === 'INTRA_STATE'
        ? [
            group.hsn,
            fmtMoney(round2(group.taxable)),
            `${formatCompactNumber(group.rate / 2)}%`,
            fmtMoney(round2(group.cgst)),
            `${formatCompactNumber(group.rate / 2)}%`,
            fmtMoney(round2(group.sgst)),
            fmtMoney(round2(group.totalTax)),
          ]
        : [
            group.hsn,
            fmtMoney(round2(group.taxable)),
            `${formatCompactNumber(group.rate)}%`,
            fmtMoney(round2(group.igst)),
            fmtMoney(round2(group.totalTax)),
          ];
      drawSummaryRow(values, false);
    }
    drawSummaryRow(
      invoice.tax_type === 'INTRA_STATE'
        ? ['Total', fmtMoney(invoice.total_taxable), '', fmtMoney(invoice.total_cgst), '', fmtMoney(invoice.total_sgst), fmtMoney(invoice.total_gst)]
        : ['Total', fmtMoney(invoice.total_taxable), '', fmtMoney(invoice.total_igst), fmtMoney(invoice.total_gst)],
      false
    );

    // GSTIN & PAN row
    const taxIdH = 18;
    doc.lineWidth(0.75).strokeColor(borderColor).rect(marginX, y, contentW, taxIdH).stroke();
    doc.font('Helvetica-Bold').fontSize(8.8).fillColor('#000000');
    doc.text(
      `GSTIN No.: ${sup.gstin}        Company's PAN No.: ${sup.pan}`,
      marginX + 6,
      y + 5,
      { width: contentW - 12 }
    );
    y += taxIdH;

    // Declaration & Signature Footer box
    const declH = 54;
    const declLeftW = Math.round(contentW * 0.56);
    const declRightW = contentW - declLeftW;
    doc.lineWidth(0.75).strokeColor(borderColor).rect(marginX, y, contentW, declH).stroke();
    doc.moveTo(marginX + declLeftW, y).lineTo(marginX + declLeftW, y + declH).stroke();

    doc.font('Helvetica-Bold').fontSize(7.5).text('Declaration:', marginX + 5, y + 5);
    doc.font('Helvetica').fontSize(7.4).text(
      sup.declaration ||
        'We hereby declare that this invoice shows the actual price of the goods described and all particulars are true and correct.',
      marginX + 5,
      y + 16,
      { width: declLeftW - 10, lineGap: 2 }
    );

    doc.font('Helvetica-Bold').fontSize(9.5).text(
      `For ${sup.business_name.toUpperCase()}`,
      marginX + declLeftW + 6,
      y + declH - 18,
      { width: declRightW - 12, align: 'center' }
    );

    doc.end();
  });
}
