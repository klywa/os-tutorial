import {renderToStaticMarkup} from 'react-dom/server';
import {describe,expect,it} from 'vitest';
import {PromptSections,WorkflowStageSummary} from './KnowledgeTraceDialog';

describe('knowledge field trace',()=>{
 it('nests Markdown heading disclosures without treating fenced source text as headings',()=>{
  const html=renderToStaticMarkup(<PromptSections prompt={'前言\n# 写作要求\n说明\n### 检查\n\x60\x60\x60md\n# 原文\n\x60\x60\x60\n# 文字稿\n原文片段'}/>);
  expect(html).toContain('<pre>前言</pre><details><summary>写作要求</summary>');
  expect(html).toContain('<details><summary>检查</summary><pre>\x60\x60\x60md\n# 原文\n\x60\x60\x60</pre></details></details>');
  expect(html).toContain('<details><summary>文字稿</summary><pre>原文片段</pre></details>');
 });

 it('renders the adopted value and the current field evidence as readable text',()=>{
  const html=renderToStaticMarkup(<WorkflowStageSummary stage={{label:'校验段落及证据',input:{},
   output:{decision:'采用有据内容',value:'本字段正文',evidence:[
    {source:'BV1VFsb6AEV8:p1',first:3,last:4,start:1,end:8,text:'此处是引用原文'},
   ]}}}/>);
  expect(html).toContain('本字段正文');
  expect(html).toContain('采用有据内容');
  expect(html).toContain('第 3–4 段');
  expect(html).toContain('0:01–0:08');
  expect(html).toContain('此处是引用原文');
 });
});
