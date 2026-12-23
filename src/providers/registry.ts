/** Provider identities and capabilities are independent of reported model IDs.
 * Adding a provider requires a tested adapter, not just a new registry entry. */
export const providers = {
  claude: {name:'Claude',label:'Claude Code (native hooks, experimental)',description:'Successful explicit file operations; local project hooks',configPath:['.claude','settings.local.json']},
  copilot: {name:'GitHub Copilot',label:'GitHub Copilot / VS Code AI Chat',description:'Local Copilot harness; requires enabled hooks',configPath:['.github','hooks','vibeit.json']},
  gemini: {name:'Gemini CLI',label:'Gemini CLI',description:'Gemini CLI project hooks',configPath:['.gemini','settings.json']},
  opencode: {name:'OpenCode',label:'OpenCode',description:'OpenCode V1/V2 local plugin',configPath:['.opencode','plugins','vibeit-tracker.js']},
  cline: {name:'Cline',label:'Cline (experimental, macOS/Linux)',description:'Workspace executable hooks; refuses to replace existing hooks',configPath:['.clinerules','hooks','PostToolUse']},
  cursor: {name:'Cursor',label:'Cursor Agent / Tab (experimental)',description:'Cursor editor hooks; exact replacements and bounded unpositioned insertions',configPath:['.cursor','hooks.json']},
  codex: {name:'OpenAI Codex',label:'OpenAI Codex (opt-in beta)',description:'Codex project hooks; requires review/trust in Codex /hooks',configPath:['.codex','hooks.json']},
} as const;
export type ProviderId=keyof typeof providers;
export type ProviderName=typeof providers[ProviderId]['name'];
export function isProviderId(value:unknown):value is ProviderId {
  return typeof value==='string' && Object.prototype.hasOwnProperty.call(providers,value);
}
export function reportedModel(value:unknown):string|undefined {
  return typeof value==='string' && value.trim() && value.length<=180 && !/[\u0000-\u001f\u007f]/.test(value)?value:undefined;
}
export function providerIds():ProviderId[]{return Object.keys(providers) as ProviderId[];}
export function providerChoices(){return providerIds().map(value=>({...providers[value],value}));}
