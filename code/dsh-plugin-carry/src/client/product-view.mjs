// Pure client rules derived from the host's durable Carry view.
export const labels={completed:'已完成',failed:'未完成',killed:'已取消',interrupted:'已中断',stopped:'已停止',waiting:'等待用户决定'};
export const pendingQuestions=item=>(item?.questions??[]).filter(q=>q.answerRecordSeq===undefined);
export const activeQuestions=item=>['running','waiting','interrupted','stopped','failed'].includes(item?.status)?pendingQuestions(item):[];
export const canContinue=item=>item?.status==='interrupted'||item?.status==='stopped'||item?.status==='failed'&&!!item.request||item?.status==='waiting'&&!pendingQuestions(item).some(q=>!item.waitingFor||item.waitingFor.includes(q.id));
export const canCancel=item=>['waiting','interrupted','stopped'].includes(item?.status);
export const canClear=item=>['completed','killed'].includes(item?.status)||item?.status==='failed'&&!item.request;
export const statusLabel=item=>item.status==='waiting'&&canContinue(item)?(item.waitingFor?'本阶段答复已齐，待继续':'答复已齐，待继续'):labels[item.status]??item.phase??'进行中';

export function answerLine(questionId,text){
  if(typeof questionId!=='string'||!questionId||/\s/u.test(questionId)||typeof text!=='string'||!text.trim())throw new Error('请选择实际问题并填写答复');
  return '/carry-answer '+questionId+' '+text;
}
export const naturalReply={
  kind:'carry-natural-reply',target:'chat',
  match:event=>event.type==='plugin:carry/view'&&event.data?.kind==='input'&&typeof event.data.request?.instruction==='string'
    ?{id:event.data.commandId,role:'start'}:null,
  start(_context,{event}){return {seq:event.seq,time:event.time,commandId:event.data.commandId};},
  update:context=>context.state,
  buildViewNode({key,id,state,start}){
    if(!state)return null;
    return {key,id,kind:'carry-natural-reply',target:'chat',anchorSeq:state.seq,
      visibility:'visible',location:start?.location??{kind:'unresolved'},data:state};
  },
};
