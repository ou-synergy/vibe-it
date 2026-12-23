import {reportedModel} from './registry';

/** A model string is not proof that this was the backend model which generated an edit. */
export type ModelIdentityKind='selected'|'requested'|'completed-request'|'response'|'unqualified';
export interface ModelIdentity {id:string;kind:ModelIdentityKind;}
export function validateModelIdentity(value:unknown):ModelIdentity|undefined {
  if(!value||typeof value!=='object'||Array.isArray(value))return undefined;
  const raw=value as Record<string,unknown>,id=reportedModel(raw.id);
  if(!id)return undefined;
  switch(raw.kind){
    case 'selected':case 'requested':case 'completed-request':case 'response':case 'unqualified':return {id,kind:raw.kind};
    default:return undefined;
  }
}
/** Preserve the legacy model slot for old data and explicit response evidence.
 * Never promote a selected model or a model request to a verified response. */
export function legacyModelSlot(identity:ModelIdentity|undefined):string|undefined {
  return identity&&(identity.kind==='response'||identity.kind==='unqualified')?identity.id:undefined;
}
export function modelIdentityLabel(source:{model?:string;modelIdentity?:ModelIdentity},fallback='No model'):string {
  const identity=validateModelIdentity(source.modelIdentity);
  if(!identity)return source.model?.trim()||fallback;
  const suffix:Record<ModelIdentityKind,string>={selected:'selected; response unknown',requested:'requested; response unknown','completed-request':'completed request; response unknown',response:'response-reported',unqualified:'reported; type unknown'};
  return `${identity.id} (${suffix[identity.kind]})`;
}
