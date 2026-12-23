/** Separate project inventory from the annotation-only export list. */
export type ProjectFile={uri:string;label:string;count:number};
export function mergeProjectFiles(inventory:readonly Omit<ProjectFile,'count'>[],annotated:readonly ProjectFile[]):ProjectFile[]{
 const byUri=new Map(inventory.map(f=>[f.uri,{...f,count:0}]));
 for(const f of annotated)byUri.set(f.uri,{...f});
 return [...byUri.values()].sort((a,b)=>a.label.localeCompare(b.label));
}
