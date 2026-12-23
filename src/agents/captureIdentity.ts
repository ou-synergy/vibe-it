import {legacyModelSlot,ModelIdentity} from '../providers/modelIdentity';
interface ModelEvidence {model?:string;modelIdentity?:ModelIdentity;relatedPrompts?:{operationId:string;prompt:string;model?:string}[]}
/** A grouped transcript cannot name a single model if its operations disagree,
 * or if some operations have no recorded model. */
export function commonTranscriptModel(operations:readonly {model?:string}[]):string|undefined{
 const values=new Set(operations.map(o=>o.model?.trim()||undefined));return values.size===1?[...values][0]:undefined;
}
/** Match channel identities before enriching metadata. Never combine a hook's
 * response/selected identity with a conflicting transcript model string. */
export function reconcileCaptureModel(hook:ModelEvidence,transcript:ModelEvidence):Pick<ModelEvidence,'model'|'modelIdentity'|'relatedPrompts'>{
 const hookId=hook.modelIdentity?.id??hook.model,other=transcript.modelIdentity?.id??transcript.model;
 const transcriptMixed=!!transcript.relatedPrompts?.length&&new Set(transcript.relatedPrompts.map(p=>p.model?.trim()||undefined)).size>1;
 const conflict=transcriptMixed||!!(hookId&&other&&hookId!==other);
 const related=transcript.relatedPrompts??hook.relatedPrompts;
 if(conflict)return {model:undefined,modelIdentity:undefined,relatedPrompts:related?.map(p=>({...p,model:undefined}))};
 const identity=hook.modelIdentity??transcript.modelIdentity;
 return {model:identity?legacyModelSlot(identity):hook.model??transcript.model,modelIdentity:identity,relatedPrompts:related};
}
