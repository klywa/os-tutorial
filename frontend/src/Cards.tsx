import {CardTags,CardTagQueue,canShowCardTags} from './CardTags';
import {useEffect,useMemo,useState,useRef} from 'react';
import {api,cardMatches} from './model';
import {CardImage,CardKeywords} from './EntityCards';
import {cardCategories as categories,cardSnapshotPath} from './cardCatalog';
import type {CardSnapshotVersion} from './cardCatalog';
import {useAuth,useCapabilities} from './auth';
import type {Season} from './seasons';
import OfficialSync from './OfficialSync';
import type {CardDetail,CardSummary,CardFilters,PlayerSkillGroup} from './types';
const initial:CardFilters={query:'',category:'',faction:'',tier:'',awakened:''};

function PlayerSkills({groups}:{groups:PlayerSkillGroup[]}){
  return <section><h3>棋手技能</h3>{groups.length?groups.map((group,i)=>
    <section key={i}><h4>{group.name}</h4>
      {group.level!=null&&<p className="muted">官网等级标记：{group.level}级</p>}
      {group.references.length>0&&<p>关联卡牌：{group.references.map(ref=>ref.name).join('、')}</p>}
      {group.cards.map(skill=><div className="card-skill" key={skill.id}>
        <h5>{skill.name}</h5><p>{skill.effect||'官网未提供效果说明。'}</p>
        {skill.acquisition&&<p>获得方式：{skill.acquisition}</p>}
        {skill.stage&&<p>出现阶段：{skill.stage}</p>}
        {skill.options.length>0&&<p>后续选项：{skill.options.map(ref=>ref.name).join('、')}</p>}
      </div>)}
    </section>):<p className="muted">未提供</p>}
  </section>;
}

type OtherVersion = CardSnapshotVersion;
type DetailResult = {key:string;card?:CardDetail;error?:string};
type ReferenceResult = {key:string;versions?:OtherVersion[];error?:string};

function CardVersion({season,card,primary,onTagsUpdated}:{
 season:Season;card:CardDetail;primary?:boolean;onTagsUpdated?:()=>void;
}){
 const sources=card.sources??[];
 return <article className={'card-detail card-version'+(primary?'':' card-version-reference')} aria-label={season+' '+card.name}>
  <p className="card-version-season">{season}{primary?' 当前赛季':''}</p>
  <h2>{card.name}{card.awakened?'（觉醒）':''}</h2>
  <div className="chips"><span className="badge jade">{categories[card.category]}</span>
   <span className="badge">{card.faction.name}</span>{card.tier!==null&&<span className="badge">{card.tier}品阶</span>}
  </div>
  <div className="card-version-overview">
   <section><h3>卡牌效果</h3><p>{card.effect}</p></section>
   <CardImage card={card} large/>
  </div>
  {primary&&onTagsUpdated&&canShowCardTags(season,card.category)&&<CardTags key={card.id} id={card.id} updated={onTagsUpdated}/>}
  <CardKeywords keywords={card.keywords}/>
  {card.category==='players'?<PlayerSkills groups={card.player_skill_groups??[]}/>:<section>
   <h3>技能与等级强化</h3>
   {card.skills_source&&card.skills_source!==card.id&&<p className="muted">官网未单独提供本觉醒卡技能；以下为对应普通英雄技能，不代表额外觉醒强化。</p>}
   {card.skills.length?card.skills.map(skill=><div className="card-skill" key={skill.id}><h4>{skill.name}</h4>
    <p>{skill.effect||'未提供'}</p>{skill.enhancements.map((entry,i)=><p className="card-enhancement" key={i}><strong>{entry.level}级</strong> {entry.effect}</p>)}
   </div>):<p className="muted">未提供</p>}
  </section>}
  <section><h3>基础属性</h3>{Object.keys(card.stats).length?<dl className="card-stats">{Object.entries(card.stats).map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>:<p className="muted">未提供</p>}</section>
  <section><h3>其他属性</h3>{Object.keys(card.attributes).length?<dl>{Object.entries(card.attributes).map(([label,value])=><div key={label}><dt>{label}</dt><dd>{typeof value==='object'?JSON.stringify(value):String(value)}</dd></div>)}</dl>:<p className="muted">未提供</p>}</section>
  <footer className="muted">
   <p>资料版本：{card.version||season}{card.retrieved_at&&<> · 资料日期：{card.retrieved_at.slice(0,10)}</>}</p>
   {sources.length>0&&<div>{sources.map((source,i)=><a key={source} href={source} target="_blank" rel="noreferrer">官网数据 {i+1}</a>)}</div>}
  </footer>
 </article>;
}

export function CardVersionColumns({season,card,references,onTagsUpdated}:{
 season:Season;card:CardDetail;references:OtherVersion[];onTagsUpdated?:()=>void;
}){
 return <>
  {references.length>0&&<p className="card-version-scroll-hint muted">向右滑动查看{references.map(entry=>entry.season).join('、')}资料</p>}
  <div className="card-version-columns" role="region" aria-label="卡牌赛季详情" tabIndex={references.length?0:undefined}>
   <CardVersion season={season} card={card} primary onTagsUpdated={onTagsUpdated}/>
   {references.map(entry=><CardVersion key={entry.season} season={entry.season} card={entry.card}/>)}
  </div>
 </>;
}

export default function Cards({season='S1'}:{season?:Season}={}){
  const {session}=useAuth(),capabilities=useCapabilities();
  const [tagEpoch,setTagEpoch]=useState(0);
  const loadEpoch=useRef(0);
  const [cards,setCards]=useState<CardSummary[]>([]),[filters,setFilters]=useState(initial);
  const [selected,setSelected]=useState(''),[detail,setDetail]=useState<DetailResult>();
  const [reference,setReference]=useState<ReferenceResult>(),[referenceAttempt,setReferenceAttempt]=useState(0);
  const [error,setError]=useState(''),[loading,setLoading]=useState(true);
  async function load(){
   const epoch=++loadEpoch.current;
   setLoading(true);
   setError('');
   try{
    const result=await api<CardSummary[]>(cardSnapshotPath(season));
    if(epoch===loadEpoch.current)setCards(result);
   }catch(e){
    if(epoch===loadEpoch.current)setError((e as Error).message);
   }finally{
    if(epoch===loadEpoch.current)setLoading(false);
   }
  }
  useEffect(()=>{void load();return()=>{loadEpoch.current++;};},[season]);
  const visible=useMemo(()=>cards.filter(c=>cardMatches(c,filters)),[cards,filters]);
  const active=loading?'':visible.find(c=>c.id===selected)?.id??visible[0]?.id??'';
  const activeKey=season+'|'+active;
  const factions=useMemo(()=>Array.from(new Map(cards.map(c=>[c.faction.id||'none',c.faction.name])).entries()),[cards]);
  useEffect(()=>{
   setDetail(undefined);
   if(!active)return;
   let current=true;
   void api<CardDetail>(cardSnapshotPath(season,active)).then(card=>{
    if(current)setDetail({key:activeKey,card});
   }).catch(e=>{
    if(current)setDetail({key:activeKey,error:(e as Error).message});
   });
   return()=>{current=false;};
  },[active,activeKey,season]);
  useEffect(()=>{
   setReference(undefined);
   if(!active)return;
   let current=true;
   void api<OtherVersion[]>(cardSnapshotPath(season,active,'versions')).then(versions=>{
    if(current)setReference({key:activeKey,versions});
   }).catch(e=>{
    if(current)setReference({key:activeKey,error:(e as Error).message});
   });
   return()=>{current=false;};
  },[active,activeKey,season,referenceAttempt]);
  const currentDetail=detail?.key===activeKey?detail:undefined;
  const currentReference=reference?.key===activeKey?reference:undefined;
  const patch=(p:Partial<CardFilters>)=>setFilters(f=>({...f,...p}));
  return <div className="cards-page"><div className="page-heading"><div><h1>卡牌库</h1><p>{season} 卡牌档案</p></div><span className="count">{visible.length} / {cards.length} 项</span></div>
    {season==='S1'&&capabilities.localTools&&<OfficialSync archiveView/>}
    {error&&<div className="error" role="alert">{error}<button onClick={()=>void load()}>重试</button></div>}
    {season==='S1'&&session.role==='admin'&&<CardTagQueue epoch={tagEpoch} select={id=>{setFilters(initial);setSelected(id);}}/>}
    <div className="card-filters"><input aria-label="搜索卡牌" placeholder="搜索名称、别名、效果或关键词" value={filters.query} onChange={e=>patch({query:e.target.value})}/>
      <select aria-label="卡牌类别" value={filters.category} onChange={e=>patch({category:e.target.value})}><option value="">全部类别</option>{Object.entries(categories).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select>
      <select aria-label="卡牌阵营" value={filters.faction} onChange={e=>patch({faction:e.target.value})}><option value="">全部阵营</option>{factions.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select>
      <select aria-label="英雄品阶" value={filters.tier} onChange={e=>patch({tier:e.target.value})}><option value="">全部品阶</option>{[1,2,3,4,5].map(n=><option key={n} value={n}>{n}品阶英雄</option>)}</select>
      <select aria-label="觉醒状态" value={filters.awakened} onChange={e=>patch({awakened:e.target.value})}><option value="">全部状态</option><option value="normal">普通英雄</option><option value="awakened">觉醒英雄</option></select>
      <button className="quiet" onClick={()=>setFilters(initial)}>清除筛选</button></div>
    {loading?<p className="empty">正在载入卡牌…</p>:<div className="card-layout"><aside className="card-list" aria-label="卡牌列表">{visible.map(c=><button key={c.id} className={'card-option '+(c.id===active?'selected':'')} onClick={()=>setSelected(c.id)}><CardImage card={c}/><strong>{c.name}{c.awakened?'（觉醒）':''}</strong><small>{categories[c.category]} · {c.faction.name}{c.tier!==null?` · ${c.tier}品阶`:''}</small></button>)}{!visible.length&&<p className="empty">{season!=='S1'&&!cards.length?'暂无 '+season+' 卡牌数据':'没有符合条件的卡牌。'}</p>}</aside>
      <main className="card-detail-area">
       {currentDetail?.card?<div key={activeKey}>
        <CardVersionColumns season={season} card={currentDetail.card} references={currentReference?.versions??[]} onTagsUpdated={()=>setTagEpoch(i=>i+1)}/>
        {!currentReference?<p className="muted" role="status">正在载入其他赛季资料…</p>:
         currentReference.error?<div className="error" role="alert">其他赛季资料加载失败。<button onClick={()=>setReferenceAttempt(i=>i+1)}>重试</button></div>:
         !currentReference.versions?.length?<p className="muted">其他赛季暂无对应卡牌。</p>:null}
       </div>:currentDetail?.error?<div className="error" role="alert">{currentDetail.error}<button onClick={()=>void load()}>重试</button></div>:
        active?<p className="empty">正在载入详情…</p>:<p className="empty">选择卡牌查看详情。</p>}
      </main>
    </div>}
  </div>;
}
