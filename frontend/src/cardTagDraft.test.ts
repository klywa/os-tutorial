import {expect, it} from 'vitest';
import {openTagDraft, readTagDraft} from './CardTags';

it('retains delimiter and padded values individually while editing ordinary tags',()=>{
 const tags=['旧、词',' 空格 ','普通'];
 const draft=openTagDraft(tags);
 expect(draft).toEqual({text:'普通',retained:['旧、词',' 空格 ']});
 expect(readTagDraft(draft.text,draft.retained)).toEqual([...tags].sort());
 expect(readTagDraft('普通、增加',['旧、词'])).toEqual(['普通','增加','旧、词'].sort());
});
