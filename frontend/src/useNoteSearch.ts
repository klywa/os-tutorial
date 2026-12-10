import {useEffect,useState} from 'react';
import {librarySeasons,mergeLibraryRows,type NoteSeasonFilter} from './directoryModel';
import {currentSeason,pathForSeason} from './seasons';
import {sessionFetch} from './sessionRequest';
import {apiUrl} from './urls';

type SearchReply={ids:string[];ready:boolean};
export function useNoteSearch(query:string,ready:boolean,workspace:string,revision='',seasonScope:NoteSeasonFilter=currentSeason()){
 const season=currentSeason();
 const key=JSON.stringify([query,workspace,revision,season,seasonScope]);
 const [result,setResult]=useState({key:'',ids:[] as string[],error:'',busy:false});
 const [epoch,retry]=useState(0);
 useEffect(()=>{
  if(!query.trim()){setResult({key,ids:[],error:'',busy:false});return;}
  setResult({key,ids:[],error:'',busy:true});
  if(!ready)return;
  const controller=new AbortController();
  let live=true,retryTimer:ReturnType<typeof setTimeout>|undefined;
  const timer=setTimeout(()=>{
   const path='notes/search?q='+encodeURIComponent(query);
   const requests=librarySeasons(seasonScope,season).map(async value=>{
    const response=await sessionFetch(apiUrl(pathForSeason(path,value)),{signal:controller.signal});
    if(!response.ok)throw new Error();
    return await response.json() as SearchReply;
   });
   void Promise.all(requests).then(scoped=>{
    if(!live)return;
    const busy=scoped.some(row=>!row.ready);
    setResult({key,ids:mergeLibraryRows(scoped.map(row=>row.ids),id=>id),error:'',busy});
    if(busy)retryTimer=setTimeout(()=>retry(value=>value+1),1000);
   }).catch(()=>{
    if(live&&!controller.signal.aborted)setResult({key,ids:[],error:'全文搜索暂不可用，请恢复连接后重试。',busy:false});
   });
  },300);
  return()=>{live=false;clearTimeout(timer);clearTimeout(retryTimer);controller.abort();};
 },[key,query,ready,season,seasonScope,epoch]);
 return {busy:!!query.trim()&&(result.key!==key||result.busy),ids:result.key===key?result.ids:[],error:result.key===key?result.error:'',retry:()=>retry(value=>value+1)};
}
