import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import {CardVersionColumns} from './Cards';
import type {CardDetail} from './types';

function card(id:string,name:string,effect:string):CardDetail {
 return {id,name,effect,category:'heroes',aliases:[],faction:{id:'none',name:'无阵营'},
  tier:3,awakened:true,skills:[],skills_source:null,stats:{},attributes:{},sources:[],
  retrieved_at:null,version:null};
}

it('puts the selected season first and shows the other season’s own awakened card',()=>{
 const s1=card('card:5113','猪八戒','旧赛季效果');
 const s2=card('card:1015113','无忧猛士·猪八戒','新赛季效果');
 const html=renderToStaticMarkup(<CardVersionColumns season="S2" card={s2} references={[{season:'S1',card:s1}]}/>);
 expect(html).toMatch(/S2 当前赛季.*新赛季效果.*S1.*旧赛季效果/);
 expect(html).toContain('无忧猛士·猪八戒（觉醒）');
 expect(html).toContain('猪八戒（觉醒）');
 const reversed=renderToStaticMarkup(<CardVersionColumns season="S1" card={s1} references={[{season:'S2',card:s2}]}/>);
 expect(reversed).toMatch(/S1 当前赛季.*旧赛季效果.*S2.*新赛季效果/);
});
