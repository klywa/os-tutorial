import type {ReactNode} from 'react';

export function TraceStagePanel({title,stage,children}:{title:string;stage:string;children:ReactNode}){
 return <details data-trace-stage={stage} name="template-trace-stage">
  <summary>{title}</summary>
  <div className="template-trace-stage-body">{children}</div>
 </details>;
}
