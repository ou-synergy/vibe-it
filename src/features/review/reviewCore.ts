export type Priority='high'|'medium'|'low';
export interface ReviewConcern {source:'contribution'|'decision'|'contract';id:string;reason:string;priority:Priority;}
export interface ReviewGroup {id:string;annotationId?:string;concerns:ReviewConcern[];priority:Priority;}
const rank:Record<Priority,number>={high:3,medium:2,low:1};
export function contributionPriority(reason:string):Priority {return /Tests failed/i.test(reason)?'high':/relink|predates|Needs review|Not sure|Missing source/i.test(reason)?'medium':'low';}
export function aggregateReviews(input:readonly {annotationId?:string;concern:ReviewConcern}[]):ReviewGroup[]{
 const groups=new Map<string,ReviewGroup>();for(const {annotationId,concern} of input){const id=annotationId?`annotation:${annotationId}`:`${concern.source}:${concern.id}`;const g=groups.get(id)??{id,annotationId,concerns:[],priority:'low'};
 if(!g.concerns.some(c=>c.source===concern.source&&c.id===concern.id&&c.reason===concern.reason))g.concerns.push(concern);
 if(rank[concern.priority]>rank[g.priority])g.priority=concern.priority;groups.set(id,g);}
 return [...groups.values()].sort((a,b)=>rank[b.priority]-rank[a.priority]||a.id.localeCompare(b.id));
}
