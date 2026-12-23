import {providers,ProviderId} from './registry';
import {AgentEvent,validAgentEvent} from '../agents/eventSchema';
import {NormalizedFileTool,normalizeFileTools} from '../agents/fileToolCore';
/** Internal adapter boundary for the existing normalized local hook envelope.
 * The installer/runner remains provider-specific; registering metadata alone
 * does not magically support a new tool. */
export interface ProviderAdapter {
  readonly id:ProviderId;
  readonly displayName:string;
  normalizeEvent(raw:unknown):AgentEvent|undefined;
  operations(event:AgentEvent):NormalizedFileTool[];
}
export function createHookAdapter(id:ProviderId, normalizeOperations=normalizeFileTools):ProviderAdapter {
  return {id,displayName:providers[id].name,
    normalizeEvent:raw=>validAgentEvent(raw)&&raw.provider===id?raw:undefined,
    operations:event=>event.provider===id&&event.kind==='tool'&&event.succeeded===true?normalizeOperations(event.tool||'',event.input):[]};
}
function cursorOperations(eventTool:string,raw:unknown):NormalizedFileTool[]{
 if(eventTool==='CursorInsertions' && raw && typeof raw==='object'){
  const x=raw as Record<string,unknown>;
  if(typeof x.file_path==='string'&&Array.isArray(x.edits)&&x.edits.length>0&&x.edits.length<=8&&x.edits.every(e=>e&&typeof e.old_string==='string'&&typeof e.new_string==='string'&&e.new_string.length>0))return [{file:x.file_path,name:'CursorInsertions',input:{edits:x.edits}}];
  return [];
 }
 return normalizeFileTools(eventTool,raw);
}
const adapters=new Map<ProviderId,ProviderAdapter>((Object.keys(providers) as ProviderId[]).map(id=>[id,createHookAdapter(id,id==='cursor'?cursorOperations:normalizeFileTools)]));
export function adapterFor(id:ProviderId):ProviderAdapter{const adapter=adapters.get(id);if(!adapter)throw Error(`Unsupported provider: ${id}`);return adapter;}
