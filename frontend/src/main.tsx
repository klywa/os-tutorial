import NoteZipExport from './NoteZipExport';
import {AccountControls,useProposalPanelState,type Proposal} from './Proposals';
import {findReadingNode,locationCandidates,loadProposalLocation,revealReadingNode} from './proposalLocation';
import {AuthProvider,AdminAccess,useCapabilities,useAuth} from './auth';
import SyncConflicts from './SyncConflicts';
import {canEditNote} from './auth';
import {ReviewProvider,type InlineSaveLocation} from './NoteReview';
import JsonReading from './JsonReading';
import './jsonKnowledge.css';
import StructuredEditor from './StructuredEditor';
import {SourceSaveQueue} from './annotationSaving';
import {singleFlight} from './sourceTools';
import NoteHeading from './NoteHeading';
import NoteQuickPanel,{NotePhaseNavigation,quickSections} from './NoteNavigation';
import {currentSeason,seasons,setCurrentSeason,type Season} from './seasons';
import {resetSessionRequests} from './sessionRequest';
import {Fragment,useEffect,useMemo,useRef,useState,useCallback,type RefObject} from 'react';
import {createRoot} from 'react-dom/client';
import Markdown from './EntityMarkdown';
import Editor from './Editor';
import BranchEditor from './BranchEditor';
import MarkdownSyncPanel from './MarkdownSyncPanel';
import Tactics from './Tactics';
import Reading from './ReadingBody';
import {resolveReadingSection} from './reading';
import {useReaderLoader} from './useReaderLoader';
import {useNoteSearch} from './useNoteSearch';
import Sources from './Sources';
import Crawler from './Crawler';
import GlobalActivity from './GlobalActivity';
import Cards from './Cards';
import CardCompletion from './CardCompletion';
import {CardProvider,EntityScope,EntityText,EntityChip,ReadingCards} from './EntityCards';
import LineupOverview from './LineupOverview';
import NoteDirectory from './NoteDirectory';
import LibraryTools from './LibraryTools';
import Dashboard from './Dashboard';
import TemplateLibrary,{type TemplateWorkspaceState} from './TemplateLibrary';
import {templateGameModes,type TemplateGameMode} from './templates';
import FileNotes,{type FileNotesState} from './FileNotesWorkspace';
import type {WorkbenchSource} from './fileNotes';
import TemplateWarnings from './TemplateWarnings';
import NewNoteDialog from './NewNoteDialog';
import {filterLibraryNotes,filterNotes,noteCounts,normalizeDirectoryType,type NoteModeFilter,type NoteSeasonFilter} from './directoryModel';
import {fileNoteCardSeason} from './fileNoteReading';
import './entities.css';
import {api,availability,entityLabel} from './model';
import type {Note,Source,Creator} from './types';
import './style.css';
import './acquisition.css';
import './directory.css';

type Prefs={branchPlayers?:Record<string,string>;mode:'sidebar'|'full';templateMode?:TemplateGameMode;allTemplateSeasons?:boolean;noteSeason?:NoteSeasonFilter;noteMode?:NoteModeFilter;view:'play'|'notes'|'sources'|'cards'|'crawler'|'dashboard'|'templates';selected:string;section:string;query:string;banned:string[];unknown:boolean;player:string;hero:string;type:string};
const initial:Prefs={mode:window.innerWidth<760?'sidebar':'full',view:'play',selected:'',section:'前期运营及应变',query:'',banned:[],unknown:false,player:'',hero:'',type:''};
function preferences(){try{const saved={...initial,...JSON.parse(localStorage.getItem('wxq.preferences')??'{}')};return {...saved,type:normalizeDirectoryType(saved.type)};}catch{return initial;}}
const quick=['运营节奏','后期运营及应变','终局技巧','克制手段','站位技巧','推荐装备','推荐天赋及原因','成型后提升思路'];
function readingAnchor(root:HTMLElement,id:string,surface:string){
 return root.querySelector<HTMLElement>(`[data-node="${CSS.escape(id)}"][data-reading-surface="${CSS.escape(surface)}"]`);
}
function SeasonWorkbench(){
 const [season,setSeason]=useState(currentSeason);
 const [source,setSource]=useState<WorkbenchSource>('database');
 const carried=useRef<Prefs|null>(null),positions=useRef<Partial<Record<Season,Prefs>>>({});
 const notesState=useRef<FileNotesState>({positions:{}}),templateState=useRef<TemplateWorkspaceState>({}),scroll=useRef<Record<string,number>>({});
 return <><App key={season} season={season} source={source} onSource={setSource} notesState={notesState.current} templateState={templateState.current} scroll={scroll} initialPrefs={carried.current} onSeason={(next,prefs)=>{positions.current[season]=prefs;carried.current={...prefs,selected:'',section:initial.section,branchPlayers:{},query:'',hero:'',player:'',banned:[],type:'',...positions.current[next],view:prefs.view,mode:prefs.mode,allTemplateSeasons:false,noteSeason:prefs.noteSeason,noteMode:prefs.noteMode};setCurrentSeason(next);resetSessionRequests();setSeason(next);}}/><CardCompletion key={'completion-'+season}/></>;
}
function App({season,source,onSource,notesState,templateState,scroll,initialPrefs,onSeason}:{season:Season;source:WorkbenchSource;onSource:(source:WorkbenchSource)=>void;notesState:FileNotesState;templateState:TemplateWorkspaceState;scroll:RefObject<Record<string,number>>;initialPrefs:Prefs|null;onSeason:(s:Season,p:Prefs)=>void}){
  const capabilities=useCapabilities();
  const proposalPanel=useProposalPanelState();
  const navigationEpoch=useRef(0),locatingRequest=useRef(0),clearHighlight=useRef<(()=>void)|null>(null);
  const pendingLocation=useRef<((success:boolean)=>void)|null>(null);
  const [proposalTarget,setProposalTarget]=useState<Proposal|null>(null);
  const [inlineReturn,setInlineReturn]=useState<(InlineSaveLocation&{noteId:string;revision?:string;offset:number;scrollTop:number})|null>(null);
  function cancelProposalLocation(){navigationEpoch.current++;pendingLocation.current?.(false);pendingLocation.current=null;setProposalTarget(null);setInlineReturn(null);}
  const {session}=useAuth();
  useEffect(()=>{cancelProposalLocation();proposalPanel.setOpen(false);proposalPanel.setLocating('');proposalPanel.scrollTop.current=0;setDirty(false);setEditing(false);},[session.role,session.username]);
  useEffect(()=>()=>{navigationEpoch.current++;pendingLocation.current?.(false);clearHighlight.current?.();},[]);
  const [prefs,setPrefs]=useState<Prefs>(()=>{const value=initialPrefs??preferences();return capabilities.localTools?value:{...value,view:['dashboard','cards','templates'].includes(value.view)?value.view:'notes'};}),[sources,setSources]=useState<Source[]>([]);
  const [editing,setEditing]=useState(false),[dirty,setDirty]=useState(false),[toast,setToast]=useState(''),[opponent,setOpponent]=useState('');
  const [fileDirty,setFileDirty]=useState(false),fileDirtyRef=useRef(false),fileBusy=useRef(false);
  const documentNoteDirty=useRef(false);
  const usingFileNotes=source==='file'&&prefs.view==='notes';
  const noteSeasonScope=prefs.noteSeason==='all'?'all':seasons.find(value=>value===prefs.noteSeason)??season;
  const noteMode=prefs.noteMode&&templateGameModes.includes(prefs.noteMode)?prefs.noteMode:'';
  const seasonScope=prefs.view==='notes'?noteSeasonScope:season;
  function markFileDirty(value:boolean){fileDirtyRef.current=value;setFileDirty(value);}
  function markDocumentNoteDirty(value:boolean){documentNoteDirty.current=value;}
  function allowFileLeave(){if(fileBusy.current){setToast('正在写入或读取文件，请稍候');return false;}return !(fileDirtyRef.current||documentNoteDirty.current)||confirm('文件有未保存修改，确定放弃这些修改吗？');}
  const navigationState=useRef({dirty,editing});navigationState.current={dirty,editing};
  const [creatorSeed,setCreatorSeed]=useState<Partial<Creator>|undefined>(undefined);
  const loader=useReaderLoader({freshOnly:!!initialPrefs||season!=='S1',lineupsOnly:prefs.view==='play',seasonScope,mode:prefs.view==='notes'?noteMode:'',selected:prefs.selected,player:prefs.branchPlayers?.[prefs.selected],dirty:dirty||editing,onSelect:id=>setPrefs(p=>({...p,selected:id}))});
  const {notes,options,reader,loading,error,readerError}=loader;
  const [newNote,setNewNote]=useState(false),[directoryOpen,setDirectoryOpen]=useState(false),[activityExpanded,setActivityExpanded]=useState(false);
  const [mobile,setMobile]=useState(()=>matchMedia('(max-width:760px)').matches);
  const directory=useRef<HTMLElement>(null),directoryButton=useRef<HTMLButtonElement>(null);
  useEffect(()=>{const media=matchMedia('(max-width:760px)'),change=()=>{setMobile(media.matches);if(!media.matches)setDirectoryOpen(false);};media.addEventListener('change',change);return()=>media.removeEventListener('change',change);},[]);
  useEffect(()=>{if(!directoryOpen)return;const close=(e:KeyboardEvent)=>{if(e.key==='Escape'){setDirectoryOpen(false);directoryButton.current?.focus();}};document.addEventListener('keydown',close);return()=>document.removeEventListener('keydown',close);},[directoryOpen]);

  const [dashboardTarget,setDashboardTarget]=useState<{id:string;nodeId?:string|null;section?:string|null}|null>(null);
  const content=useRef<HTMLDivElement>(null);
  const [contentElement,setContentElement]=useState<HTMLDivElement|null>(null);
  const bindContent=useCallback((element:HTMLDivElement|null)=>{content.current=element;setContentElement(element);},[]);
  const patch=(p:Partial<Prefs>)=>setPrefs(current=>({...current,...p}));
  const sourceEpoch=useRef(0);
  const [sourcesLoaded,setSourcesLoaded]=useState(false),[sourcesError,setSourcesError]=useState('');
  const sourceQueue=useRef<SourceSaveQueue|null>(null);
  if(!sourceQueue.current)sourceQueue.current=new SourceSaveQueue(
    (source,changes,revision)=>api<Source>('sources/'+encodeURIComponent(source.id),'PUT',{...changes,revision}),
    saved=>{sourceEpoch.current++;setSources(rows=>rows.map(row=>row.id===saved.id?saved:row));});
  const refreshSources=useRef(singleFlight(async()=>{const epoch=sourceEpoch.current;try{const rows=await api<Source[]>('sources');if(epoch===sourceEpoch.current){setSources(rows);setSourcesLoaded(true);}setSourcesError('');}catch(e){setSourcesError((e as Error).message);throw e;}})).current;
  async function load(){loader.reload();}
  const resumedCreators=useRef(false);
  useEffect(()=>{if(!capabilities.localTools||source!=='database'||resumedCreators.current)return;resumedCreators.current=true;void api('crawler/creators/resume','POST',{}).catch(e=>setToast('UP监听恢复失败：'+e.message));},[capabilities.localTools,source]);
  useEffect(()=>{if(!capabilities.localTools)setPrefs(p=>({...p,view:['dashboard','cards','templates'].includes(p.view)?p.view:'notes'}));},[capabilities.localTools]);
  useEffect(()=>{if(capabilities.localTools&&prefs.view==='sources')void refreshSources().catch(()=>{});},[prefs.view]);
  useEffect(()=>localStorage.setItem('wxq.preferences',JSON.stringify(prefs)),[prefs]);
  useEffect(()=>{const handler=(e:BeforeUnloadEvent)=>{if(dirty||fileDirty||documentNoteDirty.current||fileBusy.current){e.preventDefault();e.returnValue='';}};window.addEventListener('beforeunload',handler);return()=>window.removeEventListener('beforeunload',handler);},[dirty,fileDirty]);
  useEffect(()=>{if(!toast)return;const timer=setTimeout(()=>setToast(''),3500);return()=>clearTimeout(timer);},[toast]);
  const family=loader.detail?.id===prefs.selected?loader.detail:undefined;
  const rememberedPlayer=family?prefs.branchPlayers?.[family.id]:undefined;
  const branchPlayer=rememberedPlayer&&family?.meta?.players.includes(rememberedPlayer)?rememberedPlayer:undefined;
  const active=reader&&reader.note_id===family?.id&&reader.revision===family?.revision&&(!branchPlayer||reader.player===branchPlayer)?reader.projected_note??family:family?.meta?.player_branches?.length?undefined:family;
  const activeEditable=canEditNote(session,active?.id);
  const reading=reader?.note_id===active?.id&&reader?.revision===active?.revision?reader:null;
  useEffect(()=>{
    if(!reading?.profile)return;
    const next=resolveReadingSection(reading,prefs.section);
    if(next!==prefs.section)patch({section:next});
  },[reading,prefs.section]);
  const allEntities=useMemo(()=>[...options.entities,...notes.filter(n=>n.type==='lineup').map(n=>({id:n.id,name:n.title,category:'lineup'}))],[options,notes]);
  const displayOptions={...options,entities:allEntities};
  const name=(id:string)=>{const entity=[...allEntities,...options.factions].find(e=>e.id===id);return entity?entityLabel(entity):id.replace('pending:','');};
  const search=useNoteSearch(usingFileNotes?'':prefs.query,loader.ready,loader.workspace,loader.catalogRevision,seasonScope);
  const searched=prefs.query.trim()?notes.filter(n=>search.ids.includes(n.id)):notes;
  const counts=noteCounts(searched,{...prefs,query:''},allEntities);
  const visible=filterNotes(searched,{...prefs,query:'',type:prefs.view==='play'?'lineup':prefs.type},allEntities).map(n=>({note:n,status:availability(n,prefs.view==='play'?prefs.banned:[])}));
  const playable=visible.filter(n=>n.status==='playable'),unknown=visible.filter(n=>n.status==='unknown');
  function leave(){if(!window.dispatchEvent(new Event('wxq:before-proposal-view-change',{cancelable:true})))return false;if(!allowFileLeave())return false;const {dirty,editing}=navigationState.current;if(dirty&&!editing){setToast('修改未保存，请保存或取消');return false;}if(dirty&&!confirm('有未保存修改，确定放弃这些修改吗？'))return false;setEditing(false);setDirty(false);markFileDirty(false);return true;}
  const [statistics,setStatistics]=useState(false);
  const allTemplateSeasons=prefs.view==='templates'&&prefs.allTemplateSeasons===true;
  const selectedSeason=prefs.view==='notes'?noteSeasonScope:allTemplateSeasons?'all':season;
  function changeSeason(next:Season|'all'){
   if(next===selectedSeason||!leave())return;
   if(prefs.view==='notes'){markDocumentNoteDirty(false);patch({noteSeason:next});}
   else if(next==='all'||next===season)patch({allTemplateSeasons:next==='all'});
   else onSeason(next,prefs);
  }
  const templateMode=templateGameModes.find(mode=>mode===prefs.templateMode)??'';
  const selectedMode=prefs.view==='notes'?noteMode:templateMode;
  const modePicker=(prefs.view==='notes'||prefs.view==='templates')&&<select className="season-select" aria-label="模式" value={selectedMode}
   onChange={event=>{const mode=templateGameModes.find(mode=>mode===event.currentTarget.value)??'';if(mode===selectedMode||!leave())return;if(prefs.view==='notes'){markDocumentNoteDirty(false);patch({noteMode:mode});}else patch({templateMode:mode});}}>
   <option value="">全部模式</option>{templateGameModes.map(mode=><option key={mode} value={mode}>{mode}</option>)}
  </select>;
  function openFileProposals(ids:string[]){if(!leave())return;cancelProposalLocation();setDirectoryOpen(false);onSource('database');proposalPanel.setFileProposalIds(ids);proposalPanel.setStatus('pending');proposalPanel.setNote('');proposalPanel.setAuthor('');proposalPanel.scrollTop.current=0;proposalPanel.setOpen(true);}
  function changeSource(next:WorkbenchSource){if(next===source||!leave())return;cancelProposalLocation();setDirectoryOpen(false);onSource(next);if(next==='file'&&prefs.view==='play')patch({view:'notes'});}
  const sourceSwitch=<div className="workbench-source" role="group" aria-label="内容来源"><button type="button" aria-pressed={source==='database'} onClick={()=>changeSource('database')}>数据库</button><button type="button" aria-pressed={source==='file'} onClick={()=>changeSource('file')}>文件</button></div>;
  function select(id:string,view=prefs.view){if(!leave())return;cancelProposalLocation();patch({selected:id,view,...(view==='notes'&&prefs.view!==view?noteLocation(loader.allNotes.find(note=>note.id===id)):{})});setOpponent('');setDirectoryOpen(false);}
  function noteLocation(note:Note|undefined):Partial<Prefs>{
    if(!note)return {};
    if(!filterLibraryNotes([note],noteSeasonScope,'').length)return {noteSeason:fileNoteCardSeason(note,season),...(!filterLibraryNotes([note],'all',noteMode).length?{noteMode:''}:{})};
    return filterLibraryNotes([note],noteSeasonScope,noteMode).length?{}:{noteMode:''};
  }
  function navigateReading(id:string,player?:string){
    const target=loader.allNotes.find(note=>note.id===id);
    if(!target){setToast('当前赛季没有关联笔记');return;}
    if(!leave())return;
    cancelProposalLocation();onSource('database');const scope=noteLocation(target);
    setPrefs(p=>({...p,selected:id,view:'notes',...scope,...(player?{branchPlayers:{...p.branchPlayers,[id]:player}}:{})}));
    setOpponent('');setDirectoryOpen(false);
  }
  function changeView(view:Prefs['view']){if(!capabilities.localTools&&view!=='notes'&&view!=='dashboard'&&view!=='cards'&&view!=='templates')return;if(leave()){setStatistics(false);cancelProposalLocation();patch({view,...(view==='play'&&!notes.some(n=>n.id===prefs.selected&&n.type==='lineup')?{selected:notes.find(n=>n.type==='lineup')?.id??''}:{})});}}
  function changeSection(section:string){patch({section});requestAnimationFrame(()=>content.current?.querySelector(`[data-section="${CSS.escape(section)}"]`)?.scrollIntoView({block:'start'}));}
  useEffect(()=>{if(!mobile)return;const button=document.querySelector<HTMLElement>('.phase-nav .selected');if(!button)return;const bar=button.parentElement!;if(button.offsetLeft<bar.scrollLeft)bar.scrollLeft=button.offsetLeft;else if(button.offsetLeft+button.offsetWidth>bar.scrollLeft+bar.clientWidth)bar.scrollLeft=button.offsetLeft+button.offsetWidth-bar.clientWidth;},[prefs.section,mobile]);
  const readingKey=loader.noteSeason+'|'+(active?.id??'')+'|'+(reading?.player??'');
  useEffect(()=>{
    const element=contentElement;if(!element||editing)return;
    const returning=inlineReturn?.noteId===active?.id?inlineReturn:null;
    const restore=requestAnimationFrame(()=>{
      if(!returning){element.scrollTop=scroll.current[readingKey]??0;return;}
      if(!reading||(returning.revision&&reading.revision!==returning.revision&&!loader.verified))return;
      const anchor=readingAnchor(element,returning.id,returning.surface)
        ??(returning.sectionId?readingAnchor(element,returning.sectionId,'body'):null);
      element.scrollTop=anchor
        ?element.scrollTop+anchor.getBoundingClientRect().top-element.getBoundingClientRect().top-returning.offset
        :returning.scrollTop;
      scroll.current[readingKey]=element.scrollTop;
      setInlineReturn(null);
    });
    const chapters=Array.from(element.querySelectorAll<HTMLElement>('[data-section]'));
    let frame=0;
    function update(){
      frame=0;
      const top=element!.getBoundingClientRect().top+35;
      let current:HTMLElement|undefined=mobile?chapters.find(chapter=>!!chapter.dataset.section):undefined;
      for(const chapter of chapters){if(chapter.getBoundingClientRect().top<=top)current=chapter;else break;}
      if(current?.dataset.section)setPrefs(p=>p.section===current.dataset.section?p:{...p,section:current.dataset.section!});
    }
    function track(){scroll.current[readingKey]=element!.scrollTop;if(!frame)frame=requestAnimationFrame(update);}
    element.addEventListener('scroll',track,{passive:true});
    return()=>{cancelAnimationFrame(restore);cancelAnimationFrame(frame);element.removeEventListener('scroll',track);};
  },[contentElement,readingKey,reading?.revision,editing,mobile,inlineReturn]);
  useEffect(()=>{
    if(!dashboardTarget||prefs.view!=='notes'||reading?.note_id!==dashboardTarget.id||!contentElement||editing||loader.checking||!loader.verified)return;
    const element=contentElement;
    const frame=requestAnimationFrame(()=>{
      const target=dashboardTarget.nodeId?findReadingNode(element,dashboardTarget.nodeId):null;
      if(target)target.scrollIntoView({block:'start'});else element.scrollTop=0;
      const chapter=reading.sections.find(s=>s.id===dashboardTarget.nodeId||s.nodes?.some(n=>n.id===dashboardTarget.nodeId));
      if(chapter)patch({section:chapter.title});
      setDashboardTarget(null);
    });
    return()=>cancelAnimationFrame(frame);
  },[dashboardTarget,prefs.view,reading,contentElement,editing,loader.checking,loader.verified]);
  function openDashboardNote(id:string,nodeId?:string|null,section?:string|null){
    if(!leave())return;cancelProposalLocation();onSource('database');
    scroll.current[season+'|'+id+'|']=0;
    setDashboardTarget({id,nodeId,section});
    patch({selected:id,view:'notes',section:section??'',...noteLocation(loader.allNotes.find(note=>note.id===id))});
    setOpponent('');
    loader.reload();
  }
  async function locateProposal(item:Proposal){
    if(locatingRequest.current)return false;
    if(dirty&&!editing){setToast('修改未保存，请保存或取消');return false;}
    const epoch=++navigationEpoch.current;locatingRequest.current=epoch;
    try{
      const player=prefs.branchPlayers?.[item.note_id];
      const target=loader.allNotes.find(note=>note.id===item.note_id);
      const preferred=noteSeasonScope==='all'?season:noteSeasonScope;
      const targetSeason=target?fileNoteCardSeason(target,preferred):season;
      const prepared=await loadProposalLocation(item,player,targetSeason);
      if(epoch!==navigationEpoch.current)return false;
      if(!window.dispatchEvent(new Event('wxq:before-proposal-locate',{cancelable:true})))throw new Error('提案改稿尚未保存，请先保存或撤销改动后定位。');
      if(!leave())return false;
      setDashboardTarget(null);onSource('database');loader.acceptLocation(prepared.note,prepared.reading,player);
      setPrefs(p=>({...p,selected:item.note_id,view:'notes',...noteLocation(prepared.note)}));setOpponent('');setDirectoryOpen(false);
      return await new Promise<boolean>(resolve=>{pendingLocation.current=resolve;setProposalTarget(item);});
    }finally{if(locatingRequest.current===epoch)locatingRequest.current=0;}
  }
  useEffect(()=>{
    if(!proposalTarget||prefs.view!=='notes'||reading?.note_id!==proposalTarget.note_id||!contentElement||editing||loader.checking||!loader.verified)return;
    const frame=requestAnimationFrame(()=>{
      const ids=locationCandidates(proposalTarget);let target:HTMLElement|null=null,foundId='';
      for(const id of ids){target=findReadingNode(contentElement,id);if(target){foundId=id;break;}}
      clearHighlight.current?.();
      if(target){clearHighlight.current=revealReadingNode(target);const chapter=reading.sections.find(s=>s.id===foundId||s.nodes?.some(n=>n.id===foundId));if(chapter)patch({section:chapter.title});if(foundId===proposalTarget.section_id&&foundId!==proposalTarget.node_id&&(proposalTarget.kind!=='insert'||foundId!==proposalTarget.after_id))setToast('原条目或插入位置已变化，已定位到所在章节。');}
      else {contentElement.scrollTop=0;clearHighlight.current=revealReadingNode(contentElement);contentElement.scrollTop=0;setToast('原位置已变化，已打开笔记开头。');}
      pendingLocation.current?.(true);pendingLocation.current=null;setProposalTarget(null);
    });return()=>cancelAnimationFrame(frame);
  },[proposalTarget,prefs.view,reading,contentElement,editing,loader.checking,loader.verified]);
  const section=reading?.profile?resolveReadingSection(reading,prefs.section):prefs.section;
  const sectionNames=reading?.profile?reading.sections.map(s=>s.title):active?[...new Set([...(options.sections[active.type]??[]),...active.claims.map(c=>c.section),...(active.meta?.operation_routes?.length?['运营节奏']:[])])]:[];
  function scopedClaims(claims:Note['claims']){return claims.map(c=>({...c,route_names:(active?.meta?.operation_routes??[]).filter(r=>Object.values(r.phases).flat().includes(c.id??'')).map(r=>r.name)}));}
  const rows=scopedClaims(active?.claims.filter(c=>c.section===section)??[]);
  const stage=section.startsWith('前期')?'early':section.startsWith('中期')?'middle':section.startsWith('后期')?'late':undefined;
  function saved(note:Note){if(filterLibraryNotes([note],seasonScope,'').length)loader.accept(note);else {patch({selected:''});loader.setNotes(rows=>rows.filter(n=>n.id!==note.id));loader.reload();}setEditing(false);setDirty(false);setToast('笔记与存档已同步保存');window.dispatchEvent(new CustomEvent('wxq:knowledge-saved',{detail:{noteId:note.id,revision:note.revision}}));}
  function inlineSaved(note:Note|undefined,location:InlineSaveLocation){
    const element=content.current;
    if(element&&active){
      const anchor=readingAnchor(element,location.id,location.surface);
      const offset=anchor?anchor.getBoundingClientRect().top-element.getBoundingClientRect().top:0;
      setInlineReturn({...location,noteId:active.id,revision:note?.revision,offset:Math.max(0,Math.min(offset,element.clientHeight-32)),scrollTop:element.scrollTop});
    }
    if(note)saved(note);
  }
  function created(note:Note,imported=false){setNewNote(false);if(!filterLibraryNotes([note],seasonScope,'').length){setToast((imported?'笔记已导入':'笔记已创建')+'，请切换至其适用赛季查看');return;}loader.accept(note);patch({selected:note.id,view:'notes',type:normalizeDirectoryType(note.type),query:'',player:'',hero:'',...(prefs.view==='play'?{noteSeason:season}:{})});setEditing(!imported);setDirty(false);setToast(imported?'笔记已导入':'空白笔记已创建');}
  function noteList(entries:typeof visible){return entries.map(({note,status})=><button key={note.id} className={'note-option '+(active?.id===note.id?'active':'')} onClick={()=>select(note.id)}><span className="note-icon">{note.type==='lineup'?'◈':note.type==='player'?'♙':'▤'}</span><span><strong>{note.title}</strong><small>{note.meta?.core_heroes.map(name).join('、')||({lineup:'阵容攻略',player:'棋手笔记',other:'知识笔记'}[note.type])}</small></span>{status==='unknown'&&<span className="badge gold">待确认</span>}</button>);}
  return <CardProvider season={prefs.view==='notes'&&!usingFileNotes?loader.noteSeason:undefined} enabled={!usingFileNotes&&!loading&&(!!reader||!['play','notes'].includes(prefs.view))}><EntityScope references={active?.entities??[]}><div className={'app '+prefs.mode}><TemplateWarnings ready={source==='database'&&!loading&&(!!reader||!notes.length||!['play','notes'].includes(prefs.view))}/><header className="app-header"><button ref={directoryButton} className="mobile-directory-button" aria-label="目录" aria-controls="note-directory-drawer" aria-expanded={directoryOpen} onClick={()=>setDirectoryOpen(v=>!v)}>☰ 目录</button><div className="brand"><span className="brand-mark">象</span><div><strong>万象棋</strong><small>战术手册</small></div></div><nav aria-label="主要导航">{sourceSwitch}<select className="season-select" aria-label="赛季" value={selectedSeason} onChange={e=>changeSeason(e.target.value as Season|'all')}>{(prefs.view==='templates'||prefs.view==='notes')&&<option value="all">全部赛季</option>}{seasons.map(s=><option key={s} value={s}>{s}</option>)}</select>{modePicker}{(['play','notes','templates','dashboard','sources','crawler','cards'] as const).filter(v=>capabilities.localTools||v==='notes'||v==='dashboard'||v==='cards'||v==='templates').map(v=><Fragment key={v}><button className={prefs.view===v&&!(v==='templates'&&statistics)?'selected':''} onClick={()=>changeView(v)}>{({play:'对局助手',notes:'全部笔记',templates:'模板库',dashboard:'看板',sources:'外部内容',crawler:'爬取',cards:'卡牌库'})[v]}</button>
    {v==='templates'&&prefs.view==='templates'&&<button className={statistics?'selected':''} aria-pressed={statistics}
      onClick={()=>{if(leave())setStatistics(active=>!active);}}>统计看板</button>}
    </Fragment>)}</nav><div className="header-actions"><SyncConflicts onResolved={()=>loader.reload()}/><AccountControls panel={proposalPanel} onLocate={locateProposal} beforeChange={()=>{if(!allowFileLeave())return false;if(dirty&&!confirm('有未保存修改，确定放弃并切换身份吗？'))return false;return true;}}/><button aria-label="切换阅读模式" title="切换侧栏与完整窗口" onClick={()=>patch({mode:prefs.mode==='full'?'sidebar':'full'})}>{prefs.mode==='full'?'▥ 侧栏模式':'▣ 完整模式'}</button>{!usingFileNotes&&<button className="refresh" aria-label="重新载入知识" onClick={()=>{if(leave())void load();}}>↻</button>}</div></header>
    <ReviewProvider key={session.role+'|'+(prefs.view==='templates'?'templates':prefs.view==='dashboard'?'dashboard':usingFileNotes?'file-notes':active?.id??'none')} note={prefs.view==='templates'||usingFileNotes?undefined:active} onSaved={saved} onInlineSaved={inlineSaved} onDirty={setDirty} externalDirty={dirty} readOnly={!loader.verified}><AdminAccess/>{capabilities.localTools&&prefs.view==='crawler'&&<GlobalActivity expanded={activityExpanded} onExpandedChange={setActivityExpanded}/>}
    {capabilities.editNotes&&newNote&&<NewNoteDialog season={seasonScope==='all'?season:seasonScope} entities={options.authoring_players??options.entities} notes={loader.allNotes} onOpen={id=>select(id)} defaultType={prefs.view==='play'?'lineup':prefs.type} onClose={()=>setNewNote(false)} onCreated={created}/>}
    {prefs.view!=='templates'&&!usingFileNotes&&(loader.checking||!!family&&!loader.verified||loader.pending||!loader.ready)&&<div className="reader-cache-status" role="status">{loader.pending?'笔记已有新版本；现有草稿保留，保存或取消后重新比较。':loader.checking?'正在检查更新…':!loader.verified?'缓存阅读中，确认最新版本后可编辑。':!loader.ready?'正在建立搜索和筛选索引…':''}<button className="quiet" onClick={()=>loader.reload()}>重试</button></div>}
    {toast&&<div className="toast" role="status">✓ {toast}</div>}{error&&!usingFileNotes&&<div className="error" role="alert">{error}<button onClick={()=>void load()}>重试</button></div>}
    {prefs.view==='templates'?<TemplateLibrary statistics={statistics} season={season} allSeasons={allTemplateSeasons} source={source} gameMode={templateMode} workspace={templateState} notes={notes} options={options} onDirty={source==='file'?markFileDirty:setDirty} onDocumentNoteDirty={markDocumentNoteDirty} onBusyChange={value=>{fileBusy.current=value;}}/>:usingFileNotes?<FileNotes key={noteSeasonScope+'|'+noteMode} season={season} seasonScope={noteSeasonScope} gameMode={noteMode} state={notesState} entities={allEntities} canPropose={session.role==='admin'||session.role==='annotator'} openProposals={openFileProposals} mobile={mobile} directoryOpen={directoryOpen} closeDirectory={()=>{setDirectoryOpen(false);directoryButton.current?.focus();}} onDirty={markFileDirty} onDocumentNoteDirty={markDocumentNoteDirty} onBusy={value=>{fileBusy.current=value;}} allowLeave={allowFileLeave}/>:prefs.view==='dashboard'?<Dashboard onOpen={openDashboardNote} season={season}/>:loading?<div className="empty">正在载入战术手册…</div>:capabilities.localTools&&prefs.view==='crawler'?<Crawler seed={creatorSeed} onSeedUsed={()=>setCreatorSeed(undefined)}/>:prefs.view==='cards'?<Cards season={season}/>:capabilities.localTools&&prefs.view==='sources'?<Sources sources={sources} loaded={sourcesLoaded} loadError={sourcesError} onRefresh={refreshSources} onSave={sourceQueue.current.save} onNote={navigateReading} onCreator={seed=>{setCreatorSeed(seed);changeView('crawler');}}/>:<div className="workspace">{mobile&&directoryOpen&&<div className="directory-backdrop" aria-hidden="true" onClick={()=>setDirectoryOpen(false)}/>}<aside ref={directory} id="note-directory-drawer" aria-label="笔记目录" inert={mobile&&!directoryOpen} className={"library "+(directoryOpen?"directory-open":"")}><button className="mobile-directory-close" aria-label="关闭目录" onClick={()=>{setDirectoryOpen(false);directoryButton.current?.focus();}}>收起目录 ←</button><LibraryTools mode={prefs.view==='play'?'play':'notes'} filters={prefs} options={options} counts={counts} total={prefs.view==='notes'?notes.length:notes.filter(n=>n.type==='lineup').length} resultCount={prefs.view==='notes'?visible.length:playable.length+(prefs.unknown?unknown.length:0)} onChange={patch} onNew={()=>{if(capabilities.editNotes&&loader.ready&&leave())setNewNote(true);}}/><div className="note-list">{search.busy?<p className="muted">{loader.ready?'正在搜索…':'搜索索引正在建立…'}</p>:search.error?<p className="error">{search.error}<button onClick={search.retry}>重试</button></p>:(prefs.view==='notes'||notes.some(n=>n.document||n.summary))?<NoteDirectory notes={visible.map(x=>x.note)} active={prefs.selected} onSelect={id=>select(id)}/>:<>{noteList(playable)}{prefs.unknown&&unknown.length>0&&<><h3 className="unknown-label">适用情况待确认</h3>{noteList(unknown)}</>}{!playable.length&&<p className="empty">没有已确认符合条件的笔记。</p>}</>}</div><div className="library-foot">知识会随着新的攻略持续更新</div></aside>
      <main className="reading" data-card-season={prefs.view==='notes'?loader.noteSeason:undefined}>{active?<><NoteHeading note={active} reading={reading} zipSeason={prefs.view==='notes'?(noteSeasonScope==='all'?season:noteSeasonScope):undefined} name={name} dirty={dirty} editing={editing} onEdit={()=>{if(!activeEditable&&!editing)return;if(!loader.verified&&!editing){setToast('正在确认最新版本，请稍后编辑');return;}if(editing){if(leave())setEditing(false);}else if(!dirty)setEditing(true);else setToast('修改未保存，请保存或取消');}} onPlayer={player=>patch({branchPlayers:{...prefs.branchPlayers,[active.id]:player}})} onExport={()=>{const text=reading?.markdown??('# '+active.title+'\n\n'+(reading?.opening?reading.opening+'\n\n':'')+(reading?.sections??[]).map(s=>'## '+s.title+'\n\n'+s.markdown).join('\n'));const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type:'text/markdown;charset=utf-8'}));a.download=active.title+'.md';a.click();URL.revokeObjectURL(a.href);}}/>{session.role==='admin'&&session.sync?.conflict_note_ids?.includes(active.id)&&<p className="conflict" role="status">当前笔记有同步冲突，请从账号区的“同步冲突”选择最终正文；其他笔记可以继续编辑。</p>}{capabilities.localTools&&<MarkdownSyncPanel note={family!} onResolved={()=>void load()}/>}{prefs.view==='play'&&prefs.banned.length>0&&<div className={'availability '+availability(active,prefs.banned)}>{({playable:'当前禁用条件下已确认可玩',unplayable:'当前禁用条件下不可玩',unknown:'当前禁用条件下是否可玩待确认'})[availability(active,prefs.banned)]}</div>}
      {editing&&capabilities.editNotes?<div className="content-scroll" ref={bindContent}><fieldset className="reader-edit-fieldset" disabled={!loader.verified||!activeEditable}>{active.document?<StructuredEditor key={active.id+active.revision} note={active} onSaved={saved} onCancel={()=>{if(leave())setEditing(false);}} onDirty={setDirty}/>:reading?.scope_sections?<BranchEditor key={active.id+active.revision+reading.player} note={family!} document={reading} onSaved={saved} onCancel={()=>{if(leave())setEditing(false);}} onDirty={setDirty}/>:<Editor key={active.id+active.revision} note={active} options={displayOptions} onSaved={saved} onCancel={()=>{if(leave())setEditing(false);}} onDirty={setDirty}/>}</fieldset></div>:<><NotePhaseNavigation sections={sectionNames} section={section} onSection={changeSection}/><ReadingCards key={active.id} noteTools seasonTabs={prefs.view==='notes'}><div className="content-scroll" ref={bindContent}>{reading?.opening&&<div className="guide-opening prose">{reading.document?<JsonReading body={reading.document} nodes={reading.document.nodes.slice(0,reading.document.nodes.findIndex(n=>n.type==='heading'&&n.level===2)).filter(n=>!(n.type==='heading'&&n.level===1))} note={active} onNote={navigateReading}/>:<Markdown>{reading.opening}</Markdown>}</div>}{reading&&!reading.profile&&active.meta&&<LineupOverview key={readingKey} note={active} operations={reading?.overview_operations} onNote={navigateReading}/>} {!reading?<p className={readerError?'error':'empty'}>{readerError||'正在载入阅读内容…'}{readerError&&<button onClick={()=>loader.reload()}>重试</button>}</p>:reading.profile?<Reading overview={active.meta&&<LineupOverview key={readingKey} note={active} operations={reading?.overview_operations} onNote={navigateReading}/>} document={reading} section={section} full={prefs.view==='notes'} note={active} onNote={navigateReading} onSection={changeSection} banned={prefs.view==='play'?prefs.banned:[]}/>:prefs.view==='notes'||mobile?<>{active.meta&&<MetaView note={active} name={name}/>}<Tactics note={active} name={name} routes variants/> {sectionNames.map(s=><Strategy key={s} title={s} claims={scopedClaims(active.claims.filter(c=>c.section===s))}/>)}</>:<><div className="stage-heading"><span className="stage-marker">{stage?'◉':'◇'}</span><h2>{section}</h2><span className="muted">{section==='运营节奏'?`${active.meta?.operation_routes?.length??0} 种节奏`:rows.length?`${rows.length} 条建议`:'待补充'}</span></div>{stage&&active.meta&&!(stage==='late'&&active.meta.late_variants?.length)&&<div className="formation"><h3>本阶段英雄组成</h3>{active.meta.compositions[stage].length?active.meta.compositions[stage].map((m,i)=><div className="formation-member" key={i}><EntityChip ids={[m.hero]} label={name(m.hero)}/><span className={'badge '+(m.necessity==='required'?'jade':'')}>{m.necessity==='required'?'必需':'可选'}</span><p><EntityText>{m.role}</EntityText>{m.replaces&&<>；替换 <EntityChip ids={[m.replaces]} label={name(m.replaces)}/></>}{m.replacement_note&&`：${m.replacement_note}`}</p></div>):<p className="muted">暂无已确认的本阶段英雄组成</p>}</div>}<Tactics note={active} name={name} banned={prefs.banned} routes={section==='运营节奏'} variants={section==='阵容组成'||stage==='late'}/>{section!=='运营节奏'&&<Strategy title="" claims={rows}/>} {section==='禁用阵营适用情况'&&active.meta?.ban_conditions.map(c=><div className="advice" key={c.faction}><strong>{name(c.faction)}被禁：{({playable:'可玩',unplayable:'不可玩',unknown:'待确认'})[c.status]}</strong><p>{c.reason}</p></div>)}</>}
      {!!active.conflicts?.length&&<div className="conflict">有 {active.conflicts.length} 项新证据与人工修订冲突，编辑笔记时可查看。</div>}{!reading?.profile&&<div className="related"><h3>关联知识</h3>{active.related.map(n=><button key={n.id} className="link-button" onClick={()=>select(n.id,'notes')}>{n.title}</button>)}</div>}</div></ReadingCards></>}
      </>:<div className="empty"><span className="symbol">◈</span><h2>{family?'正在载入打法':!notes.length||prefs.view==='play'&&!notes.some(n=>n.type==='lineup')?(prefs.view==='notes'?'当前筛选条件下没有笔记':'暂无 '+season+' 笔记'):'载入一套打法'}</h2><p>{readerError||(family?'正在载入当前棋手内容…':'从目录选择攻略，开始阶段速查。')}</p>{family&&readerError&&<button onClick={()=>loader.reload()}>重新载入</button>}{prefs.view==='notes'&&<NoteZipExport key={noteSeasonScope} season={noteSeasonScope==='all'?season:noteSeasonScope}/>}</div>}</main>
      {active&&!editing&&<NoteQuickPanel sections={reading?.profile?quickSections(reading.sections):quick.filter(s=>s!=='运营节奏'||active.meta?.operation_routes?.length)} section={section} onSection={changeSection} opponent={opponent} onOpponent={setOpponent} opponents={allEntities.filter(e=>e.category==='heroes'||e.category==='lineup')} matchups={active.meta?.matchups} generalSection={reading?.profile?resolveReadingSection(reading,[2,3,4].includes(reading.layout_version??0)?'制敌手段':'克制手段'):'克制手段'}/>}
    </div>}
  </ReviewProvider></div></EntityScope></CardProvider>;
}
function Strategy({title,claims}:{title:string;claims:Note['claims']}){return <section className="strategy" data-section={title}>{title&&<h2>{title}</h2>}{claims.length?claims.map((c,i)=><article className="advice" key={i}>{!!c.route_names?.length&&<span className="badge jade">{c.route_names.join('、')}</span>}<div className="prose"><Markdown components={{a:({href,children})=><a href={href} target="_blank" rel="noreferrer">{children}</a>}}>{(c.inference?'推测：':'')+(c.condition&&!c.text.includes(c.condition)?`当${c.condition}${c.condition.endsWith('时')?'':'时'}，`:'')+c.text}</Markdown></div></article>):<p className="empty">暂无已确认的通用策略</p>}</section>;}
function MetaView({note,name}:{note:Note;name:(id:string)=>string}){
 const meta=note.meta!;
 const chips=(ids:string[],empty='待确认')=>ids.length?ids.map(id=><EntityChip key={id} ids={[id]} label={name(id)}/>):empty;
 return <section className="meta-view"><EntityText><h2>阵容信息</h2><p>必须阵营：{meta.required_factions.map(name).join('、')||(meta.late_variants?.length?'随组合查看':'待确认')}</p><p>适用棋手：{chips(meta.players)}</p><p>{meta.late_variants?.length?'共用核心英雄':'核心英雄'}：{chips(meta.core_heroes,meta.late_variants?.length?'随组合查看':'待确认')}</p>{(['early','middle','late'] as const).map((stage,i)=><div key={stage}><h3>{['前期','中期','后期'][i]}组成</h3>{meta.compositions[stage].length?meta.compositions[stage].map((m,j)=><p key={j}><EntityChip ids={[m.hero]} label={name(m.hero)}/>（{m.necessity==='required'?'必需':'可选'}）：{m.role}{m.replaces&&<>；替换 <EntityChip ids={[m.replaces]} label={name(m.replaces)}/></>} <EntityText>{m.replacement_note}</EntityText></p>):<p className="muted">待确认</p>}</div>)}{meta.ban_conditions.map(c=><p key={c.faction}>{name(c.faction)}被禁：{({playable:'可玩',unplayable:'不可玩',unknown:'待确认'})[c.status]} {c.reason}</p>)}</EntityText></section>;
}
createRoot(document.getElementById('root')!).render(<AuthProvider><SeasonWorkbench/></AuthProvider>);

import './mobileReading.css';

import './proposalNavigation.css';
