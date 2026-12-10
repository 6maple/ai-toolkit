import { atomicText } from './fs.mjs';

// Native DSH read windows truncate individual lines (default 2000 chars).
// Keep plain files unchanged unless needed. The wrapped form is reversible;
// its newline and continuation markers are presentation, not original text.
export const materialHeading='Carry readable material v1: "=" starts an original line; "+" continues that line without adding a character. Join continuation pieces in order.';
export function readableMaterial(text){
  const lines=text.split('\n');
  if(lines.every(line=>line.length<=1000)&&lines[0]!==materialHeading)return text;
  const out=[materialHeading];
  for(const line of lines){
    let start=0,first=true;
    do{
      let end=Math.min(line.length,start+1000);
      if(end<line.length&&/[\uD800-\uDBFF]/u.test(line[end-1]))end--;
      out.push((first?'=':'+')+line.slice(start,end));
      first=false;start=end;
    }while(start<line.length);
  }
  return out.join('\n');
}
export async function writeReadableMaterial(path,text){
  await atomicText(path,readableMaterial(text));
}
