import { unzipSync, strFromU8 } from 'fflate';
import { Parser } from 'saxen';
import { posix } from 'node:path';

type Attrs = Record<string,string>;
function walkXml(xml:string, visit:(tag:string,attrs:Attrs,parent:string|undefined)=>void, close?:(tag:string)=>void) {
  const parser = new Parser();
  const stack:string[] = [];
  parser.on('openTag', (name:string, getAttrs:()=>Attrs) => {
    const tag=name.split(':').pop()!;
    visit(tag,getAttrs(),stack.at(-1));
    stack.push(tag);
  });
  parser.on('closeTag', (name:string) => {
    close?.(name.split(':').pop()!);
    stack.pop();
  });
  parser.on('error',(error:Error)=>{throw error;});
  parser.parse(xml);
}

function colNumber(letters:string):number {
  let n=0;
  for (const char of letters.toUpperCase()) n=n*26+char.charCodeAt(0)-64;
  return n;
}

/**
 * Read the current stock sheet's real font formatting from the Excel package.
 * Use the worksheet relationship rather than assuming sheet1.xml, and never
 * associate the verification worksheet's stale row numbers with live stock.
 */
export function stockWorkbookLayout(bytes:Uint8Array) {
  let inflated=0;
  const archive=unzipSync(bytes,{filter:file=>{
    inflated+=file.originalSize;
    if (inflated>100*1024*1024) throw new Error('The uncompressed workbook is too large.');
    return /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|styles\.xml|worksheets\/[^/]+\.xml)$/.test(file.name);
  }});
  const xml=(name:string)=>archive[name]?strFromU8(archive[name]):'';
  const sheets:{name:string;id:string}[]=[];
  walkXml(xml('xl/workbook.xml'),(tag,a)=>{
    if(tag==='sheet') sheets.push({name:a.name,id:a['r:id']||Object.entries(a).find(([key])=>key.endsWith(':id'))?.[1]||''});
  });
  const main=sheets.find(s=>s.name.trim().toLowerCase()==='complete stock register')||sheets[0];
  if(!main) throw new Error('No stock worksheet found in the Excel workbook.');
  let sheetPath='';
  walkXml(xml('xl/_rels/workbook.xml.rels'),(tag,a)=>{
    if(tag==='Relationship'&&a.Id===main.id&&a.Type?.endsWith('/worksheet')) {
      sheetPath=a.Target.startsWith('/')?a.Target.slice(1):posix.normalize(posix.join('xl',a.Target));
    }
  });
  if(!sheetPath||!xml(sheetPath))throw new Error('Could not locate the current stock worksheet.');

  const fontStrikes:boolean[]=[];
  const baseFonts:number[]=[];
  const cellFonts:number[]=[];
  const styleXml=xml('xl/styles.xml');
  let inFont=false;
  if(styleXml)walkXml(styleXml,(tag,a,parent)=>{
    if(tag==='font'&&parent==='fonts'){fontStrikes.push(false);inFont=true;}
    if(tag==='strike'&&inFont&&parent==='font')fontStrikes[fontStrikes.length-1]=!['0','false','off'].includes(String(a.val??'1').toLowerCase());
    if(tag==='xf'&&parent==='cellStyleXfs')baseFonts.push(Number(a.fontId??0));
    if(tag==='xf'&&parent==='cellXfs')cellFonts.push(a.fontId===undefined?(baseFonts[Number(a.xfId??0)]??0):Number(a.fontId));
  },tag=>{if(tag==='font')inFont=false;});
  const crossed=(style:number)=>fontStrikes[cellFonts[style]??0]===true;

  return {
    sheetName:main.name,
    crossedRowsForColumn(column:number):Set<number> {
      const rows=new Set<number>();
      const colStyles:{min:number;max:number;style:number}[]=[];
      let rowStyle:number|undefined;
      walkXml(xml(sheetPath),(tag,a,parent)=>{
        if(tag==='col'&&parent==='cols'&&a.style!==undefined)colStyles.push({min:Number(a.min),max:Number(a.max),style:Number(a.style)});
        if(tag==='row'&&parent==='sheetData')rowStyle=a.s===undefined?undefined:Number(a.s);
        if(tag!=='c'||parent!=='row')return;
        const ref=/^([A-Z]+)([0-9]+)$/i.exec(a.r||'');
        if(!ref||colNumber(ref[1])!==column)return;
        const style=a.s!==undefined?Number(a.s):rowStyle??colStyles.find(c=>column>=c.min&&column<=c.max)?.style??0;
        if(crossed(style))rows.add(Number(ref[2]));
      });
      return rows;
    },
  };
}
