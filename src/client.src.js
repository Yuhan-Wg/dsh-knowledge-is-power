/**
 * Knowledge Base — Client half.
 *
 * Adds a "知识力量" entry to the sidebar panel list and a matching central page
 * that lists Markdown files from the Host-scanned roots. The page carries its
 * own settings drawer for adding a local directory or a GitHub repository.
 */

window.__ModuleLoader__.load({
	id: "dsh-knowledge-is-power",
	factory(require) {
		const React = require("react");
		const h = React.createElement;
		const { useCallback, useEffect, useMemo, useRef, useState } = React;

		const API = "/knowledge-is-power";
		const PANEL_ID = "knowledge";
		const NS = "knowledge-is-power";

		/*__PIMD__*/

		/* ---------------------------------------------------------------
		   Tag helpers
		   --------------------------------------------------------------- */

		/* Container tags whose inner content survives in plain Markdown mode. */
		const CONTAINER_TAGS = [
			"hero", "stats", "toc", "callout", "collapse", "quiz",
			"figure", "cards", "answer",
		];

		/**
		 * Remove our own markers so a plain Markdown preview keeps the prose but
		 * loses the tutorial chrome. Content inside a container tag is kept.
		 */
		/* Strip every frontmatter block. Line-based and fence-aware, so a YAML
		   example inside a code fence is never mistaken for frontmatter, and
		   only `key: value` lines between the --- rules count as one. */
		function stripFrontmatterBlocks(text) {
			const lines = String(text).split("\n");
			const out = [];
			let inFence = false;
			let i = 0;
			while (i < lines.length) {
				const line = lines[i];
				if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
				const blankBefore = i === 0 || !lines[i - 1].trim();
				if (!inFence && blankBefore && line.trim() === "---") {
					let j = i + 1;
					while (j < lines.length && lines[j].trim() !== "---") {
						if (!/^[A-Za-z_][\w-]*:\s*/.test(lines[j])) break;
						j++;
					}
					if (j < lines.length && lines[j].trim() === "---" && j > i + 1) {
						i = j + 1;
						continue;
					}
				}
				out.push(line);
				i++;
			}
			return out.join("\n");
		}

		function stripCustomTags(markdown) {
			let text = String(markdown || "").replace(/\r\n?/g, "\n");

			// Every frontmatter block (merged files carry one per chapter)
			text = stripFrontmatterBlocks(text);

			// Paired containers: drop the markers, keep the body.
			for (const tag of CONTAINER_TAGS) {
				const open = new RegExp("<!--\\s*" + tag + "[^>]*-->\\n?", "g");
				const close = new RegExp("<!--\\s*/\\s*" + tag + "\\s*-->\\n?", "g");
				text = text.replace(open, "").replace(close, "");
			}

			// A node marker keeps the node's name as ordinary text — unless the line
			// already spells it out, which is the common `- **名字** <!-- node 名字 -->`
			// shape. Injecting it again would duplicate the label.
			text = text
				.split("\n")
				.map((line) =>
					line.replace(
						/<!--\s*node\s+([^|>]*)(?:\|[^>]*)?-->/g,
						(match, name, offset) => {
							const label = String(name || "").trim();
							// Strip trailing emphasis/code markers too: the label is usually **bold**.
							const before = line.slice(0, offset).replace(/[\s*_\x60]+$/, "");
							return label && before.endsWith(label) ? "" : label;
						}
					)
				)
				.join("\n");

			// Edge connectors and single-use metadata carry no prose.
			text = text.replace(/<!--\s*edges\s*-->/g, "");
			text = text.replace(/<!--\s*meta[\s\S]*?-->/g, "");

			// Any remaining marker of ours.
			text = text.replace(/<!--\s*(?!\!)[^>]*?-->/g, "");

			return text
				.split("\n")
				.map((line) => line.replace(/[ \t]+$/, ""))
				.join("\n")
				.replace(/\n{3,}/g, "\n\n")
				.trim();
		}

		/* ---------------------------------------------------------------
		   Section splitting
		   A document splits on `#` into sections, and each section splits on
		   `##` into collapsible blocks. Headings inside fenced code are
		   ignored.
		   --------------------------------------------------------------- */

		function splitByHeading(lines, marker) {
			const parts = [];
			// Content before the first heading accumulates here instead of
			// becoming one fragment per line.
			let current = { title: "", lines: [] };
			let inFence = false;

			for (const line of lines) {
				if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;

				const match = !inFence && new RegExp("^" + marker + "\\s+(.+)$").exec(line);
				if (match) {
					if (current.title || current.lines.join("").trim()) parts.push(current);
					current = { title: match[1].trim(), lines: [] };
					continue;
				}

				current.lines.push(line);
			}
			if (current.title || current.lines.join("").trim()) parts.push(current);

			return parts;
		}

		function splitSections(markdown) {
			// Frontmatter blocks are metadata, not sections — strip them all.
			const text = stripFrontmatterBlocks(String(markdown || "").replace(/\r\n?/g, "\n"));
			const parts = splitByHeading(text.split("\n"), "#");

			// Content before the first heading belongs to the first section, not to
			// a nameless section of its own.
			if (parts.length > 1 && !parts[0].title) {
				const preamble = parts.shift();
				parts[0].lines = preamble.lines.concat(parts[0].lines);
			}
			return parts;
		}

		function splitBlocks(lines) {
			return splitByHeading(lines, "##");
		}

		/* ---------------------------------------------------------------
		   Plain Markdown preview
		   Markdown mode shows the document itself: headings keep their
		   original level and a blockquote stays a blockquote. PiMD is the
		   tutorial renderer — it demotes every heading by one and turns the
		   opening quote into a lead paragraph — so blocks are parsed here and
		   only the inline formatter is shared.
		   --------------------------------------------------------------- */

		// The info string can be any text (`bash:安装（macOS）`), so it is matched
		// loosely and the language is taken from its first token.
		const MD_FENCE = /^\s*(```|~~~)(.*)$/;
		function mdFenceLang(info) {
			const first = String(info || "").trim().split(/[:\s]/)[0] || "";
			return first || "text";
		}
		const MD_HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
		const MD_HR = /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
		const MD_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
		const MD_QUOTE = /^\s*>\s?/;
		const MD_TABLE_DELIM = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;

		function mdSplitRow(line) {
			let row = line.trim();
			if (row.startsWith("|")) row = row.slice(1);
			if (row.endsWith("|")) row = row.slice(0, -1);
			return row.split("|").map((cell) => cell.trim());
		}

		function mdIsBlockStart(line, next) {
			return (
				MD_FENCE.test(line) ||
				MD_HEADING.test(line) ||
				MD_HR.test(line) ||
				MD_QUOTE.test(line) ||
				MD_ITEM.test(line) ||
				Boolean(next && /\|/.test(line) && MD_TABLE_DELIM.test(next))
			);
		}

		function mdInline(text) {
			return PiMD.inline(String(text == null ? "" : text));
		}

		function mdList(lines, start, baseIndent) {
			const ordered = /^\s*\d+[.)]\s+/.test(lines[start]);
			const items = [];
			let i = start;

			while (i < lines.length) {
				const m = MD_ITEM.exec(lines[i]);
				if (!m || m[1].length !== baseIndent) break;
				const body = [m[3]];
				i++;
				while (i < lines.length) {
					const line = lines[i];
					if (!line.trim()) {
						// A blank line continues the item only when the next line is
						// indented into it.
						if (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1])) {
							body.push("");
							i++;
							continue;
						}
						break;
					}
					if (MD_ITEM.test(line)) break;
					if (/^\s{2,}/.test(line)) {
						body.push(line.trim());
						i++;
						continue;
					}
					body.push(line.trim());
					i++;
				}
				let nested = "";
				if (i < lines.length) {
					const nm = MD_ITEM.exec(lines[i]);
					if (nm && nm[1].length > baseIndent) {
						const sub = mdList(lines, i, nm[1].length);
						nested = sub.html;
						i = sub.next;
					}
				}
				items.push("<li>" + mdInline(body.join(" ").replace(/\s+/g, " ").trim()) + nested + "</li>");
			}

			const tag = ordered ? "ol" : "ul";
			return { html: "<" + tag + ">" + items.join("") + "</" + tag + ">", next: i };
		}

		function renderPlainMarkdown(markdown) {
			const lines = String(markdown || "").replace(/\r\n?/g, "\n").split("\n");
			const out = [];
			let i = 0;

			while (i < lines.length) {
				const line = lines[i];

				/* fenced code */
				const fence = MD_FENCE.exec(line);
				if (fence) {
					const mark = fence[1];
					const lang = mdFenceLang(fence[2]);
					const closer = new RegExp("^\\s*" + mark);
					const buf = [];
					i++;
					while (i < lines.length && !closer.test(lines[i])) {
						buf.push(lines[i]);
						i++;
					}
					if (i < lines.length) i++;
					out.push(
						'<pre class="kb-code"><code data-lang="' +
							PiMD.esc(lang) +
							'">' +
							PiMD.esc(buf.join("\n")) +
							"</code></pre>"
					);
					continue;
				}

				/* heading, at its original level */
				const heading = MD_HEADING.exec(line);
				if (heading) {
					const lv = heading[1].length;
					out.push("<h" + lv + ">" + mdInline(heading[2]) + "</h" + lv + ">");
					i++;
					continue;
				}

				if (MD_HR.test(line)) {
					out.push("<hr>");
					i++;
					continue;
				}

				if (!line.trim()) {
					i++;
					continue;
				}

				/* blockquote */
				if (MD_QUOTE.test(line)) {
					const buf = [];
					while (i < lines.length && MD_QUOTE.test(lines[i])) {
						buf.push(lines[i].replace(MD_QUOTE, ""));
						i++;
					}
					out.push("<blockquote>" + renderPlainMarkdown(buf.join("\n")) + "</blockquote>");
					continue;
				}

				/* GFM table */
				if (/\|/.test(line) && i + 1 < lines.length && MD_TABLE_DELIM.test(lines[i + 1])) {
					const head = mdSplitRow(line);
					const align = mdSplitRow(lines[i + 1]);
					i += 2;
					const body = [];
					while (i < lines.length && lines[i].trim() && /\|/.test(lines[i])) {
						body.push(mdSplitRow(lines[i]));
						i++;
					}
					const cell = (tag, text, idx) => {
						const a = (align[idx] || "").replace(/\s/g, "");
						let style = "";
						if (a.startsWith(":") && a.endsWith(":")) style = ' style="text-align:center"';
						else if (a.endsWith(":")) style = ' style="text-align:right"';
						else if (a.startsWith(":")) style = ' style="text-align:left"';
						return "<" + tag + style + ">" + mdInline(text) + "</" + tag + ">";
					};
					let table = '<div class="table-wrap"><table><thead><tr>';
					head.forEach((c, idx) => {
						table += cell("th", c, idx);
					});
					table += "</tr></thead><tbody>";
					body.forEach((row) => {
						table += "<tr>";
						head.forEach((_, idx) => {
							table += cell("td", row[idx] || "", idx);
						});
						table += "</tr>";
					});
					table += "</tbody></table></div>";
					out.push(table);
					continue;
				}

				/* list */
				const item = MD_ITEM.exec(line);
				if (item) {
					const sub = mdList(lines, i, item[1].length);
					out.push(sub.html);
					i = sub.next;
					continue;
				}

				/* paragraph */
				const buf = [];
				while (i < lines.length && lines[i].trim()) {
					if (buf.length && mdIsBlockStart(lines[i], lines[i + 1])) break;
					buf.push(lines[i].trim());
					i++;
				}
				if (buf.length) out.push("<p>" + mdInline(buf.join(" ").replace(/\s+/g, " ")) + "</p>");
			}

			return out.join("\n");
		}

		/** Wire the node graph inside a rendered document. */
		function initNodeGraphs(root) {
			if (!root) return;
			root.querySelectorAll(".ng-node").forEach((node) => {
				if (node.dataset.bound) return;
				node.dataset.bound = "1";
				node.addEventListener("click", (e) => {
					e.stopPropagation();
					const id = node.getAttribute("data-detail");
					if (!id) return;
					const detail = root.querySelector('[id="' + id + '"]');
					if (!detail) return;
					const wasOpen = detail.classList.contains("show");
					const layer = node.closest(".ng-layer");
					if (layer) {
						layer.querySelectorAll(".ng-detail").forEach((d) => d.classList.remove("show"));
					}
					if (!wasOpen) detail.classList.add("show");
				});
			});
		}


		/**
		 * Scan the rendered body for elements that carry a border or a tinted
		 * background without being one of the known components. Such an element
		 * means a host stylesheet leaked in and the page reads cramped.
		 */
		function auditBodyStyles(root) {
			if (!root || !root.querySelectorAll) return [];
			const KNOWN = /\b(table|codeblock|figure|fig-|callout|toc|co-|collapse|cards|card-|quiz|qa-|q-|codeblock-head|pre|code|ch-meta|stats|st\b|hero|ng-|kb-)/;
			const found = [];
			const nodes = root.querySelectorAll(".kb-doc *");
			for (let i = 0; i < nodes.length; i++) {
				const el = nodes[i];
				const cls = (el.className && el.className.baseVal) || el.className || "";
				if (typeof cls !== "string") continue;
				if (KNOWN.test(cls)) continue;
				// Inline elements legitimately carry tinted backgrounds.
				if (!/^(div|details|section|article|aside|figure|blockquote)$/.test(el.tagName.toLowerCase())) continue;
				const cs = getComputedStyle(el);
				const bw = parseFloat(cs.borderTopWidth) || 0;
				const bg = cs.backgroundColor;
				const hasBg = bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent";
				if (bw > 0 || (hasBg && cs.borderRadius !== "0px")) {
					found.push(
						el.tagName.toLowerCase() +
							(cls ? "." + cls.split(/\s+/).join(".") : "") +
							" border=" + cs.borderTopWidth + " " + cs.borderTopStyle +
							" bg=" + bg +
							" radius=" + cs.borderRadius
					);
				}
				if (found.length >= 4) break;
			}
			return found;
		}

		/* ---------------------------------------------------------------
		   Data access
		   --------------------------------------------------------------- */

		async function api(path, options) {
			const opts = options || {};
			const init = {
				credentials: "same-origin",
				headers: Object.assign({ accept: "application/json" }, opts.headers || {}),
				method: opts.method || "GET",
			};
			if (opts.body !== undefined || opts.write) {
				init.headers["x-mdb-write"] = "1";
			}
			if (opts.body !== undefined) {
				init.headers["content-type"] = "application/json";
				init.body = JSON.stringify(opts.body);
			}
			const res = await fetch(API + path, init);
			const body = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(body.error || "HTTP " + res.status);
			return body;
		}

		/* ---------------------------------------------------------------
		   Styles
		   --------------------------------------------------------------- */

		/* Inline so it shows even when the sheet failed to install. */
		const CSS_WARN_STYLE = {
			marginLeft: "8px",
			padding: "2px 8px",
			borderRadius: "4px",
			fontSize: "11px",
			fontWeight: 600,
			color: "#fff",
			background: "#c0392b",
			whiteSpace: "nowrap",
		};

		const CSS = /*__STYLES__*/"";

/* Styles are installed twice over: a constructed stylesheet where the root
		   can adopt one, plus a real <style> element. The element is the reliable
		   path — an adopted sheet can be accepted silently and still not apply. */
		let sharedSheet;

		function buildSheet() {
			if (sharedSheet !== undefined) return sharedSheet;
			sharedSheet = null;
			try {
				if (typeof CSSStyleSheet === "function") {
					const sheet = new CSSStyleSheet();
					sheet.replaceSync(CSS);
					sheet.__kb = true;
					sharedSheet = sheet;
				}
			} catch (e) {
				sharedSheet = null;
			}
			return sharedSheet;
		}

		function styleHost(root) {
			return root && root.head ? root.head : root;
		}

		function hasStyleTag(root) {
			const host = styleHost(root);
			return Boolean(host && host.querySelector && host.querySelector('style[data-kb="1"]'));
		}

		function stylesPresent(root) {
			if (!root) return false;
			if (hasStyleTag(root)) return true;
			try {
				const adopted = root.adoptedStyleSheets;
				if (adopted && Array.prototype.some.call(adopted, (sh) => sh && sh.__kb)) return true;
			} catch (e) {
				/* ignore */
			}
			return false;
		}

		/** Install the sheet into one document or shadow root. Never returns early. */
		function installStyles(root) {
			if (!root) return;
			const host = styleHost(root);

			// 1) Adopt a constructed sheet when the root supports it.
			if (root !== host && "adoptedStyleSheets" in root) {
				const sheet = buildSheet();
				if (sheet) {
					try {
						const current = root.adoptedStyleSheets || [];
						if (!Array.prototype.some.call(current, (sh) => sh === sheet)) {
							root.adoptedStyleSheets = Array.prototype.slice.call(current).concat([sheet]);
						}
					} catch (e) {
						/* the <style> element below still covers us */
					}
				}
			}

			// 2) Always also write a real <style> element.
			if (host && host.appendChild && !hasStyleTag(root)) {
				const el = document.createElement("style");
				el.setAttribute("data-kb", "1");
				el.textContent = CSS;
				host.appendChild(el);
			}
		}

		function injectStyles() {
			installStyles(document);
		}

		/**
		 * A slot may render inside a shadow root, where a sheet installed on the
		 * document never reaches it. Install into whatever root the node lives in,
		 * and keep the document sheet too so portalled layers are covered.
		 */
		function injectStylesInto(node) {
			if (!node || !node.getRootNode) return;
			let root;
			try {
				root = node.getRootNode();
			} catch (e) {
				return;
			}
			if (root && root !== document && root.querySelector) installStyles(root);
			installStyles(document);
		}

		const attachStyles = (el) => {
			if (el) injectStylesInto(el);
		};

		injectStyles();

		/* ---------------------------------------------------------------
		   Sidebar icon
		   --------------------------------------------------------------- */

		function KnowledgeIcon(props) {
			const size = (props && props.size) || 18;
			return h(
				"svg",
				{
					width: size,
					height: size,
					viewBox: "0 0 24 24",
					fill: "none",
					stroke: "currentColor",
					strokeWidth: 1.7,
					strokeLinecap: "round",
					strokeLinejoin: "round",
					"aria-hidden": "true",
				},
				h("path", { d: "M4 5.5A1.5 1.5 0 0 1 5.5 4H10v16H5.5A1.5 1.5 0 0 1 4 18.5Z" }),
				h("path", { d: "M20 5.5A1.5 1.5 0 0 0 18.5 4H14v16h4.5a1.5 1.5 0 0 0 1.5-1.5Z" }),
				h("path", { d: "M7 8h1.5M7 11h1.5M15.5 8H17M15.5 11H17" })
			);
		}

		/* ---------------------------------------------------------------
		   Settings drawer
		   --------------------------------------------------------------- */

		function KnowledgeSettingsSection(props) {
			const pickDirectory = props && props.pickDirectory;
			const t = props && props.t ? props.t : (key) => key;

			const [config, setConfig] = useState(null);
			const [mode, setMode] = useState("local");
			const [local, setLocal] = useState({ name: "", path: "" });
			const [pub, setPub] = useState({ url: "" });
			const [priv, setPriv] = useState({ url: "" });
			const [tokenInfo, setTokenInfo] = useState(null);
			const [tokenDraft, setTokenDraft] = useState("");
			const [busy, setBusy] = useState("");
			const [msg, setMsg] = useState(null);
			const [loading, setLoading] = useState(true);

			const load = useCallback(async () => {
				try {
					const next = await api("/config");
					setConfig(next);
					setMode(next.mode || "local");
					setLocal(next.local || { name: "", path: "" });
					setPub(next.public || { url: "" });
					setPriv(next.private || { url: "" });
					setTokenInfo(next.token || null);
					
				} catch (e) {
					setMsg({ kind: "error", text: t("loadFailed") + (e && e.message ? e.message : e) });
				} finally {
					setLoading(false);
				}
			}, [t]);

			useEffect(() => {
				void load();
			}, [load]);

			const save = async () => {
				setBusy("save");
				setMsg(null);
				try {
					const out = await api("/config", {
						method: "POST",
						body: {
							mode,
							local,
							public: pub,
							private: priv,
						},
					});
					setConfig(out);
					setTokenInfo(out.token || null);
					let text = t("saved");
					if (out.sync && out.sync.ok) {
						text +=
							" " +
							(out.sync.action === "updated" ? t("repoUpdated") : t("repoCloned")) +
							" " +
							out.sync.path;
					} else if (out.sync && out.sync.error) {
						setMsg({ kind: "error", text: t("savedButSyncFailed") + out.sync.error });
						return;
					}
					setMsg({ kind: "ok", text });
				} catch (e) {
					setMsg({ kind: "error", text: t("saveFailed") + (e && e.message ? e.message : e) });
				} finally {
					setBusy("");
				}
			};

			const saveToken = async () => {
				const value = tokenDraft.trim();
				if (!value) return;
				setBusy("token");
				setMsg(null);
				try {
					const out = await api("/token", { method: "POST", body: { token: value } });
					setTokenInfo(out.token || null);
					setTokenDraft("");
					setMsg({ kind: "ok", text: t("tokenSaved") });
				} catch (e) {
					setMsg({ kind: "error", text: t("tokenFailed") + (e && e.message ? e.message : e) });
				} finally {
					setBusy("");
				}
			};

			const clearToken = async () => {
				setBusy("token");
				setMsg(null);
				try {
					const out = await api("/token", { method: "DELETE" });
					setTokenInfo(out.token || null);
					setMsg({ kind: "ok", text: t("tokenCleared") });
				} catch (e) {
					setMsg({ kind: "error", text: t("tokenFailed") + (e && e.message ? e.message : e) });
				} finally {
					setBusy("");
				}
			};

			const pickLocal = async () => {
				if (!pickDirectory) return;
				try {
					const dir = await pickDirectory();
					if (!dir) return;
					setLocal({
						name: String(dir).split("/").filter(Boolean).pop() || dir,
						path: dir,
					});
				} catch (e) {
					setMsg({ kind: "error", text: t("pickFailed") + (e && e.message ? e.message : e) });
				}
			};

			const modeButton = (value, label) =>
				h(
					"button",
					{
						key: value,
						type: "button",
						className: "kb-btn",
						"data-on": mode === value ? "1" : undefined,
						onClick: () => setMode(value),
					},
					label
				);

			return h(
				"div",
				{ className: "kb-section", ref: attachStyles },
				h(
					"div",
					{ style: { display: "flex", alignItems: "baseline", gap: "10px" } },
					h("h3", { style: { flex: 1 } }, t("settingsTitle")),
					loading ? h("span", { className: "kb-hint" }, t("loading")) : null
				),
				h("div", { className: "kb-hint" }, t("modeHint")),

				h("h4", null, t("modeHeading")),
				h("div", { className: "kb-actions" }, [
					modeButton("local", t("modeLocal")),
					modeButton("public", t("modePublic")),
					modeButton("private", t("modePrivate")),
				]),

				mode === "local"
					? h(
							"div",
							null,
							h("h4", null, t("localHeading")),
							h(
								"div",
								{ className: "kb-actions" },
								h(
									"button",
									{ type: "button", className: "kb-btn", onClick: () => void pickLocal() },
									t("pickDirectory")
								)
							),
							h("div", { style: { marginTop: "8px" } },
								h("input", {
									className: "kb-input",
									placeholder: t("pathPlaceholder"),
									value: local.path,
									onChange: (e) =>
										setLocal({ name: local.name, path: e.target.value }),
								})
							),
							h("div", { style: { marginTop: "8px" } },
								h("input", {
									className: "kb-input",
									placeholder: t("namePlaceholder"),
									value: local.name,
									onChange: (e) => setLocal({ name: e.target.value, path: local.path }),
								})
							)
					  )
					: null,

				mode === "public"
					? h(
							"div",
							null,
							h("h4", null, t("publicHeading")),
							h("input", {
								className: "kb-input",
								placeholder: "https://github.com/owner/repo",
								value: pub.url,
								onChange: (e) => setPub({ url: e.target.value }),
							}),
							h("div", { className: "kb-hint", style: { marginTop: "6px" } }, t("publicHint"))
					  )
					: null,

				mode === "private"
					? h(
							"div",
							null,
							h("h4", null, t("privateHeading")),
							h("input", {
								className: "kb-input",
								placeholder: "https://github.com/owner/repo",
								value: priv.url,
								onChange: (e) => setPriv({ url: e.target.value }),
							}),
							h(
								"div",
								{ className: "kb-token" },
								h(
									"div",
									{ className: "kb-token-state" },
									tokenInfo && tokenInfo.configured
										? h("span", { "data-on": "1" }, t("tokenConfigured"))
										: h("span", null, t("tokenMissing"))
								),
								h("input", {
									className: "kb-input",
									type: "password",
									autoComplete: "off",
									placeholder: tokenInfo && tokenInfo.configured
										? t("tokenReplacePlaceholder")
										: "ghp_… / github_pat_…",
									value: tokenDraft,
									onChange: (e) => setTokenDraft(e.target.value),
									onKeyDown: (e) => {
										if (e.key === "Enter") void saveToken();
									},
								}),
								h(
									"div",
									{ className: "kb-actions" },
									h(
										"button",
										{
											type: "button",
											className: "kb-btn",
											disabled: Boolean(busy) || !tokenDraft.trim(),
											onClick: () => void saveToken(),
										},
										busy === "token" ? t("saving") : t("tokenSave")
									),
									tokenInfo && tokenInfo.configured
										? h(
												"button",
												{
													type: "button",
													className: "kb-btn",
													disabled: Boolean(busy),
													onClick: () => void clearToken(),
												},
												t("tokenClear")
										  )
										: null
								),
								h("div", { className: "kb-hint", style: { marginTop: "8px" } }, t("tokenHint"))
							)
					  )
					: null,

				h(
					"div",
					{ className: "kb-actions", style: { marginTop: "22px" } },
					h(
						"button",
						{
							type: "button",
							className: "kb-btn",
							"data-on": "1",
							disabled: Boolean(busy),
							onClick: () => void save(),
						},
						busy === "save" ? t("saving") : t("save")
					),
					h(
						"button",
						{ type: "button", className: "kb-btn", onClick: () => void load() },
						t("reload")
					)
				),

				msg ? h("div", { className: "kb-msg", "data-kind": msg.kind }, msg.text) : null
			);
		}

		/* ---------------------------------------------------------------
		   Session view state
		   Survives switching panels (module scope) and is cleared by a page
		   reload, which is what a DSH restart does.
		   --------------------------------------------------------------- */

		const view = { dir: "", file: "", scrollTop: 0, mode: "html" };

		/* ---------------------------------------------------------------
		   Directory picker — Finder-style columns, one per level
		   --------------------------------------------------------------- */

		function splitPath(path) {
			return String(path || "").split("/").filter(Boolean);
		}

		function DirectoryPicker(props) {
			const { startPath, onPickDir, onPickFile, onClose, t } = props;

			const [levels, setLevels] = useState([]);
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState(null);
			const columnsRef = useRef(null);

			const loadLevel = useCallback(async (index, path) => {
				setBusy(true);
				setError(null);
				try {
					const out = await api("/browse?path=" + encodeURIComponent(path || ""), { write: true });
					setLevels((prev) => {
						const next = prev.slice(0, index);
						next.push({ path: out.path, entries: out.entries, selected: null });
						return next;
					});
				} catch (e) {
					setError(e && e.message ? e.message : String(e));
				} finally {
					setBusy(false);
				}
			}, []);

			useEffect(() => {
				void loadLevel(0, startPath || "");
			}, [loadLevel, startPath]);

			const enterDir = useCallback(
				async (index, entry) => {
					setLevels((prev) => {
						const next = prev.slice(0, index + 1);
						next[index] = { ...next[index], selected: entry.path };
						return next;
					});
					await loadLevel(index + 1, entry.path);
					// Keep the newest column in view.
					requestAnimationFrame(() => {
						const el = columnsRef.current;
						if (el) el.scrollLeft = el.scrollWidth;
					});
				},
				[loadLevel]
			);

			const goUp = useCallback(() => {
				setLevels((prev) => (prev.length > 1 ? prev.slice(0, prev.length - 1) : prev));
			}, []);

			useEffect(() => {
				const onKey = (e) => {
					if (e.key === "Escape") onClose();
				};
				window.addEventListener("keydown", onKey);
				return () => window.removeEventListener("keydown", onKey);
			}, [onClose]);

			const deepest = levels.length ? levels[levels.length - 1] : null;
			const targetDir = deepest ? deepest.selected || deepest.path : startPath || "";

			const column = (level, index) =>
				h(
					"div",
					{ className: "kb-col", key: "col" + index },
					level.entries.length
						? level.entries.map((entry) =>
								entry.kind === "dir"
									? h(
											"button",
											{
												key: entry.path,
												type: "button",
												className: "kb-pick-row",
												"data-on": level.selected === entry.path ? "1" : undefined,
												onClick: () => void enterDir(index, entry),
											},
											h("span", { className: "kb-pick-icon" }, "📁"),
											h("span", { className: "kb-pick-name" }, entry.name),
											h("span", { className: "kb-pick-arrow" }, "›")
									  )
									: h(
											"button",
											{
												key: entry.path,
												type: "button",
												className: "kb-pick-row kb-pick-file",
												onClick: () => onPickFile(entry.path, level.path),
											},
											h("span", { className: "kb-pick-icon" }, "📄"),
											h("span", { className: "kb-pick-name" }, entry.name),
											h(
												"span",
												{ className: "kb-pick-size" },
												Math.max(1, Math.round((entry.size || 0) / 1024)) + " KB"
											)
									  )
						  )
						: h("div", { className: "kb-pick-empty" }, t("noSubdir"))
				);

			return h(
				"div",
				{
					className: "kb-scrim",
					onMouseDown: (e) => {
						if (e.target === e.currentTarget) onClose();
					},
				},
				h(
					"div",
					{ className: "kb-modal", role: "dialog", "aria-label": t("pickerTitle") },
					h(
						"div",
						{ className: "kb-modal-head" },
						h("span", { className: "kb-modal-glyph" }, "📂"),
						h("span", { className: "kb-modal-title" }, t("pickerTitle")),
						h("span", { className: "kb-grow" }),
						h(
							"button",
							{
								type: "button",
								className: "kb-icon-btn",
								title: t("up"),
								disabled: levels.length < 2,
								onClick: goUp,
							},
							"↑"
						),
						h(
							"button",
							{
								type: "button",
								className: "kb-icon-btn",
								title: t("rescan"),
								disabled: busy,
								onClick: () => void loadLevel(0, levels.length ? levels[0].path : startPath || ""),
							},
							"⟳"
						),
						h("button", { type: "button", className: "kb-btn", onClick: onClose }, t("cancel"))
					),
					error ? h("div", { className: "kb-pick-error" }, error) : null,
					h(
						"div",
						{ className: "kb-cols", ref: columnsRef },
						levels.length
							? levels.map(column)
							: h("div", { className: "kb-col" }, h("div", { className: "kb-pick-empty" }, t("loading")))
					),
					h(
						"div",
						{ className: "kb-modal-foot" },
						h(
							"div",
							{ className: "kb-pick-meta" },
							h(
								"span",
								{ className: "kb-pick-current" },
								targetDir ? splitPath(targetDir).pop() || "/" : "/"
							),
							h("span", { className: "kb-hint" }, t("browseHint"))
						),
						h("span", { className: "kb-grow" }),
						h(
							"button",
							{
								type: "button",
								className: "kb-btn kb-btn-primary",
								disabled: !targetDir || busy,
								title: t("setDefaultHint"),
								onClick: () => onPickDir(targetDir),
							},
							t("setDefaultDir")
						)
					)
				)
			);
		}

		/* ---------------------------------------------------------------
		   Central page — document viewer
		   --------------------------------------------------------------- */

		function KnowledgePage(props) {
			const t = props && props.t ? props.t : (key) => key;

			const [tree, setTree] = useState(null);
			const [cssOk, setCssOk] = useState(true);
			const [styleAudit, setStyleAudit] = useState([]);
			const [config, setConfig] = useState(null);
			const [doc, setDoc] = useState(null);
			const [docError, setDocError] = useState(null);
			const [mode, setMode] = useState(view.mode);
			const [pickerOpen, setPickerOpen] = useState(false);
			const [syncing, setSyncing] = useState(false);
			const [error, setError] = useState(null);

			const viewRef = useRef(null);
			const restored = useRef(false);
			const booted = useRef(false);

			const loadConfig = useCallback(async () => {
				try {
					setConfig(await api("/config"));
				} catch (e) {
					setError(e && e.message ? e.message : String(e));
				}
			}, []);

			const refresh = useCallback(async (force) => {
				try {
					const data = await api("/tree" + (force ? "?refresh=1" : ""));
					setTree(data);
					setError(data.error || null);
					return data;
				} catch (e) {
					setError(e && e.message ? e.message : String(e));
					return null;
				}
			}, []);

			const loadFile = useCallback(async (path, restoreScroll) => {
				view.file = path;
				setDocError(null);
				try {
					const data = await api("/file?path=" + encodeURIComponent(path));
					setDoc(data);
					requestAnimationFrame(() => {
						const el = viewRef.current;
						if (el) {
							el.scrollTop = restoreScroll ? view.scrollTop : 0;
							if (!restoreScroll) view.scrollTop = 0;
							initNodeGraphs(el);
							PiMD.initCopy(el);
						}
					});
				} catch (e) {
					setDoc(null);
					setDocError(e && e.message ? e.message : String(e));
				}
			}, []);

			// A stable prefix keeps generated ids unique inside one document.
			const docPrefix = useMemo(
				() => "kb-" + String((doc && doc.name) || "doc").replace(/[^\w]/g, ""),
				[doc]
			);

			/* ---- Markdown mode: a plain preview, our tags removed ---- */
			const markdownHtml = useMemo(() => {
				if (!doc) return "";
				try {
					const plain = stripCustomTags(doc.content);
					// Not PiMD: that one demotes headings and rewrites the opening
					// quote, which is wrong for a faithful Markdown preview.
					return renderPlainMarkdown(plain);
				} catch (e) {
					return "<p class='kb-err'>渲染失败：" + PiMD.esc(e && e.message ? e.message : e) + "</p>";
				}
			}, [doc, docPrefix]);

			/* ---- HTML mode: split on `#`, then collapse on `##` ---- */
			const sections = useMemo(() => {
				if (!doc) return [];
				try {
					return splitSections(doc.content).map((section, index) => {
						const blocks = splitBlocks(section.lines);
						// A hero section lost its `#` heading to the section split;
						// put it back so renderHero can promote it to the h1.
						const isHero = /^\s*<!--\s*hero\b/.test(section.lines.join("\n"));
						if (isHero && blocks.length) {
							// The heading must sit INSIDE the hero block so renderHero
							// can promote it to h1; insert after the open marker.
							const lines = blocks[0].lines;
							const markerAt = lines.findIndex((l) => /^\s*<!--\s*hero\b/.test(l));
							const at = markerAt >= 0 ? markerAt + 1 : 0;
							lines.splice(at, 0, "# " + section.title);
						}
						return {
							title: section.title,
							index: index,
							isHero: isHero,
							blocks: blocks.map((block, blockIndex) => ({
								title: block.title,
								html: PiMD.render(block.lines.join("\n"), {
									prefix: docPrefix + "-s" + index + "b" + blockIndex,
									pid: docPrefix + "-s" + index + "b" + blockIndex,
								}),
							})),
						};
					});
				} catch (e) {
					return [
						{
							title: "",
							index: 0,
							blocks: [
								{
									title: "",
									html: "<p class='kb-err'>渲染失败：" + PiMD.esc(e && e.message ? e.message : e) + "</p>",
								},
							],
						},
					];
				}
			}, [doc, docPrefix]);

			const [sectionIndex, setSectionIndex] = useState(0);
			const [activeBlock, setActiveBlock] = useState(-1);
			const activeSection = sections[sectionIndex] || sections[0] || null;

			/** Switch sections with a fade; land instantly, never smooth-scroll. */
			const gotoSection = useCallback((index, blockIndex) => {
				setSectionIndex(index);
				setActiveBlock(blockIndex);
				view.scrollTop = 0;
				if (viewRef.current) viewRef.current.scrollTop = 0;
				if (blockIndex < 0) return;
				requestAnimationFrame(() => {
					const root = viewRef.current;
					if (!root) return;
					const el = root.querySelector('[data-block="' + blockIndex + '"]');
					if (!el) return;
					el.open = true;
					// Instant jump: a smooth scroll would read as the old behavior.
					root.scrollTop = Math.max(0, el.offsetTop - 12);
				});
			}, []);

			const html = useMemo(() => {
				if (!activeSection) return "";
				const rendered = activeSection.blocks
					.map((block, blockIndex) =>
						block.title
							? '<details class="kb-block" data-block="' + blockIndex + '" open><summary><h3>' +
							  PiMD.inline(block.title) +
							  '</h3></summary><div class="kb-block-body">' +
							  block.html +
							  "</div></details>"
							: '<div class="kb-block-body">' + block.html + "</div>"
					)
					.join("\n");
				return (
					(activeSection.title && !activeSection.isHero
						? '<div class="kb-section-head"><h2>' +
						  PiMD.inline(activeSection.title) +
						  "</h2></div>\n"
						: "") + rendered
				);
			}, [activeSection]);

			useEffect(() => {
				if (mode === "html") {
					requestAnimationFrame(() => {
						initNodeGraphs(viewRef.current);
						PiMD.initCopy(viewRef.current);
						setStyleAudit(auditBodyStyles(viewRef.current));
					});
				}
			}, [mode, html]);

			// Confirm the sheet actually reached this root. A silently ignored
			// adoptedStyleSheets assignment would otherwise render an unstyled page.
			useEffect(() => {
				let ok = false;
				const probe = (root) => {
					if (!root) return false;
					try {
						if (root.querySelector && root.querySelector('style[data-kb="1"]')) return true;
						if (root.adoptedStyleSheets &&
							Array.prototype.some.call(root.adoptedStyleSheets, (sh) => sh && sh.__kb)) return true;
					} catch (e) {
						return false;
					}
					return false;
				};
				try {
					const node = viewRef.current;
					const root = node && node.getRootNode ? node.getRootNode() : document;
					ok = probe(root);
					if (!ok) {
						const target = root && root.querySelector ? root : document;
						installStyles(target);
						// Only accept the document sheet when the slot really lives in it;
						// otherwise a shadow root would stay unstyled while we report OK.
						ok = probe(target) || (target === document && probe(document));
					}
				} catch (e) {
					ok = false;
				}
				setCssOk(Boolean(ok));
			}, [doc, mode]);

			// Boot: restore the previously open document, or ask for a directory.
			useEffect(() => {
				if (booted.current) return;
				booted.current = true;
				void loadConfig();
				void refresh(false).then((data) => {
					if (view.file) {
						restored.current = true;
						void loadFile(view.file, true);
					} else {
						setPickerOpen(true);
					}
				});
			}, [refresh, loadFile]);

			/** The only action that changes the configured root. */
			const setDefaultDir = useCallback(
				async (path) => {
					const name = splitPath(path).pop() || path;
					try {
						await api("/config", {
							method: "POST",
							body: { mode: "local", local: { name, path } },
						});
						setPickerOpen(false);
						await refresh(true);
						await loadConfig();
					} catch (e) {
						setError(e && e.message ? e.message : String(e));
					}
				},
				[refresh, loadConfig]
			);

			/**
			 * Browsing never changes the configured root. The picker is a
			 * read-only explorer; picking a file only opens it.
			 */
			const pickFile = useCallback(
				async (filePath) => {
					setPickerOpen(false);
					await loadFile(filePath, false);
				},
				[loadFile]
			);

			const syncNow = useCallback(async () => {
				setSyncing(true);
				try {
					await api("/sync", { method: "POST", body: {} });
					await refresh(true);
				} catch (e) {
					setError(e && e.message ? e.message : String(e));
				} finally {
					setSyncing(false);
				}
			}, [refresh]);

			// HTML renders the tutorial's own tag syntax; Markdown hides those tags
			// but stays source; RAW is the file exactly as it is on disk.

			const roots = (tree && tree.roots) || [];
			const activeRoot = roots[0] || null;
			const totalFiles = roots.reduce((n, r) => n + r.files.length, 0);
			const isRepo = Boolean(activeRoot && activeRoot.mode && activeRoot.mode !== "local");

			// The configured root, and the open document's path relative to it.
			const defaultPath = (config && config.active && config.active.path) || (activeRoot && activeRoot.path) || "";
			const defaultName =
				(config && config.active && config.active.name) || (activeRoot && activeRoot.name) || "";
			const openPath = (doc && doc.path) || view.file || "";

			let docRel = "";
			let outside = false;
			if (openPath) {
				if (!defaultPath) {
					docRel = openPath;
					outside = true;
				} else if (openPath === defaultPath) {
					docRel = "";
				} else if (openPath.startsWith(defaultPath.replace(/\/$/, "") + "/")) {
					docRel = openPath.slice(defaultPath.replace(/\/$/, "").length + 1);
				} else {
					docRel = openPath;
					outside = true;
				}
			}

			return h(
				"div",
				{ className: "kb-root", ref: attachStyles },
				h(
					"header",
					{ className: "kb-head" },
					h(
						"button",
						{
							type: "button",
							className: "kb-folder",
							title: t("chooseDir"),
							onClick: () => setPickerOpen(true),
						},
						h("span", { className: "kb-folder-icon" }, "📁"),
						h("span", { className: "kb-folder-name" }, defaultName || t("chooseDir")),
						h("span", { className: "kb-folder-caret" }, "▾")
					),
					docRel
						? h(
								"span",
								{ className: "kb-crumb-file", title: openPath },
								outside ? h("span", { className: "kb-crumb-outside" }, t("outsideRoot")) : null,
								h("span", null, docRel)
						  )
						: null,
					cssOk
						? null
						: h("span", { className: "kb-csswarn", style: CSS_WARN_STYLE, title: "样式表未生效" }, "样式未加载"),
					styleAudit.length
						? h(
								"span",
								{
									className: "kb-csswarn",
									style: CSS_WARN_STYLE,
									title: styleAudit.join("\n"),
								},
								"样式污染 " + styleAudit.length
						  )
						: null,
					h("span", { className: "kb-grow" }),
					isRepo
						? h(
								"button",
								{
									type: "button",
									className: "kb-btn",
									disabled: syncing,
									onClick: () => void syncNow(),
								},
								syncing ? t("syncing") : t("sync")
						  )
						: null,
					h(
						"div",
						{ className: "kb-seg" },
						[
							["html", "HTML"],
							["markdown", t("modeMarkdown")],
							["raw", "RAW"],
						].map((pair) =>
							h(
								"button",
								{
									key: pair[0],
									type: "button",
									className: "kb-seg-item",
									"data-on": mode === pair[0] ? "1" : undefined,
									title: t("modeHint_" + pair[0]),
									onClick: () => {
										setMode(pair[0]);
										view.mode = pair[0];
									},
								},
								pair[1]
							)
						)
					)
				),
				h(
					"div",
					{ className: "kb-layout", "data-outline": mode === "html" ? "1" : undefined },
					mode === "html" && sections.length
						? h(
								"nav",
								{ className: "kb-outline" },
								h(
									"div",
									{ className: "kb-outline-head" },
									h("span", { className: "kb-outline-title" }, t("outline")),
									h("span", { className: "kb-outline-count" }, sections.length + " " + t("chaptersUnit"))
								),
								h(
									"div",
									{ className: "kb-outline-body" },
									sections.map((section, index) => {
										const active = index === sectionIndex;
										// Only the active section shows its ## children, so the
										// nav stays short and the hierarchy stays readable.
										const subs = active
											? section.blocks.filter((block) => block.title)
											: [];
										return h(
											"div",
											{ key: "s" + index, className: "kb-outline-group" },
											h(
												"button",
												{
													type: "button",
													className: "kb-outline-item",
													"data-on": active ? "1" : undefined,
													"data-has-subs": subs.length ? "1" : undefined,
													onClick: () => gotoSection(index, -1),
												},
												h("span", { className: "kb-outline-label" }, section.title || "§" + (index + 1))
											),
											subs.length
												? h(
														"div",
														{ className: "kb-outline-subs" },
														subs.map((block, blockIndex) =>
															h(
																"button",
																{
																	key: "b" + blockIndex,
																	type: "button",
																	className: "kb-outline-sub",
																	"data-on": blockIndex === activeBlock ? "1" : undefined,
																	onClick: () => gotoSection(index, blockIndex),
																},
																h("span", { className: "kb-outline-label" }, block.title)
															)
														)
												  )
												: null
										);
									})
								)
						  )
						: null,
					h(
					"div",
					{
						className: "kb-view",
						"data-mode": mode,
						"data-blank": doc ? undefined : "1",
						ref: viewRef,
						onScroll: (e) => {
							view.scrollTop = e.currentTarget.scrollTop;
						},
					},
					error ? h("div", { className: "kb-banner" }, error) : null,
					docError ? h("div", { className: "kb-banner" }, docError) : null,
					!doc
						? h(
								"div",
								{ className: "kb-blank" },
								h("div", { className: "kb-blank-glyph" }, "📖"),
								h(
									"button",
									{
										type: "button",
										className: "kb-btn kb-btn-primary",
										onClick: () => setPickerOpen(true),
									},
									t("chooseDir")
								)
						  )
						: mode === "raw"
						? h("pre", { className: "kb-source" }, doc.content)
						: mode === "markdown"
						? h("div", {
								className: "kb-doc kb-doc-plain",
								dangerouslySetInnerHTML: { __html: markdownHtml },
						  })
						: h("div", {
								key: "sec-" + sectionIndex,
								// kb-doc scopes every component style; without it the
								// hero, stats, toc and callout rules never match.
								className: "kb-doc kb-fade",
								dangerouslySetInnerHTML: { __html: html },
						  })
					)
				),
				pickerOpen
					? h(DirectoryPicker, {
							startPath: defaultPath,
							onClose: () => setPickerOpen(false),
							onPickDir: (path) => void setDefaultDir(path),
							onPickFile: (filePath) => void pickFile(filePath),
							t,
					  })
					: null
			);
		}

		const DICT = {
			zh: {
				panel: "知识力量",
				settingsTitle: "知识力量",
				loading: "读取配置…",
				loadFailed: "读取配置失败：",
				save: "保存",
				saving: "处理中…",
				reload: "重新读取",
				saved: "已保存。",
				saveFailed: "保存失败：",
				savedButSyncFailed: "已保存，但同步仓库失败：",
				repoCloned: "已克隆：",
				repoUpdated: "已更新：",
				loading: "读取中…",
				up: "上一级",
				pickerTitle: "选择目录",
				cancel: "取消",
				setDefaultDir: "设为默认目录",
				setDefaultHint: "把这个目录保存为知识力量的默认目录",
				browseHint: "浏览不会改变默认目录；点文件直接打开。",
				outsideRoot: "默认目录之外：",
				noSubdir: "（没有子目录或 Markdown 文件）",
				chooseDir: "选择目录",
				outline: "目录",
				chaptersUnit: "章",
				modeHeading: "文档来源（三选一）",
				modeHint: "三种来源只能启用一种。切换不会丢失另外两种的设置，随时可以切回来。",
				modeLocal: "本地目录",
				modePublic: "公开仓库",
				modePrivate: "私有仓库",
				localHeading: "本地目录",
				pickDirectory: "选择目录…",
				pickFailed: "打开目录选择器失败：",
				pathPlaceholder: "/绝对路径/到/文档目录",
				namePlaceholder: "显示名称（可选）",
				publicHeading: "公开仓库地址",
				publicHint: "浅克隆到 ~/.dsh-knowledge-is-power/repos/，保存时会自动拉取一次。",
				privateHeading: "私有仓库",
				tokenConfigured: "Token 已配置",
				tokenMissing: "Token 未配置",
				tokenReplacePlaceholder: "输入新 Token 以替换",
				tokenSave: "保存 Token",
				tokenClear: "清除 Token",
				tokenSaved: "Token 已保存。",
				tokenCleared: "Token 已清除。",
				tokenFailed: "Token 操作失败：",
				tokenHint:
					"需要一个 GitHub Personal Access Token（classic 勾选 repo，或 fine-grained 授予该仓库 Contents 只读）。Token 存在 DSH 凭据库，不写入配置文件，也不会进入克隆目录的 .git/config。",
				syncing: "同步中…",
				modeMarkdown: "Markdown",
				modeHint_html: "按教程标签渲染（目录、提示框、图谱、自测）",
				modeHint_markdown: "Markdown 源码，已隐藏自定义标签",
				modeHint_raw: "文件原始内容，包含自定义标签",
				rescan: "重新扫描",
				sync: "同步仓库",
			},
			en: {
				panel: "Knowledge power",
				settingsTitle: "Knowledge power",
				loading: "Reading configuration…",
				loadFailed: "Could not read configuration: ",
				save: "Save",
				saving: "Working…",
				reload: "Reload",
				saved: "Saved.",
				saveFailed: "Could not save: ",
				savedButSyncFailed: "Saved, but repository sync failed: ",
				repoCloned: "Cloned: ",
				repoUpdated: "Updated: ",
				loading: "Loading…",
				up: "Up one level",
				pickerTitle: "Choose a directory",
				cancel: "Cancel",
				setDefaultDir: "Set as default",
				setDefaultHint: "Save this directory as the knowledge base default",
				browseHint: "Browsing does not change the default; click a file to open it.",
				outsideRoot: "Outside the default root: ",
				noSubdir: "(no sub-directory or Markdown file)",
				chooseDir: "Choose directory",
				outline: "Outline",
				chaptersUnit: "chapters",
				modeHeading: "Document source (pick one)",
				modeHint: "Only one source is active. Switching keeps the other two settings, so you can switch back at any time.",
				modeLocal: "Local directory",
				modePublic: "Public repository",
				modePrivate: "Private repository",
				localHeading: "Local directory",
				pickDirectory: "Choose directory…",
				pickFailed: "Could not open the directory picker: ",
				pathPlaceholder: "/absolute/path/to/docs",
				namePlaceholder: "Display name (optional)",
				publicHeading: "Public repository URL",
				publicHint: "Shallow-cloned into ~/.dsh-knowledge-is-power/repos/ and fetched once when saved.",
				privateHeading: "Private repository",
				tokenConfigured: "Token configured",
				tokenMissing: "Token not configured",
				tokenReplacePlaceholder: "Enter a new token to replace",
				tokenSave: "Save token",
				tokenClear: "Clear token",
				tokenSaved: "Token saved.",
				tokenCleared: "Token cleared.",
				tokenFailed: "Token operation failed: ",
				tokenHint:
					"Needs a GitHub personal access token (classic with repo scope, or fine-grained with Contents read access to this repository). It is stored in the DSH credential store, never in configuration, and never written into the clone's .git/config.",
				syncing: "Syncing…",
				modeMarkdown: "Markdown",
				modeHint_html: "按教程标签渲染（目录、提示框、图谱、自测）",
				modeHint_markdown: "Markdown 源码，已隐藏自定义标签",
				modeHint_raw: "文件原始内容，包含自定义标签",
				modeMarkdown: "Markdown",
				modeHint_html: "Rendered with the tutorial tags: callouts, graphs, quizzes",
				modeHint_markdown: "Markdown source with the custom tags hidden",
				modeHint_raw: "The file exactly as it is on disk, tags included",
				rescan: "Rescan",
				sync: "Sync repository",
			},
		};

		return {
			inject: ["slots", "locale", "uiWorkspace"],
			apply(ctx) {
				ctx.effect(() => {
					// Idempotent: an earlier activation may already have installed it.
					injectStyles();
					return () => {};
				}, "knowledge-is-power.css");
				ctx.effect(() => ctx.locale.register(NS, DICT), "knowledge-is-power.locale");
				const t = ctx.locale.bind(NS);

				ctx.slots.inject("main", () =>
					ctx.slots.register(
						{
							name: "main",
							key: PANEL_ID,
							locale: NS,
							inject: () => ({
								t,
								pickDirectory: () => ctx.uiWorkspace.pickDirectory(),
							}),
						},
						KnowledgePage
					)
				);

				ctx.slots.inject("sidebar.panellist", () =>
					ctx.slots.register(
						{
							name: "sidebar.panellist",
							id: PANEL_ID,
							order: 15,
							locale: NS,
							label: () => t("panel"),
						},
						KnowledgeIcon
					)
				);

				// 设置弹窗里的一个独立页面：导航行 + 内容 + 图标
				ctx.slots.inject("settings.section", () =>
					ctx.slots.register(
						{
							name: "settings.section",
							id: PANEL_ID,
							order: 60,
							locale: NS,
							label: () => t("panel"),
							inject: () => ({
								t,
								pickDirectory: () => ctx.uiWorkspace.pickDirectory(),
							}),
						},
						KnowledgeSettingsSection
					)
				);

				ctx.slots.inject("settings.section.icon", () =>
					ctx.slots.register(
						{
							name: "settings.section.icon",
							id: PANEL_ID,
							order: 60,
							locale: NS,
							label: () => t("panel"),
						},
						KnowledgeIcon
					)
				);
			},
		};
	},
});
