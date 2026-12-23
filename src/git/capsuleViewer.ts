import {ReviewCapsule,describeCapsule} from './capsuleCore';
/** Human-readable, local-only inspection of a downloaded Review Capsule.
 * Never implies that annotations are live in the receiving workspace. */
function fenced(content:string,language='text'):string {
  let ticks=3;for(const match of content.matchAll(/`+/g))ticks=Math.max(ticks,match[0].length+1);
  const fence='`'.repeat(ticks);
  return `${fence}${language}\n${content}\n${fence}`;
}
export function viewCapsuleHistory(capsule:ReviewCapsule):string {
  const lines=[describeCapsule(capsule),'','---','','## Detailed selected history','','This view reads recorded Git-note data. No current workspace annotations were created or modified.'];
  for(const [i,entry] of capsule.contributions.entries()){
    lines.push('',`### ${i+1}. ${entry.path.replace(/[\r\n]/g,' ')}`,
      `- Location: ${entry.ranges.map(r=>`${r.startLine+1}:${r.startCharacter+1}–${r.endLine+1}:${r.endCharacter+1}`).join(', ')}`,
      `- Agent: ${entry.agent}; model: ${entry.model||'not reported'}`,
      `- Attribution: ${entry.provenance}; verification label: ${entry.verificationStatus}`,
      `- Recorded revisions: ${entry.revisionCount}; prompts: ${entry.promptCount}`,
      `- Committed blob: ${entry.blob}`);
    if(entry.prompts?.length){
      lines.push('','#### Included prompts');
      entry.prompts.forEach((prompt,j)=>lines.push('',`**Prompt ${j+1}**`,fenced(prompt)));
    } else {lines.push('','Raw prompts not included in this capsule.');}
    if(entry.revisions?.length){
      lines.push('','#### Recorded revisions');
      for(const revision of entry.revisions){
        lines.push('',`**Revision ${revision.version}** · ${revision.recordedAt} · ${revision.source} · ${revision.model||'unknown model'}`);
        if(revision.prompt)lines.push('','Recorded prompt:',fenced(revision.prompt));
        if(revision.code)lines.push('','Included code snapshot:',fenced(revision.code));
        else lines.push('','Code snapshot not included.');
      }
    }
  }
  lines.push('','---','','Git notes are accessible to anyone with repository access. Review raw prompts and code before pushing a capsule.');
  return lines.join('\n');
}
