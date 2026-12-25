import type { Session, SessionEvent } from '@deepseek-ai/dsh-session';
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store';

export function hasCarryWorkMarker(events:readonly SessionEvent[]):boolean {
  return events.some(event=>{
    const kind=pluginRecordOf(event)?.type;
    return kind==='plugin:carry/task-origin'||kind==='plugin:carry/memory-run';
  });
}

// Called after agent setup, when durable role markers already exist.
const workSessions=new WeakMap<Session,boolean>();
export function isCarryWorkSession(session:Session):boolean {
  let work=workSessions.get(session);
  if(work===undefined){
    work=hasCarryWorkMarker(session.snapshotEvents());
    workSessions.set(session,work);
  }
  return work;
}
export function isOriginalAssistant(session:Session):boolean {
  return !session.header.parentSession&&session.header.origin!=='subagent'&&!isCarryWorkSession(session);
}