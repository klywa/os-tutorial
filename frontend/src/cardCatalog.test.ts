import {afterEach,expect,it,vi} from 'vitest';
import {loadCardCatalog,checkCardVersion,cardPath,mergeCardCatalogs} from './cardCatalog';
import {splitEntities} from './entityText';
import {argumentCardIds} from './templateAction';
import type {CardSummary} from './types';
import {resetSessionRequests} from './sessionRequest';
import {currentSeason,setCurrentSeason} from './seasons';
afterEach(()=>{setCurrentSeason('S1');resetSessionRequests();vi.unstubAllGlobals();});
it('shares concurrent card reads in the same generation and workspace',async()=>{
 let finish!:(r:Response)=>void;const fetcher=vi.fn(()=>new Promise<Response>(resolve=>{finish=resolve;}));vi.stubGlobal('fetch',fetcher);
 const a=loadCardCatalog('w'),b=loadCardCatalog('w');await vi.waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(1));finish(new Response('[]'));
 expect(await a).toEqual([]);expect(await b).toEqual([]);
});
it('separates workspaces and allows retries after a failure',async()=>{
 const fetcher=vi.fn().mockImplementation(async()=>new Response('[]'));vi.stubGlobal('fetch',fetcher);
 await Promise.all([loadCardCatalog('one'),loadCardCatalog('two')]);expect(fetcher).toHaveBeenCalledTimes(2);
 fetcher.mockRejectedValueOnce(new Error('offline'));await expect(loadCardCatalog('one')).rejects.toThrow('offline');
 expect(await loadCardCatalog('one')).toEqual([]);expect(fetcher).toHaveBeenCalledTimes(4);
});
it('does not reuse an old session request or let its cleanup remove a new request',async()=>{
 const finish:((r:Response)=>void)[]=[];const fetcher=vi.fn(()=>new Promise<Response>(resolve=>finish.push(resolve)));vi.stubGlobal('fetch',fetcher);
 const old=loadCardCatalog('w');const oldResult=expect(old).rejects.toThrow();await vi.waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(1));resetSessionRequests();
 const next=loadCardCatalog('w');await vi.waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(2));finish[0](new Response('[]'));await oldResult;
 const shared=loadCardCatalog('w');finish[1](new Response('[]'));await Promise.all([next,shared]);expect(fetcher).toHaveBeenCalledTimes(2);
});
it('pins details and catalog reads to the checked version and resets on logout',async()=>{
 const fetcher=vi.fn().mockImplementation(async(input:string)=>new Response(input.includes('status')?JSON.stringify({version:'a'.repeat(64),state:'success'}):'[]'));
 vi.stubGlobal('fetch',fetcher);
 await Promise.all([checkCardVersion(),checkCardVersion()]);
 expect(fetcher).toHaveBeenCalledTimes(1);
 expect(cardPath('hero:1')).toContain('?version='+ 'a'.repeat(64));
 await loadCardCatalog();expect(fetcher.mock.calls[1][0]).toContain('?version='+ 'a'.repeat(64));
 resetSessionRequests();expect(cardPath('hero:1')).toBe('cards/hero%3A1');
});
it('rejects a delayed status response after identity reset',async()=>{
 let finish!:(r:Response)=>void;vi.stubGlobal('fetch',()=>new Promise<Response>(resolve=>{finish=resolve;}));
 const pending=checkCardVersion(),result=expect(pending).rejects.toThrow();resetSessionRequests();
 finish(new Response(JSON.stringify({version:'b'.repeat(64)})));await result;
 expect(cardPath('hero:1')).not.toContain('version');
});
it('rejects an older catalog that finishes after a newer version was selected',async()=>{
 let selected='a'.repeat(64),finish!:(r:Response)=>void;
 vi.stubGlobal('fetch',vi.fn((input:string)=>{
  if(input.includes('status'))return Promise.resolve(new Response(JSON.stringify({version:selected,state:'success'})));
  if(input.includes('a'.repeat(64)))return new Promise<Response>(resolve=>{finish=resolve;});
  return Promise.resolve(new Response('[]'));
 }));
 await checkCardVersion();const old=loadCardCatalog(),rejected=expect(old).rejects.toThrow('卡牌版本已更新');
 await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
 selected='b'.repeat(64);await checkCardVersion();await loadCardCatalog();
 finish(new Response('[]'));await rejected;
});
it('pins a file catalog and detail to its own season without changing the current season',async()=>{
 const fetcher=vi.fn(async(input:string)=>{
  const s2=input.includes('season=S2');
  return new Response(JSON.stringify(input.includes('status')?{version:s2?'v2':'v1'}:[{id:'hero:1',name:s2?'S2英雄':'S1英雄'}]));
 });
 vi.stubGlobal('fetch',fetcher);
 await Promise.all([checkCardVersion('S1','w'),checkCardVersion('S2','w')]);
 const [first,second]=await Promise.all([loadCardCatalog('w','S1'),loadCardCatalog('w','S2')]);
 expect(first[0]).toMatchObject({name:'S1英雄',catalog_version:'v1'});
 expect(second[0]).toMatchObject({name:'S2英雄',catalog_version:'v2'});
 expect(cardPath('hero:1',second[0].catalog_version,'S2')).toBe('cards/hero%3A1?version=v2&season=S2');
 expect(currentSeason()).toBe('S1');
});
it('recognizes an S2-only card in template text and fixed arguments while keeping shared cards in the preferred season',()=>{
 const hero=(id:string,name:string,effect:string,awakened=false):CardSummary=>
  ({id,name,effect,category:'heroes',aliases:[],awakened,faction:{id:'',name:''},tier:null});
 const s1=[hero('hero:1','李白','S1 效果')];
 const s2=[hero('hero:1','李白','S2 效果'),hero('s2:li-awake','李白','S2 觉醒效果',true),
  hero('s2:jin','金蝉','合成时升级'),hero('s2:jin-awake','金蝉','觉醒后升级',true)];
 const cards=mergeCardCatalogs(s1,s2);
 expect(splitEntities('购买金蝉',cards)).toEqual([{text:'购买'},{text:'金蝉',ids:['s2:jin','s2:jin-awake']}]);
 expect(argumentCardIds({id:'arg1',key:'arg1',name:'选中',type:'entity',entity_categories:['heroes']},'金蝉',cards))
  .toEqual(['s2:jin','s2:jin-awake']);
 expect(cards.filter(card=>card.name==='李白').map(card=>card.effect)).toEqual(['S1 效果']);
 expect(mergeCardCatalogs(s2,s1).filter(card=>card.name==='李白').map(card=>card.effect)).toEqual(['S2 效果','S2 觉醒效果']);
});
