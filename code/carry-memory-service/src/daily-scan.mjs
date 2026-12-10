const MiB = 1024 * 1024;
export const dailyMinimum = 20 * MiB;
export const dailyMaximum = 30 * MiB;

export function localDay(ms) {
  const d = new Date(ms);
  return [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'),
    String(d.getDate()).padStart(2,'0')].join('-');
}

function remainingEstimate({session,position}) {
  // Compressed file size is not its decoded material size.
  return /\.zst(?:d)?$/i.test(session.locator) ? null
    : Math.max(0,session.bytes-(position?.byte??0));
}

// Consume authorized, discovered candidates. The caller supplies the last
// settled position and today's previously arranged volume. This function
// does not settle a source or persist a day: that belongs to the service.
export async function scanDaily({candidates, now = new Date(), since, alreadyScanned = 0, onPage}) {
  if (!Number.isSafeInteger(alreadyScanned) || alreadyScanned < 0 ||
      alreadyScanned > dailyMaximum) throw Error('Invalid daily scanned volume');
  const today = localDay(now);
  const days = new Map();
  const issues = [], pages = [];
  let scanned = alreadyScanned;
  for (const c of candidates) {
    const {session,position} = c;
    if (c.settledComplete && position?.size===session.bytes &&
        position.mtimeMs===session.mtimeMs) continue;
    // File modification time is a discovery/scheduling hint. Preserve native
    // record times in materials for the model's chronological understanding.
    const day = localDay(session.mtimeMs);
    if (since && day < since) continue;
    const priority = day > today ? today : day;
    if (!days.has(priority)) days.set(priority,[]);
    days.get(priority).push(c);
  }
  for (const day of [...days.keys()].sort().reverse()) {
    const pending = days.get(day).sort((a,b)=>b.session.mtimeMs-a.session.mtimeMs);
    while (pending.length && scanned < dailyMinimum) {
      const room = dailyMaximum-scanned;
      // Prefer a complete range known to fit, then an unknown-size compressed
      // source. Only split a known large source if needed within this date.
      let index = pending.findIndex(c=>{
        const n=remainingEstimate(c); return n!==null&&n<=room;
      });
      if(index<0)index=pending.findIndex(c=>remainingEstimate(c)===null);
      const [c] = pending.splice(Math.max(0,index),1);
      const start = c.position?.byte??0;
      try {
        const p=await c.reader.read(c.session,{position:c.position,maxBytes:room});
        const end=p.next?.byte??start;
        if(!Number.isSafeInteger(end)||end<start||end-start>room) {
          throw Error('Source returned an invalid scanned range');
        }
        if(end>start&&p.records.length){
          scanned+=end-start;
          const item = {candidate:c,page:p,day,scannedBytes:end-start};
          if (onPage) await onPage(item, today);
          else pages.push(item);
        }
        if(p.status!=='complete'&&p.status!=='more' || end===start&&p.status!=='complete'){
          issues.push({locator:c.session.locator,reason:p.status});
        }
      } catch(error) {
        issues.push({locator:c.session.locator,reason:String(error?.message??error)});
      }
    }
    if(scanned>=dailyMinimum)break;
  }
  return {day:today,scannedBytes:scanned,pages,issues,
    reachedMinimum:scanned>=dailyMinimum};
}