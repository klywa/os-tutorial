import Markdown from './EntityMarkdown';
import {entityLabel} from './model';
import type {Entity,Matchup,ReadingDocument} from './types';

const labels:Record<string,string>={'运营节奏':'运营节奏','阵容组成':'阵容','禁用阵营适用情况':'禁用条件','核心机制':'机制','前期运营及应变':'前期','中期运营及应变':'中期','后期运营及应变':'后期','成型后提升思路':'成型提升','第一轮拍卖':'首轮拍卖','第二轮拍卖':'二轮拍卖','第三轮拍卖':'三轮拍卖','推荐天赋及原因':'天赋','站位技巧':'站位','推荐装备':'装备','终局技巧':'终局','克制手段':'克制本阵容','制敌手段':'制敌手段'};

type NavigationProps={sections:string[];section:string;onSection:(section:string)=>void};
function SectionButtons({sections,section,onSection}:NavigationProps){
 return <>{sections.map(title=><button type="button" key={title} className={section===title?'selected':''} onClick={()=>onSection(title)}>{labels[title]??title}</button>)}</>;
}

export function NotePhaseNavigation(props:NavigationProps){
 return !!props.sections.length&&<div className="phase-nav" aria-label="攻略章节"><SectionButtons {...props}/></div>;
}

export function quickSections(sections:ReadingDocument['sections']){
 return sections.map(section=>section.title).filter(title=>title!=='阵容概览与成员清单'&&title!=='关联知识');
}

export default function NoteQuickPanel({opponent,onOpponent,opponents,matchups=[],generalSection,...navigation}:NavigationProps&{opponent:string;onOpponent:(id:string)=>void;opponents:Entity[];matchups?:Matchup[];generalSection?:string}){
 const rows=matchups.filter(matchup=>matchup.target===opponent);
 return <aside className="quick-panel" aria-label="对局速查">
  <div className="quick-heading"><span>✦</span><h2>对局速查</h2></div>
  <p className="muted">关键回合，直接找到需要的建议。</p>
  <div className="quick-buttons"><SectionButtons {...navigation}/></div>
  <div className="opponent"><h3>对手针对</h3>
   <select aria-label="选择对手" value={opponent} onChange={event=>onOpponent(event.target.value)}>
    <option value="">选择对手阵容或英雄</option>
    {opponents.map(entity=><option value={entity.id} key={entity.id}>{entityLabel(entity)}</option>)}
   </select>
   {opponent?rows.length?rows.map((matchup,index)=><div key={index} className="matchup"><strong>{matchup.condition||'针对建议'}</strong><Markdown>{matchup.text}</Markdown></div>):<p className="empty">暂无针对该对手的已确认策略。{generalSection&&'可查看通用针对策略。'}</p>:<p className="muted">选择目标查看已整理的针对建议。</p>}
   {generalSection&&<button type="button" className="link-button" onClick={()=>navigation.onSection(generalSection)}>查看通用针对策略</button>}
  </div>
  <div className="quick-hint"><span>◇</span><p>阶段建议与针对策略均来自已保存知识；缺失内容保持待确认。</p></div>
 </aside>;
}
