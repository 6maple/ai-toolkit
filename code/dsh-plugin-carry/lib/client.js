window.__ModuleLoader__.load({
	id: "dsh-plugin-carry",
	factory: (require) => {
		const module = { exports: {} };
		const exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let _deepseek_ai_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		// \0carry-style:src/client/workbench.module.css.js
		var workbench_module_css_default = {
			"actionNotice": "wwQ4Ra_actionNotice",
			"answerInput": "wwQ4Ra_answerInput",
			"archiveMessage": "wwQ4Ra_archiveMessage",
			"archiveSearch": "wwQ4Ra_archiveSearch",
			"archiveSearchInput": "wwQ4Ra_archiveSearchInput",
			"archiveUser": "wwQ4Ra_archiveUser",
			"assistantArchive": "wwQ4Ra_assistantArchive",
			"cardArrow": "wwQ4Ra_cardArrow",
			"cardGrid": "wwQ4Ra_cardGrid",
			"cardHeader": "wwQ4Ra_cardHeader",
			"cardMeta": "wwQ4Ra_cardMeta",
			"cardSummary": "wwQ4Ra_cardSummary",
			"cardTime": "wwQ4Ra_cardTime",
			"cardTitle": "wwQ4Ra_cardTitle",
			"carry-history-match": "wwQ4Ra_carry-history-match",
			"composerActions": "wwQ4Ra_composerActions",
			"composerIconButton": "wwQ4Ra_composerIconButton",
			"disabledComposerAction": "wwQ4Ra_disabledComposerAction",
			"empty": "wwQ4Ra_empty",
			"group": "wwQ4Ra_group",
			"groupHeading": "wwQ4Ra_groupHeading",
			"groupTitle": "wwQ4Ra_groupTitle",
			"historyBody": "wwQ4Ra_historyBody",
			"historyFilters": "wwQ4Ra_historyFilters",
			"historyMeta": "wwQ4Ra_historyMeta",
			"historyView": "wwQ4Ra_historyView",
			"memoryControls": "wwQ4Ra_memoryControls",
			"modeError": "wwQ4Ra_modeError",
			"more": "wwQ4Ra_more",
			"pendingBody": "wwQ4Ra_pendingBody",
			"pendingDock": "wwQ4Ra_pendingDock",
			"question": "wwQ4Ra_question",
			"questions": "wwQ4Ra_questions",
			"readOnlyComposer": "wwQ4Ra_readOnlyComposer",
			"reply": "wwQ4Ra_reply",
			"replyHeading": "wwQ4Ra_replyHeading",
			"replyMarkdown": "wwQ4Ra_replyMarkdown",
			"replyName": "wwQ4Ra_replyName",
			"replyText": "wwQ4Ra_replyText",
			"sidebar": "wwQ4Ra_sidebar",
			"status": "wwQ4Ra_status",
			"taskCard": "wwQ4Ra_taskCard",
			"taskHeader": "wwQ4Ra_taskHeader",
			"taskHeaderTitle": "wwQ4Ra_taskHeaderTitle",
			"taskLinks": "wwQ4Ra_taskLinks",
			"userRow": "wwQ4Ra_userRow",
			"workbenchIcon": "wwQ4Ra_workbenchIcon"
		};
		const cssText = ".wwQ4Ra_userRow {\n  overflow-wrap: anywhere;\n  max-width: min(85%, 680px);\n  margin: 10px 0 8px auto;\n}\n\n.wwQ4Ra_reply, .wwQ4Ra_cardGrid, .wwQ4Ra_taskCard, .wwQ4Ra_assistantArchive, .wwQ4Ra_questions, .wwQ4Ra_question, .wwQ4Ra_pendingDock, .wwQ4Ra_pendingBody {\n  grid-template-columns: minmax(0, 1fr);\n}\n\n.wwQ4Ra_reply {\n  color: var(--dsw-alias-label-primary);\n  gap: 10px;\n  padding-block: 8px 16px;\n  display: grid;\n}\n\n.wwQ4Ra_replyHeading {\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 7px 14px;\n  display: flex;\n}\n\n.wwQ4Ra_replyName {\n  font-size: 14px;\n  font-weight: 600;\n  line-height: 20px;\n}\n\n.wwQ4Ra_replyText {\n  white-space: pre-wrap;\n  overflow-wrap: anywhere;\n  margin: 0;\n  line-height: 1.65;\n}\n\n.wwQ4Ra_replyMarkdown {\n  white-space: normal;\n  overflow-wrap: anywhere;\n  margin: 0;\n  line-height: 1.65;\n}\n\n.wwQ4Ra_taskLinks, .wwQ4Ra_taskHeader, .wwQ4Ra_composerActions {\n  align-items: center;\n  gap: 6px;\n  display: flex;\n}\n\n.wwQ4Ra_taskLinks {\n  flex-wrap: wrap;\n}\n\n.wwQ4Ra_composerActions {\n  white-space: nowrap;\n}\n\n.wwQ4Ra_composerActions .wwQ4Ra_composerIconButton {\n  flex: none;\n  width: 28px;\n  padding-inline: 0;\n}\n\n.wwQ4Ra_workbenchIcon {\n  transform: scaleX(-1);\n}\n\n.wwQ4Ra_disabledComposerAction {\n  display: inline-flex;\n}\n\n.wwQ4Ra_disabledComposerAction button {\n  pointer-events: none;\n}\n\n.wwQ4Ra_taskHeader {\n  min-width: 0;\n}\n\n.wwQ4Ra_taskHeaderTitle {\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  color: var(--dsw-alias-label-secondary);\n  font-weight: 500;\n  overflow: hidden;\n}\n\n.wwQ4Ra_sidebar, .wwQ4Ra_historyView {\n  min-width: 0;\n  color: var(--dsw-alias-label-primary);\n}\n\n.wwQ4Ra_sidebar {\n  box-sizing: border-box;\n  scrollbar-gutter: stable;\n  height: 100%;\n  padding: 14px 12px 20px;\n  overflow: auto;\n}\n\n.wwQ4Ra_historyView {\n  --carry-history-search-height: 54px;\n  box-sizing: border-box;\n  width: min(var(--dsh-chat-content-width, 920px), calc(100% - 32px));\n  margin-inline: auto;\n  padding-block: 4px 24px;\n}\n\n.wwQ4Ra_group + .wwQ4Ra_group {\n  border-top: .5px solid var(--dsw-alias-border-l2);\n  margin-top: 20px;\n  padding-top: 20px;\n}\n\n.wwQ4Ra_groupHeading {\n  flex-wrap: wrap;\n  justify-content: space-between;\n  align-items: baseline;\n  gap: 6px 10px;\n  min-width: 0;\n  margin-bottom: 9px;\n  display: flex;\n}\n\n.wwQ4Ra_groupTitle {\n  overflow-wrap: anywhere;\n  min-width: 0;\n  margin: 0;\n  font-size: 14px;\n  font-weight: 600;\n  line-height: 20px;\n}\n\n.wwQ4Ra_status {\n  color: var(--dsw-alias-label-secondary);\n  align-items: center;\n  gap: 6px;\n  font-size: 12px;\n  line-height: 18px;\n  display: inline-flex;\n}\n\n.wwQ4Ra_cardGrid {\n  gap: 8px;\n  display: grid;\n}\n\n.wwQ4Ra_taskCard {\n  text-align: start;\n  width: 100%;\n  min-width: 0;\n  font: inherit;\n  color: var(--dsw-alias-label-primary);\n  background: var(--dsw-alias-card-fill);\n  border: .5px solid var(--dsw-alias-border-l2);\n  border-radius: var(--dsw-radius-md);\n  cursor: pointer;\n  align-content: start;\n  gap: 5px;\n  padding: 10px 12px;\n  display: grid;\n}\n\n.wwQ4Ra_taskCard:hover {\n  background: var(--dsw-alias-card-fill-hover);\n}\n\n.wwQ4Ra_taskCard[aria-current=\"page\"] {\n  background: var(--dsw-alias-card-fill-hover);\n  border-color: var(--dsw-alias-border-selected);\n}\n\n.wwQ4Ra_taskCard:focus-visible {\n  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));\n  outline-offset: 2px;\n}\n\n.wwQ4Ra_cardHeader {\n  justify-content: space-between;\n  align-items: baseline;\n  gap: 8px;\n  min-width: 0;\n  display: flex;\n}\n\n.wwQ4Ra_cardTitle {\n  overflow-wrap: anywhere;\n  font-size: 13px;\n  font-weight: 600;\n  line-height: 19px;\n}\n\n.wwQ4Ra_cardArrow {\n  color: var(--dsw-alias-label-tertiary);\n  flex: none;\n}\n\n.wwQ4Ra_cardSummary {\n  -webkit-line-clamp: 2;\n  overflow-wrap: anywhere;\n  color: var(--dsw-alias-label-secondary);\n  -webkit-box-orient: vertical;\n  font-size: 12px;\n  line-height: 18px;\n  display: -webkit-box;\n  overflow: hidden;\n}\n\n.wwQ4Ra_cardTime, .wwQ4Ra_empty {\n  color: var(--dsw-alias-label-tertiary);\n  font-size: 12px;\n  line-height: 18px;\n}\n\n.wwQ4Ra_cardTime {\n  font-variant-numeric: tabular-nums;\n}\n\n[data-chat-flow-kind=\"command\"]:has([data-carry-display-cleared]) {\n  display: none;\n}\n\n.wwQ4Ra_historyFilters, .wwQ4Ra_historyMeta {\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n  margin-block-end: 12px;\n  display: flex;\n}\n\n.wwQ4Ra_historyFilters input, .wwQ4Ra_historyFilters select {\n  box-sizing: border-box;\n  min-width: 0;\n  max-width: 100%;\n  min-height: 30px;\n  color: inherit;\n  background: var(--dsw-alias-card-fill);\n  border: 1px solid var(--dsw-alias-border-l2);\n  border-radius: var(--dsw-radius-md);\n  font: inherit;\n  padding: 4px 8px;\n  font-size: 13px;\n}\n\n.wwQ4Ra_historyFilters input[type=\"search\"] {\n  flex: 1 0 min(100%, 185px);\n}\n\n.wwQ4Ra_historyMeta {\n  color: var(--dsw-alias-label-secondary);\n  font-size: 12px;\n}\n\n.wwQ4Ra_archiveSearch {\n  z-index: 8;\n  box-sizing: border-box;\n  min-block-size: var(--carry-history-search-height);\n  background: var(--dsw-alias-bg-base);\n  align-items: center;\n  padding-block: 8px;\n  display: flex;\n  position: sticky;\n  inset-block-start: 0;\n}\n\n.wwQ4Ra_historyView :has( > [data-code-block-banner]) {\n  top: var(--carry-history-search-height);\n}\n\n.wwQ4Ra_archiveSearchInput {\n  width: 100%;\n}\n\n.wwQ4Ra_assistantArchive {\n  justify-items: start;\n  gap: 14px;\n  display: grid;\n}\n\n.wwQ4Ra_archiveMessage {\n  content-visibility: auto;\n  contain-intrinsic-block-size: auto 82px;\n  box-sizing: border-box;\n  border-block-start: .5px solid var(--dsw-alias-border-l2);\n  width: 100%;\n  min-width: 0;\n  padding-block-start: 12px;\n}\n\n.wwQ4Ra_archiveUser {\n  flex-direction: column;\n  align-items: flex-end;\n  display: flex;\n}\n\n.wwQ4Ra_historyBody {\n  display: contents;\n}\n\n::highlight(wwQ4Ra_carry-history-match) {\n  color: marktext;\n  background-color: mark;\n}\n\n.wwQ4Ra_archiveMessage .wwQ4Ra_historyMeta {\n  margin-block-end: 5px;\n}\n\n.wwQ4Ra_more {\n  margin-block-start: 16px;\n}\n\n.wwQ4Ra_questions {\n  border-inline-start: 2px solid var(--dsw-alias-border-selected);\n  gap: 10px;\n  min-width: 0;\n  padding-inline-start: 12px;\n  display: grid;\n}\n\n.wwQ4Ra_question {\n  border-block-end: .5px solid var(--dsw-alias-border-l2);\n  gap: 8px;\n  min-width: 0;\n  padding: 10px 0;\n  display: grid;\n}\n\n.wwQ4Ra_question button {\n  justify-self: start;\n}\n\n.wwQ4Ra_answerInput {\n  box-sizing: border-box;\n  resize: vertical;\n  border: 1px solid var(--dsw-alias-border-l2);\n  border-radius: var(--dsw-radius-md);\n  width: 100%;\n  min-height: 64px;\n  color: inherit;\n  background: var(--dsw-alias-card-fill);\n  font: inherit;\n  padding: 8px;\n}\n\n.wwQ4Ra_actionNotice {\n  color: var(--dsw-alias-label-secondary);\n  white-space: normal;\n  overflow-wrap: anywhere;\n  margin: 0;\n  font-size: 12px;\n  line-height: 1.5;\n}\n\n[data-chat-flow-kind=\"carry-natural-reply\"]:has([data-carry-display-cleared]) {\n  display: none;\n}\n\n.wwQ4Ra_memoryControls {\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 6px;\n  margin-block-end: 12px;\n  display: flex;\n}\n\n.wwQ4Ra_pendingDock {\n  min-width: 0;\n  color: var(--dsw-alias-label-primary);\n  gap: 8px;\n  padding: 6px 0;\n  display: grid;\n}\n\n.wwQ4Ra_pendingBody {\n  scrollbar-gutter: stable;\n  gap: 12px;\n  max-height: min(38vh, 420px);\n  display: grid;\n  overflow: auto;\n}\n\n.wwQ4Ra_sidebar {\n  padding: 7px 8px 12px;\n}\n\n.wwQ4Ra_sidebar .wwQ4Ra_group + .wwQ4Ra_group {\n  margin-top: 9px;\n  padding-top: 9px;\n}\n\n.wwQ4Ra_sidebar .wwQ4Ra_groupHeading {\n  align-items: center;\n  gap: 3px 5px;\n  margin-bottom: 5px;\n}\n\n.wwQ4Ra_sidebar .wwQ4Ra_groupTitle {\n  white-space: nowrap;\n  text-overflow: ellipsis;\n  flex: 90px;\n  min-width: 0;\n  font-size: 12px;\n  line-height: 16px;\n  overflow: hidden;\n}\n\n.wwQ4Ra_sidebar .wwQ4Ra_status {\n  white-space: nowrap;\n  gap: 3px;\n  font-size: 11px;\n  line-height: 16px;\n}\n\n.wwQ4Ra_sidebar .wwQ4Ra_taskLinks {\n  flex: none;\n  gap: 3px;\n}\n\n.wwQ4Ra_sidebar .wwQ4Ra_taskLinks button {\n  min-width: 24px;\n  padding-inline: 5px;\n}\n\n.wwQ4Ra_sidebar .wwQ4Ra_memoryControls, .wwQ4Ra_sidebar .wwQ4Ra_historyFilters {\n  gap: 4px;\n  margin-bottom: 6px;\n}\n\n.wwQ4Ra_sidebar .wwQ4Ra_historyFilters input, .wwQ4Ra_sidebar .wwQ4Ra_historyFilters select {\n  min-height: 26px;\n  padding: 2px 5px;\n  font-size: 11px;\n}\n\n.wwQ4Ra_sidebar .wwQ4Ra_historyFilters input[type=\"search\"] {\n  flex: 74px;\n}\n\n.wwQ4Ra_sidebar .wwQ4Ra_historyFilters select {\n  flex: 0 95px;\n}\n\n.wwQ4Ra_sidebar .wwQ4Ra_historyFilters input[type=\"date\"] {\n  flex: 90px;\n}\n\n.wwQ4Ra_sidebar .wwQ4Ra_cardGrid {\n  gap: 4px;\n}\n\n.wwQ4Ra_sidebar .wwQ4Ra_taskCard {\n  gap: 1px;\n  padding: 5px 7px;\n}\n\n.wwQ4Ra_sidebar .wwQ4Ra_cardTitle {\n  font-size: 12px;\n  line-height: 17px;\n}\n\n.wwQ4Ra_sidebar .wwQ4Ra_cardSummary, .wwQ4Ra_sidebar .wwQ4Ra_cardTime {\n  font-size: 11px;\n  line-height: 15px;\n}\n\n.wwQ4Ra_readOnlyComposer {\n  color: var(--dsw-alias-label-secondary);\n  justify-content: center;\n  align-items: center;\n  gap: 8px;\n  padding: 8px;\n  font-size: 12px;\n  display: flex;\n}\n\n.wwQ4Ra_modeError {\n  color: var(--dsw-alias-label-secondary);\n  font-size: 11px;\n}\n\n.wwQ4Ra_cardMeta {\n  justify-content: space-between;\n  align-items: center;\n  gap: 5px;\n  min-width: 0;\n  display: flex;\n}\n\n.wwQ4Ra_cardMeta .wwQ4Ra_cardSummary {\n  -webkit-line-clamp: 1;\n  flex: 1;\n  min-width: 0;\n}\n\n.wwQ4Ra_cardMeta .wwQ4Ra_cardTime {\n  white-space: nowrap;\n  flex: none;\n}\n";
		// src/client/chat-display.mjs
		const prefix = "dsh-plugin-carry:cleared-display:";
		const empty$1 = /* @__PURE__ */ new Set();
		function parse(value) {
			try {
				const ids = JSON.parse(value ?? "[]");
				return Array.isArray(ids) ? new Set(ids.filter((id) => typeof id === "string")) : empty$1;
			} catch {
				return empty$1;
			}
		}
		function createChatDisplay(window) {
			const sessions = /* @__PURE__ */ new Map();
			function forSession(id) {
				const existing = sessions.get(id);
				if (existing) return existing;
				const key = prefix + id;
				const listeners = /* @__PURE__ */ new Set();
				let cleared = empty$1;
				try {
					cleared = parse(window.localStorage.getItem(key));
				} catch {}
				function publish(next) {
					cleared = next;
					for (const listener of listeners) listener();
				}
				const display = {
					getSnapshot: () => cleared,
					subscribe(listener) {
						listeners.add(listener);
						return () => listeners.delete(listener);
					},
					applyRemote: (value) => publish(parse(value)),
					set(ids, hidden) {
						const storage = window.localStorage;
						const next = parse(storage.getItem(key));
						const changed = new Set(next);
						for (const id of ids) if (hidden) changed.add(id);
						else changed.delete(id);
						if (changed.size) storage.setItem(key, JSON.stringify([...changed]));
						else storage.removeItem(key);
						publish(changed);
					}
				};
				sessions.set(id, display);
				return display;
			}
			function onStorage(event) {
				if (event.key?.startsWith(prefix)) sessions.get(event.key.slice(33))?.applyRemote(event.newValue);
				if (event.key === null) for (const display of sessions.values()) display.applyRemote(null);
			}
			window.addEventListener("storage", onStorage);
			return {
				forSession,
				dispose: () => window.removeEventListener("storage", onStorage)
			};
		}
		// src/client/history-highlight.mjs
		const name = workbench_module_css_default["carry-history-match"];
		const blockSelector = "p, li, th, td, pre, h1, h2, h3, h4, h5, h6, [data-message-bubble]";
		const ignored = "button, script, style, [aria-hidden=\"true\"], [data-code-block-banner]";
		function historySearchPattern(query) {
			const text = query.trim();
			return text ? new RegExp(text.replace(/[.*+?^{}$()|[\]\\]/g, "\\$&"), "giu") : null;
		}
		function messageRanges(body, pattern) {
			const doc = body.ownerDocument;
			const walker = doc.createTreeWalker(body, doc.defaultView.NodeFilter.SHOW_TEXT);
			const ranges = [];
			let group;
			let text = "";
			let parts = [];
			function finishGroup() {
				let first = 0;
				for (const match of text.matchAll(pattern)) {
					const end = match.index + match[0].length;
					while (parts[first].end <= match.index) first++;
					let last = first;
					while (parts[last].end < end) last++;
					const range = doc.createRange();
					range.setStart(parts[first].node, match.index - parts[first].start);
					range.setEnd(parts[last].node, end - parts[last].start);
					ranges.push(range);
				}
				text = "";
				parts = [];
			}
			for (let node = walker.nextNode(); node; node = walker.nextNode()) {
				if (!node.length || node.parentElement.closest(ignored)) continue;
				const next = node.parentElement.closest(blockSelector) ?? body;
				if (group !== next) {
					finishGroup();
					group = next;
				}
				const start = text.length;
				text += node.data;
				parts.push({
					node,
					start,
					end: text.length
				});
			}
			finishGroup();
			return ranges;
		}
		function useHistoryHighlights(ref, pattern) {
			(0, react.useEffect)(() => {
				const area = ref.current;
				const view = area?.ownerDocument.defaultView;
				const registry = view?.CSS?.highlights;
				if (!pattern || !registry || !view.Highlight) return;
				const highlights = registry.get(name) ?? new view.Highlight();
				registry.set(name, highlights);
				let current = [];
				let frame;
				function refresh() {
					frame = void 0;
					for (const range of current) highlights.delete(range);
					current = [...area.querySelectorAll("[data-carry-history-body]")].flatMap((body) => messageRanges(body, pattern));
					for (const range of current) highlights.add(range);
				}
				const observer = new view.MutationObserver(() => {
					frame ??= view.requestAnimationFrame(refresh);
				});
				observer.observe(area, {
					childList: true,
					characterData: true,
					subtree: true
				});
				refresh();
				return () => {
					observer.disconnect();
					if (frame !== void 0) view.cancelAnimationFrame(frame);
					for (const range of current) highlights.delete(range);
					if (highlights.size === 0 && registry.get(name) === highlights) registry.delete(name);
				};
			}, [ref, pattern]);
		}
		// src/client/assistant-history.mjs
		const dateTime = new Intl.DateTimeFormat(void 0, {
			dateStyle: "medium",
			timeStyle: "short"
		});
		const noSource = {
			getSnapshot: () => void 0,
			subscribe: () => () => {}
		};
		const markdownLabels$1 = {
			code: {
				copyLabel: "复制代码",
				copiedLabel: "已复制",
				toolbarLabels: {
					codeLabel: "代码",
					wrapLabel: "自动换行",
					unwrapLabel: "取消自动换行"
				}
			},
			footnotes: "脚注"
		};
		function userContent(data) {
			const text = [];
			const attachments = [];
			const extraBlocks = [];
			for (const block of data.content) if (block.type === "text") text.push(block.text);
			else if (block.type === "image") attachments.push({
				type: "image",
				image: { attachment: block.attachment }
			});
			else if (block.type === "file") attachments.push({
				type: "file",
				file: block.attachment
			});
			else extraBlocks.push(block);
			return {
				text: text.join(""),
				attachments,
				extraBlocks,
				referenceLabels: data.referenceLabels
			};
		}
		function readRow(node, roster) {
			if (!node) return;
			const { data, kind, key } = node;
			if (kind === "user" || kind === "steering" || kind === "carry-input") {
				const content = userContent(kind === "carry-input" ? { content: [{
					type: "text",
					text: data.text
				}, ...roster[node.id]?.content ?? []] } : data);
				if (!content.text.trim() && !content.attachments.length && !content.extraBlocks.length) return;
				const names = content.attachments.map((part) => part.type === "file" ? part.file.name : part.image.attachment.name ?? "图片");
				return {
					key,
					role: "user",
					time: data.time,
					content,
					searchText: [
						content.text,
						...names,
						...content.referenceLabels ?? []
					].join("\n"),
					facts: {
						sessionLabels: data.referenceLabels,
						skillNames: data.skillNames
					},
					commandId: kind === "carry-input" ? node.id : void 0
				};
			}
			if (kind === "assistant-step" && data.status !== "running") {
				const blocks = data.blocks.filter((block) => block.kind === "image" || block.kind === "text" && block.text.trim());
				if (!blocks.length) return;
				const searchText = blocks.map((block) => block.kind === "text" ? block.text : block.attachment.name ?? "图片").join("\n");
				return {
					key,
					role: "assistant",
					time: data.time,
					blocks,
					searchText
				};
			}
			if (kind === "carry-natural-reply") {
				const item = roster[data.commandId];
				const text = item?.text || item?.receipt;
				if (text?.trim()) return {
					key,
					role: "assistant",
					time: item.updatedAt,
					blocks: [{
						kind: "text",
						text
					}],
					searchText: text,
					commandId: data.commandId
				};
			}
			if (kind === "command" && (data.name === "carry" || Object.hasOwn(roster, data.commandId))) {
				const item = roster[data.commandId];
				const text = item?.text || data.outcome?.text || item?.receipt;
				if (text?.trim()) return {
					key,
					role: "assistant",
					time: item?.updatedAt ?? data.time,
					blocks: [{
						kind: "text",
						text
					}],
					searchText: text,
					commandId: data.commandId
				};
			}
		}
		function HistoryMessage({ item, renderFactorySlot, loadImage, restore }) {
			return (0, react.createElement)("article", {
				className: [workbench_module_css_default.archiveMessage, item.role === "user" && workbench_module_css_default.archiveUser].filter(Boolean).join(" "),
				"data-carry-archive-role": item.role
			}, (0, react.createElement)("div", { className: workbench_module_css_default.historyMeta }, (0, react.createElement)("strong", null, item.role === "user" ? "你" : "助手"), Number.isFinite(item.time) && (0, react.createElement)("time", { dateTime: new Date(item.time).toISOString() }, dateTime.format(item.time)), restore && (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Button, {
				size: "sm",
				variant: "toolbar",
				onClick: restore
			}, "恢复到对话")), (0, react.createElement)("div", {
				className: workbench_module_css_default.historyBody,
				"data-carry-history-body": ""
			}, item.role === "user" ? renderFactorySlot("conversation.chat.user.content", {
				content: item.content,
				facts: item.facts,
				loadImage
			}) : item.blocks.map((block, index) => block.kind === "text" ? (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.MarkdownText, {
				key: index,
				text: block.text,
				streaming: false,
				labels: markdownLabels$1,
				omitHtml: true
			}) : (0, react.createElement)("div", { key: index }, renderFactorySlot("conversation.images.content", {
				images: [{ attachment: block.attachment }],
				loadImage,
				align: "start"
			})))));
		}
		function AssistantHistory({ origin, roster, retainChat, display, renderFactorySlot }) {
			const [binding, setBinding] = (0, react.useState)(void 0);
			const [query, setQuery] = (0, react.useState)("");
			const [shown, setShown] = (0, react.useState)(80);
			const [saveError, setSaveError] = (0, react.useState)(false);
			const cleared = (0, react.useSyncExternalStore)(display.subscribe, display.getSnapshot);
			(0, react.useEffect)(() => {
				const source = retainChat(origin);
				setBinding(source);
				return source.release;
			}, [origin, retainChat]);
			const chat = binding?.chat ?? noSource;
			const session = binding?.session ?? noSource;
			const snapshot = (0, react.useSyncExternalStore)(chat.subscribe, chat.getSnapshot);
			const history = (0, react.useSyncExternalStore)(session.subscribe, session.getSnapshot);
			const rows = (0, react.useMemo)(() => (snapshot?.order ?? []).flatMap((key) => {
				const row = readRow(snapshot.nodes.get(key), roster);
				return row ? [row] : [];
			}), [snapshot, roster]);
			const searchPattern = (0, react.useMemo)(() => historySearchPattern(query), [query]);
			const matches = searchPattern ? rows.filter((row) => row.searchText.search(searchPattern) !== -1) : rows;
			const historyRef = (0, react.useRef)(null);
			useHistoryHighlights(historyRef, searchPattern);
			const loading = !history || history.openState === "cold" || history.openState === "loading";
			const failed = history?.openState === "error";
			const hasEarlier = history?.openState === "open" && history.hasMore;
			const earlierFailed = hasEarlier && history.historyLoadStatus === "error";
			const loadingEarlier = !!searchPattern && hasEarlier && !earlierFailed;
			const canLoad = loadingEarlier && !history.loadingOlder;
			(0, react.useEffect)(() => {
				if (canLoad) session.loadHistory();
			}, [canLoad, session]);
			function restoreDisplay(id) {
				try {
					display.set([id], false);
					setSaveError(false);
				} catch {
					setSaveError(true);
				}
			}
			return (0, react.createElement)("section", {
				ref: historyRef,
				"aria-label": "Carry 会话历史"
			}, (0, react.createElement)("div", {
				className: workbench_module_css_default.archiveSearch,
				"data-carry-history-search": ""
			}, (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Input, {
				className: workbench_module_css_default.archiveSearchInput,
				type: "search",
				"aria-label": "搜索会话历史",
				placeholder: "搜索会话历史",
				value: query,
				onChange: (event) => setQuery(event.target.value)
			})), loading && (0, react.createElement)("p", {
				className: workbench_module_css_default.empty,
				role: "status"
			}, "正在加载助手对话…"), saveError && (0, react.createElement)("p", { role: "alert" }, "无法保存显示状态"), failed && (0, react.createElement)("p", { role: "alert" }, "无法读取助手对话。"), !loading && !failed && (0, react.createElement)("div", { className: workbench_module_css_default.assistantArchive }, loadingEarlier && (0, react.createElement)("p", {
				className: workbench_module_css_default.empty,
				role: "status"
			}, "正在读取较早的会话记录…"), earlierFailed && (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Button, {
				size: "sm",
				variant: "outline",
				onClick: session.loadHistory
			}, "重试读取较早记录"), !searchPattern && !earlierFailed && (matches.length > shown || hasEarlier) && (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Button, {
				size: "sm",
				variant: "outline",
				disabled: history.loadingOlder,
				onClick: async () => {
					if (hasEarlier && matches.length <= shown) await session.loadOlder();
					setShown((count) => count + 80);
				}
			}, history.loadingOlder ? "正在读取…" : "查看更多早期消息"), !hasEarlier && matches.length === 0 && (0, react.createElement)("p", { className: workbench_module_css_default.empty }, searchPattern ? "没有匹配的消息。" : "没有可显示的对话消息。"), (searchPattern ? matches : matches.slice(-shown)).map((item) => (0, react.createElement)(HistoryMessage, {
				key: item.key,
				item,
				renderFactorySlot,
				loadImage: binding?.loadImage,
				restore: item.commandId && cleared.has(item.commandId) ? () => restoreDisplay(item.commandId) : void 0
			}))));
		}
		// src/client/product-view.mjs
		const labels = {
			completed: "已完成",
			failed: "未完成",
			killed: "已取消",
			interrupted: "已中断",
			stopped: "已停止",
			waiting: "等待用户决定"
		};
		const pendingQuestions = (item) => (item?.questions ?? []).filter((q) => q.answerRecordSeq === void 0);
		const activeQuestions = (item) => [
			"running",
			"waiting",
			"interrupted",
			"stopped",
			"failed"
		].includes(item?.status) ? pendingQuestions(item) : [];
		const canContinue = (item) => item?.status === "interrupted" || item?.status === "stopped" || item?.status === "failed" && !!item.request || item?.status === "waiting" && !pendingQuestions(item).some((q) => !item.waitingFor || item.waitingFor.includes(q.id));
		const canCancel = (item) => [
			"waiting",
			"interrupted",
			"stopped"
		].includes(item?.status);
		const canClear = (item) => ["completed", "killed"].includes(item?.status) || item?.status === "failed" && !item.request;
		const statusLabel = (item) => item.status === "waiting" && canContinue(item) ? item.waitingFor ? "本阶段答复已齐，待继续" : "答复已齐，待继续" : labels[item.status] ?? item.phase ?? "进行中";
		function answerLine(questionId, text) {
			if (typeof questionId !== "string" || !questionId || /\s/u.test(questionId) || typeof text !== "string" || !text.trim()) throw new Error("请选择实际问题并填写答复");
			return "/carry-answer " + questionId + " " + text;
		}
		const naturalReply = {
			kind: "carry-natural-reply",
			target: "chat",
			match: (event) => event.type === "plugin:carry/view" && event.data?.kind === "input" && typeof event.data.request?.instruction === "string" ? {
				id: event.data.commandId,
				role: "start"
			} : null,
			start(_context, { event }) {
				return {
					seq: event.seq,
					time: event.time,
					commandId: event.data.commandId
				};
			},
			update: (context) => context.state,
			buildViewNode({ key, id, state, start }) {
				if (!state) return null;
				return {
					key,
					id,
					kind: "carry-natural-reply",
					target: "chat",
					anchorSeq: state.seq,
					visibility: "visible",
					location: start?.location ?? { kind: "unresolved" },
					data: state
				};
			}
		};
		// src/client/index.mjs
		const inject = [
			"slots",
			"uiConversation",
			"uiWorkspace",
			"sidebarRight",
			"sidebarRightTabs",
			"sessions",
			"remote",
			"remote.commands"
		];
		const tab = "carry-workbench";
		const initialWorkbenchWidth = 300;
		const historyView = "carry-history";
		const empty = {};
		const stateDots = {
			running: "ongoing",
			completed: "done",
			failed: "error",
			killed: "idle",
			interrupted: "idle",
			stopped: "idle",
			waiting: "idle"
		};
		const timeFormat = new Intl.DateTimeFormat(void 0, {
			hour: "2-digit",
			minute: "2-digit"
		});
		const taskPageSize = 25;
		const defaultFilters = {
			query: "",
			status: "",
			date: "",
			limit: taskPageSize
		};
		function matchesTaskGroup(item, { status, date }) {
			if (status && item.status !== status) return false;
			if (date) {
				const time = new Date(item.updatedAt);
				if ([
					time.getFullYear(),
					time.getMonth() + 1,
					time.getDate()
				].map((part) => String(part).padStart(2, "0")).join("-") !== date) return false;
			}
			return true;
		}
		function Status({ item, announce = false, compact = false }) {
			return (0, react.createElement)("span", {
				className: workbench_module_css_default.status,
				...announce ? { role: "status" } : {}
			}, (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.StateDot, {
				state: stateDots[item.status],
				size: 10
			}), item.status === "running" && compact ? "进行中" : statusLabel(item));
		}
		const carryInput = {
			kind: "carry-input",
			target: "chat",
			match: (event) => event.type === "command/run" && event.data.name === "carry" ? {
				id: event.data.commandId,
				role: "start"
			} : null,
			start(_context, { event }) {
				return {
					seq: event.seq,
					time: event.time,
					text: "/" + event.data.name + (event.data.args ?? "")
				};
			},
			update: (context) => context.state,
			buildViewNode({ key, id, state, start }) {
				if (!state) return null;
				return {
					key,
					id,
					kind: "carry-input",
					target: "chat",
					anchorSeq: state.seq - .1,
					visibility: "visible",
					location: start?.location ?? { kind: "unresolved" },
					data: state
				};
			}
		};
		function ResultText({ code }) {
			const start = /^\s*\{\s*"text"\s*:\s*"/u.exec(code);
			let value;
			if (start) {
				const prefix = /^(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*/u.exec(code.slice(start[0].length))[0];
				value = JSON.parse("\"" + prefix + "\"");
			} else try {
				value = JSON.parse(code)?.text;
			} catch {}
			return typeof value === "string" && (0, react.createElement)("div", { className: workbench_module_css_default.replyText }, value);
		}
		function Input({ node, sessionId, useCleared, useProjection, renderFactorySlot, loadCarryImage }) {
			const item = useProjection("carryView", (entries) => entries?.[node.id]);
			if (useCleared(sessionId, node.id)) return null;
			const attachments = (item?.content ?? []).flatMap((block) => block.type === "image" ? [{
				type: "image",
				image: { attachment: block.attachment }
			}] : block.type === "file" ? [{
				type: "file",
				file: block.attachment
			}] : []);
			if (!attachments.length) return (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.UserMessageBubble, { className: workbench_module_css_default.userRow }, node.data.text);
			return (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.UserMessageBubble, { className: workbench_module_css_default.userRow }, renderFactorySlot("conversation.chat.user.content", {
				content: {
					text: node.data.text,
					attachments,
					extraBlocks: []
				},
				facts: {},
				loadImage: loadCarryImage(sessionId)
			}));
		}
		const markdownLabels = {
			code: {
				copyLabel: "复制代码",
				copiedLabel: "已复制",
				toolbarLabels: {
					codeLabel: "代码",
					wrapLabel: "自动换行",
					unwrapLabel: "取消自动换行"
				}
			},
			footnotes: "脚注"
		};
		function QuestionAnswer({ question, origin, sendCommand }) {
			const [text, setText] = (0, react.useState)("");
			const [sending, setSending] = (0, react.useState)(false);
			const [notice, setNotice] = (0, react.useState)("");
			async function submit(event) {
				event.preventDefault();
				if (sending || !text.trim()) return;
				setSending(true);
				setNotice("");
				try {
					await sendCommand(origin, answerLine(question.id, text));
					setNotice("命令已提交，答复保存以任务记录为准。若未保存，请查看原对话中的命令结果后重试。");
				} catch (error) {
					setNotice("未确认命令受理，请查看实际状态后重试：" + String(error));
				} finally {
					setSending(false);
				}
			}
			return (0, react.createElement)("form", {
				className: workbench_module_css_default.question,
				onSubmit: submit
			}, (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.MarkdownText, {
				text: question.question,
				streaming: false,
				omitHtml: true,
				labels: markdownLabels
			}), (0, react.createElement)("textarea", {
				className: workbench_module_css_default.answerInput,
				"aria-label": "对该问题的答复",
				placeholder: "填写实际答复…",
				rows: 3,
				value: text,
				onChange: (event) => setText(event.target.value),
				disabled: sending
			}), (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Button, {
				size: "sm",
				variant: "outline",
				type: "submit",
				disabled: sending || !text.trim()
			}, sending ? "正在提交…" : "提交答复"), notice && (0, react.createElement)("p", {
				role: "status",
				className: workbench_module_css_default.actionNotice
			}, notice));
		}
		function TaskActions({ item, origin, sendCommand, compact = false }) {
			const [sending, setSending] = (0, react.useState)(false);
			const [notice, setNotice] = (0, react.useState)("");
			async function act(line) {
				setSending(true);
				setNotice("");
				try {
					await sendCommand(origin, line);
					setNotice("");
				} catch (error) {
					setNotice("未确认命令受理：" + String(error));
				} finally {
					setSending(false);
				}
			}
			const canStop = item.status === "running" && !!item.request;
			if (!canStop && !canContinue(item) && !canCancel(item)) return null;
			return (0, react.createElement)("div", { className: workbench_module_css_default.taskLinks }, canStop && (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Button, {
				size: "sm",
				variant: "outline",
				disabled: sending,
				title: "停止委托，保留成果",
				"aria-label": "停止委托",
				onClick: () => act("/carry-stop " + item.commandId)
			}, compact ? "■" : "停止"), canContinue(item) && (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Button, {
				size: "sm",
				variant: "outline",
				disabled: sending,
				title: "继续委托",
				"aria-label": "继续委托",
				onClick: () => act("/carry-continue " + item.commandId)
			}, compact ? "▶" : "继续"), canCancel(item) && (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Button, {
				size: "sm",
				variant: "outline",
				disabled: sending,
				title: "取消委托",
				"aria-label": "取消委托",
				onClick: () => act("/carry-cancel " + item.commandId)
			}, compact ? "×" : "取消委托"), notice && (0, react.createElement)("span", {
				role: "status",
				className: workbench_module_css_default.actionNotice
			}, notice));
		}
		function CarryReply({ commandId, node, sessionId, useProjection, openTask, openWorkbench, useMounted, useCleared, sendCommand }) {
			const cleared = useCleared(sessionId, commandId);
			const item = useProjection("carryView", (entries) => entries?.[commandId]);
			const mounted = useMounted();
			(0, react.useEffect)(() => {
				if (mounted === sessionId && item?.status === "running") openWorkbench(sessionId, true);
			}, [
				mounted,
				item?.status,
				openWorkbench,
				sessionId
			]);
			if (cleared && canClear(item)) return (0, react.createElement)("span", {
				hidden: true,
				"data-carry-display-cleared": ""
			});
			if (!item?.hasView) return (0, react.createElement)("p", { role: "status" }, item?.receipt ?? node.outcome?.text ?? "正在取得 Carry 委托…");
			const questions = activeQuestions(item);
			return (0, react.createElement)("section", {
				className: workbench_module_css_default.reply,
				"aria-label": "Carry 委托回复",
				"data-carry-command": commandId
			}, (0, react.createElement)("div", { className: workbench_module_css_default.replyHeading }, (0, react.createElement)("strong", { className: workbench_module_css_default.replyName }, "Carry"), (0, react.createElement)(Status, {
				item,
				announce: true
			})), questions.length > 0 && (0, react.createElement)("section", {
				className: workbench_module_css_default.questions,
				"aria-label": "待用户决定"
			}, (0, react.createElement)("strong", null, "需要你决定 · " + questions.length), questions.map((q) => (0, react.createElement)(QuestionAnswer, {
				key: q.id,
				question: q,
				origin: sessionId,
				sendCommand
			}))), item.statusDetail && (0, react.createElement)("p", {
				role: "status",
				className: workbench_module_css_default.actionNotice
			}, item.statusDetail), item.text && (0, react.createElement)("div", { className: workbench_module_css_default.replyMarkdown }, item.status === "interrupted" && item.deliverySource && (0, react.createElement)("p", { className: workbench_module_css_default.actionNotice }, "已取得的实际成果，交付状态待确认"), item.status === "waiting" && (0, react.createElement)("p", { className: workbench_module_css_default.actionNotice }, "已取得的部分成果"), (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.MarkdownText, {
				text: item.text,
				streaming: false,
				omitHtml: true,
				labels: markdownLabels
			})), item.previousDelivery && item.status !== "completed" && (0, react.createElement)("details", null, (0, react.createElement)("summary", null, "上一次交付（供本次续作核对）"), (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.MarkdownText, {
				text: item.previousDelivery.text,
				streaming: false,
				omitHtml: true,
				labels: markdownLabels
			})), item.workResult && !item.deliverySource && item.status !== "completed" && (0, react.createElement)("details", null, (0, react.createElement)("summary", null, "已取得的执行阶段正文（尚未最终验收）"), (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.MarkdownText, {
				text: item.workResult.text,
				streaming: false,
				omitHtml: true,
				labels: markdownLabels
			})), (0, react.createElement)(TaskActions, {
				item,
				origin: sessionId,
				sendCommand
			}), (0, react.createElement)("div", { className: workbench_module_css_default.taskLinks }, item.tasks.map((task) => (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Button, {
				key: task.id,
				size: "sm",
				variant: "outline",
				onClick: () => openTask(sessionId, task)
			}, "打开任务：" + task.title))));
		}
		function Command(props) {
			return (0, react.createElement)(CarryReply, {
				...props,
				commandId: props.node.commandId
			});
		}
		function NaturalReply(props) {
			return (0, react.createElement)(CarryReply, {
				...props,
				commandId: props.node.data.commandId
			});
		}
		function CarryArrival({ sessionId, useProjection, useMounted, revealCarry }) {
			const latest = useProjection("carryView", (entries) => Object.values(entries ?? empty).reduce((current, item) => !current || item.updatedAt > current.updatedAt ? item : current, void 0));
			const mounted = useMounted();
			const hasCarry = latest !== void 0;
			const running = latest?.status === "running";
			(0, react.useEffect)(() => {
				if (hasCarry && mounted === sessionId) revealCarry(sessionId, running);
			}, [
				hasCarry,
				mounted,
				sessionId,
				running,
				revealCarry
			]);
			return null;
		}
		function PendingQuestionsNotice({ sessionId, useProjection, sendCommand }) {
			const roster = useProjection("carryView") ?? empty;
			const [expanded, setExpanded] = (0, react.useState)(false);
			const groups = Object.values(roster).flatMap((item) => {
				const questions = activeQuestions(item);
				return questions.length ? [{
					item,
					questions
				}] : [];
			});
			const count = groups.reduce((n, group) => n + group.questions.length, 0);
			if (!count) return null;
			return (0, react.createElement)("section", {
				className: workbench_module_css_default.pendingDock,
				"aria-label": "Carry 待决定事项"
			}, (0, react.createElement)("div", { className: workbench_module_css_default.taskLinks }, (0, react.createElement)("span", { role: "status" }, count + " 项工作需要你的决定"), (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Button, {
				size: "sm",
				variant: "outline",
				"aria-expanded": expanded,
				onClick: () => setExpanded((value) => !value)
			}, expanded ? "收起问题" : "查看并答复")), expanded && (0, react.createElement)("div", { className: workbench_module_css_default.pendingBody }, groups.map(({ item, questions }) => (0, react.createElement)("section", { key: item.commandId }, (0, react.createElement)("strong", null, item.title), questions.map((q) => (0, react.createElement)(QuestionAnswer, {
				key: q.id,
				question: q,
				origin: sessionId,
				sendCommand
			}))))));
		}
		function MemoryNotice({ sessionId, useProjection, continueMemory }) {
			const memory = useProjection("carryMemoryStatus");
			const [running, setRunning] = (0, react.useState)(false);
			const [error, setError] = (0, react.useState)(false);
			if (!memory?.remaining) return null;
			async function resume() {
				setRunning(true);
				setError(false);
				try {
					await continueMemory(sessionId);
				} catch {
					setError(true);
				} finally {
					setRunning(false);
				}
			}
			return (0, react.createElement)("div", {
				className: workbench_module_css_default.composerActions,
				role: "status"
			}, (0, react.createElement)("span", null, "还有未整理的记忆材料，可留到下次。"), (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Button, {
				size: "sm",
				variant: "outline",
				disabled: running,
				onClick: resume
			}, running ? "正在提交…" : "提交维护"), error && (0, react.createElement)("span", { role: "alert" }, "维护未完成，请重试。"));
		}
		function ComposerAction({ label, icon, disabled, onClick }) {
			const button = (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Button, {
				size: "sm",
				variant: "toolbar",
				className: workbench_module_css_default.composerIconButton,
				"aria-label": label,
				icon,
				disabled,
				onClick
			});
			return (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Tooltip, {
				label,
				side: "top",
				delayMs: 400,
				portal: true
			}, disabled ? (0, react.createElement)("span", { className: workbench_module_css_default.disabledComposerAction }, button) : button);
		}
		function CarryControls({ sessionId, useProjection, useInput, openWorkbench, getDisplay, useCarryMode, setCarryMode, changeClaim }) {
			const task = useProjection("carryTaskOrigin");
			const input = useInput((state) => state);
			const enabled = useCarryMode(sessionId);
			const [modeError, setModeError] = (0, react.useState)("");
			const claimed = input?.claim?.name === "carry";
			const locked = !input || !["plain", "claimed"].includes(input.phase) || !!input.claim && !claimed;
			(0, react.useEffect)(() => {
				if (task || !enabled || locked || claimed || input.draft.startsWith("/")) return;
				try {
					if (!changeClaim(sessionId, input, true)) setModeError("Carry 模式未能接管输入，请重试");
					else setModeError("");
				} catch (error) {
					setModeError(String(error));
				}
			}, [
				task,
				enabled,
				locked,
				claimed,
				input?.draftRev,
				sessionId,
				changeClaim
			]);
			function toggleMode() {
				try {
					const next = !enabled && !claimed;
					if ((next && !claimed || !next && claimed) && !changeClaim(sessionId, input, next)) throw new Error("输入状态已变化，请重试");
					setCarryMode(sessionId, next);
					setModeError("");
				} catch (error) {
					setModeError(String(error));
				}
			}
			const entries = useProjection("carryView") ?? empty;
			const display = getDisplay(sessionId);
			const cleared = (0, react.useSyncExternalStore)(display.subscribe, display.getSnapshot);
			const clearable = Object.values(entries).filter((item) => canClear(item) && !cleared.has(item.commandId));
			const [saveError, setSaveError] = (0, react.useState)(false);
			if (task) return null;
			function clearDisplay() {
				try {
					display.set(clearable.map((item) => item.commandId), true);
					setSaveError(false);
				} catch {
					setSaveError(true);
				}
			}
			return (0, react.createElement)("div", {
				className: workbench_module_css_default.composerActions,
				"data-carry-composer-actions": ""
			}, (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Tooltip, {
				label: enabled || claimed ? "切换为普通对话" : "切换为 Carry 委托",
				side: "top",
				delayMs: 400,
				portal: true
			}, (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Button, {
				size: "sm",
				variant: "toolbar",
				disabled: locked,
				"aria-pressed": enabled || claimed,
				onClick: toggleMode
			}, enabled || claimed ? "Carry ▾" : "普通 ▾")), modeError && (0, react.createElement)("span", {
				role: "alert",
				title: modeError,
				className: workbench_module_css_default.modeError
			}, "模式未切换"), (0, react.createElement)(ComposerAction, {
				label: "工作台",
				icon: (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.IconPanelLeftOutlineRegular, {
					size: 16,
					className: workbench_module_css_default.workbenchIcon
				}),
				onClick: () => openWorkbench(sessionId)
			}), (0, react.createElement)(ComposerAction, {
				label: "清空显示",
				icon: (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.IconEyeOffOutlineRegular, { size: 16 }),
				disabled: clearable.length === 0,
				onClick: clearDisplay
			}), saveError && (0, react.createElement)("span", { role: "alert" }, "无法保存显示状态"));
		}
		function TaskHeader({ sessionId, useProjection, getTaskOrigin, openSession, useMounted, openWorkbench }) {
			const task = useProjection("carryTaskOrigin");
			const origin = task?.originId ?? getTaskOrigin(sessionId);
			const mounted = useMounted();
			(0, react.useEffect)(() => {
				if (origin && mounted === sessionId) openWorkbench(sessionId, true);
			}, [
				origin,
				sessionId,
				mounted,
				openWorkbench
			]);
			if (!origin) return null;
			return (0, react.createElement)("div", { className: workbench_module_css_default.taskHeader }, task?.title && (0, react.createElement)("span", {
				className: workbench_module_css_default.taskHeaderTitle,
				title: task.title
			}, task.title), (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Button, {
				size: "sm",
				variant: "toolbar",
				onClick: () => openSession(origin)
			}, "← 返回助手"));
		}
		function TaskCard({ task, item, current, open }) {
			const time = new Date(item.updatedAt);
			const summary = item.status === "running" && task.phase === item.phase ? task.phase : "最近阶段 · " + task.phase.replace(/^正在/u, "");
			return (0, react.createElement)("button", {
				type: "button",
				className: workbench_module_css_default.taskCard,
				"data-carry-task": task.id,
				"aria-current": current ? "page" : void 0,
				onClick: open
			}, (0, react.createElement)("span", { className: workbench_module_css_default.cardHeader }, (0, react.createElement)("strong", { className: workbench_module_css_default.cardTitle }, task.title), (0, react.createElement)("span", {
				className: workbench_module_css_default.cardArrow,
				"aria-hidden": true
			}, "›")), (0, react.createElement)("span", { className: workbench_module_css_default.cardMeta }, (0, react.createElement)("span", {
				className: workbench_module_css_default.cardSummary,
				title: summary
			}, summary), (0, react.createElement)("time", {
				className: workbench_module_css_default.cardTime,
				dateTime: time.toISOString(),
				title: "委托更新 · " + time.toLocaleString()
			}, timeFormat.format(time))));
		}
		function Workbench({ sessionId, useProjection, useOriginRoster, getTaskOrigin, openTask, taskFilters, continueTasks, openSession, sendCommand }) {
			const origin = useProjection("carryTaskOrigin")?.originId ?? getTaskOrigin(sessionId) ?? sessionId;
			const roster = useOriginRoster(origin, sessionId === origin, useProjection("carryView") ?? empty);
			return (0, react.createElement)(TaskList, {
				key: origin,
				sessionId,
				origin,
				roster,
				openTask,
				taskFilters,
				continueTasks,
				openSession,
				sendCommand
			});
		}
		function TaskList({ sessionId, origin, roster, openTask, taskFilters, continueTasks, openSession, sendCommand }) {
			const [filters, setFilters] = (0, react.useState)(() => taskFilters.get(origin) ?? defaultFilters);
			const [continuing, setContinuing] = (0, react.useState)(false);
			const [continueError, setContinueError] = (0, react.useState)(false);
			const [memoryNotice, setMemoryNotice] = (0, react.useState)("");
			const [memoryBusy, setMemoryBusy] = (0, react.useState)(false);
			async function memoryAction(line) {
				setMemoryBusy(true);
				setMemoryNotice("");
				try {
					if (sessionId !== origin) openSession(origin);
					await sendCommand(origin, line);
					setMemoryNotice("命令已提交，请在原对话查看实际结果。");
				} catch (error) {
					setMemoryNotice("未确认命令受理：" + String(error));
				} finally {
					setMemoryBusy(false);
				}
			}
			async function resume(target) {
				setContinuing(true);
				setContinueError(false);
				try {
					await continueTasks(origin, target);
				} catch {
					setContinueError(true);
				} finally {
					setContinuing(false);
				}
			}
			function setOptions(patch) {
				const next = {
					...filters,
					limit: taskPageSize,
					...patch
				};
				taskFilters.set(origin, next);
				setFilters(next);
			}
			const term = filters.query.trim().toLocaleLowerCase();
			const groups = Object.values(roster).filter((item) => matchesTaskGroup(item, filters)).flatMap((item) => {
				const tasks = item.tasks.filter((task) => !term || [
					task.title,
					task.phase,
					item.title,
					item.rawInput
				].some((value) => value?.toLocaleLowerCase().includes(term)));
				const interruptedMatch = (canContinue(item) || canCancel(item) || item.status === "running") && (!term || item.rawInput.toLocaleLowerCase().includes(term));
				return tasks.length || interruptedMatch ? [{
					item,
					tasks
				}] : [];
			}).sort((a, b) => Number(b.item.status === "running" || b.item.status === "waiting") - Number(a.item.status === "running" || a.item.status === "waiting") || b.item.updatedAt - a.item.updatedAt);
			return (0, react.createElement)("section", {
				className: workbench_module_css_default.sidebar,
				"aria-label": "Carry 工作台",
				"data-carry-workbench": "sidebar"
			}, (0, react.createElement)("div", { className: workbench_module_css_default.memoryControls }, (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Button, {
				size: "sm",
				variant: "outline",
				disabled: memoryBusy,
				onClick: () => memoryAction("/carry-memory-status")
			}, "记忆状态"), (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Button, {
				size: "sm",
				variant: "outline",
				disabled: memoryBusy,
				onClick: () => memoryAction("/carry-memory")
			}, "维护"), Object.values(roster).some((item) => item.status === "interrupted" || item.status === "stopped") && (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Button, {
				size: "sm",
				variant: "outline",
				disabled: continuing,
				onClick: () => resume("all")
			}, "继续全部"), memoryNotice && (0, react.createElement)("span", {
				role: "status",
				className: workbench_module_css_default.actionNotice
			}, memoryNotice)), continueError && (0, react.createElement)("p", { role: "alert" }, "无法继续任务，请重试。"), (0, react.createElement)("div", { className: workbench_module_css_default.historyFilters }, (0, react.createElement)("input", {
				type: "search",
				"aria-label": "搜索任务",
				placeholder: "搜索任务",
				value: filters.query,
				onChange: (event) => setOptions({ query: event.target.value })
			}), (0, react.createElement)("select", {
				"aria-label": "委托状态",
				value: filters.status,
				onChange: (event) => setOptions({ status: event.target.value })
			}, (0, react.createElement)("option", { value: "" }, "全部状态"), (0, react.createElement)("option", { value: "running" }, "进行中"), Object.entries(labels).map(([value, label]) => (0, react.createElement)("option", {
				key: value,
				value
			}, label))), (0, react.createElement)("input", {
				type: "date",
				"aria-label": "委托更新日期",
				title: "委托更新日期",
				value: filters.date,
				onChange: (event) => setOptions({ date: event.target.value })
			})), groups.length === 0 && (0, react.createElement)("p", { className: workbench_module_css_default.empty }, filters.query || filters.status || filters.date ? "没有匹配的任务。" : "当前会话还没有任务。"), groups.slice(0, filters.limit).map(({ item, tasks }) => (0, react.createElement)("section", {
				key: item.commandId,
				className: workbench_module_css_default.group
			}, (0, react.createElement)("div", { className: workbench_module_css_default.groupHeading }, (0, react.createElement)("h3", {
				className: workbench_module_css_default.groupTitle,
				title: item.title
			}, item.title), (0, react.createElement)(Status, {
				item,
				compact: true
			}), (0, react.createElement)(TaskActions, {
				item,
				origin,
				sendCommand,
				compact: true
			})), activeQuestions(item).length > 0 && (0, react.createElement)("div", { className: workbench_module_css_default.taskLinks }, (0, react.createElement)("span", { role: "status" }, activeQuestions(item).length + " 项待决定"), sessionId !== origin && (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Button, {
				size: "sm",
				variant: "outline",
				onClick: () => openSession(origin)
			}, "返回助手答复")), (0, react.createElement)("div", { className: workbench_module_css_default.cardGrid }, tasks.map((task) => (0, react.createElement)(TaskCard, {
				key: task.id,
				task,
				item,
				current: task.id === sessionId,
				open: () => openTask(origin, task)
			}))))), groups.length > filters.limit && (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Button, {
				className: workbench_module_css_default.more,
				size: "sm",
				variant: "outline",
				onClick: () => setOptions({ limit: filters.limit + taskPageSize })
			}, "加载更多"));
		}
		function HistoryView({ sessionId, useProjection, getTaskOrigin, useOriginRoster, retainChat, getDisplay, renderFactorySlot }) {
			const origin = useProjection("carryTaskOrigin")?.originId ?? getTaskOrigin(sessionId) ?? sessionId;
			const roster = useOriginRoster(origin, sessionId === origin, useProjection("carryView") ?? empty);
			return (0, react.createElement)("div", {
				className: workbench_module_css_default.historyView,
				"data-carry-history": ""
			}, (0, react.createElement)(AssistantHistory, {
				key: origin,
				origin,
				roster,
				retainChat,
				display: getDisplay(origin),
				renderFactorySlot
			}));
		}
		function apply(ctx) {
			ctx.effect(() => {
				const style = document.createElement("style");
				style.setAttribute("data-carry-style", "");
				style.textContent = cssText;
				document.head.append(style);
				return () => style.remove();
			}, "Carry 工作台样式");
			const { slots, uiConversation, uiWorkspace, sidebarRight, sidebarRightTabs, sessions } = ctx;
			const opened = /* @__PURE__ */ new Set();
			let initializedWorkbenchWidth = false;
			const taskEntries = /* @__PURE__ */ new Map();
			const modeListeners = /* @__PURE__ */ new Set(), modeCache = /* @__PURE__ */ new Map();
			const modeKey = (id) => "carry:composer-mode:" + id;
			const modeOf = (id) => {
				if (!id) return false;
				if (!modeCache.has(id)) {
					let value = false;
					try {
						value = window.localStorage.getItem(modeKey(id)) === "carry";
					} catch {}
					modeCache.set(id, value);
				}
				return modeCache.get(id);
			};
			const subscribeMode = (listener) => {
				modeListeners.add(listener);
				return () => modeListeners.delete(listener);
			};
			const useCarryMode = (id) => (0, react.useSyncExternalStore)(subscribeMode, () => modeOf(id));
			const setCarryMode = (id, enabled) => {
				modeCache.set(id, enabled);
				try {
					window.localStorage.setItem(modeKey(id), enabled ? "carry" : "normal");
				} catch {}
				for (const listener of modeListeners) listener();
			};
			function changeClaim(id, input, enabled) {
				const ref = sessions.retain(id, { source: "sidebarChat" });
				try {
					const actx = ref.binding.ctx;
					if (enabled) return actx.bail(actx, "slash/input-begin-command", {
						claim: {
							name: "carry",
							token: "/carry ",
							hint: "要委托的工作",
							attachments: true,
							async submit(args, _scope, attachments) {
								const result = await ctx.remote.commands.execute(id, "/carry " + args, attachments);
								if (!result.ok) throw new Error(result.error?.message ?? "委托未确认受理");
								if (!result.value) return {
									kind: "error",
									text: "Carry 命令不可用"
								};
								return result.value.result.kind === "error" ? result.value.result : { kind: "success" };
							}
						},
						span: {
							start: 0,
							end: 0,
							draftRev: input.draftRev
						}
					}) === true;
					return actx.bail(actx, "slash/input-consume-token", { guard: {
						kind: "span",
						span: {
							start: 0,
							end: 1,
							draftRev: input.draftRev
						}
					} }) === true;
				} finally {
					ref.release();
				}
			}
			const taskFilters = /* @__PURE__ */ new Map();
			const chatDisplay = createChatDisplay(window);
			ctx.effect(() => chatDisplay.dispose, "Carry 对话显示偏好");
			const getDisplay = chatDisplay.forSession;
			function useCleared(sessionId, commandId) {
				const display = getDisplay(sessionId);
				return (0, react.useSyncExternalStore)(display.subscribe, () => display.getSnapshot().has(commandId));
			}
			const openSession = (id) => uiWorkspace.openSession(id);
			const mounted = sidebarRight.mounted;
			const useMounted = () => (0, react.useSyncExternalStore)(mounted.subscribe, mounted.getSnapshot);
			const getTaskOrigin = (id) => taskEntries.get(id);
			const openWorkbench = (id, once) => {
				if (mounted.getSnapshot() !== id) return;
				if (once && opened.has(id)) return;
				opened.add(id);
				sidebarRight.openTab(tab);
				if (initializedWorkbenchWidth) return;
				const panels = ctx.get("layout")?.panels;
				if (typeof panels?.setRightbar !== "function") return;
				panels.setRightbar(initialWorkbenchWidth);
				initializedWorkbenchWidth = true;
			};
			const revealCarry = (sessionId, running) => {
				uiConversation.binding(sessionId).activate("chat");
				if (running) openWorkbench(sessionId, true);
			};
			const openTask = (origin, task) => {
				if (mounted.getSnapshot() === task.id) return;
				taskEntries.set(task.id, origin);
				uiWorkspace.openSession(task.modern ? task.id : {
					childSessionId: task.id,
					parentSessionId: task.parentId,
					mode: "one-shot"
				});
			};
			function useOriginRoster(origin, own, local) {
				const [entries, setEntries] = (0, react.useState)(empty);
				(0, react.useEffect)(() => {
					if (own) return;
					const ref = sessions.retain(origin, { source: "sidebarChat" });
					const observable = ref.binding.session.projections.faceOf("carryView");
					const update = () => {
						const snapshot = observable?.getSnapshot();
						setEntries(snapshot ?? empty);
					};
					update();
					const unsub = observable?.subscribe(update);
					return () => {
						unsub?.();
						ref.release();
					};
				}, [origin, own]);
				return own ? local : entries;
			}
			ctx.effect(() => uiConversation.events.register(carryInput), "Carry 命令输入");
			ctx.effect(() => uiConversation.events.register(naturalReply), "Carry 自然委托回复");
			ctx.effect(() => sidebarRightTabs.register({
				id: tab,
				kind: tab,
				title: () => "工作台"
			}), "Carry 工作台类型");
			function register(name, identity, Component, inject) {
				ctx.effect(() => slots.inject(name, () => slots.register({
					name,
					...identity,
					inject: () => inject
				}, Component)), "Carry " + (identity.id ?? identity.key));
			}
			ctx.effect(() => slots.inject("conversation.chat.markdown.fence", () => slots.register({
				name: "conversation.chat.markdown.fence",
				key: "carry-result",
				id: "carry-result-body"
			}, ResultText)), "Carry 公开正文");
			const loadCarryImage = (id) => Object.assign((attachment) => uiConversation.imageUrl(id, attachment), { peek: (attachment) => uiConversation.peekImageUrl(id, attachment) });
			register("conversation.chat.node", { key: "carry-input" }, Input, {
				useCleared,
				loadCarryImage
			});
			register("conversation.chat.commandview", { key: "carry" }, Command, {
				openTask,
				openWorkbench,
				useMounted,
				useCleared,
				sendCommand
			});
			register("conversation.chat.node", { key: "carry-natural-reply" }, NaturalReply, {
				openTask,
				openWorkbench,
				useMounted,
				useCleared,
				sendCommand
			});
			register("conversation.input.dock", { id: "carry-arrival" }, CarryArrival, {
				useMounted,
				revealCarry
			});
			const retainChat = (origin) => {
				const ref = sessions.retain(origin, { source: "sidebarChat" });
				const chat = uiConversation.binding(ref.binding).target("chat");
				const session = ref.binding.session;
				return {
					chat,
					loadImage: Object.assign((attachment) => uiConversation.imageUrl(origin, attachment), { peek: (attachment) => uiConversation.peekImageUrl(origin, attachment) }),
					session: {
						subscribe: (listener) => session.subscribe(listener),
						getSnapshot: () => session.getSnapshot(),
						loadHistory: () => session.loadThrough(0),
						loadOlder: () => session.loadOlder()
					},
					release: () => ref.release()
				};
			};
			register("conversation.session.header.utilities", { id: "carry-back" }, TaskHeader, {
				getTaskOrigin,
				openSession,
				useMounted,
				openWorkbench
			});
			ctx.effect(() => slots.inject("conversation.composer", () => slots.register({
				name: "conversation.composer",
				priority: -20,
				select: (owner) => taskEntries.has(owner.sessionId) ? { origin: taskEntries.get(owner.sessionId) } : null
			}, ({ matched }) => (0, react.createElement)("div", { className: workbench_module_css_default.readOnlyComposer }, (0, react.createElement)("span", null, "Carry 工作会话 · 只读"), (0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.Button, {
				size: "sm",
				variant: "outline",
				onClick: () => openSession(matched.origin)
			}, "返回助手")))), "Carry 工作会话只读输入区");
			register("conversation.input.left", { id: "carry-actions" }, CarryControls, {
				openWorkbench,
				getDisplay,
				useCarryMode,
				setCarryMode,
				changeClaim
			});
			async function sendCommand(origin, line) {
				const ref = sessions.retain(origin, { source: "sidebarChat" });
				try {
					const result = await ctx.remote.commands.execute(origin, line, []);
					if (!result.ok || !result.value) throw new Error(result.error?.message ?? "Carry 命令未确认受理");
					if (result.value.result.kind === "error") throw new Error(result.value.result.text ?? "Carry 命令执行失败");
				} finally {
					ref.release();
				}
			}
			const continueTasks = (origin, target) => sendCommand(origin, "/carry-continue " + target);
			const continueMemory = (origin) => sendCommand(origin, "/carry-memory");
			register("conversation.input.dock", { id: "carry-pending-questions" }, PendingQuestionsNotice, { sendCommand });
			register("conversation.input.dock", { id: "carry-memory-notice" }, MemoryNotice, { continueMemory });
			register("sidebar.right.pane.tab", { key: tab }, Workbench, {
				useOriginRoster,
				getTaskOrigin,
				openTask,
				taskFilters,
				continueTasks,
				openSession,
				sendCommand
			});
			register("conversation.view", {
				id: historyView,
				order: 20,
				label: () => "Carry 会话历史"
			}, HistoryView, {
				useOriginRoster,
				getTaskOrigin,
				retainChat,
				getDisplay
			});
		}
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
