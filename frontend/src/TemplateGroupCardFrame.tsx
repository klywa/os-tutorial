import type {ComponentPropsWithoutRef,ReactNode,Ref} from 'react';

type FrameProps=ComponentPropsWithoutRef<'article'>&{
 heading?:ReactNode;
 titleControls?:ReactNode;
 metadata?:ReactNode;
 actions?:ReactNode;
 notices?:ReactNode;
 conditions:ReactNode;
 utterances:ReactNode;
 details?:ReactNode;
};

export default function TemplateGroupCardFrame({heading,titleControls,metadata,actions,notices,conditions,utterances,details,className,...articleProps}:FrameProps){
 return <article {...articleProps} className={className?'template-group '+className:'template-group'}>
  <header>
   <div>
    {heading&&<div className="template-card-title">{heading}</div>}
    <div className="template-title-controls">{titleControls}</div>
    <div className="template-scope">{metadata}</div>
   </div>
   {actions&&<div className="template-card-actions">{actions}</div>}
  </header>
  {notices}
  <div className="template-group-body">
   <section className="template-read-conditions" aria-label="卡牌与条件">{conditions}</section>
   {utterances}
  </div>
  {details}
 </article>;
}

export function TemplateCardUtterances({heading,caption,action,children,sectionRef}:{
 heading:string;caption:string;action?:ReactNode;children:ReactNode;sectionRef?:Ref<HTMLElement>;
}){
 return <section ref={sectionRef} className="template-read-utterances" aria-label="模板话术">
  <div className="template-utterance-heading"><h3>{heading} <small>{caption}</small></h3>{action}</div>
  {children}
 </section>;
}
