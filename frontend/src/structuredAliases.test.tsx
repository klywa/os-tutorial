import {it,expect} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import StructuredEditor,{StructuredFields} from './StructuredEditor';
import {parseNoteAliases} from './noteAliases';
import type {Note} from './types';

it('keeps each complete website name as one alias entry',()=>{
 expect(parseNoteAliases(' 旧名 \n大河流域 · 公孙离 · 虞姬\n旧名\n\n')).toEqual(['旧名','大河流域 · 公孙离 · 虞姬']);
});

it.each(['database','file'] as const)('edits the note name without a second level-one title field in %s mode',mode=>{
 const note={id:'n',type:'other',title:'原笔记',document:{schema_version:6,nodes:[
  {id:'title',type:'heading',level:1,title:'原笔记'},
  {id:'chapter',type:'heading',level:2,title:'正文章节'},
 ]}} as unknown as Note;
 const html=renderToStaticMarkup(<StructuredFields local={mode==='file'} note={note} onSave={async()=>{}} onCancel={()=>{}} onDirty={()=>{}}/>);
 expect(html).toMatch(/aria-label="笔记名称" value="原笔记"/);
 expect(html).not.toMatch(/aria-label="章节标题"[^>]*value="原笔记"/);
 expect(html).toMatch(/aria-label="章节标题" value="正文章节"/);
});
it('exposes existing aliases in the canonical lineup editor',()=>{
 const note={id:'n',type:'lineup',title:'原笔记',aliases:['旧名','网站名'],document:{schema_version:6,nodes:[{id:'h',type:'heading',level:1,title:'原笔记'}]}} as unknown as Note;
 const html=renderToStaticMarkup(<StructuredEditor note={note} onSaved={()=>{}} onCancel={()=>{}} onDirty={()=>{}}/>);
 expect(html).toContain('搜索别名');expect(html).toContain('旧名\n网站名');expect(html).toContain('每行一个别名');
 expect(html).toMatch(/aria-label="笔记名称" value="原笔记"/);
});
