import {parseSingleFilePatch} from './patchReplay';
import {splitUpdatePatch} from './multiFilePatch';
import {parseAddFilePatch} from './addFilePatch';
import {obj} from './eventSchema';
/** Explicit deterministic file operations; unknown shell or ambiguous payloads remain unsupported. */
export type NormalizedFileTool={file:string;name:'Write'|'Edit'|'Patch'|'MultiEdit'|'AddFile'|'CursorInsertions';input:Record<string,unknown>};
export function normalizeFileTool(toolName: string, raw: unknown): NormalizedFileTool | undefined {
  const input = obj(raw);
  if (!input) {return undefined;}
  const name = toolName.toLowerCase();
  if (['apply_patch','patch'].includes(name) && typeof input.command==='string') {
    const parsed=parseSingleFilePatch(input.command);
    if(parsed) {return {file:parsed.file,name:'Patch',input:{patch:parsed.patch}};}
  }
  const filename = input.file_path ?? input.filePath ?? input.path ?? input.filename;
  if (typeof filename !== 'string' || !filename.trim()) {return undefined;}
  const file = filename.trim();
  const newString = input.new_string ?? input.newString ?? input.newText;
  const oldString = input.old_string ?? input.oldString ?? input.oldText;
  const content = input.content ?? input.file_content ?? input.fileContent;
  if (['write','write_file','write_to_file','create','create_file'].includes(name) && typeof content === 'string') {
    return {file,name:'Write',input:{content}};
  }
  if (['edit','edit_file','replace','replace_in_file','replace_string_in_file','replace_file_content','str_replace_editor'].includes(name)
      && typeof oldString === 'string' && oldString.length > 0 && typeof newString === 'string') {
    // Disallow ambiguous replacements, except explicitly requested replace_all.
    return {file,name:'Edit',input:{old_string:oldString,new_string:newString,replace_all:input.replace_all === true || input.replaceAll === true}};
  }
  if(['multi_edit','multiedit'].includes(name) && Array.isArray(input.edits) && input.edits.length>0 && input.edits.length<=64){
    const edits=input.edits.map(obj);
    if(edits.every(e=>e&&typeof e.old_string==='string'&&e.old_string.length>0&&typeof e.new_string==='string'))return {file,name:'MultiEdit',input:{edits:edits.map(e=>({old_string:e!.old_string,new_string:e!.new_string,replace_all:e!.replace_all===true}))}};
  }
  return undefined;
}
/** Backward-compatible single-file normalization plus bounded multi-file patches. */
export function normalizeFileTools(toolName:string,raw:unknown):NormalizedFileTool[]{
  const input=obj(raw);
  if(['apply_patch','patch'].includes(toolName.toLowerCase()) && typeof input?.command==='string'){
    const additions=parseAddFilePatch(input.command);
    if(additions)return additions.map(p=>({file:p.file,name:'AddFile',input:{content:p.content}}));
    const parts=splitUpdatePatch(input.command);
    if(parts&&parts.length>1)return parts.map(p=>({file:p.file,name:'Patch',input:{patch:p.patch}}));
  }
  const one=normalizeFileTool(toolName,raw);return one?[one]:[];
}
