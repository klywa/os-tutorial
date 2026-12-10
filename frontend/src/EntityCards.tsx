import {appUrl} from './urls';
import {onSessionReset,requestGeneration} from './sessionRequest';
import {useAuth} from './auth';
import {Children,cloneElement,createContext,isValidElement,useContext,useEffect,useRef,useState,useId,useMemo,useCallback,useSyncExternalStore} from 'react';
import type {ClipboardEvent, ReactNode,ReactElement,RefObject} from 'react';
import {createPortal} from 'react-dom';
import {api} from './model';
import {activeWorkspace,cachedEntry} from './readerCache';
import {loadCardCatalog,cardPath,cardSeasonPath,cardSnapshotPath,cardVersion,checkCardVersion,mergeCardCatalogs,cardCategories as categoryNames} from './cardCatalog';
import type {CardSnapshotVersion} from './cardCatalog';
import type {CardDetail,CardKeyword,CardSummary} from './types';
import {splitEntities,resolveCandidates,heroVersions,cardIndex} from './entityText';
import {DockSelection} from './dockSelection';
import {rankCards} from './cardCompletionSearch';
import {CardTags,canShowCardTags} from './CardTags';
import {currentSeason,seasons,type Season} from './seasons';
const noCards:CardSummary[]=[];
type CardContextValue={cards:CardSummary[];season?:Season;cardSeasons?:Map<CardSummary,Season>};
const CardContext=createContext<CardContextValue>({cards:noCards}),ReferenceContext=createContext<string[]>([]);
const TemplateCardContexts=createContext<Record<Season,CardContextValue>|null>(null);
const details=new Map<string,Promise<CardDetail>>();
onSessionReset(()=>details.clear());
type Dock={wide:boolean;noteTools:boolean;seasonTabs:boolean;target:HTMLDivElement|null;selection:DockSelection};
const DockContext=createContext<Dock|null>(null);
function DockHeading({selection}:{selection:DockSelection}){
 const state=useSyncExternalStore(useCallback(run=>selection.subscribe('',run),[selection]),selection.snapshot,selection.snapshot);
 return <><div className="dock-heading"><strong>卡牌详情</strong>{state.active&&<button onClick={selection.toggle}>{state.pinned?'解锁':'锁定'}</button>}</div>{!state.active&&<p className="muted">悬浮或聚焦正文中的卡牌查看详情，点击可锁定。</p>}</>;
}
function DockSearch({selection,children,label}:{selection:DockSelection;children:ReactNode;label:string}){
 const cards=useCards();
 const dock=useContext(DockContext);
 const input=useRef<HTMLInputElement>(null);
 const composing=useRef(false);
 const [query,setQuery]=useState('');
 const [selectedId,setSelectedId]=useState('');
 const text=query.trim();
 const matches=useMemo(()=>text?rankCards(cards,text).slice(0,8):[],[cards,text]);
 const selected=matches.find(card=>card.id===selectedId);
 function change(value:string){
  selection.setSearching(Boolean(value));
  setQuery(value);
  setSelectedId('');
 }
 useEffect(()=>()=>selection.setSearching(false),[selection]);
 return <>
  <form className="dock-search" role="search" aria-label={label} onSubmit={e=>{
   e.preventDefault();
   if(!composing.current&&matches[0])setSelectedId(matches[0].id);
  }}>
   <div className="dock-search-input">
    <input ref={input} value={query} aria-label="搜索卡牌" placeholder="搜索卡牌"
     onChange={e=>change(e.target.value)}
     onCompositionStart={()=>{composing.current=true;}}
     onCompositionEnd={()=>{composing.current=false;}}
     onKeyDown={e=>{if(e.key==='Enter'&&(composing.current||e.nativeEvent.isComposing||e.keyCode===229))e.preventDefault();}}/>
    {query&&<button type="button" aria-label="清空卡牌搜索" onClick={()=>{change('');input.current?.focus();}}>×</button>}
   </div>
   <button type="submit" disabled={!matches.length}>确定</button>
  </form>
  {!query?children:<>
   {text&&!matches.length&&<p className="muted" role="status">未找到卡牌</p>}
   {matches.length>0&&<ul className="dock-matches" aria-label="卡牌候选">{matches.map(card=><li key={card.id}>
    <button type="button" aria-pressed={card.id===selectedId} onClick={()=>setSelectedId(card.id)}>
     <span>{card.name}</span><small>{categoryNames[card.category]}{card.category==='heroes'&&(card.awakened?' · 觉醒':' · 普通')}</small>
    </button>
   </li>)}</ul>}
   {selected&&<div className="entity-popover docked-card" aria-label="搜索到的卡牌详情">
    {dock?.seasonTabs?<DockCardPreview entries={[{card:selected}]}/>:
     <><div className="popover-heading"><strong>{selected.name}{selected.awakened?'（觉醒）':''}</strong></div>
      <CardVersion key={selected.id} card={selected}/></>}
   </div>}
  </>}
 </>;
}
function copyNoteEntities(event:ClipboardEvent<HTMLDivElement>){
 const selection=event.currentTarget.ownerDocument.getSelection();
 if(!selection||selection.isCollapsed||!selection.rangeCount)return;
 const range=selection.getRangeAt(0);
 const node=range.commonAncestorContainer;
 const element=node.nodeType===Node.ELEMENT_NODE?node as Element:node.parentElement;
 if(!element?.closest('.content-scroll'))return;
 const entity=element.closest('.entity-inline');
 if(!entity&&![...element.querySelectorAll('.entity-inline')].some(chip=>range.intersectsNode(chip)))return;
 event.clipboardData.setData('text/plain',selection.toString());
 event.preventDefault();
}
export function ReadingCards({children,noteTools=false,cardSearch=noteTools,alwaysShowDock=false,seasonTabs=true}:{
 children:ReactNode;noteTools?:boolean;cardSearch?:boolean;alwaysShowDock?:boolean;seasonTabs?:boolean;
}){
 const container=useRef<HTMLDivElement>(null);const [wide,setWide]=useState(false),[target,setTarget]=useState<HTMLDivElement|null>(null);
 const [selection]=useState(()=>new DockSelection());
 useEffect(()=>{const el=container.current;if(!el)return;const observer=new ResizeObserver(([entry])=>setWide(entry.contentRect.width>=1160));observer.observe(el);return()=>observer.disconnect();},[]);
 useEffect(()=>selection.close(),[wide,selection]);
 const showDock=wide||alwaysShowDock;
 const dock=useMemo(()=>({wide:showDock,noteTools,seasonTabs,target,selection}),[showDock,noteTools,seasonTabs,target,selection]);
 const detail=<div ref={setTarget}/>;
 return <DockContext.Provider value={dock}>
  <div ref={container} className={'reading-body '+(showDock?'with-card-dock':'')} onCopy={noteTools?copyNoteEntities:undefined}>
   {children}
   {showDock&&<aside className="card-dock" aria-label="卡牌详情栏">
    <DockHeading selection={selection}/>
    {cardSearch?<DockSearch selection={selection} label={noteTools?'在笔记中查找卡牌':'查找卡牌'}>{detail}</DockSearch>:detail}
   </aside>}
  </div>
 </DockContext.Provider>;
}
export {categoryNames};
export function getCard(id:string,version=cardVersion(),season?:Season){const key=cardPath(id,version,season??currentSeason());if(!details.has(key)){const request=api<CardDetail>(key).catch(e=>{if(details.get(key)===request)details.delete(key);throw e;});details.set(key,request);}return details.get(key)!;}
function useCardCatalog(active:boolean,requestedSeason?:Season){
 const publicMode=useAuth().session.mode==='public';
 const season=requestedSeason??currentSeason();
 const [catalogState,setCatalogState]=useState<{season:Season;cards:CardSummary[]}>();
 useEffect(()=>{
  if(!active)return;let alive=true,epoch=0;
  const show=(cards:CardSummary[])=>setCatalogState({season,cards});
  const refresh=()=>{const current=++epoch,workspace=activeWorkspace();let fresh=false;
   if(!publicMode&&season==='S1')void cachedEntry<CardSummary[]>(cardSeasonPath('cards',requestedSeason),workspace).then(c=>{if(alive&&current===epoch&&!fresh&&c)show(c.value);});
   void (publicMode?checkCardVersion(requestedSeason,workspace).then(()=>loadCardCatalog(workspace,requestedSeason)):loadCardCatalog(workspace,requestedSeason)).then(c=>{if(alive&&current===epoch&&c.every(card=>(card.catalog_version??'')===cardVersion(workspace,season))){fresh=true;show(c);}}).catch(()=>{});
  };
  const catalog=(event:Event)=>{const value=(event as CustomEvent<{cards:CardSummary[];workspace:string;epoch:number;version:string;season:Season}>).detail;if(alive&&value.season===season&&value.workspace===activeWorkspace()&&value.epoch===requestGeneration()&&value.version===cardVersion(value.workspace,season))show(value.cards);};
  window.addEventListener('cards-catalog',catalog);
  window.addEventListener('cards-version-changed',refresh);
  refresh();window.addEventListener('reader-workspace',refresh);
  return()=>{alive=false;window.removeEventListener('reader-workspace',refresh);window.removeEventListener('cards-catalog',catalog);window.removeEventListener('cards-version-changed',refresh);};
 },[active,publicMode,requestedSeason,season]);
 return catalogState?.season===season?catalogState.cards:noCards;
}
export function CardProvider({children,enabled=true,season:requestedSeason}:{children:ReactNode;enabled?:boolean;season?:Season}){
 const [active,setActive]=useState(enabled);
 useEffect(()=>{if(enabled)setActive(true);},[enabled]);
 const cards=useCardCatalog(active,requestedSeason);
 const context=useMemo(()=>({cards,season:requestedSeason}),[cards,requestedSeason]);
 return <CardContext.Provider value={context}>{children}</CardContext.Provider>;
}
export function TemplateCardCatalog({children}:{children:ReactNode}){
 const {cards,season:preferred=currentSeason()}=useContext(CardContext);
 const other=preferred==='S1'?'S2':'S1';
 const otherCards=useCardCatalog(true,other);
 const contexts=useMemo(()=>{
  const cardSeasons=new Map<CardSummary,Season>();
  for(const card of cards)cardSeasons.set(card,preferred);
  for(const card of otherCards)cardSeasons.set(card,other);
  const s1=preferred==='S1'?cards:otherCards,s2=preferred==='S2'?cards:otherCards;
  return {S1:{cards:mergeCardCatalogs(s1,s2),season:'S1',cardSeasons},
   S2:{cards:mergeCardCatalogs(s2,s1),season:'S2',cardSeasons}} satisfies Record<Season,CardContextValue>;
 },[cards,otherCards,preferred,other]);
 return <TemplateCardContexts.Provider value={contexts}><CardContext.Provider value={contexts[preferred]}>{children}</CardContext.Provider></TemplateCardContexts.Provider>;
}
export function TemplateCardSeason({season,children}:{season:Season;children:ReactNode}){
 const contexts=useContext(TemplateCardContexts);
 return contexts?<CardContext.Provider value={contexts[season]}>{children}</CardContext.Provider>:children;
}
export function EntityScope({references,children}:{references:string[];children:ReactNode}){return <ReferenceContext.Provider value={references}>{children}</ReferenceContext.Provider>;}
export function useCards(){return useContext(CardContext).cards;}
function useCardSeason(card?:CardSummary){
 const {season,cardSeasons}=useContext(CardContext);
 return (card&&cardSeasons?.get(card))??season;
}

type PreviewEntry={card:CardSummary;heading?:string};
type PreviewSource=PreviewEntry&{season:Season};
type PreviewVersion=CardSnapshotVersion&{heading?:string};
type PreviewLoad={versions:PreviewVersion[];failed:boolean};

async function loadPreview(sources:PreviewSource[],alternate:boolean):Promise<PreviewLoad>{
 const settled=await Promise.allSettled(sources.map(async ({card,season,heading})=>{
  if(alternate){
   const versions=await api<CardSnapshotVersion[]>(cardSnapshotPath(season,card.id,'versions'));
   return versions.map(version=>({...version,heading:heading==='觉醒'||heading==='未觉醒'?heading:undefined}));
  }
  return [{season,card:await api<CardDetail>(cardSnapshotPath(season,card.id)),heading}];
 }));
 return {
  versions:settled.flatMap(result=>result.status==='fulfilled'?result.value:[]),
  failed:settled.some(result=>result.status==='rejected'),
 };
}

export function CardSeasonTabs({available,active,id,select}:{
 available:readonly Season[];active:Season;id:string;select:(season:Season)=>void;
}){
 if(available.length<2)return <span className="dock-card-season-label">{active}</span>;
 return <div className="dock-card-season-tabs" role="tablist" aria-label="卡牌资料赛季">
  {available.map((season,index)=><button key={season} type="button" role="tab" id={id+'-'+season}
   aria-controls={id+'-panel'} aria-selected={season===active} tabIndex={season===active?0:-1}
   onClick={()=>select(season)} onKeyDown={event=>{
    const last=available.length-1;
    const next=event.key==='ArrowRight'?(index+1)%available.length:
     event.key==='ArrowLeft'?(index+last)%available.length:event.key==='Home'?0:event.key==='End'?last:null;
    if(next===null)return;
    event.preventDefault();
    select(available[next]);
    event.currentTarget.ownerDocument.getElementById(id+'-'+available[next])?.focus();
   }}>{season}</button>)}
 </div>;
}

export function cardPreviewSources(entries:PreviewEntry[],context:CardContextValue){
 const sources=entries.map(entry=>({...entry,season:context.cardSeasons?.get(entry.card)??context.season??currentSeason()}));
 // A merged template catalog can contain an unrelated same-name card from another season.
 return sources.filter(source=>source.season===sources[0]?.season);
}

function DockCardPreview({entries,close}:{entries:PreviewEntry[];close?:()=>void}){
 const context=useContext(CardContext);
 const sources=cardPreviewSources(entries,context);
 const key=JSON.stringify(sources.map(({season,card})=>[season,card.id]));
 return <SeasonalCardPreview key={key} sources={sources} close={close}/>;
}

function SeasonalCardPreview({sources:incoming,close}:{sources:PreviewSource[];close?:()=>void}){
 const [sources]=useState(incoming);
 const origin=sources[0].season;
 const [active,setActive]=useState<Season>(origin);
 const [own,setOwn]=useState<PreviewLoad>(),[other,setOther]=useState<PreviewLoad>();
 const [attempt,setAttempt]=useState(0);
 const id=useId();
 useEffect(()=>{
  let current=true;
  void loadPreview(sources,false).then(value=>{if(current)setOwn(value);});
  void loadPreview(sources,true).then(value=>{if(current)setOther(value);});
  return ()=>{current=false;};
 },[sources,attempt]);
 const versions=[...(own?.versions??[]),...(other?.versions??[])];
 const available=seasons.filter(season=>season===origin||versions.some(version=>version.season===season));
 const selected=available.includes(active)?active:origin;
 const displayed=[...new Map(versions.filter(version=>version.season===selected)
  .map(version=>[version.card.id,version])).values()];
 const card=displayed[0]?.card??sources[0].card;
 const seasonTabs=available.length>1;
 const failed=own?.failed||other?.failed;
 return <>
  <div className="popover-heading"><strong>{card.name}{displayed.length<=1&&card.awakened?'（觉醒）':''}</strong>
   {close&&<button onClick={close} aria-label="关闭卡牌详情">×</button>}
  </div>
  <CardSeasonTabs available={available} active={selected} id={id} select={setActive}/>
  <div id={id+'-panel'} role={seasonTabs?'tabpanel':undefined} aria-labelledby={seasonTabs?id+'-'+selected:undefined}>
   {displayed.map(({card,heading})=><CardVersion key={selected+':'+card.id} card={card}
    heading={heading??(displayed.length>1?card.name:undefined)} snapshot={card} snapshotSeason={selected}
    editableTags={selected===origin}/>)}
   {!displayed.length&&!own&&<p className="muted" role="status">正在载入卡牌资料…</p>}
  </div>
  {failed&&<div className="dock-card-season-error" role="status">
   <span>{!displayed.length?'卡牌资料加载失败。':'部分赛季资料加载失败。'}</span>
   <button type="button" onClick={()=>setAttempt(i=>i+1)}>重试</button>
  </div>}
 </>;
}
export function CardImage({card,large=false}:{card?:CardSummary;large?:boolean}){const season=useCardSeason(card);const [bad,setBad]=useState(false);const url=large?card?.image_url||card?.thumb_url:card?.thumb_url||card?.image_url;useEffect(()=>setBad(false),[url]);return url&&!bad?<img className={large?'official-card-image':'official-card-thumb'} src={appUrl(url)} alt={card?.name??'卡牌'} loading="lazy" onError={()=>{setBad(true);const version=card?.catalog_version;if(version)void checkCardVersion(season).then(state=>{if(state.version!==version)window.dispatchEvent(new Event("cards-version-changed"));}).catch(()=>{});}}/>:<span className={large?'card-image-placeholder large':'card-image-placeholder'}>{card?.name??'未配置'}</span>;}
type EntityPreviewButton={ref:RefObject<HTMLButtonElement|null>;className:string;ariaLabel:string;disabled:boolean;onClick:()=>void};
export function EntityChip({ids,label,portrait=false,inline=false,mirrorHover,previewButton}:{ids:string[];label?:string;portrait?:boolean;inline?:boolean;mirrorHover?:boolean;previewButton?:EntityPreviewButton}){
 const dock=useContext(DockContext),token=useId();
 const cards=useCards(),references=useContext(ReferenceContext);const candidates=resolveCandidates(ids,references);
 const [localOpen,setOpen]=useState(false),[pinned,setPinned]=useState(false);
 const subscribe=useCallback((run:()=>void)=>dock?.selection.subscribe(token,run)??(()=>{}),[dock?.selection,token]);
 const snapshot=useCallback(()=>dock?.selection.snapshot().active===token,[dock?.selection,token]);
 const selected=useSyncExternalStore(subscribe,snapshot,snapshot);
 const open=dock?.wide?selected:localOpen;
 const anchor=useRef<HTMLElement|null>(null),panel=useRef<HTMLDivElement>(null),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const focusOnOpen=useRef(false);
 const setAnchor=useCallback((el:HTMLElement|null)=>{anchor.current=el;},[]);
 const [position,setPosition]=useState({top:0,left:0});
 const byId=cardIndex(cards).byId,versions=heroVersions(cards,candidates);
 const matches=[...new Set(candidates)].flatMap(id=>{const card=byId.get(id);return card?[card]:[];});
 const exact=matches.length===1?matches[0]:undefined;
 const card=(portrait?exact:undefined)??versions[0]??exact;
 const entries:PreviewEntry[]=!open?[]:versions.length
  ?versions.map(card=>({card,heading:card.awakened?'觉醒':'未觉醒'}))
  :matches.map(card=>({card,heading:matches.length>1?
   `${categoryNames[card.category]} · ${card.name}${card.awakened?'（觉醒）':''} · ${card.id}`:undefined}));
 function clear(){clearTimeout(timer.current);}function close(){clear();focusOnOpen.current=false;if(dock?.wide)dock.selection.close();setOpen(false);setPinned(false);}
 function closePreview(){close();anchor.current?.focus({preventScroll:true});clear();}
 function show(pin=false){clear();if(dock?.wide){dock.selection.select(token,pin);return;}const rect=anchor.current?.getBoundingClientRect();if(rect)setPosition({top:Math.min(rect.bottom+6,window.innerHeight-280),left:Math.max(8,Math.min(rect.left,window.innerWidth-368))});setOpen(true);}
 function leave(){clear();if(dock?.wide)return;if(!pinned)timer.current=setTimeout(()=>setOpen(false),170);}
 useEffect(()=>()=>clear(),[]);
 useEffect(()=>{
  if(open&&focusOnOpen.current){
   focusOnOpen.current=false;
   panel.current?.focus({preventScroll:true});
  }
 },[open]);
 useEffect(()=>{if(!open)return;const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){close();anchor.current?.focus();clear();}};const outside=(e:PointerEvent)=>{if(!dock?.wide&&!anchor.current?.contains(e.target as Node)&&!panel.current?.contains(e.target as Node))close();};document.addEventListener('keydown',key);document.addEventListener('pointerdown',outside);return()=>{document.removeEventListener('keydown',key);document.removeEventListener('pointerdown',outside);};},[open,dock?.wide]);
 useEffect(()=>{if(!open)return;const resize=()=>close();window.addEventListener('resize',resize);return()=>window.removeEventListener('resize',resize);},[open]);
 function schedule(){clear();timer.current=setTimeout(dock?.wide?dock.selection.preview(token):show,200);}
 useEffect(()=>{
  if(mirrorHover===undefined)return;
  if(mirrorHover)schedule();else if(open)leave();
  return clear;
 },[mirrorHover]);
 function activate(keyboard=false){
  if(!dock?.wide&&open&&pinned){close();return;}
  show(true);
  if(!dock?.wide)setPinned(true);
  if(keyboard&&dock?.seasonTabs){
   if(panel.current)panel.current.focus({preventScroll:true});
   else focusOnOpen.current=true;
  }
 }
 const name=label||card?.name||matches[0]?.name||ids[0]?.replace('pending:','')||'';
 const title=name+(!label&&card?.awakened?'（觉醒）':'');
 const anchorEvents={
  'aria-haspopup':'dialog' as const,'aria-expanded':open,onMouseEnter:schedule,onMouseLeave:leave,onFocus:schedule,
  onBlur:(event:React.FocusEvent<HTMLElement>)=>{if(!panel.current?.contains(event.relatedTarget as Node))leave();},
  onClick:(event:React.MouseEvent<HTMLElement>)=>activate(event.detail===0),
 };
 return <>{previewButton?<button type="button" ref={el=>{setAnchor(el);previewButton.ref.current=el;}}
  className={previewButton.className} aria-label={previewButton.ariaLabel} aria-disabled={previewButton.disabled||undefined} {...anchorEvents}
  onClick={()=>{if(previewButton.disabled)return;clear();if(open)close();previewButton.onClick();}}>{title}</button>:
  mirrorHover!==undefined?<span ref={setAnchor} className="condition-mirror-entity">{title}</span>:(inline||dock?.noteTools)&&!portrait?
  <span ref={setAnchor} className="entity-chip entity-inline" role="button" tabIndex={0} {...anchorEvents}
    onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();activate(true);}}}>{title}</span>:
  <button type="button" ref={setAnchor} className={portrait?'entity-portrait':'entity-chip'} {...anchorEvents}>{portrait&&<CardImage card={card}/>}<span>{title}</span></button>}
 {open&&createPortal(<div ref={panel} className={'entity-popover '+(dock?.wide?'docked-card':'')} role="dialog" tabIndex={dock?.seasonTabs?-1:undefined} aria-label={`${name||'实体'}卡牌详情`} style={dock?.wide?undefined:{top:Math.max(8,position.top),left:position.left,maxHeight:`calc(100dvh - ${Math.max(8,position.top)+8}px)`}} onMouseEnter={clear} onMouseLeave={leave} onFocus={clear} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node)&&e.relatedTarget!==anchor.current)leave();}}>
 {dock?.seasonTabs&&entries.length?<DockCardPreview entries={entries} close={closePreview}/>:
  <><div className="popover-heading"><strong>{name}</strong><button onClick={close} aria-label="关闭卡牌详情">×</button></div>
   {entries.length?entries.map(({card,heading})=><CardVersion key={card.id} card={card} heading={heading}/>):
    <p className="muted">卡牌资料暂不可用。</p>}
  </>}
 </div>,dock?.wide&&dock.target?dock.target:document.body)}</>;
}
export function CardKeywords({keywords}:{keywords?:CardKeyword[]}){
 return keywords?.length?<section><h3>关键词</h3><dl>{keywords.map(term=><div key={term.name}><dt>{term.name}</dt><dd>{term.description||'官网未提供释义'}</dd></div>)}</dl></section>:null;
}
function CardVersion({card,heading,snapshot,snapshotSeason,editableTags=true}:{
 card:CardSummary;heading?:string;snapshot?:CardDetail;snapshotSeason?:Season;editableTags?:boolean;
}){
 const dock=useContext(DockContext);
 const sourceSeason=useCardSeason(card),season=snapshotSeason??sourceSeason;
 const [liveDetail,setDetail]=useState<CardDetail|null>(null),[error,setError]=useState(''),[full,setFull]=useState(false);
 const id=card.id,version=card.catalog_version??'';
 useEffect(()=>{if(snapshot)return;let alive=true;setDetail(null);setError('');void getCard(id,version,season).then(d=>{if(alive)setDetail(d);}).catch(e=>{if(alive)setError(e.message);});return()=>{alive=false;};},[id,version,season,snapshot]);
 const detail=snapshot??liveDetail;
 return <section className="card-version" aria-label={heading}>
 {heading&&<h3 className="card-version-heading">{heading}</h3>}
 <div className="popover-card"><CardImage card={card} large/><div><p className="muted">{categoryNames[card?.category??'']}{card?.tier!=null?` · ${card.tier}品阶`:''}{card?.faction?.name?` · ${card.faction.name}`:''}</p><p>{card?.effect||'资料未提供'}</p></div></div>
 {dock?.wide&&editableTags&&canShowCardTags(season??currentSeason(),card.category)&&<CardTags key={card.id} id={card.id} season={season} compact/>}
 <CardKeywords keywords={detail?.keywords??card?.keywords}/>
 {error?<p className="error" role="alert">{error}</p>:!detail?<p className="muted">正在载入技能…</p>:<>{detail.skills_source&&detail.skills_source!==detail.id&&<p className="muted">官网未单列本卡技能，以下来自对应普通英雄。</p>}{detail.skills.slice(0,full?undefined:1).map(s=><section key={s.id}><strong>{s.name}</strong><p>{s.effect}</p>{full&&s.enhancements.map((e,i)=><p key={i}>{e.level}级：{e.effect}</p>)}</section>)}{full&&<dl>{Object.entries(detail.stats).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}<button className="link-button" onClick={()=>setFull(!full)}>{full?'收起完整详情':'查看完整卡牌详情'}</button></>}
 </section>;
}
export function EntityText({children,inline=false}:{children:ReactNode;inline?:boolean}){const cards=useCards();function transform(node:ReactNode):ReactNode{return Children.map(node,child=>{if(typeof child==='string')return splitEntities(child,cards).map((t,i)=>t.ids?<EntityChip key={i} ids={t.ids} label={t.text} inline={inline}/>:t.text);if(isValidElement(child)&&typeof child.type==='string'&&!['a','code','pre','button','input','textarea'].includes(child.type)){const el=child as ReactElement<{children?:ReactNode}>;return cloneElement(el,{},transform(el.props.children));}return child;});}return <>{transform(children)}</>;}
