import {Decision,LIMIT,latest,validDecision} from './decisionCore';
export interface StateStore {get<T>(key:string,defaultValue:T):T;update(key:string,value:unknown):PromiseLike<void>;}
const KEY='vibeit.decisions.v1';
const MAX_BYTES=8*1024*1024;
function validSet(raw:unknown):raw is Decision[]{
  return Array.isArray(raw)&&raw.length<=LIMIT&&raw.every(validDecision)&&new Set(raw.map(x=>x.id)).size===raw.length&&Buffer.byteLength(JSON.stringify(raw),'utf8')<=MAX_BYTES;
}
/** Serialized copy-on-write transactions. Failed writes leave published state intact. */
export class DecisionRepository {
  private state:Decision[];
  private queue:Promise<void>=Promise.resolve();
  constructor(private readonly store:StateStore){
    const raw=store.get<unknown>(KEY,[]);
    if(!validSet(raw))throw Error('VibeGuard storage is invalid; no records were overwritten.');
    this.state=structuredClone(raw);
  }
  list():Decision[]{return structuredClone(this.state);}
  /** Lightweight views for status and list rendering; full history loaded on selection. */
  heads():Decision[]{return this.state.map(d=>({schema:1,id:d.id,state:d.state,history:[structuredClone(latest(d))]}));}
  find(id:string):Decision|undefined{const d=this.state.find(x=>x.id===id);return d?structuredClone(d):undefined;}
  transact(change:(draft:Decision[])=>void):Promise<void>{
    const write=this.queue.then(async()=>{
      const draft=this.list();change(draft);
      if(!validSet(draft))throw Error('Invalid decision transaction or storage limit reached.');
      await this.store.update(KEY,draft);this.state=draft;
    });
    this.queue=write.catch(()=>undefined);return write;
  }
}
