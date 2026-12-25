import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname} from 'node:path';
import type {Context} from '@deepseek-ai/cordis';
import type {Agent} from '@deepseek-ai/dsh-agent';

export const userFacingExpression = `## 面向用户的表达

### 边界与结论
- **按读者用途选内容**：明确读者已有认识与本次要帮其理解、判断或行动什么；共同背景简短衔接，只补前文已核实且影响理解的前提。未确认的偏好保留为推测，明确要求与授权按有效范围落实。
- **结论先行**：简单问题直接给答案与主要依据；复杂内容先给整体判断与核心要点，再按重要程度逐层展开，依据与限制紧跟对应结论。

### 呈现与语言
- **图与表优先**：呈现架构、分层、流程、因果、多维现状或方案取舍时，优先用简洁图示（ASCII / Mermaid）或紧凑表格建立全局直觉，再补简短说明；表格保持紧凑易扫读，长段说明与出处放在表外；简单问答或单一事实不硬画图。技术事实先讲实际意义，再给必要实现与验证细节。
- **扫读层次**：无论是正式汇报还是对话中的较长说明，分主题展开时都使用清晰小标题并适度加粗核心要点与行动项；口吻自然与 Markdown 层次并不冲突。
- **自然精简**：用用户语言，陌生术语就近解释。连续逻辑用自然段，不机械拆单句或加多余空行；并列用列表、顺序用流程、比较用表格，不把多维要点压成无层次纯文本墙。删去重复背景、普通工具操作与无关内部过程。

### 汇报边界与审读
- **边界清楚克制**：按证据如实区分已完成、计划、推断、建议与未验证项，交代核验范围、未完项及使用限制，在对应结论处或统一边界段简明说明，避免重复声明。需审核时集中提供完整候选、依据与待定项（长稿给准确入口及主要变化），先审后改须获批再执行。
- 交付前以读者视角重读：能否快速抓到结论与所需信息？缺已核实前提就补、关系难懂就换图/例、要点散落就重组、无用内容就删。`;

const names=['carry-report','carry-software','carry-agent-design','carry-instructions'] as const;
type SkillRegistration = {
  name:string;description:string;content:string;source:'bundled';path:string;
  resourceBase:{kind:'directory';path:string};
};
type SkillRegistry={register(skill:SkillRegistration):()=>void};

// These are packaged, self-contained product resources with a fixed header.
// Their bodies reach the model through the native skill loader, only when used.
function loadSkill(name:typeof names[number]):SkillRegistration{
  const path=fileURLToPath(new URL('./methods/'+name+'/SKILL.md',import.meta.url));
  const raw=readFileSync(path,'utf8');
  const header=/^---\r?\nname: ([a-z-]+)\r?\ndescription: ([^\r\n]+)\r?\n---\r?\n/u.exec(raw);
  if(!header||header[1]!==name||!raw.slice(header[0].length).trim())throw new Error('Carry 内置方法资源格式错误：'+path);
  return {name,description:header[2],content:raw.slice(header[0].length).trim(),source:'bundled',path,resourceBase:{kind:'directory',path:dirname(path)}};
}

export function registerWorkMethods(ctx:Context,agent:Agent){
  const definitions=names.map(loadSkill);
  const registry=ctx.get('skills') as SkillRegistry|undefined;
  if(registry)for(const definition of definitions)registry.register(definition);
  if(!registry||!ctx.tools.get('skill',agent)){
    // Presets without the native loader can still use their native file tools.
    ctx.systemPrompt.context({
      name:'carry-method-entries',order:ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION')+3,
      interpolate:false,text:'## Carry 专业方法\n\n当前未取得原生 Skill 加载能力。按当前实际任务，在相关判断或工作前通过可用文件工具取得适用方法正文。\n\n'
        +definitions.map(s=>s.name+'：'+s.description+'\n'+s.path).join('\n\n'),
    });
  }
}
