		const vscode = acquireVsCodeApi();
		let currentView = 'annotations';
		// VS Code controls light, dark, and high-contrast webview colors.

		const fileEl = document.getElementById('file');
		const contentEl = document.getElementById('content');
		const annotateBtn = document.getElementById('annotateBtn');
		const studioBtn = document.getElementById('openStudioBtn');

		function setActiveTab(view) {
			currentView = view;
			for (const btn of document.querySelectorAll('.tab')) {
				btn.classList.toggle('active', btn.dataset.view === view);
			}
		}

		function requestView(view) {
			setActiveTab(view);
			vscode.postMessage({ type: 'setView', view });
		}

		function createEmptyState(text) {
			const div = document.createElement('div');
			div.className = 'empty';
			div.textContent = text;
			return div;
		}

		function slugifyToken(text) {
			return String(text || '')
				.trim()
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, '-')
				.replace(/(^-|-$)/g, '');
		}

		const KNOWN_TOOL_SLUGS = new Set([
			'chatgpt',
			'cursor',
			'copilot',
			'github-copilot',
			'vs-code-chat',
			'claude',
			'gemini',
			'stack-overflow',
			'geeksforgeeks',
			'github',
			'continue',
			'codeium',
			'cody',
			'unknown-ai',
			'other-ai',
			'other',
		]);


		function formatRecordRanges(record) {
			const ranges = Array.isArray(record.ranges) && record.ranges.length
				? record.ranges
				: [{ startLine: record.startLine, endLine: record.endLine }];
			return ranges.map((range) =>
				range.startLine === range.endLine ? String(range.startLine) : range.startLine + '–' + range.endLine
			).join(', ');
		}

		function createRecordItem(record) {
			const li = document.createElement('li');
			li.className = 'record';

			const lines = document.createElement('div');
			lines.className = 'lines';
			lines.textContent = record.needsRelink ? 'Location needs relinking · last known lines ' + formatRecordRanges(record) : 'Lines ' + formatRecordRanges(record);

			const fileName = document.createElement('div');
			fileName.className = 'record-file';
			fileName.textContent = record.fileLabel || '';

			const meta = document.createElement('div');
			meta.className = 'meta';

			const timeSpan = document.createElement('span');
			timeSpan.textContent = record.time;

			const toolSpan = document.createElement('span');
			const toolSlug = slugifyToken(record.tool);
			toolSpan.className = 'tool-token';
			toolSpan.textContent = record.tool;

			if (KNOWN_TOOL_SLUGS.has(toolSlug)) {
				toolSpan.classList.add('tool-' + toolSlug);
			} else {
				toolSpan.classList.add('token-unknown');
			}

			const modelSpan = document.createElement('span');
			modelSpan.className = 'model-token';
			modelSpan.textContent = record.model;

			if (KNOWN_TOOL_SLUGS.has(toolSlug)) {
				modelSpan.classList.add('model-tool-' + toolSlug);
			} else {
				modelSpan.classList.add('token-unknown');
			}

			meta.appendChild(timeSpan);
			meta.appendChild(document.createTextNode(' • '));
			meta.appendChild(toolSpan);
			meta.appendChild(document.createTextNode(' • '));
			meta.appendChild(modelSpan);

			li.appendChild(lines);
			li.appendChild(fileName);
			li.appendChild(meta);
			// Full prompts, notes, code and timeline live in Studio, not this narrow sidebar.
			const summary = document.createElement('div');
			summary.className = 'studio-preview';
			summary.textContent = record.prompt || record.preview || 'No summary recorded';
			li.appendChild(summary);

			const flags = document.createElement('div');
			flags.className = 'flags';

			if (record.hasPrompt) {
				const flag = document.createElement('span');
				flag.className = 'flag';
				flag.textContent = 'Prompt saved';
				flags.appendChild(flag);
			}

			if (record.needsRelink) {
				const flag = document.createElement('span');
				flag.className = 'flag';
				flag.textContent = 'Needs relinking';
				flags.appendChild(flag);
			}

			if (record.hasNotes) {
				const flag = document.createElement('span');
				flag.className = 'flag';
				flag.textContent = 'Notes saved';
				flags.appendChild(flag);
			}

			if (flags.children.length > 0) {
				li.appendChild(flags);
			}

			const verificationWrap = document.createElement('div');
			verificationWrap.className = 'verification-row';

			const verificationLabel = document.createElement('span');
			verificationLabel.textContent = 'Verification';

			const verificationSelect = document.createElement('select');
			verificationSelect.className = 'verification-select';

			[
				'Untested',
				'Tests passed',
				'Tests failed',
				'Manually reviewed',
				'Needs review',
				'Not sure'
			].forEach((status) => {
				const option = document.createElement('option');
				option.value = status;
				option.textContent = status;
				verificationSelect.appendChild(option);
			});

			verificationSelect.value = record.verificationStatus || 'Untested';
			verificationSelect.addEventListener('click', (e) => e.stopPropagation());
			verificationSelect.addEventListener('pointerdown', (e) => e.stopPropagation());
			verificationSelect.addEventListener('keydown', (e) => e.stopPropagation());
			verificationSelect.addEventListener('change', (e) => {
				e.stopPropagation();
				vscode.postMessage({
					type: 'updateVerificationStatus',
					annotationId: record.id,
					status: verificationSelect.value
				});
			});

			verificationWrap.appendChild(verificationLabel);
			verificationWrap.appendChild(verificationSelect);
			li.appendChild(verificationWrap);

			// Revision history and comparisons are available in Annotation Studio.

			const actions = document.createElement('div');
			actions.className = 'actions';

			const studioBtn = document.createElement('button');
			studioBtn.className = 'small-btn';
			studioBtn.textContent = 'Open Studio ↗';
			studioBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				vscode.postMessage({ type: 'openStudio', annotationId: record.id });
			});
			actions.appendChild(studioBtn);

			const jumpBtn = document.createElement('button');
			jumpBtn.className = 'small-btn';
			jumpBtn.textContent = record.needsRelink ? 'Relink using Edit' : 'Go to code';
			jumpBtn.disabled = !!record.needsRelink;
			jumpBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				vscode.postMessage({
					type: 'revealRanges',
					annotationId: record.id,
					uri: record.uri,
					ranges: Array.isArray(record.ranges) && record.ranges.length
						? record.ranges
						: [{ startLine: record.startLine, endLine: record.endLine, startChar: record.startChar, endChar: record.endChar }]
				});
			});
			actions.appendChild(jumpBtn);

			const editBtn = document.createElement('button');
			editBtn.className = 'small-btn';
			editBtn.textContent = 'Edit';
			editBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				vscode.postMessage({
					type: 'editAnnotation',
					annotationId: record.id,
					uri: record.uri
				});
			});
			actions.appendChild(editBtn);

			const deleteBtn = document.createElement('button');
			deleteBtn.className = 'small-btn';
			deleteBtn.textContent = 'Delete';
			deleteBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				vscode.postMessage({
					type: 'deleteAnnotation',
					annotationId: record.id
				});
			});
			actions.appendChild(deleteBtn);

			li.appendChild(actions);

			li.addEventListener('click', (event) => {
				if (event.target.closest('select, button, input, textarea, a, label')) {
					return;
				}

				vscode.postMessage({
					type: 'revealRanges',
					annotationId: record.id,
					uri: record.uri,
					ranges: Array.isArray(record.ranges) && record.ranges.length
						? record.ranges
						: [{ startLine: record.startLine, endLine: record.endLine, startChar: record.startChar, endChar: record.endChar }]
				});
			});

			return li;
		}

		function renderRecords(records, files, selectedUri, limited=false) {
			const wrapper = document.createElement('div');

			wrapper.appendChild(createFileList(files, selectedUri, limited));

			if (!records || records.length === 0) {
				wrapper.appendChild(createEmptyState('No AI annotations for this file yet.'));
				contentEl.replaceChildren(wrapper);
				return;
			}

			const ul = document.createElement('ul');
			for (const record of records) {
				ul.appendChild(createRecordItem(record));
			}

			wrapper.appendChild(ul);
			contentEl.replaceChildren(wrapper);
		}


		const expandedFolders = new Set();
		let annotatedOnly=false;
		let projectSearch='';

		function buildFileTree(files) {
			const root = {
				name: 'root',
				path: '',
				count: 0,
				folders: new Map(),
				files: []
			};

			for (const file of files || []) {
				const parts = String(file.label || '').split(/[\\/]/).filter(Boolean);

				if (parts.length === 0) {
					continue;
				}

				let node = root;
				node.count += file.count || 0;

				for (let i = 0; i < parts.length - 1; i++) {
					const folderName = parts[i];
					const folderPath = parts.slice(0, i + 1).join('/');

					if (!node.folders.has(folderName)) {
						node.folders.set(folderName, {
							name: folderName,
							path: folderPath,
							count: 0,
							folders: new Map(),
							files: []
						});
					}

					node = node.folders.get(folderName);
					node.count += file.count || 0;
				}

				node.files.push({
					...file,
					name: parts[parts.length - 1]
				});
			}

			return root;
		}

		function createCountBadge(count) {
			const badge = document.createElement('span');
			badge.className = 'badge';
			badge.textContent = String(count || 0);
			return badge;
		}

		function createFolderNode(folder, selectedUri, level) {
			const wrapper = document.createElement('div');
			wrapper.className = 'tree-node';

			const isExpanded = expandedFolders.has(folder.path);

			const row = document.createElement('button');
			row.className = 'folder-item';
			row.style.paddingLeft = String(8 + level * 14) + 'px';

			const label = document.createElement('span');
			label.textContent = (isExpanded ? '▾ ' : '▸ ') + folder.name;

			row.appendChild(label);
			if(folder.count)row.appendChild(createCountBadge(folder.count));

			row.addEventListener('click', () => {
				if (expandedFolders.has(folder.path)) {
					expandedFolders.delete(folder.path);
				} else {
					expandedFolders.add(folder.path);
				}

				vscode.postMessage({
					type: 'refresh'
				});
			});

			wrapper.appendChild(row);

			if (isExpanded) {
				const sortedFolders = Array.from(folder.folders.values()).sort((a, b) =>
					a.name.localeCompare(b.name)
				);

				for (const childFolder of sortedFolders) {
					wrapper.appendChild(createFolderNode(childFolder, selectedUri, level + 1));
				}

				const sortedFiles = folder.files.sort((a, b) =>
					a.name.localeCompare(b.name)
				);

				for (const file of sortedFiles) {
					wrapper.appendChild(createFileNode(file, selectedUri, level + 1));
				}
			}

			return wrapper;
		}

		function createFileNode(file, selectedUri, level) {
			const btn = document.createElement('button');
			btn.className = 'file-item';
			btn.style.paddingLeft = String(8 + level * 14) + 'px';

			if (file.uri === selectedUri) {
				btn.classList.add('active-file');
			}

			const label = document.createElement('span');
			label.textContent = file.name || file.label;

			btn.appendChild(label);
			if(file.count){btn.classList.add('has-annotations');btn.appendChild(createCountBadge(file.count));}

			btn.addEventListener('click', () => {
				vscode.postMessage({
					type: 'selectFile',
					uri: file.uri
				});
			});

			return btn;
		}

		function createFileList(files, selectedUri, limited=false) {
			const wrapper = document.createElement('div');
			wrapper.className = 'file-list';

			const title = document.createElement('div');
			title.className = 'section-label';
			title.textContent = 'Project Files';
			wrapper.appendChild(title);
			const controls=document.createElement('div');controls.className='project-file-controls';
			for(const [label,filter] of [['All files',false],['Annotated only',true]]){
				const button=document.createElement('button');button.className='small-btn';button.textContent=label;button.setAttribute('aria-pressed',String(annotatedOnly===filter));button.addEventListener('click',()=>{annotatedOnly=filter;vscode.postMessage({type:'refresh'});});controls.appendChild(button);
			}
			const refresh=document.createElement('button');refresh.className='small-btn';refresh.textContent='Refresh';refresh.addEventListener('click',()=>vscode.postMessage({type:'refreshProjectFiles'}));controls.appendChild(refresh);wrapper.appendChild(controls);
			const search=document.createElement('input');search.type='search';search.placeholder='Filter paths (Enter)';search.value=projectSearch;search.className='project-file-search';search.addEventListener('change',()=>{projectSearch=search.value;vscode.postMessage({type:'refresh'});});wrapper.appendChild(search);
			if(limited){const note=document.createElement('div');note.className='empty';note.textContent='First 3,000 files shown; generated folders excluded. Use the editor Explorer for the full workspace.';wrapper.appendChild(note);}
			files=(files||[]).filter(f=>(!annotatedOnly||f.count>0)&&(!projectSearch||String(f.label).toLowerCase().includes(projectSearch.toLowerCase())));
			if(projectSearch){for(const f of files){const parts=String(f.label).split(/[\\/]/);for(let i=1;i<parts.length;i++)expandedFolders.add(parts.slice(0,i).join('/'));}}
			if (!files || files.length === 0) {
				const empty = document.createElement('div');
				empty.className = 'empty';
				empty.textContent = 'No matching project files.';
				wrapper.appendChild(empty);
				return wrapper;
			}

			const tree = buildFileTree(files);

			const sortedFolders = Array.from(tree.folders.values()).sort((a, b) =>
				a.name.localeCompare(b.name)
			);

			for (const folder of sortedFolders) {
				wrapper.appendChild(createFolderNode(folder, selectedUri, 0));
			}

			const rootFiles = tree.files.sort((a, b) =>
				a.name.localeCompare(b.name)
			);

			for (const file of rootFiles) {
				wrapper.appendChild(createFileNode(file, selectedUri, 0));
			}

			return wrapper;
		}


		function renderReviewQueue(records) {
			const reviewRecords = (records || []).filter((record) => {
				return record.reviewReasons && record.reviewReasons.length > 0;
			});

			if (reviewRecords.length === 0) {
				contentEl.replaceChildren(createEmptyState('Review queue is empty. All annotations look reviewed for now.'));
				return;
			}

			const wrapper = document.createElement('div');
			wrapper.className = 'records';

			const title = document.createElement('div');
			title.className = 'section-label';
			title.textContent = 'Review Queue';
			wrapper.appendChild(title);

			reviewRecords.forEach((record, index) => {
				const item = document.createElement('div');
				item.className = 'record';

				const heading = document.createElement('div');
				heading.className = 'lines';
				heading.textContent =
					(index + 1) +
					'. ' +
					(record.fileLabel || '') +
					', lines ' +
					formatRecordRanges(record);

				const source = document.createElement('div');
				source.className = 'record-file';
				source.textContent =
					'Status: ' +
					(record.verificationStatus || 'Untested') +
					' · Source: ' +
					(record.tool || 'Unspecified tool');

				const flags = document.createElement('div');
				flags.className = 'flags';
				for (const reason of record.reviewReasons || []) {
					const badge = document.createElement('span');
					badge.className = 'flag';
					badge.textContent = reason;
					flags.appendChild(badge);
				}

				const preview = document.createElement('pre');
				preview.className = 'codeblock';
				const code = document.createElement('code');
				code.textContent = record.preview || '(No preview available)';
				preview.appendChild(code);

				const actions = document.createElement('div');
				actions.className = 'actions';

				const openBtn = document.createElement('button');
				openBtn.className = 'small-btn';
				openBtn.textContent = 'Open Studio';
				openBtn.addEventListener('click', () => {
					vscode.postMessage({ type: 'openStudio', annotationId: record.id });
				});

				const editBtn = document.createElement('button');
				editBtn.className = 'small-btn';
				editBtn.textContent = 'Edit annotation';
				editBtn.addEventListener('click', () => {
					vscode.postMessage({
						type: 'editAnnotation',
						annotationId: record.id,
						uri: record.uri
					});
				});

				actions.appendChild(openBtn);
				actions.appendChild(editBtn);

				item.appendChild(heading);
				item.appendChild(source);
				item.appendChild(flags);
				// Keep Review Queue compact. Inspect code and prompts in Studio instead.
				item.appendChild(actions);
				wrapper.appendChild(item);
			});

			contentEl.replaceChildren(wrapper);
		}

		function formatCount(value) {
			const number = Number(value);
			if (!Number.isFinite(number)) return '0';
			return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Math.max(0, number));
		}

		function formatPercent(value, digits = 1) {
			const number = Number(value);
			if (!Number.isFinite(number)) return '0.0%';
			return (Math.max(0, number) * 100).toFixed(digits) + '%';
		}

		function safePercent(part, total) {
			const p = Number(part);
			const t = Number(total);
			if (!Number.isFinite(p) || !Number.isFinite(t) || t <= 0) return 0;
			return Math.max(0, (p / t) * 100);
		}

		function renderStats(stats) {
			if (!stats) {
				contentEl.replaceChildren(createEmptyState('No statistics available.'));
				return;
			}

			const wrapper = document.createElement('div');
			wrapper.className = 'stats';

			function getChartPrefs() {
				return (window.__exportChartPrefs || { tools: 'donut', models: 'donut' });
			}

			function setChartPref(target, value) {
				window.__exportChartPrefs = window.__exportChartPrefs || { tools: 'donut', models: 'donut' };
				window.__exportChartPrefs[target] = value;
				vscode.postMessage({ type: 'setExportChart', target, value });
			}

			function palette(i) {
				const colors = [
					'#78dcaa',
					'#96c8ff',
					'#bea0ff',
					'#ffb478',
					'#ffdc78',
					'#ff9678',
					'#d2d2dc',
					'#96ebaa',
					'#a0a0aa',
				];
				return colors[i % colors.length];
			}

			function chartData(data) {
				const clean = (data || [])
					.map((item) => ({ label: String(item?.label || 'Unknown'), value: Math.max(0, Number(item?.value) || 0) }))
					.filter((item) => item.value > 0);
				if (clean.length <= 8) return clean;
				const head = clean.slice(0, 7);
				const other = clean.slice(7).reduce((sum, item) => sum + item.value, 0);
				return [...head, { label: 'Other', value: other }];
			}

			function renderBarChart(data) {
				const rowsData = chartData(data);
				const max = Math.max(...rowsData.map((d) => d.value), 1);
				const rows = rowsData.map((d, idx) => {
					const w = Math.round((d.value / max) * 180);
					return (
						'<div style="display:flex;align-items:center;gap:8px;margin:4px 0;">' +
						'<div style="flex:0 0 92px;opacity:0.85;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' +
						String(d.label).replace(/</g, '&lt;') +
						'</div>' +
						'<div style="flex:0 0 180px;height:10px;border-radius:999px;background:rgba(127,127,127,0.25);overflow:hidden;">' +
						'<div style="height:10px;width:' + w + 'px;background:' + palette(idx) + ';"></div>' +
						'</div>' +
						'<strong style="flex:0 0 auto;opacity:0.9;">' +
						formatCount(d.value) +
						'</strong>' +
						'</div>'
					);
				});
				return '<div style="margin-top:8px;">' + rows.join('') + '</div>';
			}

			function arcPath(cx, cy, rOuter, rInner, a0, a1) {
				const large = a1 - a0 > Math.PI ? 1 : 0;
				const x0 = cx + Math.cos(a0) * rOuter;
				const y0 = cy + Math.sin(a0) * rOuter;
				const x1 = cx + Math.cos(a1) * rOuter;
				const y1 = cy + Math.sin(a1) * rOuter;
				const x2 = cx + Math.cos(a1) * rInner;
				const y2 = cy + Math.sin(a1) * rInner;
				const x3 = cx + Math.cos(a0) * rInner;
				const y3 = cy + Math.sin(a0) * rInner;
				return (
					'M ' + x0 + ' ' + y0 + ' A ' + rOuter + ' ' + rOuter + ' 0 ' + large + ' 1 ' + x1 + ' ' + y1 +
					' L ' + x2 + ' ' + y2 + ' A ' + rInner + ' ' + rInner + ' 0 ' + large + ' 0 ' + x3 + ' ' + y3 + ' Z'
				);
			}

			function renderPieLike(data, donut) {
				const displayData = chartData(data);
				const total = displayData.reduce((s, d) => s + d.value, 0) || 1;
				let angle = -Math.PI / 2;
				const cx = 70;
				const cy = 70;
				const rOuter = 60;
				const rInner = donut ? 34 : 0.001;
				const paths = [];
				displayData.forEach((d, idx) => {
					const slice = (d.value / total) * Math.PI * 2;
					const a0 = angle;
					const a1 = angle + slice;
					angle = a1;
					paths.push('<path d="' + arcPath(cx, cy, rOuter, rInner, a0, a1) + '" fill="' + palette(idx) + '" opacity="0.95" />');
				});

				const legend = displayData.map((d, idx) => {
					return (
						'<div class="chart-legend-row">' +
						'<span class="chart-legend-swatch" style="background:' + palette(idx) + ';"></span>' +
						'<span class="chart-legend-label">' +
						String(d.label).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') +
						'</span>' +
						'<span class="stat-count-badge" title="Annotation count">' + formatCount(d.value) + '</span>' +
						'</div>'
					);
				});

				return (
					'<div style="display:flex;gap:10px;align-items:flex-start;margin-top:8px;">' +
					'<svg width="140" height="140" viewBox="0 0 140 140">' + paths.join('') +
					(donut ? '<circle cx="70" cy="70" r="28" fill="rgba(45,42,46,1)"></circle>' : '') +
					'</svg>' +
					'<div style="flex:1;min-width:0;">' + legend.join('') + '</div>' +
					'</div>'
				);
			}

			function addStatRow(card, label, value, kind = 'count') {
				const row = document.createElement('div');
				row.className = 'stat-row';
				const span = document.createElement('span');
				span.textContent = label;
				const strong = document.createElement('strong');
				strong.textContent = kind === 'percent' ? formatPercent(value) : formatCount(value);
				row.appendChild(span);
				row.appendChild(strong);
				card.appendChild(row);
			}

			const summaryCard = document.createElement('div');
			summaryCard.className = 'stat-card';
			const summaryTitle = document.createElement('div');
			summaryTitle.className = 'stat-title';
			summaryTitle.textContent = 'Project AI Summary';
			summaryCard.appendChild(summaryTitle);
			addStatRow(summaryCard, 'Total annotations', stats.totalAnnotations || 0);
			addStatRow(summaryCard, 'Annotated lines', stats.annotatedLines || 0);
			addStatRow(summaryCard, 'Files with AI-assisted code', stats.filesWithAnnotations || 0);
			addStatRow(summaryCard, 'Untested regions', stats.untestedRegions || 0);
			addStatRow(summaryCard, 'Needs-review regions', stats.needsReviewRegions || 0);
			addStatRow(summaryCard, 'Tests failed regions', stats.testsFailedRegions || 0);
			addStatRow(summaryCard, 'Missing prompts', stats.missingPrompts || 0);
			addStatRow(summaryCard, 'Missing sources', stats.missingSources || 0);
			addStatRow(summaryCard, 'Avg Edit Ratio', stats.avgEditRatio ?? 0, 'percent');
			wrapper.appendChild(summaryCard);

			function buildBreakdownCard(titleText, items, prefTarget) {
				const card = document.createElement('div');
				card.className = 'stat-card';
				const title = document.createElement('div');
				title.className = 'stat-title';
				title.textContent = titleText;
				const top = document.createElement('div');
				top.style.display = 'flex';
				top.style.alignItems = 'center';
				top.style.justifyContent = 'space-between';
				top.style.gap = '8px';
				const select = document.createElement('select');
				select.style.maxWidth = '140px';
				select.innerHTML = '<option value="bar">Bar</option><option value="pie">Pie</option><option value="donut">Donut</option><option value="none">None</option>';
				const prefs = getChartPrefs();
				select.value = prefs[prefTarget] || 'donut';
				select.addEventListener('change', () => {
					setChartPref(prefTarget, select.value);
				});
				top.appendChild(title);
				top.appendChild(select);
				card.appendChild(top);
				const chartContainer = document.createElement('div');
				chartContainer.style.marginTop = '6px';
				const rowsContainer = document.createElement('div');
				rowsContainer.style.marginTop = '8px';
				function refresh() {
					const mode = (getChartPrefs()[prefTarget] || 'donut');
					if (!items || items.length === 0) {
						chartContainer.innerHTML = '<div class="empty">No data yet.</div>';
						rowsContainer.innerHTML = '';
						return;
					}
					const total = items.reduce((s, d) => s + (d?.value || 0), 0) || 1;
					if (mode === 'none') chartContainer.innerHTML = '<div class="empty">Chart hidden.</div>';
					else if (mode === 'bar') chartContainer.innerHTML = renderBarChart(items);
					else if (mode === 'pie') chartContainer.innerHTML = renderPieLike(items, false);
					else chartContainer.innerHTML = renderPieLike(items, true);
					rowsContainer.innerHTML = '';
					for (const item of items) {
						const pct = safePercent(item.value, total);
						const row = document.createElement('div');
						row.className = 'stat-row breakdown-stat-row';

						const label = document.createElement('span');
						label.className = 'breakdown-label';
						label.textContent = String(item.label || 'Unknown');

						const values = document.createElement('span');
						values.className = 'breakdown-values';
						const count = document.createElement('span');
						count.className = 'stat-count';
						count.textContent = formatCount(item.value);
						count.title = 'Count';
						const share = document.createElement('span');
						share.className = 'stat-share';
						share.textContent = pct.toFixed(1) + '%';
						share.title = 'Share';
						values.appendChild(count);
						values.appendChild(share);
						row.appendChild(label);
						row.appendChild(values);
						rowsContainer.appendChild(row);
					}
				}
				refresh();
				card.appendChild(chartContainer);
				card.appendChild(rowsContainer);
				select.addEventListener('change', refresh);
				return card;
			}

			function buildSimpleBreakdownCard(titleText, items) {
				const card = document.createElement('div');
				card.className = 'stat-card';
				const title = document.createElement('div');
				title.className = 'stat-title';
				title.textContent = titleText;
				card.appendChild(title);
				if (!items || items.length === 0) {
					card.appendChild(createEmptyState('No data yet.'));
					return card;
				}
				const total = items.reduce((s, d) => s + (d?.value || 0), 0) || 1;
				for (const item of items) {
					const row = document.createElement('div');
					row.className = 'stat-row breakdown-stat-row';

					const label = document.createElement('span');
					label.className = 'breakdown-label';
					label.textContent = String(item.label || 'Unknown');

					const values = document.createElement('span');
					values.className = 'breakdown-values';
					const count = document.createElement('span');
					count.className = 'stat-count';
					count.textContent = formatCount(item.value);
					count.title = 'Count';
					const share = document.createElement('span');
					share.className = 'stat-share';
					share.textContent = safePercent(item.value, total).toFixed(1) + '%';
					share.title = 'Share';
					values.appendChild(count);
					values.appendChild(share);
					row.appendChild(label);
					row.appendChild(values);
					card.appendChild(row);
				}
				return card;
			}

			function buildFileFootprintCard(files) {
				const card = document.createElement('div');
				card.className = 'stat-card';
				const title = document.createElement('div');
				title.className = 'stat-title';
				title.textContent = 'File-Level AI Footprint';
				card.appendChild(title);
				if (!files || files.length === 0) {
					card.appendChild(createEmptyState('No file-level AI footprint yet.'));
					return card;
				}
				for (const file of files) {
					const block = document.createElement('div');
					block.className = 'file-footprint';
					const heading = document.createElement('div');
					heading.className = 'file-footprint-title';
					heading.textContent = file.fileLabel || file.uri || 'Unknown file';
					const details = document.createElement('div');
					details.className = 'file-footprint-details';
					details.innerHTML =
						'<div>- ' + formatCount(file.annotationCount || 0) + ' annotations</div>' +
						'<div>- ' + formatCount(file.aiAssistedLines || 0) + ' AI-assisted lines</div>' +
						'<div>- ' + formatCount(file.needsReviewCount || 0) + ' needs review</div>' +
						'<div>- ' + formatCount(file.untestedCount || 0) + ' untested</div>' +
						'<div>- ' + formatCount(file.testsFailedCount || 0) + ' tests failed</div>' +
						'<div>- ' + formatCount(file.missingPromptCount || 0) + ' missing prompts</div>';
					block.appendChild(heading);
					block.appendChild(details);
					card.appendChild(block);
				}
				return card;
			}

			wrapper.appendChild(buildBreakdownCard('Tools', stats.toolsBreakdown || [], 'tools'));
			wrapper.appendChild(buildBreakdownCard('Models', stats.modelsBreakdown || [], 'models'));
			wrapper.appendChild(buildSimpleBreakdownCard('Verification Status', stats.verificationBreakdown || []));
			wrapper.appendChild(buildFileFootprintCard(stats.fileBreakdown || []));

			contentEl.replaceChildren(wrapper);
		}

		studioBtn?.addEventListener('click', () => vscode.postMessage({ type: 'openStudio' }));
		document.getElementById('decisionsBtn')?.addEventListener('click',()=>vscode.postMessage({type:'openDecisions'}));
		document.getElementById('workflowBtn')?.addEventListener('click',()=>vscode.postMessage({type:'openWorkflow'}));
		annotateBtn.addEventListener('click', () => {
			vscode.postMessage({ type: 'annotateSelection' });
		});

		for (const btn of document.querySelectorAll('.tab')) {
			btn.addEventListener('click', () => requestView(btn.dataset.view));
		}

		window.addEventListener('error', (event) => {
			const message = event?.message || 'Unknown webview error';
			contentEl.replaceChildren(createEmptyState('Vibe-It webview error: ' + message));
		});

		window.addEventListener('unhandledrejection', (event) => {
			const reason = event?.reason instanceof Error ? event.reason.message : String(event?.reason || 'Unknown promise error');
			contentEl.replaceChildren(createEmptyState('Vibe-It webview error: ' + reason));
		});

		window.addEventListener('message', (event) => {
			const msg = event.data;
			if (!msg || msg.type !== 'update') {
				return;
			}

			// The sidebar follows the active VS Code theme; no separate color override.

			if (msg.exportChartPrefs) {
				window.__exportChartPrefs = msg.exportChartPrefs;
			}

			fileEl.textContent = msg.fileLabel || '';
			setActiveTab(msg.view || 'annotations');

			if (msg.view === 'stats') {
				if(msg.dashboard && window.VibeDashboard) window.VibeDashboard.stats(msg,contentEl,m=>vscode.postMessage(m),renderStats); else renderStats(msg.stats);
			} else if (msg.view === 'review') {
				if(msg.dashboard && window.VibeDashboard) window.VibeDashboard.review(msg,contentEl,m=>vscode.postMessage(m)); else renderReviewQueue(msg.records || []);
			} else if (msg.view === 'export') {
				renderExport(msg.exportData || [], msg.files || []);
			} else if (msg.view === 'settings') {
				renderSettings(msg.settings || {});
			} else {
				renderRecords(msg.records || [], msg.projectFiles || msg.files || [], msg.selectedUri, msg.projectFilesLimited);
			}
		});

		setActiveTab('annotations');


		function renderExport(data, files) {
			const wrapper = document.createElement('div');
			wrapper.className = 'settings';

			const prefs = (window.__exportChartPrefs || { tools: 'donut', models: 'donut' });
			const currentName = window.__exportFilename || 'vibe-it.pdf';
			const availableUris = (files || []).map((file) => file.uri).filter(Boolean);
			if (!(window.__exportSelectedUris instanceof Set)) {
				window.__exportSelectedUris = new Set(availableUris);
			} else {
				// Keep existing choices, automatically include only newly discovered files
				// when the user had all previously available files selected.
				for (const uri of [...window.__exportSelectedUris]) {
					if (!availableUris.includes(uri)) window.__exportSelectedUris.delete(uri);
				}
			}

			const settingsCard = document.createElement('div');
			settingsCard.className = 'setting';
			settingsCard.innerHTML =
				'<div class="setting-title">Export Settings</div>' +
				'<div class="setting-desc">Choose the annotated file(s) to export, the graphs to include, and the PDF file name.</div>';

			const fileSection = document.createElement('div');
			fileSection.className = 'export-file-section';
			const fileTitle = document.createElement('div');
			fileTitle.className = 'export-file-title';
			fileTitle.textContent = 'Files to export';
			fileSection.appendChild(fileTitle);

			const fileActions = document.createElement('div');
			fileActions.className = 'export-file-actions';
			const selectAllBtn = document.createElement('button');
			selectAllBtn.className = 'small-btn';
			selectAllBtn.textContent = 'Select all';
			const clearBtn = document.createElement('button');
			clearBtn.className = 'small-btn';
			clearBtn.textContent = 'Clear';
			fileActions.appendChild(selectAllBtn);
			fileActions.appendChild(clearBtn);
			fileSection.appendChild(fileActions);

			const fileList = document.createElement('div');
			fileList.className = 'export-file-list';
			const checkboxes = [];
			for (const file of (files || [])) {
				const label = document.createElement('label');
				label.className = 'export-file-option';
				const checkbox = document.createElement('input');
				checkbox.type = 'checkbox';
				checkbox.value = file.uri;
				checkbox.checked = window.__exportSelectedUris.has(file.uri);
				checkbox.addEventListener('change', () => {
					if (checkbox.checked) window.__exportSelectedUris.add(file.uri);
					else window.__exportSelectedUris.delete(file.uri);
				});
				const text = document.createElement('span');
				text.textContent = (file.label || file.uri) + ' (' + formatCount(file.count || 0) + ')';
				label.appendChild(checkbox);
				label.appendChild(text);
				fileList.appendChild(label);
				checkboxes.push(checkbox);
			}
			if (!checkboxes.length) {
				fileList.appendChild(createEmptyState('No annotated files available.'));
			}
			fileSection.appendChild(fileList);

			selectAllBtn.addEventListener('click', () => {
				window.__exportSelectedUris = new Set(availableUris);
				checkboxes.forEach((checkbox) => { checkbox.checked = true; });
			});
			clearBtn.addEventListener('click', () => {
				window.__exportSelectedUris.clear();
				checkboxes.forEach((checkbox) => { checkbox.checked = false; });
			});

			const toolsRow = document.createElement('div');
			toolsRow.style.display = 'flex';
			toolsRow.style.justifyContent = 'space-between';
			toolsRow.style.alignItems = 'center';
			toolsRow.style.gap = '10px';
			toolsRow.style.marginTop = '10px';
			toolsRow.innerHTML =
				'<div style="font-weight:600;">Tools graph</div>' +
				'<select id="exportToolsChart" style="max-width:140px;">' +
				'<option value="bar">Bar</option>' +
				'<option value="pie">Pie</option>' +
				'<option value="donut">Donut</option>' +
				'<option value="none">None</option>' +
				'</select>';

			const modelsRow = document.createElement('div');
			modelsRow.style.display = 'flex';
			modelsRow.style.justifyContent = 'space-between';
			modelsRow.style.alignItems = 'center';
			modelsRow.style.gap = '10px';
			modelsRow.style.marginTop = '8px';
			modelsRow.innerHTML =
				'<div style="font-weight:600;">Models graph</div>' +
				'<select id="exportModelsChart" style="max-width:140px;">' +
				'<option value="bar">Bar</option>' +
				'<option value="pie">Pie</option>' +
				'<option value="donut">Donut</option>' +
				'<option value="none">None</option>' +
				'</select>';

			const nameLabel = document.createElement('div');
			nameLabel.style.marginTop = '10px';
			nameLabel.style.fontWeight = '600';
			nameLabel.textContent = 'Export file name';

			const nameInput = document.createElement('input');
			nameInput.id = 'exportFilename';
			nameInput.value = currentName;
			nameInput.placeholder = 'example.pdf';
			nameInput.addEventListener('input', () => {
				window.__exportFilename = nameInput.value;
			});

			const btn = document.createElement('button');
			btn.className = 'primary-btn';
			btn.textContent = 'Export PDF';
			btn.style.marginBottom = '0';

			settingsCard.appendChild(fileSection);
			settingsCard.appendChild(toolsRow);
			settingsCard.appendChild(modelsRow);
			settingsCard.appendChild(nameLabel);
			settingsCard.appendChild(nameInput);
			settingsCard.appendChild(document.createElement('div')).className = 'empty';

			wrapper.appendChild(settingsCard);
			wrapper.appendChild(btn);

			const toolsSel = toolsRow.querySelector('#exportToolsChart');
			const modelsSel = modelsRow.querySelector('#exportModelsChart');
			if (toolsSel) toolsSel.value = prefs.tools || 'donut';
			if (modelsSel) modelsSel.value = prefs.models || 'donut';

			btn.onclick = () => {
				const tools = (toolsSel && toolsSel.value) || 'donut';
				const models = (modelsSel && modelsSel.value) || 'donut';
				const filename = (nameInput.value || '').trim() || 'vibe-it.pdf';
				const selectedUris = [...window.__exportSelectedUris].filter((uri) => availableUris.includes(uri));
				if (!selectedUris.length) {
					vscode.postMessage({ type: 'showWarning', message: 'Select at least one annotated file to export.' });
					return;
				}
				window.__exportFilename = filename;
				vscode.postMessage({
					type: 'exportPdf',
					filename,
					selectedUris,
					charts: { tools, models }
				});
			};

			contentEl.replaceChildren(wrapper);
		}

		function renderSettings(settings) {
			const wrapper = document.createElement('div');
			wrapper.className = 'settings';
			const intro = document.createElement('p');
			intro.className = 'settings-intro';
			intro.textContent = 'Choose how Vibe-It looks and records your work.';
			wrapper.appendChild(intro);

			function addToggle(id, title, description, checked, onText, offText, key, disabled = false) {
				const card = document.createElement('div');
				card.className = 'setting';
				const top = document.createElement('div');
				top.className = 'setting-top';
				const titleEl = document.createElement('label');
				titleEl.className = 'setting-title';
				titleEl.htmlFor = id;
				titleEl.textContent = title;
				const switchCol = document.createElement('div');
				switchCol.className = 'switch-col';
				const switchLabel = document.createElement('label');
				switchLabel.className = 'switch';
				const input = document.createElement('input');
				input.type = 'checkbox';
				input.id = id;
				input.checked = !!checked;
				input.disabled = disabled;
				input.setAttribute('aria-label', title);
				const slider = document.createElement('span');
				slider.className = 'slider';
				switchLabel.append(input, slider);
				const state = document.createElement('div');
				state.className = 'setting-state';
				state.textContent = input.checked ? onText : offText;
				switchCol.append(switchLabel, state);
				top.append(titleEl, switchCol);
				const desc = document.createElement('div');
				desc.className = 'setting-desc';
				desc.textContent = description;
				card.append(top, desc);
				input.addEventListener('change', () => {
					state.textContent = input.checked ? onText : offText;
					vscode.postMessage({ type: 'setSetting', key, value: input.checked });
				});
				wrapper.appendChild(card);
				return { card, input };
			}

			const appearance = document.createElement('div');
			appearance.className = 'settings-section-title';
			appearance.textContent = 'Appearance';
			wrapper.appendChild(appearance);
			const themeCard=document.createElement('div');
			themeCard.className='setting';
			const themeLabel=document.createElement('div');themeLabel.className='setting-title';themeLabel.textContent='Color theme';
			const themeDescription=document.createElement('div');themeDescription.className='setting-desc';themeDescription.textContent='Choose any installed editor color theme. Vibe-It follows the active editor theme.';
			const themePicker = document.createElement('button');
			themePicker.className = 'small-btn settings-action';
			themePicker.type = 'button';
			themePicker.textContent = 'Choose color theme…';
			themePicker.addEventListener('click', () => vscode.postMessage({ type: 'chooseVSCodeTheme' }));
			themeCard.append(themeLabel,themeDescription,themePicker);wrapper.appendChild(themeCard);

			const coding = document.createElement('div');
			coding.className = 'settings-section-title';
			coding.textContent = 'Annotations';
			wrapper.appendChild(coding);
			addToggle('autoHideMarkers', 'Auto-hide markers',
				'Keep code markers hidden until you choose Go to code.',
				settings?.autoHideMarkers, 'On', 'Off', 'autoHideMarkers');
			addToggle('autoAnnotationDetection', 'Automatic annotation detection',
				'Detect supported AI-assisted edits automatically. Turn off to annotate selected code manually.',
				settings?.autoAnnotationDetection !== false, 'On', 'Off', 'autoAnnotationDetection');
			addToggle('showAIPopup', 'Ask before saving detected AI edits',
				'Off saves detected edits without opening a form. On opens the annotation form first. Manual pastes still open the form.',
				settings?.showAIPopup, 'Ask', 'Auto', 'showAIPopup', settings?.autoAnnotationDetection === false);

			const history = document.createElement('div');
			history.className = 'settings-section-title';
			history.textContent = 'Local history';
			wrapper.appendChild(history);
			addToggle('localHistoryEnabled', 'Save local history',
				'Save private file checkpoints for recovery. Turning this off stops new captures but keeps existing checkpoints. Applies to your VS Code user profile.',
				settings?.localHistoryEnabled !== false, 'On', 'Off', 'localHistoryEnabled');
			addToggle('captureIdleEdits', 'Capture changes while idle',
				'Save a checkpoint after a pause in editing. Off still allows checkpoints on save and other supported events.',
				settings?.captureIdleEdits !== false, 'On', 'Off', 'captureIdleEdits', settings?.localHistoryEnabled === false);

			contentEl.replaceChildren(wrapper);
		}

		// Do not rely on extension-host/webview startup timing. macOS webviews can
		// initialize more slowly than Windows, so request the initial state only
		// after this script and its message listener are fully installed.
		vscode.postMessage({ type: 'ready' });

