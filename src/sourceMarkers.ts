import {subtractSpans,mergeSpans,OffsetSpan} from './agents/fineProvenance';
import {ownershipLines} from './agents/lineOwnership';
import type {RecentEdits} from './agents/recentEdits';
import * as vscode from 'vscode';
import {modelIdentityLabel} from './providers/modelIdentity';
import {
	formatTime,
	SourcePasteModel,
	getAnnotationRanges,
	AIAnnotation,
	getCurrentLiveSpans,
} from './sourcePasteModel';

function escapeMarkdown(text: string): string {
	return text.replace(/[`*_{}[\]()#+\-.!]/g, '\\$&');
}

function truncate(text: string, max = 200): string {
	if (!text) {return '';}
	return text.length > max ? text.slice(0, max) + '...' : text;
}

function buildHoverMessage(annotation: AIAnnotation): vscode.MarkdownString {
	const lines: string[] = [];

	lines.push(annotation.liveProvenance?.continuityOnly ? `**AI source continuity — exact operation unresolved**` : annotation.liveProvenance ? `**AI contribution — observed text span**` : `**AI annotation — legacy or manually selected range**`);
	if(annotation.liveProvenance)lines.push("Only highlighted spans are currently attributed. Unhighlighted text is not confirmed AI or human.");
	lines.push(`**Time:** ${formatTime(annotation.recordedAt)}`);

	if (annotation.source.tool) {
		lines.push(`**Tool:** ${escapeMarkdown(annotation.source.tool)}`);
	}
	if (annotation.source.model || annotation.source.modelIdentity) {
		lines.push(`**Model:** ${escapeMarkdown(modelIdentityLabel(annotation.source))}`);
	}

	lines.push(`**Verification:** ${escapeMarkdown(annotation.verificationStatus || 'Untested')}`);

	// if (annotation.source.provenanceStatus) {
	// 	lines.push(`**Provenance:** ${escapeMarkdown(annotation.source.provenanceStatus)}`);
	// }

	// if (annotation.source.captureMethod) {
	// 	const confidence = typeof annotation.source.confidence === 'number'
	// 		? ` (${Math.round(annotation.source.confidence * 100)}%)`
	// 		: '';
	// 	lines.push(`**Captured:** ${escapeMarkdown(annotation.source.captureMethod + confidence)}`);
	// }

	// if (annotation.source.confirmedByUser !== undefined) {
	// 	lines.push(`**User verified:** ${annotation.source.confirmedByUser ? 'Yes' : 'No'}`);
	// }

	if (annotation.source.prompt) {
		const safePrompt = escapeMarkdown(truncate(annotation.source.prompt));
		lines.push(`**Prompt:**`);
		lines.push('```');
		lines.push(safePrompt);
		lines.push('```');
	}

	if (annotation.source.notes) {
		lines.push(`**Notes:** ${escapeMarkdown(annotation.source.notes)}`);
	}

	if (annotation.textPreview) {
		lines.push(`---`);
		lines.push(`**Preview:**`);
		lines.push(`\`${escapeMarkdown(annotation.textPreview)}\``);
	}

	lines.push(`---`);
	lines.push(`[Open in Vibe-It Studio](command:sourcedoc.openStudio?${encodeURIComponent(JSON.stringify(annotation.id))})`);
	lines.push(`[Edit Annotation](command:sourcedoc.annotateExisting?${encodeURIComponent(JSON.stringify(annotation.id))})`);
	lines.push(`[Delete Annotation](command:sourcedoc.deleteAnnotation?${encodeURIComponent(JSON.stringify(annotation.id))})`);

	const ms = new vscode.MarkdownString(lines.join('\n\n'));
	ms.isTrusted = true;
	return ms;
}

export class SourceMarkers implements vscode.Disposable {
	private readonly aiDecoration: vscode.TextEditorDecorationType;
	private readonly model: SourcePasteModel;
	private readonly preciseDecorations: vscode.TextEditorDecorationType[];
	private readonly mixedLine: vscode.TextEditorDecorationType;
	private readonly multiLine: vscode.TextEditorDecorationType;
	private readonly conflictLine: vscode.TextEditorDecorationType;

	private readonly aiOnlyLine: vscode.TextEditorDecorationType;

	private readonly verifiedUnresolvedLine:vscode.TextEditorDecorationType;
	private readonly modelListener: vscode.Disposable;
	private autoHide = false;
	private revealByUri = new Map<string, { ranges: vscode.Range[]; timeout: NodeJS.Timeout }>();

	constructor(model: SourcePasteModel, private readonly recent?:Pick<RecentEdits,'get'|'getVerified'>) {
		this.model = model;

		this.aiDecoration = vscode.window.createTextEditorDecorationType({
			backgroundColor: 'rgba(128, 128, 128, 0.12)',
			overviewRulerColor: 'rgba(128, 128, 128, 0.6)',
			overviewRulerLane: vscode.OverviewRulerLane.Left,
			borderRadius: '3px',
		});

		const palette=['160,110,255','225,133,70','57,157,219','104,135,192','202,99,160','184,150,58'];
		this.preciseDecorations=palette.map(rgb=>vscode.window.createTextEditorDecorationType({backgroundColor:`rgba(${rgb},0.17)`,borderRadius:'2px',overviewRulerColor:`rgba(${rgb},0.75)`,overviewRulerLane:vscode.OverviewRulerLane.Left,rangeBehavior:vscode.DecorationRangeBehavior.ClosedClosed}));
		const indicator=(color:string,label:string)=>vscode.window.createTextEditorDecorationType({after:{contentText:label,color,margin:'0 0 0 0.8em',fontStyle:'italic'},rangeBehavior:vscode.DecorationRangeBehavior.ClosedClosed});
		this.mixedLine=indicator('rgba(210,151,56,0.9)','◐ Possible human–AI mix');
		this.multiLine=indicator('rgba(120,157,211,0.95)','◈ Multi-AI');
		this.conflictLine=indicator('rgba(170,170,170,0.95)','? Attribution conflict');

		this.aiOnlyLine=indicator('rgba(120,157,211,0.95)','AI only');

		this.verifiedUnresolvedLine=indicator('rgba(210,151,56,0.95)','AI edit · span unresolved');


		this.modelListener = model.onDidChange((uri) => {
			this.refreshEditorsForDocument(uri);
		});
	}

	dispose(): void {
		this.modelListener.dispose();
		this.aiDecoration.dispose();
		for(const decoration of [...this.preciseDecorations,this.mixedLine,this.multiLine,this.conflictLine,this.aiOnlyLine,this.verifiedUnresolvedLine])decoration.dispose();
		for (const entry of this.revealByUri.values()) {
			clearTimeout(entry.timeout);
		}
		this.revealByUri.clear();
	}

	setAutoHide(enabled: boolean): void {
		this.autoHide = enabled;
		this.refreshAllVisibleEditors();
	}

	revealOnce(uri: vscode.Uri, range: vscode.Range, ms = 1200): void {
		this.revealRangesOnce(uri, [range], ms);
	}

	revealRangesOnce(uri: vscode.Uri, ranges: readonly vscode.Range[], ms = 1200): void {
		const key = uri.toString();
		const prev = this.revealByUri.get(key);
		if (prev) {
			clearTimeout(prev.timeout);
		}

		const timeout = setTimeout(() => {
			this.revealByUri.delete(key);
			this.refreshEditorsForDocument(uri);
		}, ms);

		this.revealByUri.set(key, { ranges: [...ranges], timeout });
		this.refreshEditorsForDocument(uri);
	}

	refreshEditor(editor: vscode.TextEditor): void {
		const annotations=this.model.getAnnotations(editor.document.uri);
		const text=editor.document.getText();
		const options:vscode.DecorationOptions[]=[];
		const byColor=this.preciseDecorations.map(()=>[] as vscode.DecorationOptions[]);
		const mixed:vscode.DecorationOptions[]=[],multi:vscode.DecorationOptions[]=[],conflicts:vscode.DecorationOptions[]=[];
		const aiOnly:vscode.DecorationOptions[]=[],verifiedUnresolved:vscode.DecorationOptions[]=[];
		if(!this.autoHide){
			const claims=annotations.flatMap(annotation=>getCurrentLiveSpans(annotation,text).map(span=>({annotation,span,source:[annotation.source.tool||'Unknown AI',modelIdentityLabel(annotation.source)].join(' · ')})));
			// A disagreement must never display two independent ownership claims over
			// the same characters. Calculate overlaps by sorted sweep, not N^2 pairs.
			const allSpans=claims.map(c=>c.span);
			const starts=allSpans.map((span,i)=>({at:span.start,i,begin:true})),ends=allSpans.map((span,i)=>({at:span.end,i,begin:false}));
			const events=[...starts,...ends].sort((a,b)=>a.at-b.at||Number(a.begin)-Number(b.begin));
			const active=new Set<number>();let prev=0;const ambiguous:OffsetSpan[]=[];
			for(const e of events){if(e.at>prev&&active.size>1)ambiguous.push({start:prev,end:e.at});if(e.begin)active.add(e.i);else active.delete(e.i);prev=e.at;}
			const cuts=mergeSpans(ambiguous);
			const visible=claims.flatMap(c=>subtractSpans([c.span],cuts).map(span=>({...c,span})));
			const toRange=(span:OffsetSpan)=>{const a=editor.document.positionAt(span.start),b=editor.document.positionAt(span.end);return new vscode.Range(a,b);};
			const colorIndex=(source:string)=>{let n=0;for(let i=0;i<source.length;i++)n=(Math.imul(n,31)+source.charCodeAt(i))>>>0;return n%this.preciseDecorations.length;};
			for(const claim of visible){byColor[colorIndex(claim.source)].push({range:toRange(claim.span),hoverMessage:buildHoverMessage(claim.annotation)});}
			const summaries=ownershipLines(text,visible,cuts,this.recent?.get(editor.document.uri.toString(),text,editor.document.version)??[]);
			const notices=this.recent?.getVerified(editor.document.uri.toString(),text,editor.document.version)??[];
			const noticesByLine=new Map<number,string[]>();for(const n of notices){if(n.line>=editor.document.lineCount)continue;const entries=noticesByLine.get(n.line)??[];entries.push(n.source);noticesByLine.set(n.line,entries);}
			const endOfLine=(line:number)=>new vscode.Range(line,editor.document.lineAt(line).text.length,line,editor.document.lineAt(line).text.length);
			for(const summary of summaries){
				const sources=summary.sources.map(escapeMarkdown).join(', ');
				let target:vscode.DecorationOptions[],message:string;
				switch(summary.kind){
				 case 'conflict':target=conflicts;message='Conflicting AI provenance claims. Overlapping characters remain unclaimed.';break;
				 case 'ai-only':target=aiOnly;message='**AI-only attributed text**\n\nAll non-whitespace text has recorded AI attribution. AI source: '+sources;break;
				 case 'multi-ai':target=multi;message='**Multiple recorded AI sources**\n\nAll non-whitespace text has AI attribution. '+sources;break;
				 default:target=mixed;message='**Possible human–AI mix**\n\nSome text is AI-attributed; the remainder has unknown origin (human, uncaptured AI or another tool). AI source(s): '+sources;break;
				}
				if(summary.sources.length)message+='\n\nRecorded AI coverage may include inferred same-source continuity. Inspect highlighted spans for source and model evidence.';
				if(summary.recentUnverified)message+='\n\nRecent changes have no settled AI ownership evidence.';
				const notice=noticesByLine.get(summary.line);if(notice){message+='\n\nMatched AI edit at this line: '+notice.map(escapeMarkdown).join(', ')+'. Exact surviving ownership for that edit is unresolved.';noticesByLine.delete(summary.line);}
				target.push({range:endOfLine(summary.line),hoverMessage:new vscode.MarkdownString(message)});
			}
			for(const [line,entries] of noticesByLine)verifiedUnresolved.push({range:endOfLine(line),hoverMessage:new vscode.MarkdownString('**Matched AI edit — exact span unresolved**\n\n'+entries.map(escapeMarkdown).join(', ')+'\n\nThis is an edit notice, not a claim of surviving ownership.')});
			// Legacy approximate annotations remain available. A neutral recent-edit
			// indicator must not itself hide a legacy annotation.
			const preciseLines=new Set(summaries.map(x=>x.line));
			for(const annotation of annotations){if(annotation.liveProvenance||annotation.rangeTrackingStatus==='needs-relink')continue;
				for(const r of getAnnotationRanges(annotation)){
					for(let line=r.start.line;line<=Math.min(r.end.line,editor.document.lineCount-1);line++){
						if(preciseLines.has(line))continue;
						const start=line===r.start.line?r.start.character:0,end=line===r.end.line?r.end.character:editor.document.lineAt(line).text.length;
						if(end>start)options.push({range:new vscode.Range(line,start,line,end),hoverMessage:buildHoverMessage(annotation)});
					}
				}
			}
		}else{
			const revealed=this.revealByUri.get(editor.document.uri.toString());
			if(revealed){options.push(...revealed.ranges.map(range=>({range,hoverMessage:new vscode.MarkdownString('Vibe-It: marker revealed for navigation.',true)})));}
		}
		editor.setDecorations(this.aiDecoration,options);
		this.preciseDecorations.forEach((d,i)=>editor.setDecorations(d,byColor[i]));
		editor.setDecorations(this.mixedLine,mixed);editor.setDecorations(this.multiLine,multi);editor.setDecorations(this.conflictLine,conflicts);
		editor.setDecorations(this.aiOnlyLine,aiOnly);editor.setDecorations(this.verifiedUnresolvedLine,verifiedUnresolved);
	}

	private refreshEditorsForDocument(uri: vscode.Uri): void {
		for (const editor of vscode.window.visibleTextEditors) {
			if (editor.document.uri.toString() === uri.toString()) {
				this.refreshEditor(editor);
			}
		}
	}

	refreshAllVisibleEditors(): void {
		for (const editor of vscode.window.visibleTextEditors) {
			this.refreshEditor(editor);
		}
	}
}