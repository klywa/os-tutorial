import {useEffect,useId,useMemo,useRef,useState} from 'react';
import {api} from './model';
import {CardImage,useCards} from './EntityCards';
import {buildStats,coverage,coverageDetails,fileStatsRows,type StatsRow} from './templateStats';
import type {TemplateEvent,TemplateGroup} from './templates';
import './templateStatistics.css';

const endpoint='templates/statistics';
type Props={
 groups:TemplateGroup[];events:TemplateEvent[];heroNames:string[];editable:boolean;
 resolve:(id:string)=>string;message?:string;
 file?:{name:string;lineups:string[];initial:(name:string)=>string[]};
 onGroups:(lineup:string,ids:string[],label?:string)=>void;
};

export default function TemplateStatistics({groups,events,heroNames,editable,resolve,message,file,onGroups}:Props){
 const [stored,setRows]=useState<StatsRow[]>(),[error,setError]=useState(''),[retry,setRetry]=useState(0);
 const rows=file?fileStatsRows(stored??[],file.lineups,file.initial):stored;
 const [editor,setEditor]=useState<StatsRow|null|'new'>(null);
 const stats=useMemo(()=>buildStats(groups,events,resolve),[groups,events,resolve]);
 useEffect(()=>{
  let active=true;
  setError('');
  api<StatsRow[]>(endpoint).then(result=>{if(active)setRows(result);})
   .catch(e=>{if(active)setError(e.message);});
  return ()=>{active=false;};
 },[retry]);
 return <>
  <header><div className="stats-title"><h1>统计看板</h1>{file?.name&&<small title={file.name}>{file.name}</small>}</div>
   {editable&&!file&&<button className="stats-primary" disabled={!rows} onClick={()=>setEditor('new')}>＋ 新增阵容</button>}
  </header>
  {message&&<p role="status">{message}</p>}
  {error&&<p role="alert">{error} <button onClick={()=>setRetry(x=>x+1)}>重试</button></p>}
  {!rows?!error&&<p role="status">正在读取阵容…</p>:
   <div className="stats-scroll"><table aria-label="阵容模板统计">
    <colgroup><col/><col span={4} className="stats-metric"/></colgroup>
    <thead><tr><th>阵容</th><th>英雄</th><th>天赋</th><th>升级</th><th>其他</th></tr></thead>
    <tbody>{rows.map(row=>{
     const {name,heroes,aliases}=row,details=coverageDetails(stats,name,heroes,aliases);
     return <tr key={name}><th scope="row">
      <button type="button" className="stats-lineup" aria-haspopup="dialog" disabled={!!message}
       onClick={()=>onGroups(name,details.lineupGroups())}>{name}
       <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.6"/></svg>
      </button></th>
      <td>{message?'—':<CoverageNumber name={name} title="英雄" items={details.heroes} total={heroes.length}
       open={hero=>onGroups(name,details.groupsFor('heroes',hero),hero??'全部英雄')}
       edit={editable&&stored?()=>setEditor(row):undefined}/>}</td>
      <td>{message?'—':<CoverageNumber name={name} title="天赋" items={details.talents}
       open={talent=>onGroups(name,details.groupsFor('talents',talent),talent??'全部天赋')}/>}</td>
      <td>{message?'—':<CoverageNumber name={name} title="等级" items={details.levels} total={5}
       open={level=>onGroups(name,details.groupsFor('levels',level),level?'升到'+level:'全部等级')}/>}</td>
      <td><span className="stats-other">{message?'—':details.other}</span></td>
     </tr>;
    })}</tbody>
   </table>{!rows.length&&!message&&<p>{file?'当前文件在所选赛季和模式下没有指定阵容的模板。':
    editable?'暂无阵容。点击「新增阵容」录入第一行。':'暂无阵容。'}</p>}</div>}
  {editor&&<RosterDialog row={editor} choices={heroNames} editable={editable}
   covered={hero=>editor!=='new'&&!!coverage(stats,editor.name,[hero],editor.aliases).heroes}
   pending={!!message} createOnSave={!!file&&editor!=='new'&&!editor.savedName}
   close={()=>setEditor(null)} saved={result=>{setRows(result);setEditor(null);}}/>}
 </>;
}

function CoverageNumber({name,title,items,total,edit,open}:{
 open:(item?:string)=>void;
 name:string;title:string;items:string[];total?:number;edit?:()=>void;
}){
 const id=useId(),anchor=useRef<HTMLButtonElement>(null),panel=useRef<HTMLDivElement>(null);
 const timer=useRef<number|undefined>(undefined);
 const label=String(items.length)+(total?'/'+total:'');
 const cancel=()=>window.clearTimeout(timer.current);
 useEffect(()=>cancel,[]);
 function show(){
  cancel();
  const box=panel.current!,rect=anchor.current!.getBoundingClientRect();
  if(!box.matches(':popover-open'))box.showPopover();
  const above=rect.top>window.innerHeight-rect.bottom;
  box.style.maxHeight=Math.max(0,(above?rect.top:window.innerHeight-rect.bottom)-16)+'px';
  box.style.left=Math.max(8,Math.min(rect.right-box.offsetWidth,window.innerWidth-box.offsetWidth-8))+'px';
  box.style.top=(above?rect.top-box.offsetHeight-5:rect.bottom+5)+'px';
 }
 function leave(){
  cancel();
  timer.current=window.setTimeout(()=>panel.current?.hidePopover(),180);
 }
 function browse(item?:string){
  cancel();
  panel.current?.hidePopover();
  anchor.current?.focus({preventScroll:true});
  open(item);
 }
 return <span onMouseLeave={leave} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))leave();}}>
  <button className="stats-count" ref={anchor} aria-label={name+' '+title+' '+label} aria-controls={id}
   onMouseEnter={show} onClick={show}>{label}</button>
  <div popover="auto" id={id} className="stats-preview" ref={panel} onMouseEnter={cancel} onFocus={cancel}>
   <header><button type="button" className="stats-category" aria-haspopup="dialog"
    title={'查看全部'+title+'模板组'} onClick={()=>browse()}>已覆盖{title}（{items.length}）
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"><path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.6"/></svg>
   </button>
    {edit&&<button type="button" onClick={()=>{panel.current?.hidePopover();edit();}}>编辑英雄名单</button>}
   </header>
   {!items.length?<div>暂无已覆盖的{title}</div>:title==='英雄'?
    <HeroIcons heroes={items} open={browse}/>:<div className="stats-targets">{items.map(item=>
     <button type="button" key={item} aria-haspopup="dialog" onClick={()=>browse(item)}>{item}</button>
    )}</div>}
  </div>
 </span>;
}

function HeroIcons({heroes,open}:{heroes:string[];open:(hero:string)=>void}){
 const cards=useCards();
 return <div className="stats-heroes">{heroes.map(hero=>{
  const card=cards.find(c=>c.category==='heroes'&&!c.awakened&&c.name===hero);
  return <button type="button" key={hero} aria-label={'查看'+hero+'模板组'} title={hero} onClick={()=>open(hero)}>
   {card?<CardImage card={card}/>:<span>{hero}</span>}
  </button>;
 })}</div>;
}

function RosterDialog({row,choices,editable,covered,pending,createOnSave,close,saved}:{
 createOnSave:boolean;
 row:StatsRow|'new';choices:string[];editable:boolean;covered:(hero:string)=>boolean;pending:boolean;
 close:()=>void;saved:(rows:StatsRow[])=>void;
}){
 const dialog=useRef<HTMLDialogElement>(null);
 const [heroes,setHeroes]=useState(row==='new'?[]:row.heroes);
 const needsCreate=useRef(createOnSave);
 const [value,setValue]=useState(''),[error,setError]=useState(''),[saving,setSaving]=useState(false);
 useEffect(()=>{
  const el=dialog.current!;
  el.showModal();
  return ()=>el.close();
 },[]);
 const name=value.trim();
 function add(){
  if(name&&!heroes.includes(name))setHeroes([...heroes,name]);
  setValue('');
 }
 async function save(){
  if(saving)return;
  setSaving(true);
  try{
   if(row!=='new'&&needsCreate.current){
    await api(endpoint,'POST',{action:'add',name:row.name});
    needsCreate.current=false;
   }
   saved(await api<StatsRow[]>(endpoint,'POST',row==='new'?{action:'add',name}:
    {action:'save',name:row.savedName??row.name,heroes:name&&!heroes.includes(name)?[...heroes,name]:heroes}));
  }catch(e){setError((e as Error).message);setSaving(false);}
 }
 return <dialog ref={dialog} className="stats-editor" aria-labelledby="stats-title"
  onCancel={e=>{e.preventDefault();if(!saving)close();}}>
  <h2 id="stats-title">{row==='new'?'新增阵容':row.name+' · 英雄名单'}</h2>
  <form onSubmit={e=>{e.preventDefault();if(row==='new')void save();else add();}}>
   {editable&&<div className="stats-entry">
    <input autoFocus aria-label={row==='new'?'阵容名称':'英雄名称'} placeholder={row==='new'?'输入阵容名称':'输入英雄名称'}
     list={row==='new'?undefined:'stats-heroes'} value={value} onChange={e=>setValue(e.target.value)} disabled={saving}/>
    {row!=='new'&&<><datalist id="stats-heroes">{[...new Set(choices)].filter(h=>!heroes.includes(h)).map(h=><option key={h} value={h}/>)}</datalist>
     <button disabled={!name||heroes.includes(name)||saving}>添加</button></>}
   </div>}
   {row!=='new'&&(heroes.length?(pending?['名单']:['已覆盖','未覆盖']).map(label=>{
    const items=heroes.filter(h=>pending||covered(h)===(label==='已覆盖'));
    return <section key={label}><h3>{label}（{items.length}）</h3>
     <div className="stats-members">{items.map(h=>editable?
      <button type="button" key={h} aria-label={'移除'+h} disabled={saving}
       onClick={()=>setHeroes(heroes.filter(x=>x!==h))}>{h} ×</button>:<span key={h}>{h}</span>)}</div>
    </section>;
   }):<p>暂无名单，仅统计指定该阵容的英雄。</p>)}
   {error&&<p role="alert">{error}</p>}
   <footer><button type="button" disabled={saving} onClick={close}>{editable?'取消':'关闭'}</button>
    {editable&&<button type={row==='new'?'submit':'button'} className="stats-primary" disabled={saving||row==='new'&&!name}
     onClick={row==='new'?undefined:()=>void save()}>{saving?'保存中…':'保存'}</button>}</footer>
  </form>
 </dialog>;
}
