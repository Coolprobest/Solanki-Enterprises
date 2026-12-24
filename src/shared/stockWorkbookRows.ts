// The main stock worksheet is authoritative. Explicit status takes precedence;
// otherwise use its crossed-out product formatting, not a secondary sheet.
export function stockRowsFromSheets(main:any[][], crossedRows:ReadonlySet<number> = new Set()): Record<string, any>[] {
  const key = (v:unknown) => String(v??'').trim().toLowerCase();
  const columns = main[0]?.map(key)||[];
  const lookup = (row:any[], ...labels:string[])=>{
    const i=columns.findIndex(v=>labels.includes(v));
    return i<0?'':row[i]??'';
  };
  if(!columns.includes('chemical name (as written)')||!columns.includes('rack position')||!columns.includes('stock quantity'))
    throw new Error('Use the Complete Stock Register sheet with Chemical Name (As Written), Rack Position and Stock Quantity headers.');
  return main.slice(1).flatMap((row,i)=>{
    if(!row.some(v=>v!=null&&String(v).trim()!==''))return [];
    const explicit=String(lookup(row,'status','current status')).trim();
    return [{
      name:lookup(row,'chemical name (as written)'),
      packing:lookup(row,'packing / weight','packing'),
      grade:lookup(row,'grade'),
      manufacturer:lookup(row,'manufacturer'),
      rack_positions:lookup(row,'rack position'),
      quantity:lookup(row,'stock quantity'),
      hsn_code:lookup(row,'hsn code'),
      gst_rate:lookup(row,'gst %','gst%'),
      reference_price:lookup(row,'reference price','reference price (inr)','reference price (₹)','price (inr)','price'),
      status:explicit||(crossedRows.has(i+2)?'Crossed Out':'Active'),
    }];
  });
}
