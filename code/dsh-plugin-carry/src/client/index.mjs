import { createElement as h, useEffect, useState, useSyncExternalStore } from 'react';
import { Button, IconEyeOffOutlineRegular, IconPanelLeftOutlineRegular, StateDot, Tooltip, UserMessageBubble, MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives';
import styles, { cssText } from './workbench.module.css';
import { createChatDisplay } from './chat-display.mjs';
import { AssistantHistory } from './assistant-history.mjs';

import { labels,activeQuestions,canContinue,canCancel,canClear,statusLabel,answerLine,naturalReply } from './product-view.mjs';

export const inject = ['slots', 'uiConversation', 'uiWorkspace', 'sidebarRight', 'sidebarRightTabs', 'sessions', 'remote', 'remote.commands'];

const tab = 'carry-workbench';
const initialWorkbenchWidth = 300; // DSH rc5 RIGHTBAR_MIN.
const historyView = 'carry-history';
const empty = {};
const stateDots = { running: 'ongoing', completed: 'done', failed: 'error', killed: 'idle', interrupted: 'idle', stopped:'idle', waiting:'idle' };
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const taskPageSize = 25;
const defaultFilters = { query: '', status: '', date: '', limit: taskPageSize };

function matchesTaskGroup(item, { status, date }) {
  if (status && item.status !== status) return false;
  if (date) {
    const time = new Date(item.updatedAt);
    const local = [time.getFullYear(), time.getMonth() + 1, time.getDate()]
      .map(part => String(part).padStart(2, '0')).join('-');
    if (local !== date) return false;
  }
  return true;
}

function Status({ item, announce = false, compact = false }) {
  return h('span', { className: styles.status, ...(announce ? { role: 'status' } : {}) },
    h(StateDot, { state: stateDots[item.status], size: 10 }), item.status==='running'&&compact?'进行中':statusLabel(item),
  );
}

// 从真实命令事件生成可见的用户输入。该输入也让 DSH 退出空白欢迎页。
const carryInput = {
  kind: 'carry-input', target: 'chat',
  match: event => event.type === 'command/run' && event.data.name === 'carry'
    ? { id: event.data.commandId, role: 'start' } : null,
  start(_context, { event }) {
    return { seq: event.seq, time: event.time, text: '/' + event.data.name + (event.data.args ?? '') };
  },
  update: context => context.state,
  buildViewNode({ key, id, state, start }) {
    if (!state) return null;
    return {
      key, id, kind: 'carry-input', target: 'chat', anchorSeq: state.seq - 0.1,
      visibility: 'visible', location: start?.location ?? { kind: 'unresolved' }, data: state,
    };
  },
};

// DSH 将已收到的代码块正文随流传来。只提取协议约定的正文，保留转义字符。
function ResultText({ code }) {
  const start = /^\s*\{\s*"text"\s*:\s*"/u.exec(code);
  let value;
  if (start) {
    const prefix = /^(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*/u.exec(code.slice(start[0].length))[0];
    value = JSON.parse('"' + prefix + '"');
  } else {
    try { value = JSON.parse(code)?.text; } catch { /* 结构还未送全，等下一段。 */ }
  }
  return typeof value === 'string' && h('div', { className: styles.replyText }, value);
}

function Input({ node, sessionId, useCleared, useProjection, renderFactorySlot, loadCarryImage }) {
  const item = useProjection('carryView', entries => entries?.[node.id]);
  if (useCleared(sessionId, node.id)) return null;
  const attachments = (item?.content ?? []).flatMap(block => block.type === 'image'
    ? [{ type: 'image', image: { attachment: block.attachment } }]
    : block.type === 'file' ? [{ type: 'file', file: block.attachment }] : []);
  if (!attachments.length) return h(UserMessageBubble, { className: styles.userRow }, node.data.text);
  return h(UserMessageBubble, { className: styles.userRow }, renderFactorySlot('conversation.chat.user.content', {
    content: { text: node.data.text, attachments, extraBlocks: [] },
    facts: {}, loadImage: loadCarryImage(sessionId),
  }));
}

const markdownLabels={code:{copyLabel:'复制代码',copiedLabel:'已复制',toolbarLabels:{codeLabel:'代码',wrapLabel:'自动换行',unwrapLabel:'取消自动换行'}},footnotes:'脚注'};
function QuestionAnswer({question,origin,sendCommand}){
  const [text,setText]=useState('');
  const [sending,setSending]=useState(false);
  const [notice,setNotice]=useState('');
  async function submit(event){
    event.preventDefault();
    if(sending||!text.trim())return;
    setSending(true);setNotice('');
    try{
      await sendCommand(origin,answerLine(question.id,text));
      setNotice('命令已提交，答复保存以任务记录为准。若未保存，请查看原对话中的命令结果后重试。');
    }catch(error){setNotice('未确认命令受理，请查看实际状态后重试：'+String(error));}
    finally{setSending(false);}
  }
  return h('form',{className:styles.question,onSubmit:submit},
    h(MarkdownText,{text:question.question,streaming:false,omitHtml:true,labels:markdownLabels}),
    h('textarea',{className:styles.answerInput,'aria-label':'对该问题的答复',placeholder:'填写实际答复…',rows:3,
      value:text,onChange:event=>setText(event.target.value),disabled:sending}),
    h(Button,{size:'sm',variant:'outline',type:'submit',disabled:sending||!text.trim()},sending?'正在提交…':'提交答复'),
    notice&&h('p',{role:'status',className:styles.actionNotice},notice));
}

function TaskActions({item,origin,sendCommand,compact=false}){
  const [sending,setSending]=useState(false);
  const [notice,setNotice]=useState('');
  async function act(line){
    setSending(true);setNotice('');
    try{await sendCommand(origin,line);setNotice('');}
    catch(error){setNotice('未确认命令受理：'+String(error));}
    finally{setSending(false);}
  }
  const canStop=item.status==='running'&&!!item.request;
  if(!canStop&&!canContinue(item)&&!canCancel(item))return null;
  return h('div',{className:styles.taskLinks},
    canStop&&h(Button,{size:'sm',variant:'outline',disabled:sending,title:'停止委托，保留成果','aria-label':'停止委托',onClick:()=>act('/carry-stop '+item.commandId)},compact?'■':'停止'),
    canContinue(item)&&h(Button,{size:'sm',variant:'outline',disabled:sending,title:'继续委托','aria-label':'继续委托',onClick:()=>act('/carry-continue '+item.commandId)},compact?'▶':'继续'),
    canCancel(item)&&h(Button,{size:'sm',variant:'outline',disabled:sending,title:'取消委托','aria-label':'取消委托',onClick:()=>act('/carry-cancel '+item.commandId)},compact?'×':'取消委托'),
    notice&&h('span',{role:'status',className:styles.actionNotice},notice));
}
function CarryReply({commandId,node,sessionId,useProjection,openTask,openWorkbench,useMounted,useCleared,sendCommand}){
  const cleared=useCleared(sessionId,commandId);
  const item=useProjection('carryView',entries=>entries?.[commandId]);
  const mounted=useMounted();
  useEffect(()=>{
    if(mounted===sessionId&&item?.status==='running')openWorkbench(sessionId,true);
  },[mounted,item?.status,openWorkbench,sessionId]);
  if(cleared&&canClear(item))return h('span',{hidden:true,'data-carry-display-cleared':''});
  if(!item?.hasView)return h('p',{role:'status'},item?.receipt??node.outcome?.text??'正在取得 Carry 委托…');
  const questions=activeQuestions(item);
  return h('section',{className:styles.reply,'aria-label':'Carry 委托回复','data-carry-command':commandId},
    h('div',{className:styles.replyHeading},
      h('strong',{className:styles.replyName},'Carry'),h(Status,{item,announce:true})),
    questions.length>0&&h('section',{className:styles.questions,'aria-label':'待用户决定'},
      h('strong',null,'需要你决定 · '+questions.length),
      questions.map(q=>h(QuestionAnswer,{key:q.id,question:q,origin:sessionId,sendCommand}))),
    item.statusDetail&&h('p',{role:'status',className:styles.actionNotice},item.statusDetail),
    item.text&&h('div',{className:styles.replyMarkdown},
      item.status==='interrupted'&&item.deliverySource&&h('p',{className:styles.actionNotice},'已取得的实际成果，交付状态待确认'),
      item.status==='waiting'&&h('p',{className:styles.actionNotice},'已取得的部分成果'),
      h(MarkdownText,{text:item.text,streaming:false,omitHtml:true,labels:markdownLabels})),
    item.previousDelivery&&item.status!=='completed'&&h('details',null,
      h('summary',null,'上一次交付（供本次续作核对）'),
      h(MarkdownText,{text:item.previousDelivery.text,streaming:false,omitHtml:true,labels:markdownLabels})),
    item.workResult&&!item.deliverySource&&item.status!=='completed'&&h('details',null,
      h('summary',null,'已取得的执行阶段正文（尚未最终验收）'),
      h(MarkdownText,{text:item.workResult.text,streaming:false,omitHtml:true,labels:markdownLabels})),
    h(TaskActions,{item,origin:sessionId,sendCommand}),
    h('div',{className:styles.taskLinks},
      item.tasks.map(task=>h(Button,{key:task.id,size:'sm',variant:'outline',onClick:()=>openTask(sessionId,task)},'打开任务：'+task.title))));
}
function Command(props){return h(CarryReply,{...props,commandId:props.node.commandId});}
function NaturalReply(props){return h(CarryReply,{...props,commandId:props.node.data.commandId});}

function CarryArrival({ sessionId, useProjection, useMounted, revealCarry }) {
  const latest = useProjection('carryView', entries => Object.values(entries ?? empty)
    .reduce((current, item) => (!current || item.updatedAt > current.updatedAt ? item : current), undefined));
  const mounted = useMounted();
  const hasCarry = latest !== undefined;
  const running = latest?.status === 'running';
  useEffect(() => {
    if (hasCarry && mounted === sessionId) revealCarry(sessionId, running);
  }, [hasCarry, mounted, sessionId, running, revealCarry]);
  return null;
}

function PendingQuestionsNotice({sessionId,useProjection,sendCommand}){
  const roster=useProjection('carryView')??empty;
  const [expanded,setExpanded]=useState(false);
  const groups=Object.values(roster).flatMap(item=>{const questions=activeQuestions(item);return questions.length?[{item,questions}]:[];});
  const count=groups.reduce((n,group)=>n+group.questions.length,0);
  if(!count)return null;
  return h('section',{className:styles.pendingDock,'aria-label':'Carry 待决定事项'},
    h('div',{className:styles.taskLinks},
      h('span',{role:'status'},count+' 项工作需要你的决定'),
      h(Button,{size:'sm',variant:'outline','aria-expanded':expanded,onClick:()=>setExpanded(value=>!value)},expanded?'收起问题':'查看并答复')),
    expanded&&h('div',{className:styles.pendingBody},groups.map(({item,questions})=>h('section',{key:item.commandId},
      h('strong',null,item.title),questions.map(q=>h(QuestionAnswer,{key:q.id,question:q,origin:sessionId,sendCommand}))))));
}

function MemoryNotice({ sessionId, useProjection, continueMemory }) {
  const memory = useProjection('carryMemoryStatus');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState(false);
  if (!memory?.remaining) return null;
  async function resume() {
    setRunning(true);
    setError(false);
    try { await continueMemory(sessionId); }
    catch { setError(true); }
    finally { setRunning(false); }
  }
  return h('div', { className: styles.composerActions, role: 'status' },
    h('span', null, '还有未整理的记忆材料，可留到下次。'),
    h(Button, { size: 'sm', variant: 'outline', disabled: running, onClick: resume }, running ? '正在提交…' : '提交维护'),
    error && h('span', { role: 'alert' }, '维护未完成，请重试。'),
  );
}
function ComposerAction({ label, icon, disabled, onClick }) {
  const button = h(Button, {
    size: 'sm', variant: 'toolbar', className: styles.composerIconButton,
    'aria-label': label, icon, disabled, onClick,
  });
  // 原生禁用按钮由外层接收悬停，用户仍能识别灰色图标。
  return h(Tooltip, { label, side: 'top', delayMs: 400, portal: true },
    disabled ? h('span', { className: styles.disabledComposerAction }, button) : button);
}

function CarryControls({ sessionId, useProjection, useInput, openWorkbench, getDisplay, useCarryMode, setCarryMode, changeClaim }) {
  const task=useProjection('carryTaskOrigin');
  const input=useInput(state=>state);
  const enabled=useCarryMode(sessionId);
  const [modeError,setModeError]=useState('');
  const claimed=input?.claim?.name==='carry';
  const locked=!input||!['plain','claimed'].includes(input.phase)||!!input.claim&&!claimed;
  useEffect(()=>{
    if(task||!enabled||locked||claimed||input.draft.startsWith('/'))return;
    try{if(!changeClaim(sessionId,input,true))setModeError('Carry 模式未能接管输入，请重试');else setModeError('');}
    catch(error){setModeError(String(error));}
  },[task,enabled,locked,claimed,input?.draftRev,sessionId,changeClaim]);
  function toggleMode(){
    try{
      const next=!enabled&&!claimed;
      if((next&&!claimed||!next&&claimed)&&!changeClaim(sessionId,input,next))throw new Error('输入状态已变化，请重试');
      setCarryMode(sessionId,next);
      setModeError('');
    }catch(error){setModeError(String(error));}
  }
  const entries = useProjection('carryView') ?? empty;
  const display = getDisplay(sessionId);
  const cleared = useSyncExternalStore(display.subscribe, display.getSnapshot);
  const clearable = Object.values(entries).filter(item => canClear(item) && !cleared.has(item.commandId));
  const [saveError, setSaveError] = useState(false);
  if(task)return null;
  function clearDisplay() {
    try {
      display.set(clearable.map(item => item.commandId), true);
      setSaveError(false);
    } catch { setSaveError(true); }
  }
  return h('div', { className: styles.composerActions, 'data-carry-composer-actions': '' },
    h(Tooltip,{label:enabled||claimed?'切换为普通对话':'切换为 Carry 委托',side:'top',delayMs:400,portal:true},
      h(Button,{size:'sm',variant:'toolbar',disabled:locked,'aria-pressed':enabled||claimed,onClick:toggleMode},
        enabled||claimed?'Carry ▾':'普通 ▾')),
    modeError&&h('span',{role:'alert',title:modeError,className:styles.modeError},'模式未切换'),
    h(ComposerAction, {
      label: '工作台', icon: h(IconPanelLeftOutlineRegular, { size: 16, className: styles.workbenchIcon }),
      onClick: () => openWorkbench(sessionId),
    }),
    h(ComposerAction, {
      label: '清空显示', icon: h(IconEyeOffOutlineRegular, { size: 16 }),
      disabled: clearable.length === 0, onClick: clearDisplay,
    }),
    saveError && h('span', { role: 'alert' }, '无法保存显示状态'),
  );
}

function TaskHeader({ sessionId, useProjection, getTaskOrigin, openSession, useMounted, openWorkbench }) {
  const task = useProjection('carryTaskOrigin');
  const origin = task?.originId ?? getTaskOrigin(sessionId);
  const mounted = useMounted();
  useEffect(() => {
    if (origin && mounted === sessionId) openWorkbench(sessionId, true);
  }, [origin, sessionId, mounted, openWorkbench]);
  if (!origin) return null;
  return h('div', { className: styles.taskHeader },
    task?.title && h('span', { className: styles.taskHeaderTitle, title: task.title }, task.title),
    h(Button, { size: 'sm', variant: 'toolbar', onClick: () => openSession(origin) }, '← 返回助手'),
  );
}

function TaskCard({ task, item, current, open }) {
  const time = new Date(item.updatedAt);
  const ongoing = item.status === 'running' && task.phase === item.phase;
  const summary = ongoing ? task.phase : '最近阶段 · ' + task.phase.replace(/^正在/u, '');
  return h('button', {
    type: 'button', className: styles.taskCard, 'data-carry-task': task.id,
    'aria-current': current ? 'page' : undefined, onClick: open,
  },
  h('span', { className: styles.cardHeader },
    h('strong', { className: styles.cardTitle }, task.title),
    h('span', { className: styles.cardArrow, 'aria-hidden': true }, '›'),
  ),
  h('span',{className:styles.cardMeta},
    h('span', { className: styles.cardSummary, title: summary }, summary),
    h('time', { className: styles.cardTime, dateTime: time.toISOString(), title: '委托更新 · ' + time.toLocaleString() }, timeFormat.format(time))),
  );
}

function Workbench({ sessionId, useProjection, useOriginRoster, getTaskOrigin, openTask, taskFilters, continueTasks,openSession,sendCommand }) {
  const task = useProjection('carryTaskOrigin');
  const origin = task?.originId ?? getTaskOrigin(sessionId) ?? sessionId;
  const roster = useOriginRoster(origin, sessionId === origin, useProjection('carryView') ?? empty);

  return h(TaskList, { key: origin, sessionId, origin, roster, openTask, taskFilters, continueTasks,openSession,sendCommand });
}

function TaskList({ sessionId, origin, roster, openTask, taskFilters, continueTasks,openSession,sendCommand }) {
  const [filters, setFilters] = useState(() => taskFilters.get(origin) ?? defaultFilters);
  const [continuing, setContinuing] = useState(false);
  const [continueError, setContinueError] = useState(false);
  const [memoryNotice,setMemoryNotice]=useState('');
  const [memoryBusy,setMemoryBusy]=useState(false);
  async function memoryAction(line){setMemoryBusy(true);setMemoryNotice('');try{if(sessionId!==origin)openSession(origin);await sendCommand(origin,line);setMemoryNotice('命令已提交，请在原对话查看实际结果。');}catch(error){setMemoryNotice('未确认命令受理：'+String(error));}finally{setMemoryBusy(false);}}
  async function resume(target) {
    setContinuing(true);
    setContinueError(false);
    try { await continueTasks(origin, target); }
    catch { setContinueError(true); }
    finally { setContinuing(false); }
  }

  function setOptions(patch) {
    const next = { ...filters, limit: taskPageSize, ...patch };
    taskFilters.set(origin, next);
    setFilters(next);
  }

  const term = filters.query.trim().toLocaleLowerCase();
  const groups = Object.values(roster)
    .filter(item => matchesTaskGroup(item, filters))
    .flatMap(item => {
      const tasks = item.tasks.filter(task => !term || [task.title, task.phase, item.title, item.rawInput]
        .some(value => value?.toLocaleLowerCase().includes(term)));
      const interruptedMatch = (canContinue(item)||canCancel(item)||item.status==='running') && (!term || item.rawInput.toLocaleLowerCase().includes(term));
      return tasks.length || interruptedMatch ? [{ item, tasks }] : [];
    })
    .sort((a, b) => Number(b.item.status === 'running'||b.item.status==='waiting') - Number(a.item.status === 'running'||a.item.status==='waiting')
      || b.item.updatedAt - a.item.updatedAt);

  return h('section', {
    className: styles.sidebar, 'aria-label': 'Carry 工作台', 'data-carry-workbench': 'sidebar',
  },
  h('div',{className:styles.memoryControls},
    h(Button,{size:'sm',variant:'outline',disabled:memoryBusy,onClick:()=>memoryAction('/carry-memory-status')},'记忆状态'),
    h(Button,{size:'sm',variant:'outline',disabled:memoryBusy,onClick:()=>memoryAction('/carry-memory')},'维护'),
    Object.values(roster).some(item => item.status === 'interrupted'||item.status==='stopped') && h(Button, {
      size: 'sm', variant: 'outline', disabled: continuing, onClick: () => resume('all'),
    }, '继续全部'),
    memoryNotice&&h('span',{role:'status',className:styles.actionNotice},memoryNotice)),
  continueError && h('p', { role: 'alert' }, '无法继续任务，请重试。'),
  h('div', { className: styles.historyFilters },
    h('input', {
      type: 'search', 'aria-label': '搜索任务', placeholder: '搜索任务',
      value: filters.query, onChange: event => setOptions({ query: event.target.value }),
    }),
    h('select', {
      'aria-label': '委托状态', value: filters.status, onChange: event => setOptions({ status: event.target.value }),
    }, h('option', { value: '' }, '全部状态'), h('option', { value: 'running' }, '进行中'),
    Object.entries(labels).map(([value, label]) => h('option', { key: value, value }, label))),
    h('input', {
      type: 'date', 'aria-label': '委托更新日期', title: '委托更新日期',
      value: filters.date, onChange: event => setOptions({ date: event.target.value }),
    }),
  ),
  groups.length === 0 && h('p', { className: styles.empty },
    filters.query || filters.status || filters.date ? '没有匹配的任务。' : '当前会话还没有任务。'),
  groups.slice(0, filters.limit).map(({ item, tasks }) => h('section', { key: item.commandId, className: styles.group },
    h('div', { className: styles.groupHeading },
      h('h3', { className: styles.groupTitle, title:item.title }, item.title),
      h(Status, { item, compact: true }),
      h(TaskActions,{item,origin,sendCommand,compact:true}),
    ),
    activeQuestions(item).length>0&&h('div',{className:styles.taskLinks},
      h('span',{role:'status'},activeQuestions(item).length+' 项待决定'),
      sessionId!==origin&&h(Button,{size:'sm',variant:'outline',onClick:()=>openSession(origin)},'返回助手答复')),
    h('div', { className: styles.cardGrid }, tasks.map(task => h(TaskCard, {
      key: task.id, task, item, current: task.id === sessionId, open: () => openTask(origin, task),
    }))),
  )),
  groups.length > filters.limit && h(Button, {
    className: styles.more, size: 'sm', variant: 'outline',
    onClick: () => setOptions({ limit: filters.limit + taskPageSize }),
  }, '加载更多'),
  );
}

function HistoryView({ sessionId, useProjection, getTaskOrigin, useOriginRoster, retainChat, getDisplay, renderFactorySlot }) {
  const task = useProjection('carryTaskOrigin');
  const origin = task?.originId ?? getTaskOrigin(sessionId) ?? sessionId;
  const roster = useOriginRoster(origin, sessionId === origin, useProjection('carryView') ?? empty);
  return h('div', { className: styles.historyView, 'data-carry-history': '' },
    h(AssistantHistory, { key: origin, origin, roster, retainChat, display: getDisplay(origin), renderFactorySlot }),
  );
}

export function apply(ctx) {
  // DSH 0.2.2 的界面插件在 Cordis 效果中安装组件样式，卸载时一并回收。
  ctx.effect(() => {
    const style = document.createElement('style');
    style.setAttribute('data-carry-style', '');
    style.textContent = cssText;
    document.head.append(style);
    return () => style.remove();
  }, 'Carry 工作台样式');
  const { slots, uiConversation, uiWorkspace, sidebarRight, sidebarRightTabs, sessions } = ctx;
  const opened = new Set();
  let initializedWorkbenchWidth = false;
  const taskEntries = new Map();
  const modeListeners=new Set(),modeCache=new Map();
  const modeKey=id=>'carry:composer-mode:'+id;
  const modeOf=id=>{
    if(!id)return false;
    if(!modeCache.has(id)){let value=false;try{value=window.localStorage.getItem(modeKey(id))==='carry';}catch{}modeCache.set(id,value);}
    return modeCache.get(id);
  };
  const subscribeMode=listener=>{modeListeners.add(listener);return()=>modeListeners.delete(listener);};
  const useCarryMode=id=>useSyncExternalStore(subscribeMode,()=>modeOf(id));
  const setCarryMode=(id,enabled)=>{modeCache.set(id,enabled);try{window.localStorage.setItem(modeKey(id),enabled?'carry':'normal');}catch{}for(const listener of modeListeners)listener();};
  function changeClaim(id,input,enabled){
    const ref=sessions.retain(id,{source:'sidebarChat'});
    try{
      const actx=ref.binding.ctx;
      if(enabled){
        const claim={name:'carry',token:'/carry ',hint:'要委托的工作',attachments:true,
          async submit(args,_scope,attachments){
            const result=await ctx.remote.commands.execute(id,'/carry '+args,attachments);
            if(!result.ok)throw new Error(result.error?.message??'委托未确认受理');
            if(!result.value)return {kind:'error',text:'Carry 命令不可用'};
            return result.value.result.kind==='error'?result.value.result:{kind:'success'};
          }};
        return actx.bail(actx,'slash/input-begin-command',{claim,span:{start:0,end:0,draftRev:input.draftRev}})===true;
      }
      // The editor's detect coordinates represent a command chip as one atomic character.
      return actx.bail(actx,'slash/input-consume-token',{guard:{kind:'span',span:{start:0,end:1,draftRev:input.draftRev}}})===true;
    }finally{ref.release();}
  }

  const taskFilters = new Map();
  const chatDisplay = createChatDisplay(window);
  ctx.effect(() => chatDisplay.dispose, 'Carry 对话显示偏好');
  const getDisplay = chatDisplay.forSession;
  function useCleared(sessionId, commandId) {
    const display = getDisplay(sessionId);
    return useSyncExternalStore(display.subscribe, () => display.getSnapshot().has(commandId));
  }
  const openSession = id => uiWorkspace.openSession(id);
  const mounted = sidebarRight.mounted;
  const useMounted = () => useSyncExternalStore(mounted.subscribe, mounted.getSnapshot);
  const getTaskOrigin = id => taskEntries.get(id);
  const openWorkbench = (id, once) => {
    if (mounted.getSnapshot() !== id) return;
    if (once && opened.has(id)) return;
    opened.add(id);
    sidebarRight.openTab(tab);
    if (initializedWorkbenchWidth) return;

    // DSH 0.2.2 的公开接口未开放宽度。可用时调用原生拖动手柄使用的动作。
    const panels = ctx.get('layout')?.panels;
    if (typeof panels?.setRightbar !== 'function') return;
    panels.setRightbar(initialWorkbenchWidth);
    initializedWorkbenchWidth = true;
  };
  const revealCarry = (sessionId, running) => {
    // 欢迎页也有输入区。先激活原生对话的数据，使只有命令记录的会话进入正常界面。
    uiConversation.binding(sessionId).activate('chat');
    // 保留用户选中的视图，在工作台提供正在运行的任务入口。
    if (running) openWorkbench(sessionId, true);
  };
  const openTask = (origin, task) => {
    if(mounted.getSnapshot()===task.id)return;
    taskEntries.set(task.id,origin);
    uiWorkspace.openSession(task.modern?task.id:{childSessionId:task.id,parentSessionId:task.parentId,mode:'one-shot'});
  };
  function useOriginRoster(origin, own, local) {
    const [entries, setEntries] = useState(empty);
    useEffect(() => {
      if (own) return;
      // 主区域已经进入子会话时，工作台继续订阅原聊天的委托清单。
      const ref = sessions.retain(origin, { source: 'sidebarChat' });
      const observable = ref.binding.session.projections.faceOf('carryView');
      const update = () => {
        const snapshot = observable?.getSnapshot();
        setEntries(snapshot ?? empty);
      };
      update();
      const unsub = observable?.subscribe(update);
      return () => { unsub?.(); ref.release(); };
    }, [origin, own]);
    return own ? local : entries;
  }
  // DSH 的节点和标签注册随插件生命周期卸载。
  ctx.effect(()=>uiConversation.events.register(carryInput),'Carry 命令输入');
  ctx.effect(()=>uiConversation.events.register(naturalReply),'Carry 自然委托回复');
  ctx.effect(() => sidebarRightTabs.register({
    id: tab, kind: tab, title: () => '工作台',
  }), 'Carry 工作台类型');
  function register(name, identity, Component, inject) {
    ctx.effect(() => slots.inject(name, () => slots.register({
      name, ...identity, inject: () => inject,
    }, Component)), 'Carry ' + (identity.id ?? identity.key));
  }
  ctx.effect(() => slots.inject('conversation.chat.markdown.fence', () => slots.register({
    name: 'conversation.chat.markdown.fence', key: 'carry-result', id: 'carry-result-body',
  }, ResultText)), 'Carry 公开正文');
  const loadCarryImage = id => Object.assign(
    attachment => uiConversation.imageUrl(id, attachment),
    { peek: attachment => uiConversation.peekImageUrl(id, attachment) },
  );
  register('conversation.chat.node', { key: 'carry-input' }, Input, { useCleared, loadCarryImage });
  register('conversation.chat.commandview', { key: 'carry' }, Command, { openTask, openWorkbench, useMounted, useCleared,sendCommand });
  register('conversation.chat.node',{key:'carry-natural-reply'},NaturalReply,{openTask,openWorkbench,useMounted,useCleared,sendCommand});
  register('conversation.input.dock', { id: 'carry-arrival' }, CarryArrival, { useMounted, revealCarry });
  const retainChat = origin => {
    // 历史页与原会话共用 DSH 的 Chat 投影和分页。
    const ref = sessions.retain(origin, { source: 'sidebarChat' });
    const chat = uiConversation.binding(ref.binding).target('chat');
    const session = ref.binding.session;
    return {
      chat,
      // 复用 DSH 按原会话授权、缓存和释放附件 URL 的加载器。
      loadImage: Object.assign(
        attachment => uiConversation.imageUrl(origin, attachment),
        { peek: attachment => uiConversation.peekImageUrl(origin, attachment) },
      ),
      session: {
        subscribe: listener => session.subscribe(listener),
        getSnapshot: () => session.getSnapshot(),
        // 第 0 条日志是会话开头。由 DSH 分页补齐当前会话的全部历史。
        loadHistory: () => session.loadThrough(0),
        loadOlder: () => session.loadOlder(),
      },
      release: () => ref.release(),
    };
  };
  register('conversation.session.header.utilities', { id: 'carry-back' }, TaskHeader, {
    getTaskOrigin, openSession, useMounted, openWorkbench,
  });
  ctx.effect(()=>slots.inject('conversation.composer',()=>slots.register({
    name:'conversation.composer',priority:-20,
    select:owner=>taskEntries.has(owner.sessionId)?{origin:taskEntries.get(owner.sessionId)}:null,
  },({matched})=>h('div',{className:styles.readOnlyComposer},
    h('span',null,'Carry 工作会话 · 只读'),
    h(Button,{size:'sm',variant:'outline',onClick:()=>openSession(matched.origin)},'返回助手')))),'Carry 工作会话只读输入区');
  register('conversation.input.left', { id: 'carry-actions' }, CarryControls, { openWorkbench, getDisplay,useCarryMode,setCarryMode,changeClaim });
  async function sendCommand(origin,line){
    const ref=sessions.retain(origin,{source:'sidebarChat'});
    try{
      const result=await ctx.remote.commands.execute(origin,line,[]);
      if(!result.ok||!result.value)throw new Error(result.error?.message??'Carry 命令未确认受理');
      if(result.value.result.kind==='error')throw new Error(result.value.result.text??'Carry 命令执行失败');
    }finally{ref.release();}
  }
  const continueTasks=(origin,target)=>sendCommand(origin,'/carry-continue '+target);
  const continueMemory=origin=>sendCommand(origin,'/carry-memory');
  register('conversation.input.dock',{id:'carry-pending-questions'},PendingQuestionsNotice,{sendCommand});
  register('conversation.input.dock', { id: 'carry-memory-notice' }, MemoryNotice, { continueMemory });
  register('sidebar.right.pane.tab', { key: tab }, Workbench, { useOriginRoster, getTaskOrigin, openTask, taskFilters, continueTasks,openSession,sendCommand });
  register('conversation.view', { id: historyView, order: 20, label: () => 'Carry 会话历史' }, HistoryView, {
    useOriginRoster, getTaskOrigin, retainChat, getDisplay,
  });
}
