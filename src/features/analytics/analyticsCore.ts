export interface MetricRecord {id:string;uri:string;fileLabel:string;recordedAt:number;tool:string;model:string;reviewReasons:string[];versions:{recordedAt:number;origin?:string;tool:string;model:string}[];}
export interface MetricFilter {since?:number;agent?:string;uri?:string;}
export function buildAnalytics(records:readonly MetricRecord[],filter:MetricFilter={}) {
 const selected=records.filter(r=>(!filter.agent||r.tool===filter.agent)&&(!filter.uri||r.uri===filter.uri)&&(filter.since===undefined||r.recordedAt>=filter.since||r.versions.some(v=>v.recordedAt>=filter.since!)));
 const agents=new Map<string,number>(),models=new Map<string,number>(),files=new Map<string,{uri:string;label:string;contributions:number;revisions:number;pending:number}>();
 let revisions=0,capturedRevisions=0,unknownRevisions=0,pending=0;
 for(const r of selected){agents.set(r.tool,(agents.get(r.tool)??0)+1);const key=r.model||'Unknown';models.set(key,(models.get(key)??0)+1);
 const history=r.versions.slice(1).filter(v=>filter.since===undefined||v.recordedAt>=filter.since);revisions+=history.length;capturedRevisions+=history.filter(v=>v.origin==='captured-source').length;unknownRevisions+=history.filter(v=>v.origin!=='captured-source'&&v.origin!=='user-linked').length;
 const f=files.get(r.uri)??{uri:r.uri,label:r.fileLabel,contributions:0,revisions:0,pending:0};f.contributions++;f.revisions+=history.length;if(r.reviewReasons.length){f.pending++;pending++;}files.set(r.uri,f);}
 const breakdown=(m:Map<string,number>)=>[...m].map(([label,count])=>({label,count})).sort((a,b)=>b.count-a.count||a.label.localeCompare(b.label));
 return {contributions:selected.length,files:files.size,revisions,capturedRevisions,unknownRevisions,pending,agents:breakdown(agents),models:breakdown(models),hotspots:[...files.values()].sort((a,b)=>b.pending-a.pending||b.revisions-a.revisions||a.label.localeCompare(b.label)).slice(0,20)};
}
