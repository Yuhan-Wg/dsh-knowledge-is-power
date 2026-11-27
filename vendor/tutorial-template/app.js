/* ============================================================
   Pi 深度教程 — 交互脚本
   纯原生 JS，无依赖，离线可用
   架构：分页切换（.page.active）+ 折叠式侧栏章节组
   ============================================================ */

(function () {
	"use strict";

	/* ---------------------------------------------------------
	   1. 语法高亮（轻量正则分词）
	   支持：ts / js / py / bash / json / text
	   --------------------------------------------------------- */

	const KEYWORDS = {
		ts: "await|async|break|case|catch|class|const|continue|default|delete|do|else|enum|export|extends|false|finally|for|from|function|if|implements|import|in|instanceof|interface|let|new|null|of|private|protected|public|readonly|return|satisfies|static|super|switch|this|throw|true|try|type|typeof|undefined|var|void|while|yield|as|get|set|declare|namespace|abstract|override|keyof|infer|asserts",
		js: "await|async|break|case|catch|class|const|continue|default|delete|do|else|export|extends|false|finally|for|from|function|if|import|in|instanceof|let|new|null|of|return|static|super|switch|this|throw|true|try|typeof|undefined|var|void|while|yield|as|get|set",
		py: "and|as|assert|async|await|break|class|continue|def|del|elif|else|except|False|finally|for|from|global|if|import|in|is|lambda|None|nonlocal|not|or|pass|raise|return|True|try|while|with|yield|self|match|case",
		bash: "if|then|else|elif|fi|for|while|do|done|case|esac|function|return|export|local|source|echo|cd|set|unset",
		json: "true|false|null",
	};

	const TYPES = {
		ts: "string|number|boolean|void|never|unknown|any|object|symbol|bigint|Promise|Array|Record|Partial|Readonly|Map|Set|JsonValue|JsonObject",
		js: "string|number|boolean|undefined|null|object|Promise|Array|Map|Set",
		py: "str|int|float|bool|list|dict|set|tuple|bytes|None|True|False|Optional|List|Dict|Any",
	};

	function escapeHtml(s) {
		return s
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;");
	}

	function highlight(code, lang) {
		let out = escapeHtml(code);

		// 用占位符保护已高亮的片段，避免内部被二次解析
		const stash = [];
		const keep = (html) => {
			stash.push(html);
			return "\u0001" + (stash.length - 1) + "\u0001";
		};

		// 字符串 / 模板串
		out = out.replace(/(`(?:\\.|[^`\\])*`|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*")/g, function (m) {
			return keep('<span class="tk-str">' + m + "</span>");
		});

		// 行注释
		out = out.replace(/(\/\/[^\n]*)/g, function (m) {
			return keep('<span class="tk-com">' + m + "</span>");
		});

		// 块注释
		out = out.replace(/(\/\*[\s\S]*?\*\/)/g, function (m) {
			return keep('<span class="tk-com">' + m + "</span>");
		});

		// Python / Bash 注释
		if (lang === "py" || lang === "bash") {
			out = out.replace(/(^|\s)(#[^\n]*)/g, function (m, sp, c) {
				return sp + keep('<span class="tk-com">' + c + "</span>");
			});
		}

		// 关键字
		const kw = KEYWORDS[lang] || KEYWORDS.ts;
		out = out.replace(new RegExp("\\b(" + kw + ")\\b", "g"), '<span class="tk-key">$1</span>');

		// 类型
		const ty = TYPES[lang] || TYPES.ts;
		out = out.replace(new RegExp("\\b(" + ty + ")\\b", "g"), '<span class="tk-type">$1</span>');

		// 函数调用
		out = out.replace(/\b([A-Za-z_$][\w$]*)(?=\s*\()/g, '<span class="tk-fn">$1</span>');

		// 还原占位符（必须在数字高亮之前，否则占位符里的序号会被当数字）
		out = out.replace(/\u0001(\d+)\u0001/g, function (m, i) {
			return stash[Number(i)];
		});

		// 数字
		out = out.replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="tk-num">$1</span>');

		return out;
	}

	const LANG_ALIAS = {
		sh: "bash", shell: "bash", zsh: "bash", console: "bash",
		dockerfile: "bash", docker: "bash", yaml: "text", yml: "text",
		md: "text", markdown: "text", html: "text", css: "text",
		sql: "text", toml: "text", ini: "text",
	};

	function normalizeLang(raw) {
		let lang = String(raw || "").toLowerCase();
		if (LANG_ALIAS[lang]) lang = LANG_ALIAS[lang];
		return lang;
	}

	function initHighlight() {
		document.querySelectorAll(".codeblock pre code").forEach(function (el) {
			const lang = normalizeLang(el.getAttribute("data-lang") || "ts");
			if (lang === "text" || lang === "txt") return;
			if (!KEYWORDS[lang]) return;   // 不认识的语言不强行高亮
			el.innerHTML = highlight(el.textContent, lang);
		});
	}

	/* ---------------------------------------------------------
	   2. 复制按钮
	   --------------------------------------------------------- */

	function initCopy(root) {
		const scope = root || document;
		scope.querySelectorAll(".codeblock-head button.copy").forEach(function (btn) {
			if (btn.dataset.bound) return;
			btn.dataset.bound = "1";
			btn.addEventListener("click", function () {
				const block = btn.closest(".codeblock");
				const code = block.querySelector("pre code");
				const text = code.innerText;
				const done = function () {
					btn.textContent = "已复制";
					btn.classList.add("ok");
					setTimeout(function () {
						btn.textContent = "复制";
						btn.classList.remove("ok");
					}, 1600);
				};
				if (navigator.clipboard && navigator.clipboard.writeText) {
					navigator.clipboard.writeText(text).then(done).catch(function () {
						fallbackCopy(text, done);
					});
				} else {
					fallbackCopy(text, done);
				}
			});
		});
	}

	function fallbackCopy(text, done) {
		const ta = document.createElement("textarea");
		ta.value = text;
		ta.style.position = "fixed";
		ta.style.opacity = "0";
		document.body.appendChild(ta);
		ta.select();
		try {
			document.execCommand("copy");
			done();
		} catch (e) {
			/* 忽略 */
		}
		document.body.removeChild(ta);
	}

	/* ---------------------------------------------------------
	   3. 可点击节点图：展开/收起说明
	   --------------------------------------------------------- */

	function initNodeGraphs(root) {
		const scope = root || document;
		scope.querySelectorAll(".ng-node").forEach(function (node) {
			if (node.dataset.bound) return;
			node.dataset.bound = "1";
			node.addEventListener("click", function (e) {
				e.stopPropagation();
				const targetId = node.getAttribute("data-detail");
				if (!targetId) return;

				const detail = document.getElementById(targetId);
				if (!detail) return;

				// 判定必须在任何清理动作之前完成
				const wasOpen = detail.classList.contains("show");

				// 同一图层内只保持一个展开。
				// 注意：ng-detail 是 ng-nodes 的兄弟节点（都在 ng-layer 内），
				// 所以要用 ng-layer 查询，用 ng-nodes 查不到。
				const layer = node.closest(".ng-layer");
				if (layer) {
					layer.querySelectorAll(".ng-detail").forEach(function (d) {
						d.classList.remove("show");
					});
				}

				// 再次点击已展开的节点 → 保持收起（实现「切换」语义）
				if (!wasOpen) {
					detail.classList.add("show");
				}
			});
		});

		document.addEventListener("click", function (e) {
			if (!e.target.closest(".ng-node")) {
				document.querySelectorAll(".ng-detail.show").forEach(function (d) {
					d.classList.remove("show");
				});
			}
		});
	}

	/* ---------------------------------------------------------
	   4. 折叠式侧栏：章节组展开/收起
	   --------------------------------------------------------- */

	function initSidebarGroups() {
		document.querySelectorAll(".nav-group-head").forEach(function (head) {
			head.addEventListener("click", function () {
				const group = head.closest(".nav-group");
				const wasOpen = group.classList.contains("open");

				// 手风琴：先收起其它已展开的组
				document.querySelectorAll(".nav-group.open").forEach(function (g) {
					if (g !== group) g.classList.remove("open");
				});

				group.classList.toggle("open", !wasOpen);
			});
		});
	}

	/* ---------------------------------------------------------
	   5. 分页切换
	   --------------------------------------------------------- */

	const pages = {}; // id -> element
	let currentPage = null;

	function initPages() {
		document.querySelectorAll(".page").forEach(function (p) {
			pages[p.id] = p;
		});
	}

	function showPage(id, opts) {
		const opts2 = opts || {};
		const target = pages[id];
		if (!target) return;

		if (currentPage && pages[currentPage]) {
			pages[currentPage].classList.remove("active");
		}
		target.classList.add("active");
		currentPage = id;

		// 同步侧栏高亮与展开
		syncSidebar(id);

		// 更新 URL（不触发 hashchange 循环）
		if (history.replaceState) {
			history.replaceState(null, "", "#" + id);
		}

		// 回到顶部
		if (!opts2.keepScroll) {
			window.scrollTo(0, 0);
		}

		// 移动端关掉侧栏
		if (window.innerWidth <= 1000) {
			const sb = document.getElementById("sidebar");
			if (sb) sb.classList.remove("open");
		}
	}

	function syncSidebar(pageId) {
		document.querySelectorAll(".nav-item").forEach(function (a) {
			a.classList.toggle("active", a.getAttribute("data-target") === pageId);
		});

		// 展开当前章节所在的组，收起其它组
		document.querySelectorAll(".nav-group").forEach(function (g) {
			const has = g.querySelector('.nav-item[data-target="' + pageId + '"]');
			if (has) {
				g.classList.add("open", "active");
			} else {
				g.classList.remove("active");
				if (!g.classList.contains("pinned")) g.classList.remove("open");
			}
		});
	}

	/* ---------------------------------------------------------
	   6. 全局搜索（跨页）
	   --------------------------------------------------------- */

	function initSearch() {
		const input = document.getElementById("search-input");
		const box = document.getElementById("search-results");
		if (!input || !box) return;

		let index = [];
		let sel = -1;

		function buildIndex() {
			index = [];
			document.querySelectorAll(".page").forEach(function (page) {
				const titleEl = page.querySelector("h1, h2");
				if (!titleEl) return;
				const part = page.getAttribute("data-part") || "";
				const nav = page.getAttribute("data-nav") || page.id;
				const text = (titleEl.textContent + " " + page.textContent).toLowerCase();
				index.push({
					id: page.id,
					nav: nav,
					part: part,
					title: titleEl.textContent.replace(/\s+/g, " ").trim(),
					text: text,
				});
			});
		}

		function markTitle(title, q) {
			const lower = title.toLowerCase();
			const idx = lower.indexOf(q);
			if (idx < 0) return escapeHtml(title);
			return (
				escapeHtml(title.slice(0, idx)) +
				'<span class="sr-mark">' +
				escapeHtml(title.slice(idx, idx + q.length)) +
				"</span>" +
				escapeHtml(title.slice(idx + q.length))
			);
		}

		function render(query) {
			if (!query) {
				box.classList.remove("show");
				box.innerHTML = "";
				return;
			}
			const q = query.toLowerCase();
			const hits = index
				.map(function (it) {
					const titleLower = it.title.toLowerCase();
					let score = 0;
					if (titleLower.includes(q)) score += 100;
					if (it.text.includes(q)) score += 10;
					score += (titleLower.split(q).length - 1) * 5;
					return { it: it, score: score };
				})
				.filter(function (h) {
					return h.score > 0;
				})
				.sort(function (a, b) {
					return b.score - a.score;
				})
				.slice(0, 16);

			if (!hits.length) {
				box.innerHTML = '<a class="sr-none">无匹配结果</a>';
				box.classList.add("show");
				return;
			}

			box.innerHTML = hits
				.map(function (h, i) {
					return (
						'<a href="#' +
						h.it.id +
						'" data-i="' +
						i +
						'" class="' +
						(i === sel ? "sel" : "") +
						'">' +
						markTitle(h.it.title, q) +
						'<span class="sr-part"> · ' +
						escapeHtml(h.it.part) +
						"</span></a>"
					);
				})
				.join("");
			box.classList.add("show");
		}

		// 首次聚焦时构建索引（避免拖慢首屏）
		input.addEventListener("focus", function () {
			if (!index.length) buildIndex();
		});

		input.addEventListener("input", function () {
			if (!index.length) buildIndex();
			sel = -1;
			render(input.value.trim());
		});

		// 页面加载后索引可能被后续渲染清空，这里兜底保证可用
		setTimeout(function () {
			if (!index.length) buildIndex();
		}, 0);

		input.addEventListener("keydown", function (e) {
			const links = box.querySelectorAll("a[data-i]");
			if (e.key === "Enter") {
				const target = sel >= 0 ? links[sel] : links[0];
				if (target) {
					target.click();
					input.blur();
				}
				e.preventDefault();
			} else if (e.key === "Escape") {
				input.value = "";
				render("");
				input.blur();
			} else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
				e.preventDefault();
				if (!links.length) return;
				sel =
					e.key === "ArrowDown"
						? Math.min(sel + 1, links.length - 1)
						: Math.max(sel - 1, 0);
				links.forEach(function (l, i) {
					l.classList.toggle("sel", i === sel);
				});
				links[sel].scrollIntoView({ block: "nearest" });
			}
		});

		document.addEventListener("click", function (e) {
			// 点击搜索区之外：只有输入框为空时才收起面板；
			// 有内容时保留结果，避免与 input 事件竞争。
			if (e.target.closest("#search")) return;
			if (!input.value.trim()) {
				box.classList.remove("show");
			} else {
				box.classList.add("show");
			}
		});
	}

	/* ---------------------------------------------------------
	   7. 侧栏移动端开合
	   --------------------------------------------------------- */

	function initSidebarToggle() {
		const btn = document.getElementById("sidebar-toggle");
		const sb = document.getElementById("sidebar");
		if (!btn || !sb) return;
		btn.addEventListener("click", function () {
			sb.classList.toggle("open");
		});
		document.addEventListener("click", function (e) {
			if (window.innerWidth > 1000) return;
			if (!e.target.closest("#sidebar") && !e.target.closest("#sidebar-toggle")) {
				sb.classList.remove("open");
			}
		});
	}

	/* ---------------------------------------------------------
	   8. 站内链接 → 切换页面
	   --------------------------------------------------------- */

	function initAnchors() {
		document.addEventListener("click", function (e) {
			const a = e.target.closest('a[href^="#"]');
			if (!a) return;
			const href = a.getAttribute("href");
			if (!href || href === "#") return;
			const id = href.slice(1);

			// 目标是页面 id → 切页
			if (pages[id]) {
				e.preventDefault();
				showPage(id);
				return;
			}

			// 目标是页内锚点 → 先切到所在页，再滚到锚点
			const target = document.getElementById(id);
			if (!target) return;
			e.preventDefault();

			const owner = target.closest(".page");
			if (owner && owner.id !== currentPage) {
				showPage(owner.id, { keepScroll: true });
			}
			setTimeout(function () {
				const y = target.getBoundingClientRect().top + window.scrollY - 70;
				window.scrollTo({ top: y, behavior: "smooth" });
			}, 60);
		});
	}

	/* ---------------------------------------------------------
	   9. 启动
	   --------------------------------------------------------- */

	/* ---------------------------------------------------------
	   10. 打开本地 Markdown 文件（浏览器端渲染）
	   --------------------------------------------------------- */

	function initMarkdownLoader() {
		const btn = document.getElementById("open-md");
		const fileInput = document.getElementById("md-file");
		const dropZone = document.getElementById("md-drop");
		if (!btn || !fileInput) return;

		if (!window.PiMD) {
			btn.style.display = "none";
			return;
		}

		btn.addEventListener("click", function () {
			fileInput.click();
		});

		fileInput.addEventListener("change", function () {
			const file = fileInput.files && fileInput.files[0];
			if (file) loadMarkdownFile(file);
			fileInput.value = "";
		});

		if (!dropZone) return;
		let dragDepth = 0;
		const hasFile = function (e) {
			return (
				e.dataTransfer &&
				Array.prototype.indexOf.call(e.dataTransfer.types || [], "Files") >= 0
			);
		};
		window.addEventListener("dragenter", function (e) {
			if (!hasFile(e)) return;
			e.preventDefault();
			dragDepth++;
			dropZone.classList.add("show");
		});
		window.addEventListener("dragover", function (e) {
			if (hasFile(e)) e.preventDefault();
		});
		window.addEventListener("dragleave", function (e) {
			if (!hasFile(e)) return;
			dragDepth = Math.max(0, dragDepth - 1);
			if (!dragDepth) dropZone.classList.remove("show");
		});
		window.addEventListener("drop", function (e) {
			if (!hasFile(e)) return;
			e.preventDefault();
			dragDepth = 0;
			dropZone.classList.remove("show");
			const file = e.dataTransfer.files && e.dataTransfer.files[0];
			if (file) loadMarkdownFile(file);
		});
	}

	function loadMarkdownFile(file) {
		const btn = document.getElementById("open-md");
		const reader = new FileReader();

		const resetBtn = function () {
			if (!btn) return;
			btn.classList.remove("busy");
			btn.textContent = "📄 打开 Markdown";
		};

		reader.onload = function () {
			const md = String(reader.result || "");
			const busy = document.getElementById("md-busy");
			const busyText = document.getElementById("md-busy-text");
			const kb = Math.round(md.length / 1024);

			if (busy) {
				if (busyText) {
					busyText.textContent =
						kb >= 1024 ? "正在渲染 " + (kb / 1024).toFixed(1) + " MB…" : "正在渲染…";
				}
				busy.classList.add("show");
			}

			const doRender = function () {
				try {
					renderMarkdownText(md, file.name);
				} catch (err) {
					console.error("Markdown 渲染失败", err);
					alert("Markdown 渲染失败：" + (err && err.message ? err.message : err));
				}
				if (busy) busy.classList.remove("show");
				resetBtn();
			};

			requestAnimationFrame(function () {
				requestAnimationFrame(doRender);
			});
		};

		reader.onerror = function () {
			resetBtn();
			alert("读取文件失败：" + file.name);
		};

		if (btn) {
			btn.classList.add("busy");
			btn.textContent = "读取中…";
		}
		reader.readAsText(file, "utf-8");
	}

	/* ---- 已加载文档的状态 ---- */
	const loadedDoc = { pages: [], group: null };

	function clearLoadedDoc() {
		loadedDoc.pages.forEach(function (id) {
			const el = document.getElementById(id);
			if (el && el.parentNode) el.parentNode.removeChild(el);
			delete pages[id];
		});
		loadedDoc.pages = [];

		if (loadedDoc.group && loadedDoc.group.parentNode) {
			loadedDoc.group.parentNode.removeChild(loadedDoc.group);
		}
		loadedDoc.group = null;

		// 恢复内建教程的导航
		document.querySelectorAll(".nav-group[data-builtin]").forEach(function (g) {
			g.style.display = "";
		});
	}

	/** 按一级标题（# ）切分 Markdown
	 *
	 *  不在代码围栏内切、也不在容器指令块内切（否则会把 hero 这类块劈开）
	 */
	const MD_CONTAINERS = {
		hero: 1, toc: 1, figure: 1, quiz: 1, cards: 1,
		callout: 1, collapse: 1, nodes: 1,
	};

	function splitByH1(md) {
		const lines = md.split("\n");
		const out = [];
		let cur = null;
		let inFence = false;
		let depth = 0; // 容器指令嵌套深度

		const push = function (title, bodyLines) {
			out.push({ title: title, lines: bodyLines });
		};

		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			if (/^\s*```/.test(line)) inFence = !inFence;

			// 维护容器指令深度
			if (!inFence) {
				const open = /^\s*<!--\s*([a-zA-Z][\w-]*)[^>]*-->\s*$/.exec(line);
				const close = /^\s*<!--\s*\/\s*([a-zA-Z][\w-]*)\s*-->\s*$/.exec(line);
				if (close && MD_CONTAINERS[close[1]]) {
					depth = Math.max(0, depth - 1);
				} else if (open && MD_CONTAINERS[open[1]]) {
					depth++;
				}
			}

			const isH1 = !inFence && depth === 0 && /^#\s+(.+)$/.test(line);

			if (isH1) {
				const title = /^#\s+(.+)$/.exec(line)[1].trim();
				if (cur) push(cur.title, cur.lines);
				cur = { title: title, lines: [] };
				continue;
			}

			if (cur) {
				cur.lines.push(line);
			} else if (line.trim() && !/^---\s*$/.test(line)) {
				// 第一个 # 之前的内容 → 归到一个无标题段（通常是首页 hero 前的空行）
				cur = { title: "", lines: [line] };
			}
		}
		if (cur) push(cur.title, cur.lines);

		// 丢掉纯空白的无名段
		return out.filter(function (sec) {
			if (sec.title) return true;
			return sec.lines.join("").trim().length > 0;
		});
	}

	function slugId(s, fallback) {
		const cleaned = String(s || "")
			.replace(/<[^>]+>/g, "")
			.replace(/[^\w\u4e00-\u9fff-]/g, "")
			.slice(0, 28);
		// 统一加 md- 前缀，确保不会和内建章节 id 撞车
		return "md-" + (cleaned || fallback);
	}

	function renderMarkdownText(md, filename) {
		clearLoadedDoc();

		const baseName = String(filename || "本地文件").replace(/\.[^.]+$/, "");
		const sections = splitByH1(md);
		if (!sections.length) {
			alert("这个文件里没有找到任何 # 一级标题");
			return;
		}

		const content = document.getElementById("content");
		const sidebar = document.getElementById("sidebar");

		// 隐藏内建教程的导航组
		document.querySelectorAll(".nav-group").forEach(function (g) {
			if (!g.hasAttribute("data-loaded")) {
				g.setAttribute("data-builtin", "1");
				g.style.display = "none";
			}
		});

		// 新建「已加载文档」的导航组
		const group = document.createElement("div");
		group.className = "nav-group open";
		group.setAttribute("data-loaded", "1");

		const head = document.createElement("button");
		head.className = "nav-group-head";
		head.setAttribute("aria-expanded", "true");
		head.innerHTML =
			'<span class="chev">▸</span><span class="gn">MD</span>' +
			'<span class="gt">' + window.PiMD.esc(baseName) + "</span>";
		head.addEventListener("click", function () {
			const wasOpen = group.classList.contains("open");
			group.classList.toggle("open", !wasOpen);
		});
		group.appendChild(head);

		const items = document.createElement("div");
		items.className = "nav-group-items";
		group.appendChild(items);

		const usedIds = {};

		sections.forEach(function (sec, idx) {
			const secTitle = sec.title || (idx === 0 ? "首页" : "第 " + (idx + 1) + " 节");
			let pid = slugId(secTitle, "md-sec-" + (idx + 1));
			let n = 2;
			const base = pid;
			while (usedIds[pid] || (pages[pid] && pid !== base)) {
				pid = base + "-" + n;
				n++;
			}
			usedIds[pid] = true;

			const bodyMd = sec.lines.join("\n");
			let html;
			try {
				html = window.PiMD.render(bodyMd, { prefix: pid, pid: pid });
			} catch (err) {
				html = "<p>渲染出错：" + window.PiMD.esc(String(err && err.message ? err.message : err)) + "</p>";
			}

			const section = document.createElement("section");
			section.className = "page";
			section.id = pid;
			section.setAttribute("data-part", baseName);
			section.setAttribute("data-nav", pid);

			// 每页顶部放一条信息栏（只在第一页显示文件名）
			if (idx === 0) {
				section.innerHTML =
					'<div class="md-note"><strong>本地 Markdown</strong>' +
					'<span class="md-note-file">' + window.PiMD.esc(filename) + "</span>" +
					"<span>由浏览器实时渲染，文件不会上传到任何地方。</span>" +
					'<button type="button" class="md-back">← 返回教程</button></div>' +
					'<h2 id="' + pid + '" data-nav="' + pid + '">' + window.PiMD.esc(secTitle) + "</h2>" +
					html;
			} else {
				section.innerHTML =
					'<h2 id="' + pid + '" data-nav="' + pid + '">' + window.PiMD.esc(secTitle) + "</h2>" +
					html;
			}

			content.appendChild(section);
			pages[pid] = section;
			loadedDoc.pages.push(pid);

			// 侧栏项
			const a = document.createElement("a");
			a.className = "nav-item";
			a.href = "#" + pid;
			a.setAttribute("data-target", pid);
			a.innerHTML =
				'<span class="nn">' + (idx + 1) + '</span><span class="nt">' +
				window.PiMD.esc(secTitle) + "</span>";
			items.appendChild(a);

			// 页内交互
			section.querySelectorAll(".codeblock pre code").forEach(function (el) {
				const lang = normalizeLang(el.getAttribute("data-lang") || "text");
				if (lang !== "text" && lang !== "txt" && KEYWORDS[lang]) {
					el.innerHTML = highlight(el.textContent, lang);
				}
			});
			initCopy(section);
			initNodeGraphs(section);
		});

		sidebar.appendChild(group);
		loadedDoc.group = group;

		// 返回教程
		document.querySelectorAll(".md-back").forEach(function (b) {
			b.addEventListener("click", function () {
				clearLoadedDoc();
				const home = pages["home"] ? "home" : Object.keys(pages)[0];
				if (home) showPage(home);
			});
		});

		// 显示第一页
		if (loadedDoc.pages.length) showPage(loadedDoc.pages[0]);
	}

	function boot() {
		initPages();
		initHighlight();
		initCopy();
		initNodeGraphs();
		initSidebarGroups();
		initSearch();
		initSidebarToggle();
		initAnchors();
		initMarkdownLoader();

		// 初始页面：URL hash → 对应页，否则首页
		const hash = window.location.hash.slice(1);
		const startId = pages[hash] ? hash : pages["home"] ? "home" : Object.keys(pages)[0];
		if (startId) showPage(startId);

		window.addEventListener("hashchange", function () {
			const id = window.location.hash.slice(1);
			if (pages[id] && id !== currentPage) showPage(id);
		});
	}

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", boot);
	} else {
		boot();
	}
})();
