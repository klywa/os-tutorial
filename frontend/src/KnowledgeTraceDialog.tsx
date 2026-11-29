import {useState} from 'react';
import {createPortal} from 'react-dom';
import {TemplateDialog} from './TemplateEditor';
import type {KnowledgeTraceStage} from './knowledgeNoteBundle';

function display(value:unknown){
 return typeof value==='string'?value:JSON.stringify(value,null,2)??'无记录';
}

function record(value:unknown):Record<string,unknown>{
 return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
}

type PromptSection={level:number;title:string;lines:string[];children:PromptSection[]};

function splitPrompt(prompt:string){
 const root:PromptSection={level:0,title:'',lines:[],children:[]};
 const parents=[root];
 let fence='';
 for(const line of prompt.split(/\r?\n/)){
  const marker=line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
  if(fence){
   if(marker&&marker[1][0]===fence[0]&&marker[1].length>=fence.length&&!marker[2].trim())fence='';
  }else if(marker){
   fence=marker[1];
  }else{
   const heading=line.match(/^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/);
   if(heading){
    const section:PromptSection={level:heading[1].length,title:heading[2].replace(/\s+#+$/,'').trim(),lines:[],children:[]};
    while(parents[parents.length-1].level>=section.level)parents.pop();
    parents[parents.length-1].children.push(section);
    parents.push(section);
    continue;
   }
  }
  parents[parents.length-1].lines.push(line);
 }
 return root;
}

function PromptSectionContent({section}:{section:PromptSection}){
 const body=section.lines.join('\n').replace(/^\n+|\n+$/g,'');
 return <>
  {body&&<pre>{body}</pre>}
  {section.children.map((child,index)=><details key={index}>
   <summary>{child.title}</summary>
   <PromptSectionContent section={child}/>
  </details>)}
 </>;
}

export function PromptSections({prompt}:{prompt:string}){
 return <PromptSectionContent section={splitPrompt(prompt)}/>;
}

function OriginalPrompt({prompt}:{prompt:string}){
 const [open,setOpen]=useState(false);
 return <details onToggle={event=>setOpen(event.currentTarget.open)}>
  <summary>原始输入提示词</summary>
  {open&&<PromptSections prompt={prompt}/>}
 </details>;
}

function RawOutput({value}:{value:unknown}){
 const [open,setOpen]=useState(false);
 return <details onToggle={event=>setOpen(event.currentTarget.open)}>
  <summary>处理记录</summary>
  {open&&<pre>{display(value)}</pre>}
 </details>;
}

function formatTime(seconds:number){
 const total=Math.floor(seconds);
 return `${Math.floor(total/60)}:${String(total%60).padStart(2,'0')}`;
}

function EvidenceItems({entries}:{entries:Record<string,unknown>[]}){
 return <ol className="template-trace-items" aria-label="来源证据">{entries.map((entry,index)=>{
  const {source,start,end,text}=entry;
  const first=entry.first??entry.paragraph_start,last=entry.last??entry.paragraph_end;
  const video=typeof source==='string'&&source.match(/^(BV[a-zA-Z0-9]+):p(\d+)$/);
  const timed=typeof start==='number'&&typeof end==='number';
  return <li key={index}>
   {video&&timed?<a href={'https://www.bilibili.com/video/'+video[1]+'/?p='+video[2]+'&t='+Math.floor(start)} target="_blank" rel="noreferrer">{source as string}</a>:
    typeof source==='string'&&source}
   {typeof first==='number'&&typeof last==='number'&&' · 第 '+(first===last?first:first+'–'+last)+' 段'}
   {timed&&' · '+formatTime(start)+'–'+formatTime(end)}
   {typeof text==='string'&&<p className="knowledge-trace-text">{text}</p>}
  </li>;
 })}</ol>;
}

export function WorkflowStageSummary({stage}:{stage:KnowledgeTraceStage}){
 const input=record(stage.input),output=record(stage.output),field=record(output.field??input.field);
 const context=[field.section,field.key].flatMap(part=>Array.isArray(part)?part:[part]).filter(part=>typeof part==='string').join(' / ');
 const claims=Array.isArray(output.claims)?output.claims:[];
 const evidence=(Array.isArray(output.evidence)&&stage.label!=='逐字段更新'?output.evidence:
  claims.flatMap(claim=>Array.isArray(record(claim).evidence)?record(claim).evidence as unknown[]:[])).map(record);
 const source=output.source??input.source??input.url;
 const result=output.decision??output.reason;
 const value=typeof output.value==='string'?output.value:typeof output.description==='string'?output.description:typeof stage.output==='string'?stage.output:undefined;
 const quotes=stage.label!=='逐字段更新'&&Array.isArray(output.quotes)?output.quotes.map(record):[];
 const groups=Array.isArray(output.evidence_groups)?output.evidence_groups.map(record):[];
 return <>
  <dl>
   {typeof source==='string'&&<div><dt>来源</dt><dd>{source}</dd></div>}
   {typeof output.cached==='boolean'&&<div><dt>文字稿</dt><dd>{output.cached?'复用已有文字稿':'本次采集'}</dd></div>}
   {context&&<div><dt>段落</dt><dd>{context}</dd></div>}
   {typeof result==='string'&&<div><dt>处理结果</dt><dd>{result}</dd></div>}
   {value&&<div><dt>正文</dt><dd className="knowledge-trace-text">{value}</dd></div>}
  </dl>
  {!!evidence.length&&<EvidenceItems entries={evidence}/>}
  {groups.map(({label,evidence},index)=>typeof label==='string'&&Array.isArray(evidence)&&
   <details key={index}><summary>{label}</summary><EvidenceItems entries={evidence.map(record)}/></details>)}
  {!!quotes.length&&<ul className="template-trace-items" aria-label="卡牌引文">{quotes.map(({name,text,attribute},index)=>
   <li key={index}><strong>{typeof name==='string'&&name}</strong>{typeof text==='string'&&<p className="knowledge-trace-text">{typeof attribute==='string'&&attribute+'：'}{text}</p>}</li>
  )}</ul>}
 </>;
}

export function KnowledgeTraceDialog({title,stages,onClose,edited=false,manual=false}:{title:string;stages:KnowledgeTraceStage[];onClose:()=>void;edited?:boolean;manual?:boolean}){
 return createPortal(<TemplateDialog title="段落溯源" wide className="template-trace-dialog knowledge-trace-dialog" onClose={onClose}>
  <div className="template-form template-trace">
   <strong>{title}</strong>
   {edited&&<p role="status">此段正文已编辑。以下为原始生成记录。</p>}
   {manual&&<p role="status">此段为手工新增。</p>}
   {!manual&&!stages.length&&<p>没有找到本段的生成记录。</p>}
   <section className="template-trace-stages" aria-label="生成阶段">
    {stages.map((stage,index)=><section className="knowledge-trace-stage" key={index}>
     <h4>{stage.label}</h4>
     <WorkflowStageSummary stage={stage}/>
     {stage.prompt!==undefined&&<OriginalPrompt prompt={stage.prompt}/>}
     {typeof stage.output!=='string'&&<RawOutput value={stage.output}/>}
    </section>)}
   </section>
  </div>
 </TemplateDialog>,document.body);
}
