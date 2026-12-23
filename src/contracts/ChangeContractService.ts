import * as vscode from 'vscode';
import {randomUUID,createHash} from 'node:crypto';
import type {SourcePasteModel, AIAnnotation} from '../sourcePasteModel';
import {ChangeContract, ContractRuleKind, ContractAssessment, MAX_CONTRACTS, validContract, assessContract, buildHandoff} from './contractCore';
const STORAGE_KEY='vibeit.changeContracts.v1';

/** Isolated extension-owned state. No migration or mutation of legacy annotations. */
export class ChangeContractService implements vscode.Disposable {
  private contracts:ChangeContract[]=[];
  private readonly change=new vscode.EventEmitter<void>();
  readonly onDidChange=this.change.event;
  private saveQueue:Promise<void>=Promise.resolve();
  private readonly subscriptions:vscode.Disposable[]=[];
  constructor(private readonly context:vscode.ExtensionContext, private readonly model:SourcePasteModel) {
    const raw=context.workspaceState.get<unknown>(STORAGE_KEY,[]);
    this.contracts=Array.isArray(raw)?raw.filter(validContract).slice(0,MAX_CONTRACTS):[];
    this.subscriptions.push(model.onDidChange(()=>this.change.fire()));
  }
  dispose():void {this.subscriptions.forEach(x=>x.dispose());this.change.dispose();}
  list():ChangeContract[] {return this.contracts.map(c=>({...c,rules:c.rules.map(r=>({...r}))}));}
  assessment(c:ChangeContract):ContractAssessment {
    const annotation=this.model.getAnnotationById(c.annotationId);
    return assessContract(c,annotation?.fullText, !annotation || annotation.rangeTrackingStatus==='needs-relink');
  }
  annotation(c:ChangeContract):AIAnnotation|undefined {return this.model.getAnnotationById(c.annotationId);}
  private async persist():Promise<void> {
    const state=this.list();
    // serialize writes; never overwrite newer local edits with an earlier snapshot
    const write=this.saveQueue.catch(()=>undefined).then(()=>this.context.workspaceState.update(STORAGE_KEY,state));
    this.saveQueue=write;
    await write;
    this.change.fire();
  }
  async create(annotationId:string,title:string):Promise<ChangeContract> {
    const a=this.model.getAnnotationById(annotationId);
    if(!a){throw Error('Choose an existing contribution before creating a Change Contract.');}
    if(this.contracts.length>=MAX_CONTRACTS){throw Error('Contract limit reached. Retire and archive some contracts before adding more.');}
    const value=title.trim();
    if(!value || value.length>200){throw Error('Use a contract title of 1–200 characters.');}
    const at=new Date().toISOString();
    const contract:ChangeContract={schema:1,id:randomUUID(),annotationId,title:value,state:'active',
      createdAt:at,updatedAt:at,originHash:createHash('sha256').update(a.fullText.replace(/\r\n?/g,'\n')).digest('hex'),
      originVersion:a.versions.at(-1)?.version??0,rules:[],approvedByDeveloper:true,
      reviewedHash:createHash('sha256').update(a.fullText.replace(/\r\n?/g,'\n')).digest('hex'),reviewedAt:at};
    this.contracts.push(contract);await this.persist();return contract;
  }
  async addRule(id:string,kind:ContractRuleKind,text:string):Promise<void> {
    const c=this.contracts.find(c=>c.id===id);
    if(!c||c.state!=='active'){throw Error('Choose an active contract.');}
    const value=text.trim();
    if(!value||value.length>500){throw Error('Requirement must contain 1–500 characters.');}
    if(!['must-contain','must-not-contain','manual-review'].includes(kind))throw Error('Unknown rule type.');
    if(c.rules.length>=20){throw Error('A contract can have no more than 20 rules.');}
    if(c.rules.some(r=>r.kind===kind&&r.text===value)){throw Error('This rule already exists.');}
    c.rules.push({id:randomUUID(),kind,text:value});c.updatedAt=new Date().toISOString();await this.persist();
  }
  /** Explicit acknowledgment only. Does not imply tests, semantic validity, or attribution. */
  async acknowledgeCurrentRevision(id:string,expectedHash?:string):Promise<void> {
    const c=this.contracts.find(c=>c.id===id);
    if(!c||c.state!=='active'){throw Error('Choose an active contract.');}
    const a=this.annotation(c);
    if(!a||a.rangeTrackingStatus==='needs-relink'){throw Error('Relink the annotation before acknowledging its code.');}
    const currentHash=createHash('sha256').update(a.fullText.replace(/\r\n?/g,'\n')).digest('hex');
    if(expectedHash!==undefined&&currentHash!==expectedHash)throw Error('Code changed during review. Reopen the contribution and review it again.');
    c.reviewedHash=currentHash;
    c.reviewedAt=new Date().toISOString();c.updatedAt=c.reviewedAt;
    await this.persist();
  }
  async deleteRule(id:string,ruleId:string):Promise<void> {
    const c=this.contracts.find(c=>c.id===id);if(!c){return;}
    if(c.state!=='active'){throw Error('Reactivate this contract before editing its rules.');}
    c.rules=c.rules.filter(x=>x.id!==ruleId);c.updatedAt=new Date().toISOString();await this.persist();
  }
  async setState(id:string,state:'active'|'retired'):Promise<void> {
    const c=this.contracts.find(c=>c.id===id);if(!c){throw Error('Contract not found.');}
    c.state=state;c.updatedAt=new Date().toISOString();await this.persist();
  }
  async makeHandoff(id:string):Promise<string> {
    const c=this.contracts.find(c=>c.id===id);
    if(!c || c.state!=='active' || !c.rules.length){throw Error('Create at least one approved requirement first.');}
    const a=this.annotation(c),name=a?vscode.workspace.asRelativePath(vscode.Uri.parse(a.uri)):'Historical contribution (file not available)';
    return buildHandoff(c,name,c.rules);
  }
}
