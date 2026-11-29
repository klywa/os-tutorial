import {ProposalOverlay} from './Proposals';
import {useState,useMemo,type ReactNode,type ElementType} from 'react';
import Markdown from './EntityMarkdown';
import type {KnowledgeDocument,KnowledgeNode,Note} from './types';
import {copyEntry,sectionClipboard} from './jsonDocument';
import {NodeActions,InlineReviewEditor,useReview} from './NoteReview';
import {lineupReadingFields,otherReadingFields,playerReadingFields} from './readingFields';

export function CopyButton({text,label,children,className=''}:{text:string|(()=>string);label:string;children?:ReactNode;className?:string}){
 const [state,setState]=useState('');
 async function copy(){try{await navigator.clipboard.writeText(typeof text==='function'?text():text);setState('已复制');}catch{setState('复制失败，请检查剪贴板权限');}}
 return <><button type="button" className={'copy-control '+className} aria-label={label} title={label} onClick={()=>void copy()}>{children??'复制'}</button>{state&&<span className="copy-result" role="status">{state}</span>}</>;
}

function CopyHeading({node,body,children,interactive=true}:{node:Extract<KnowledgeNode,{type:'heading'}>;body:KnowledgeDocument;children:ReactNode;interactive?:boolean}){
 const Tag=('h'+node.level) as ElementType;const text=()=>sectionClipboard(body,node.id);const [state,setState]=useState('');
 async function copy(){try{await navigator.clipboard.writeText(typeof text==='function'?text():text);setState('已复制');}catch{setState('复制失败，请检查剪贴板权限');}}
 return <Tag className={'json-h'+node.level} onClick={(event:React.MouseEvent)=>{if(!(event.target as HTMLElement).closest('button,a,input,textarea'))void copy();}}>{children} <CopyButton text={text} label={'复制分段：'+node.title}>⧉</CopyButton>{interactive&&<NodeActions node={node}/>}{state&&<span className="copy-result" role="status">{state}</span>}</Tag>;
}

function localNoteBasename(href:string){
 if(!/^(?![a-z][a-z\d+.-]*:|\/\/).*\.(?:md|json)(?:[#?].*)?$/i.test(href))return undefined;
 const file=href.split(/[?#]/,1)[0].split('/').at(-1)!;
 try{return decodeURIComponent(file);}catch{return file;}
}

type Paragraph=Extract<KnowledgeNode,{type:'entry'}>;
export type JsonReadingOptions={onTrace?:(node:Paragraph)=>void;feedback?:{open:(node:Paragraph)=>void;count:(id:string)=>number};fileTargets?:Pick<Note,'id'|'path'>[];interactive?:boolean};

export default function JsonReading({body,nodes,note,onNote,onTrace,feedback,fileTargets=[],interactive=true,surface='body'}:JsonReadingOptions&{body:KnowledgeDocument;nodes:KnowledgeNode[];note:Note;onNote:(id:string,player?:string)=>void;surface?:string}){
 const context=useReview();const proposals=context?.proposals??[];const review=interactive?context:null;
 const localDraft=review?.draft&&(review.draft.surface??'body')===surface?review.draft:null;
 const hidden=localDraft?.hidden;
 const targets=[...(note.related??[]),...fileTargets];
 const linkSignature=JSON.stringify([note.guide_related,targets.map(({id,path})=>({id,path}))]);
 const components=useMemo(()=>({a:({href,children}:{href?:string;children?:ReactNode})=>{
  const link=note.guide_related?.find(x=>x.href===href);
  const basename=href?localNoteBasename(href):undefined;
  const related=basename?targets.find(n=>n.path?.split('/').at(-1)===basename):undefined;
  if(link||related)return <button className="link-button" onClick={()=>onNote(link?.note??related!.id,link?.player)}>{children}</button>;
  if(basename)return <span>{children}</span>;
  return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
 }}),[linkSignature,onNote]);
 const headingComponents=useMemo(()=>({...components,p:({children}:{children?:ReactNode})=><>{children}</>}),[components]);
 const draftId=localDraft?.id;
 const fields=note.type==='player'?playerReadingFields:note.type==='lineup'?lineupReadingFields:otherReadingFields;
 return useMemo(()=><>{nodes.filter(n=>!hidden?.has(n.id)).map(n=>draftId===n.id?<div key={n.id} id={surface==='body'?n.id:surface+'-'+n.id} data-node={n.id} data-reading-surface={surface}><InlineReviewEditor/></div>:n.type==='heading'?<div key={n.id} className="json-heading" data-node={n.id} data-reading-surface={surface} data-section={n.level===2?n.title:undefined} id={n.id}>
  {n.level===1?null:<CopyHeading node={n} body={body} interactive={interactive}><Markdown components={headingComponents}>{n.title}</Markdown></CopyHeading>}
 <ProposalOverlay nodeId={n.id} items={proposals}/></div>:<article key={n.id} className={'json-entry '+(n.show_key?'keyed':'unkeyed')} data-node={n.id} data-reading-surface={surface}>
  {n.show_key?<>{/^(?:[-*+] |\d+[.)] )/.test(n.prefix??'')&&<span className="entry-bullet" aria-hidden="true">{n.prefix?.match(/^\d+[.)]/)?.[0]??'•'} </span>}<CopyButton text={()=>copyEntry(n,body,note.title)} label={'复制条目：'+n.key} className="entry-key">{n.key}：</CopyButton><div className="entry-value prose"><Markdown components={components} rehypePlugins={fields}>{n.value}</Markdown></div><CopyButton text={()=>copyEntry(n,body,note.title)} label={'复制段落：'+n.key} className="anonymous-copy"/></>:<><div className="prose"><Markdown components={components} rehypePlugins={fields}>{n.value}</Markdown></div><CopyButton text={()=>copyEntry(n,body,note.title)} label="复制条目：正文" className="anonymous-copy"/></>}{interactive&&<NodeActions node={n} surface={surface}/>}
 {onTrace&&<button type="button" className="copy-control note-trace-button" onClick={()=>onTrace(n)}>溯源</button>}
 {feedback&&<button type="button" className="copy-control note-comment-button" aria-label={'批注：'+n.key} onClick={()=>feedback.open(n)}>批注 <span className="template-comment-count">{feedback.count(n.id)}</span></button>}
 <ProposalOverlay nodeId={n.id} items={proposals}/></article>)}</>,[body,nodes,note.title,fields,components,headingComponents,draftId,hidden,interactive,surface,proposals,onTrace,feedback]);
}
