import {randomUUID} from 'node:crypto';
import {DecisionRepository} from './DecisionRepository';
import {anchor,assess,Decision,DecisionRevision,latest,Lookup,validateText,contextText,RevisionReference,Anchor} from './decisionCore';
export class DecisionService {
  constructor(private readonly repository:DecisionRepository,private readonly lookup:Lookup,private readonly onChange:()=>void=()=>{}){}
  list(){return this.repository.list();}
  heads(){return this.repository.heads();}
  find(id:string){return this.repository.find(id);}
  status(d:Decision){return assess(d,this.lookup);}
  context(d:Decision){return contextText(d,this.lookup);}
  async create(requirement:string,rationale:string,rejectedApproach:string,ids:string[],rejectedRevisions:RevisionReference[]=[],expectedAnchors?:Anchor[]):Promise<string>{
    validateText(requirement,rationale,rejectedApproach);
    if(!ids.length||ids.length>30||new Set(ids).size!==ids.length)throw Error('Choose 1–30 distinct contributions.');
    const id=randomUUID();
    await this.repository.transact(draft=>{
      const anchors=ids.map(id=>anchor(this.lookup(id)));
      if(!expectedAnchors||JSON.stringify(anchors)!==JSON.stringify(expectedAnchors))throw Error('Code changed after decision preview; inspect it again.');
      if(rejectedRevisions.some(ref=>!ids.includes(ref.annotationId)||!this.lookup(ref.annotationId)?.versions.some(v=>v.id===ref.versionId&&v.version===ref.version)))throw Error('A selected rejected revision is no longer available.');
      draft.push({schema:1,id,state:'active',history:[{revision:1,at:new Date().toISOString(),requirement:requirement.trim(),rationale:rationale.trim(),rejectedApproach:rejectedApproach.trim(),anchors,rejectedRevisions,action:'create'}]});
    });
    this.onChange();
    return id;
  }
  async update(id:string,expectedRevision:number,action:'amend'|'review'|'retire'|'reactivate',changes?:Pick<DecisionRevision,'requirement'|'rationale'|'rejectedApproach'>,expectedAnchors?:DecisionRevision['anchors']):Promise<void>{
    await this.repository.transact(draft=>{
      const d=draft.find(x=>x.id===id);if(!d)throw Error('Decision no longer exists.');
      const r=latest(d);if(r.revision!==expectedRevision)throw Error('Decision changed; reopen it before editing.');
      if((d.state==='retired')!==(action==='reactivate'))throw Error('Action is not available for this decision state.');
      const next:DecisionRevision={...r,revision:r.revision+1,at:new Date().toISOString(),action};
      if(action==='amend'){
        if(!changes)throw Error('Missing amendment.');validateText(changes.requirement,changes.rationale,changes.rejectedApproach);next.requirement=changes.requirement.trim();next.rationale=changes.rationale.trim();next.rejectedApproach=changes.rejectedApproach.trim();
      }
      if(action==='review'){
        const current=r.anchors.map(a=>anchor(this.lookup(a.annotationId)));
        if(!expectedAnchors||JSON.stringify(current)!==JSON.stringify(expectedAnchors))throw Error('Code changed after preview; review again.');
        next.anchors=current;
      }
      if(action==='retire')d.state='retired';if(action==='reactivate')d.state='active';
      d.history.push(next);
    });
    this.onChange();
  }
}
