(() => {
  "use strict";

  const LETTERS = ["A", "B", "C", "D"];
  const STORAGE_KEY = "marx_quiz_state_v1";
  const QUESTIONS = window.MARX_QUESTIONS || [];
  const FLASHCARDS = window.MARX_FLASHCARDS || [];
  const MOCK_SUBJECTIVE = window.MARX_MOCK_SUBJECTIVE || { shortAnswers: [], materials: [], surveys: [] };
  const Q_MAP = new Map(QUESTIONS.map((q) => [q.id, q]));

  // 按顺序构建章节与专题索引
  const CHAPTERS = [];
  const chapterIdxMap = new Map();
  QUESTIONS.forEach((q) => {
    if (!chapterIdxMap.has(q.ch)) {
      const chObj = { name: q.ch, questions: [], stages: [], stageMap: new Map() };
      chapterIdxMap.set(q.ch, chObj);
      CHAPTERS.push(chObj);
    }
    const chObj = chapterIdxMap.get(q.ch);
    chObj.questions.push(q);
    if (!chObj.stageMap.has(q.tp)) {
      const stObj = {
        key: `${q.ch}::${q.tp}`,
        chapter: q.ch,
        topic: q.tp,
        questions: [],
      };
      chObj.stageMap.set(q.tp, stObj);
      chObj.stages.push(stObj);
    }
    chObj.stageMap.get(q.tp).questions.push(q);
  });

  // 持久化状态
  function defaultState() {
    return {
      answered: {},       // { [id]: { ok, choice, attempts, lastAt } }
      mistakes: {},       // { [id]: { count, lastChoice, lastAt } }
      starred: {},        // { [id]: true }
      stageRecords: {},   // { [stageKey]: { bestAcc, stars, cleared } }
      flashcardStatus: {}, // { [fcId]: 'hard' | 'fuzzy' | 'known' }
      examHistory: [],     // [{ at, typeLabel, totalScore, objScore, objMax, subjScore, subjMax, usedSec }]
      bestStreak: 0,
      autoRemoveMistake: true,
      theme: "light",
    };
  }

  let state = loadState();

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      return Object.assign(defaultState(), JSON.parse(raw));
    } catch {
      return defaultState();
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      console.warn("Save state failed:", e);
    }
  }

  // 当前会话状态
  let activeView = "home";
  let quiz = null;
  let lastLaunchSpec = null;
  let timerHandle = null;
  let bankPage = 1;
  const BANK_PAGE_SIZE = 20;

  // 随机闯关配置状态
  const randomCfg = {
    playstyle: "challenge", // 'challenge' | 'practice'
    count: 20,
    scope: "all",           // 'all' | 'unseen' | 'starred'
    chapters: new Set(CHAPTERS.map((c) => c.name)),
  };

  // 工具函数
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function formatTime(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
  }

  // 主题切换
  function applyTheme(theme) {
    state.theme = theme;
    document.documentElement.setAttribute("data-theme", theme);
    $("#theme-icon").textContent = theme === "dark" ? "☀" : "☾";
    saveState();
  }

  // 视图切换
  function switchView(viewName) {
    if (activeView === "quiz" && viewName !== "quiz") {
      stopTimer();
    }
    if (activeView === "exam-run" && viewName !== "exam-run") {
      stopExamTimer();
    }
    activeView = viewName;
    $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${viewName}`));
    $$(".nav-tab").forEach((t) => {
      const isExamSub = (viewName === "exam-run" || viewName === "exam-grade") && t.dataset.view === "exam-setup";
      t.classList.toggle("active", t.dataset.view === viewName || isExamSub);
    });

    if (viewName === "home") renderHome();
    else if (viewName === "random") renderRandomConfig();
    else if (viewName === "chapters") renderChapterMap();
    else if (viewName === "mistakes") renderMistakes();
    else if (viewName === "flashcards") renderFlashcards();
    else if (viewName === "exam-setup") renderExamSetup();
    else if (viewName === "bank") renderBank();

    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function updateGlobalBadges() {
    const mCount = Object.keys(state.mistakes).length;
    $("#nav-mistake-count").textContent = mCount;
    $("#hero-mistake-num").textContent = mCount;
    const fcKnown = FLASHCARDS.filter((c) => state.flashcardStatus[c.id] === "known").length;
    const fcEl = $("#home-fc-mastered");
    if (fcEl) fcEl.textContent = `${fcKnown}/${FLASHCARDS.length}`;
  }

  // ==================== 1. 首页总览渲染 ====================
  function renderHome() {
    updateGlobalBadges();
    const total = QUESTIONS.length;
    const answeredEntries = Object.values(state.answered);
    const done = answeredEntries.length;
    const okCount = answeredEntries.filter((x) => x.ok).length;
    const acc = done > 0 ? Math.round((okCount / done) * 100) : null;
    const masteryPct = Math.round((done / Math.max(total, 1)) * 100);

    $("#stat-done").textContent = done;
    $("#stat-accuracy").textContent = acc === null ? "--%" : `${acc}%`;
    $("#stat-mistakes").textContent = Object.keys(state.mistakes).length;
    $("#stat-best-streak").textContent = `${state.bestStreak} 题`;
    $("#home-mastery-pct").textContent = `${masteryPct}%`;

    const circumference = 2 * Math.PI * 58;
    $("#home-ring-fg").style.strokeDashoffset = String(circumference * (1 - masteryPct / 100));

    // 各章进度条
    const container = $("#home-chapter-bars");
    container.innerHTML = CHAPTERS.map((ch) => {
      const chTotal = ch.questions.length;
      let chDone = 0;
      let chOk = 0;
      let chErr = 0;
      ch.questions.forEach((q) => {
        if (state.answered[q.id]) {
          chDone++;
          if (state.answered[q.id].ok) chOk++;
        }
        if (state.mistakes[q.id]) chErr++;
      });
      const pct = Math.round((chDone / chTotal) * 100);
      const chAcc = chDone > 0 ? `${Math.round((chOk / chDone) * 100)}%` : "--";
      return `
        <div class="ch-bar-card" data-jump-ch="${escapeHtml(ch.name)}">
          <div class="ch-bar-top">
            <span>${escapeHtml(ch.name)}</span>
            <span class="ch-bar-meta">${chDone}/${chTotal}题 · 正确率 ${chAcc}${chErr > 0 ? ` · 错${chErr}` : ""}</span>
          </div>
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
        </div>
      `;
    }).join("");

    container.querySelectorAll(".ch-bar-card").forEach((card) => {
      card.addEventListener("click", () => switchView("chapters"));
    });
  }

  // ==================== 2. 随机闯关配置 ====================
  function getRandomPool() {
    let pool = QUESTIONS.filter((q) => randomCfg.chapters.has(q.ch));
    if (randomCfg.scope === "starred") {
      pool = pool.filter((q) => state.starred[q.id]);
    } else if (randomCfg.scope === "unseen") {
      const unseen = pool.filter((q) => !state.answered[q.id]);
      if (unseen.length > 0) pool = unseen;
    }
    return pool;
  }

  function renderRandomConfig() {
    const chGrid = $("#cfg-chapters");
    if (!chGrid.dataset.built) {
      chGrid.innerHTML = CHAPTERS.map((ch) => `
        <label class="ch-check">
          <input type="checkbox" value="${escapeHtml(ch.name)}" checked />
          <span>${escapeHtml(ch.name)} (${ch.questions.length}题)</span>
        </label>
      `).join("");
      chGrid.dataset.built = "1";
      chGrid.querySelectorAll("input").forEach((inp) => {
        inp.addEventListener("change", () => {
          if (inp.checked) randomCfg.chapters.add(inp.value);
          else randomCfg.chapters.delete(inp.value);
          updateRandomPoolInfo();
        });
      });
    }
    updateRandomPoolInfo();
  }

  function updateRandomPoolInfo() {
    const pool = getRandomPool();
    const effCount = Math.min(randomCfg.count, pool.length);
    $("#random-pool-info").textContent =
      pool.length === 0
        ? "当前筛选条件下暂无可用题目，请调整范围或勾选章节"
        : `当前题池可用：${pool.length} 题，本关将抽取 ${effCount} 题`;
    $("#btn-launch-random").disabled = pool.length === 0;
  }

  function launchRandomQuiz() {
    const pool = getRandomPool();
    if (pool.length === 0) {
      showToast("当前题池为空，请调整筛选条件");
      return;
    }
    const picked = shuffle(pool).slice(0, Math.min(randomCfg.count, pool.length));
    const isChallenge = randomCfg.playstyle === "challenge";
    startQuiz({
      mode: "random",
      modeLabel: isChallenge ? "随机极限闯关" : "随机自由练习",
      title: `随机抽取 ${picked.length} 题`,
      questions: picked,
      maxHearts: isChallenge ? 3 : 0,
      stageKey: null,
      launchFn: launchRandomQuiz,
    });
  }

  // ==================== 3. 章节闯关地图 ====================
  function renderChapterMap() {
    const wrap = $("#chapter-map-container");
    let globalStageNum = 0;

    wrap.innerHTML = CHAPTERS.map((ch, cIdx) => {
      const chCleared = ch.stages.filter((s) => state.stageRecords[s.key]?.cleared).length;
      const cardsHtml = ch.stages.map((st) => {
        globalStageNum++;
        const rec = state.stageRecords[st.key];
        const stars = rec ? rec.stars : 0;
        const starStr = "★".repeat(stars) + "☆".repeat(3 - stars);
        const bestText = rec ? `最高正确率 ${rec.bestAcc}%` : "尚未挑战";
        return `
          <div class="stage-card ${rec?.cleared ? "cleared" : ""}">
            <div class="stage-top">
              <span class="stage-badge">第 ${globalStageNum} 关 · ${st.questions.length}题</span>
              <span class="stage-stars" title="通关星级">${starStr}</span>
            </div>
            <div class="stage-name">${escapeHtml(st.topic)}</div>
            <div class="stage-meta">
              <span>${bestText}</span>
              <button class="btn btn-xs ${rec?.cleared ? "btn-outline" : "btn-primary"}" data-stage-key="${escapeHtml(st.key)}">
                ${rec?.cleared ? "重刷冲星" : "开始闯关"}
              </button>
            </div>
          </div>
        `;
      }).join("");

      return `
        <div class="chapter-block">
          <div class="chapter-block-head">
            <h2 class="chapter-block-title">${escapeHtml(ch.name)}（共 ${ch.questions.length} 题 · 已通关 ${chCleared}/${ch.stages.length} 关）</h2>
            <div class="chapter-block-actions">
              <button class="btn btn-sm btn-outline" data-ch-seq="${cIdx}">整章顺序刷</button>
              <button class="btn btn-sm btn-secondary" data-ch-rand="${cIdx}">整章乱序闯关</button>
            </div>
          </div>
          <div class="stages-grid">${cardsHtml}</div>
        </div>
      `;
    }).join("");

    // 绑定专题关卡点击
    wrap.querySelectorAll("[data-stage-key]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.stageKey;
        let targetStage = null;
        for (const ch of CHAPTERS) {
          if (ch.stageMap.has(key.split("::")[1]) && ch.name === key.split("::")[0]) {
            targetStage = ch.stageMap.get(key.split("::")[1]);
            break;
          }
        }
        if (!targetStage) return;
        const runStage = () => startQuiz({
          mode: "chapter",
          modeLabel: "章节专题闯关",
          title: `${targetStage.chapter} · ${targetStage.topic}`,
          questions: targetStage.questions.slice(),
          maxHearts: 0,
          stageKey: targetStage.key,
          launchFn: runStage,
        });
        runStage();
      });
    });

    // 绑定整章顺序/乱序
    wrap.querySelectorAll("[data-ch-seq]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ch = CHAPTERS[Number(btn.dataset.chSeq)];
        const run = () => startQuiz({
          mode: "chapter",
          modeLabel: "整章顺序刷题",
          title: ch.name,
          questions: ch.questions.slice(),
          maxHearts: 0,
          stageKey: null,
          launchFn: run,
        });
        run();
      });
    });
    wrap.querySelectorAll("[data-ch-rand]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ch = CHAPTERS[Number(btn.dataset.chRand)];
        const run = () => startQuiz({
          mode: "chapter",
          modeLabel: "整章乱序闯关",
          title: `${ch.name}（乱序）`,
          questions: shuffle(ch.questions),
          maxHearts: 3,
          stageKey: null,
          launchFn: run,
        });
        run();
      });
    });
  }

  // ==================== 4. 错题本与错题重做 ====================
  function initChapterSelects() {
    const opts = `<option value="all">全部章节</option>` +
      CHAPTERS.map((c) => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}</option>`).join("");
    $("#mistake-chapter-filter").innerHTML = opts;
    $("#bank-chapter-filter").innerHTML = opts;
  }

  function getFilteredMistakeItems() {
    const chVal = $("#mistake-chapter-filter").value;
    const sortVal = $("#mistake-sort").value;
    let list = Object.entries(state.mistakes)
      .map(([id, meta]) => ({ q: Q_MAP.get(Number(id)), meta }))
      .filter((x) => x.q && (chVal === "all" || x.q.ch === chVal));

    if (sortVal === "wrongDesc") list.sort((a, b) => b.meta.count - a.meta.count || b.meta.lastAt - a.meta.lastAt);
    else if (sortVal === "recent") list.sort((a, b) => b.meta.lastAt - a.meta.lastAt);
    else list.sort((a, b) => a.q.id - b.q.id);
    return list;
  }

  function renderMistakes() {
    updateGlobalBadges();
    $("#chk-auto-remove-mistake").checked = !!state.autoRemoveMistake;
    const list = getFilteredMistakeItems();
    const container = $("#mistakes-list-container");

    $("#btn-redo-filtered-mistakes").disabled = list.length === 0;
    $("#btn-redo-random-mistakes").disabled = Object.keys(state.mistakes).length === 0;

    if (list.length === 0) {
      const totalMistakes = Object.keys(state.mistakes).length;
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-emoji">${totalMistakes === 0 ? "🎉" : "🔍"}</div>
          <h3>${totalMistakes === 0 ? "错题本空空如也！" : "当前筛选章节暂无错题"}</h3>
          <p>${totalMistakes === 0 ? "去【随机闯关】或【章节闯关】开始刷题，答错的题目会自动汇总到这里方便集中消灭。" : "切换为“全部章节”即可查看其余错题。"}</p>
        </div>
      `;
      return;
    }

    container.innerHTML = list.map(({ q, meta }) => `
      <div class="mistake-item">
        <div class="mistake-head">
          <div class="mistake-tags">
            <span class="tag">#${String(q.id).padStart(4, "0")}</span>
            <span class="tag tag-blue">${escapeHtml(q.ch)}</span>
            <span class="tag tag-red">累计答错 ${meta.count} 次</span>
            ${meta.lastChoice != null ? `<span class="tag">上次误选：${LETTERS[meta.lastChoice]}</span>` : ""}
          </div>
          <div class="mistake-tags">
            <button class="btn btn-xs btn-outline" data-single-redo="${q.id}">单题重做</button>
            <button class="btn btn-xs btn-ghost danger-text" data-del-mistake="${q.id}">移出错题本</button>
          </div>
        </div>
        <div style="font-weight:700; margin-bottom:8px;">${escapeHtml(q.q)}</div>
        <div style="font-size:13.5px; color:var(--text-muted); margin-bottom:8px;">
          ${q.opts.map((o, idx) => `<div style="${idx === q.ans ? "color:var(--green);font-weight:700;" : ""}">${LETTERS[idx]}. ${escapeHtml(o)}</div>`).join("")}
        </div>
        <div style="font-size:13px; background:var(--surface-soft); padding:9px 12px; border-radius:8px;">
          <strong style="color:var(--green);">正确答案：${LETTERS[q.ans]}</strong> ｜ <strong style="color:var(--secondary);">考点：${escapeHtml(q.kp)}</strong><br/>
          <span>解析：${escapeHtml(q.exp)}</span>
        </div>
      </div>
    `).join("");

    container.querySelectorAll("[data-del-mistake]").forEach((btn) => {
      btn.addEventListener("click", () => {
        delete state.mistakes[btn.dataset.delMistake];
        saveState();
        showToast("已移出错题本");
        renderMistakes();
      });
    });

    container.querySelectorAll("[data-single-redo]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const q = Q_MAP.get(Number(btn.dataset.singleRedo));
        if (!q) return;
        startQuiz({
          mode: "mistakes",
          modeLabel: "错题重做",
          title: `单题精练 #${q.id}`,
          questions: [q],
          maxHearts: 0,
          stageKey: null,
          launchFn: () => switchView("mistakes"),
        });
      });
    });
  }

  // ==================== 5. 题库检索与收藏 ====================
  function renderBank() {
    const kw = $("#bank-search-input").value.trim().toLowerCase();
    const ch = $("#bank-chapter-filter").value;
    const onlyStar = $("#bank-only-starred").checked;

    const filtered = QUESTIONS.filter((q) => {
      if (ch !== "all" && q.ch !== ch) return false;
      if (onlyStar && !state.starred[q.id]) return false;
      if (!kw) return true;
      return (
        q.q.toLowerCase().includes(kw) ||
        q.kp.toLowerCase().includes(kw) ||
        q.exp.toLowerCase().includes(kw) ||
        q.opts.some((o) => o.toLowerCase().includes(kw))
      );
    });

    $("#bank-result-count").textContent = `共匹配 ${filtered.length} 题`;
    const totalPages = Math.max(1, Math.ceil(filtered.length / BANK_PAGE_SIZE));
    if (bankPage > totalPages) bankPage = totalPages;
    const slice = filtered.slice((bankPage - 1) * BANK_PAGE_SIZE, bankPage * BANK_PAGE_SIZE);

    const listEl = $("#bank-list");
    if (slice.length === 0) {
      listEl.innerHTML = `<div class="empty-state"><div class="empty-emoji">🔎</div><h3>未找到匹配题目</h3><p>试试更换关键词或取消收藏筛选。</p></div>`;
    } else {
      listEl.innerHTML = slice.map((q) => {
        const isStar = !!state.starred[q.id];
        return `
          <div class="bank-item">
            <div class="mistake-head">
              <div class="mistake-tags">
                <span class="tag">#${String(q.id).padStart(4, "0")}</span>
                <span class="tag tag-blue">${escapeHtml(q.ch)}</span>
                <span class="tag">${escapeHtml(q.kp)}</span>
              </div>
              <button class="icon-pill ${isStar ? "starred" : ""}" data-bank-star="${q.id}">${isStar ? "★ 已收藏" : "☆ 收藏"}</button>
            </div>
            <div style="font-weight:700; margin-bottom:8px;">${escapeHtml(q.q)}</div>
            <div style="font-size:13.5px; color:var(--text-muted); margin-bottom:8px;">
              ${q.opts.map((o, idx) => `<div style="${idx === q.ans ? "color:var(--green);font-weight:700;" : ""}">${LETTERS[idx]}. ${escapeHtml(o)}</div>`).join("")}
            </div>
            <div style="font-size:13px; background:var(--surface-soft); padding:8px 12px; border-radius:8px;">
              <strong style="color:var(--green);">答案：${LETTERS[q.ans]}</strong> ｜ ${escapeHtml(q.exp)}
            </div>
          </div>
        `;
      }).join("");

      listEl.querySelectorAll("[data-bank-star]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = Number(btn.dataset.bankStar);
          if (state.starred[id]) delete state.starred[id];
          else state.starred[id] = true;
          saveState();
          renderBank();
        });
      });
    }

    const pg = $("#bank-pagination");
    pg.innerHTML = `
      <button class="btn btn-sm btn-outline" id="pg-prev" ${bankPage <= 1 ? "disabled" : ""}>上一页</button>
      <span class="search-count">第 ${bankPage} / ${totalPages} 页</span>
      <button class="btn btn-sm btn-outline" id="pg-next" ${bankPage >= totalPages ? "disabled" : ""}>下一页</button>
    `;
    $("#pg-prev")?.addEventListener("click", () => { bankPage--; renderBank(); window.scrollTo({ top: 0, behavior: "smooth" }); });
    $("#pg-next")?.addEventListener("click", () => { bankPage++; renderBank(); window.scrollTo({ top: 0, behavior: "smooth" }); });
  }

  // ==================== 6. 核心答题闯关引擎 ====================
  function startQuiz(spec) {
    lastLaunchSpec = spec;
    quiz = {
      mode: spec.mode,
      modeLabel: spec.modeLabel,
      title: spec.title,
      questions: spec.questions,
      maxHearts: spec.maxHearts || 0,
      hearts: spec.maxHearts || 0,
      stageKey: spec.stageKey || null,
      idx: 0,
      records: {}, // { [idx]: { choice, ok } }
      streak: 0,
      maxStreak: 0,
      elapsed: 0,
      studyMode: false,
      failedByHearts: false,
    };

    $("#chk-study-mode").checked = false;
    $("#quiz-mode-badge").textContent = quiz.modeLabel;
    $("#quiz-title-text").textContent = quiz.title;
    $("#hud-hearts").style.display = quiz.maxHearts > 0 ? "inline-flex" : "none";

    switchView("quiz");
    startTimer();
    renderQuestion();
    renderSheet();
  }

  function startTimer() {
    stopTimer();
    $("#hud-timer").textContent = "⏱ 00:00";
    timerHandle = setInterval(() => {
      if (!quiz) return;
      quiz.elapsed++;
      $("#hud-timer").textContent = `⏱ ${formatTime(quiz.elapsed)}`;
    }, 1000);
  }

  function stopTimer() {
    if (timerHandle) {
      clearInterval(timerHandle);
      timerHandle = null;
    }
  }

  function renderHud() {
    if (!quiz) return;
    if (quiz.maxHearts > 0) {
      $("#hud-hearts").textContent = "❤️".repeat(quiz.hearts) + "🖤".repeat(quiz.maxHearts - quiz.hearts);
    }
    $("#hud-streak").textContent = `🔥 连胜 ${quiz.streak}`;
    const doneCount = Object.keys(quiz.records).length;
    const pct = Math.round((doneCount / Math.max(quiz.questions.length, 1)) * 100);
    $("#quiz-progress-fill").style.width = `${pct}%`;

    let ok = 0, err = 0;
    Object.values(quiz.records).forEach((r) => (r.ok ? ok++ : err++));
    $("#sidebar-stats").textContent = `对 ${ok} · 错 ${err}`;
  }

  function renderQuestion() {
    if (!quiz) return;
    const q = quiz.questions[quiz.idx];
    const rec = quiz.records[quiz.idx];
    const total = quiz.questions.length;

    $("#q-counter").textContent = `${quiz.idx + 1} / ${total}`;
    $("#q-id-tag").textContent = `#${String(q.id).padStart(4, "0")}`;
    $("#q-chapter-tag").textContent = q.ch;
    $("#q-stem").textContent = q.q;

    const isStar = !!state.starred[q.id];
    const starBtn = $("#btn-star-q");
    starBtn.textContent = isStar ? "★ 已收藏" : "☆ 收藏";
    starBtn.classList.toggle("starred", isStar);

    // 渲染选项
    const optWrap = $("#q-options");
    optWrap.innerHTML = q.opts.map((optText, i) => {
      let cls = "opt-btn";
      if (rec) {
        if (i === q.ans) cls += " correct";
        else if (i === rec.choice && !rec.ok) cls += " wrong";
      } else if (quiz.studyMode && i === q.ans) {
        cls += " correct";
      }
      return `
        <button class="${cls}" data-opt="${i}" ${rec ? "disabled" : ""}>
          <span class="opt-letter">${LETTERS[i]}</span>
          <span>${escapeHtml(optText)}</span>
        </button>
      `;
    }).join("");

    optWrap.querySelectorAll(".opt-btn").forEach((btn) => {
      btn.addEventListener("click", () => handleAnswer(Number(btn.dataset.opt)));
    });

    // 渲染解析区
    const expBox = $("#q-explanation");
    const rmInlineBtn = $("#btn-remove-mistake-inline");
    if (rec || quiz.studyMode) {
      expBox.classList.remove("hidden", "is-correct", "is-wrong");
      if (rec) {
        expBox.classList.add(rec.ok ? "is-correct" : "is-wrong");
        $("#exp-verdict").textContent = rec.ok
          ? `✓ 回答正确（正确答案：${LETTERS[q.ans]}）`
          : `✗ 回答错误（你选 ${LETTERS[rec.choice]}，正确答案：${LETTERS[q.ans]}）`;
      } else {
        expBox.classList.add("is-correct");
        $("#exp-verdict").textContent = `📖 背题模式 · 正确答案：${LETTERS[q.ans]}`;
      }
      $("#exp-kp").textContent = `考点：${q.kp}`;
      $("#exp-body").textContent = q.exp;

      // 如果该题仍在错题本中，显示一键移出按钮
      if (state.mistakes[q.id]) {
        rmInlineBtn.classList.remove("hidden");
      } else {
        rmInlineBtn.classList.add("hidden");
      }
    } else {
      expBox.classList.add("hidden");
    }

    $("#btn-prev-q").disabled = quiz.idx === 0;
    $("#btn-next-q").textContent = quiz.idx === total - 1 ? "完成并结算 →" : "下一题 →";
    renderHud();
    updateSheetActive();
  }

  function handleAnswer(choiceIdx) {
    if (!quiz || quiz.records[quiz.idx]) return;
    const q = quiz.questions[quiz.idx];
    const isOk = choiceIdx === q.ans;
    const now = Date.now();

    quiz.records[quiz.idx] = { choice: choiceIdx, ok: isOk };

    // 更新全局持久化数据
    const prevAns = state.answered[q.id];
    state.answered[q.id] = {
      ok: isOk,
      choice: choiceIdx,
      attempts: (prevAns?.attempts || 0) + 1,
      lastAt: now,
    };

    if (isOk) {
      quiz.streak++;
      if (quiz.streak > quiz.maxStreak) quiz.maxStreak = quiz.streak;
      if (quiz.streak > state.bestStreak) state.bestStreak = quiz.streak;

      // 错题重做模式：自动移出
      if (quiz.mode === "mistakes" && state.autoRemoveMistake && state.mistakes[q.id]) {
        delete state.mistakes[q.id];
        showToast("✓ 答对了！已自动从错题本移出");
      }
    } else {
      quiz.streak = 0;
      const prevM = state.mistakes[q.id];
      state.mistakes[q.id] = {
        count: (prevM?.count || 0) + 1,
        lastChoice: choiceIdx,
        lastAt: now,
      };
      if (quiz.maxHearts > 0) {
        quiz.hearts = Math.max(0, quiz.hearts - 1);
      }
    }

    saveState();
    updateGlobalBadges();
    renderQuestion();
    renderSheet();

    // 极限闯关生命值归零检测
    if (quiz.maxHearts > 0 && quiz.hearts === 0) {
      quiz.failedByHearts = true;
      showToast("💔 生命值已耗尽，正在结算本关战绩...");
      setTimeout(() => {
        if (activeView === "quiz" && quiz && quiz.failedByHearts) {
          finishQuiz();
        }
      }, 1100);
    }
  }

  function renderSheet() {
    if (!quiz) return;
    const grid = $("#quiz-sheet-grid");
    grid.innerHTML = quiz.questions.map((_, i) => {
      const r = quiz.records[i];
      let cls = "sheet-cell";
      if (i === quiz.idx) cls += " current";
      if (r) cls += r.ok ? " ok" : " err";
      return `<button class="${cls}" data-goto-idx="${i}">${i + 1}</button>`;
    }).join("");

    grid.querySelectorAll(".sheet-cell").forEach((btn) => {
      btn.addEventListener("click", () => {
        quiz.idx = Number(btn.dataset.gotoIdx);
        renderQuestion();
      });
    });
  }

  function updateSheetActive() {
    $$("#quiz-sheet-grid .sheet-cell").forEach((el, i) => {
      el.classList.toggle("current", i === quiz.idx);
    });
  }

  function finishQuiz() {
    if (!quiz) return;
    stopTimer();
    const total = quiz.questions.length;
    let ok = 0;
    const wrongQuestions = [];

    quiz.questions.forEach((q, i) => {
      const r = quiz.records[i];
      if (r && r.ok) ok++;
      else if (r && !r.ok) wrongQuestions.push({ q, choice: r.choice });
    });

    const answeredCount = Object.keys(quiz.records).length;
    const acc = total > 0 ? Math.round((ok / total) * 100) : 0;
    const cleared = !quiz.failedByHearts && acc >= 60;
    let stars = 0;
    if (cleared) {
      stars = acc === 100 ? 3 : acc >= 85 ? 2 : 1;
    }

    // 记录章节关卡星级
    if (quiz.stageKey) {
      const prev = state.stageRecords[quiz.stageKey];
      state.stageRecords[quiz.stageKey] = {
        bestAcc: Math.max(prev?.bestAcc || 0, acc),
        stars: Math.max(prev?.stars || 0, stars),
        cleared: (prev?.cleared || false) || cleared,
      };
      saveState();
    }

    // 渲染结算界面
    $("#result-badge").textContent = quiz.failedByHearts ? "💔" : cleared ? "🏆" : "📝";
    $("#result-heading").textContent = quiz.failedByHearts
      ? "生命值耗尽 · 闯关中止"
      : cleared
      ? "恭喜通关！"
      : "继续加油，再试一次！";
    $("#result-stars").textContent = "★".repeat(stars) + "☆".repeat(3 - stars);
    $("#result-sub").textContent = `${quiz.modeLabel} · ${quiz.title}（已作答 ${answeredCount}/${total} 题）`;

    $("#res-accuracy").textContent = `${acc}%`;
    $("#res-correct").textContent = `${ok} / ${total}`;
    $("#res-streak").textContent = `${quiz.maxStreak} 题`;
    $("#res-time").textContent = formatTime(quiz.elapsed);

    const redoBtn = $("#btn-res-redo-wrong");
    const reviewWrap = $("#result-wrong-review");
    if (wrongQuestions.length > 0) {
      redoBtn.classList.remove("hidden");
      $("#res-wrong-cnt").textContent = wrongQuestions.length;
      redoBtn.onclick = () => {
        const wqs = wrongQuestions.map((x) => x.q);
        startQuiz({
          mode: "mistakes",
          modeLabel: "本关错题重做",
          title: `复盘 ${wqs.length} 道错题`,
          questions: wqs,
          maxHearts: 0,
          stageKey: null,
          launchFn: lastLaunchSpec?.launchFn,
        });
      };

      reviewWrap.classList.remove("hidden");
      $("#result-wrong-list").innerHTML = wrongQuestions.map(({ q, choice }) => `
        <div class="mistake-item" style="margin-bottom:10px;">
          <div style="font-weight:700; margin-bottom:6px;">#${q.id} ${escapeHtml(q.q)}</div>
          <div style="font-size:13px; color:var(--red); margin-bottom:4px;">你的选择：${LETTERS[choice]}. ${escapeHtml(q.opts[choice])}</div>
          <div style="font-size:13px; color:var(--green); font-weight:700; margin-bottom:6px;">正确答案：${LETTERS[q.ans]}. ${escapeHtml(q.opts[q.ans])}</div>
          <div style="font-size:13px; color:var(--text-muted);">解析：${escapeHtml(q.exp)}</div>
        </div>
      `).join("");
    } else {
      redoBtn.classList.add("hidden");
      reviewWrap.classList.add("hidden");
    }

    switchView("result");
  }

  // ==================== 7. 事件绑定与初始化 ====================
  function bindEvents() {
    // 顶部导航
    $("#btn-go-home").addEventListener("click", () => switchView("home"));
    $$(".nav-tab").forEach((tab) => {
      tab.addEventListener("click", () => switchView(tab.dataset.view));
    });
    $("#btn-theme-toggle").addEventListener("click", () => {
      applyTheme(state.theme === "dark" ? "light" : "dark");
    });

    // 首页快捷按钮
    $("#hero-start-random").addEventListener("click", () => switchView("random"));
    $("#hero-start-chapters").addEventListener("click", () => switchView("chapters"));
    $("#hero-start-mistakes").addEventListener("click", () => switchView("mistakes"));
    $$(".mode-card").forEach((card) => {
      card.addEventListener("click", () => switchView(card.dataset.goto));
    });

    // 导出 / 导入 / 清空进度
    $("#btn-export-progress").addEventListener("click", () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `马原千题复习进度_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast("学习进度已导出");
    });

    $("#btn-import-progress").addEventListener("click", () => $("#import-file-input").click());
    $("#import-file-input").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          state = Object.assign(defaultState(), parsed);
          saveState();
          applyTheme(state.theme);
          renderHome();
          showToast("学习进度导入成功！");
        } catch {
          showToast("导入失败：文件格式不正确");
        }
      };
      reader.readAsText(file);
      e.target.value = "";
    });

    $("#btn-reset-progress").addEventListener("click", () => {
      if (!confirm("确定要清空所有刷题记录、星级与错题本吗？此操作不可撤销。")) return;
      const keepTheme = state.theme;
      state = defaultState();
      state.theme = keepTheme;
      saveState();
      renderHome();
      showToast("所有记录已重置");
    });

    // 随机闯关配置按钮
    $$("#cfg-playstyle .pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        $$("#cfg-playstyle .pill").forEach((x) => x.classList.remove("active"));
        btn.classList.add("active");
        randomCfg.playstyle = btn.dataset.val;
      });
    });
    $$("#cfg-count .chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        $$("#cfg-count .chip").forEach((x) => x.classList.remove("active"));
        btn.classList.add("active");
        randomCfg.count = Number(btn.dataset.val);
        updateRandomPoolInfo();
      });
    });
    $$("#cfg-scope .chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        $$("#cfg-scope .chip").forEach((x) => x.classList.remove("active"));
        btn.classList.add("active");
        randomCfg.scope = btn.dataset.val;
        updateRandomPoolInfo();
      });
    });
    $("#btn-launch-random").addEventListener("click", launchRandomQuiz);

    // 错题本控制
    $("#mistake-chapter-filter").addEventListener("change", renderMistakes);
    $("#mistake-sort").addEventListener("change", renderMistakes);
    $("#chk-auto-remove-mistake").addEventListener("change", (e) => {
      state.autoRemoveMistake = e.target.checked;
      saveState();
    });
    $("#btn-redo-filtered-mistakes").addEventListener("click", () => {
      const qs = getFilteredMistakeItems().map((x) => x.q);
      if (qs.length === 0) return;
      const run = () => startQuiz({
        mode: "mistakes",
        modeLabel: "错题重做",
        title: `消灭筛选错题（${qs.length}题）`,
        questions: qs,
        maxHearts: 0,
        stageKey: null,
        launchFn: run,
      });
      run();
    });
    $("#btn-redo-random-mistakes").addEventListener("click", () => {
      const allM = Object.keys(state.mistakes).map((id) => Q_MAP.get(Number(id))).filter(Boolean);
      if (allM.length === 0) return;
      const picked = shuffle(allM).slice(0, Math.min(20, allM.length));
      const run = () => startQuiz({
        mode: "mistakes",
        modeLabel: "随机错题重做",
        title: `随机抽取 ${picked.length} 道错题`,
        questions: picked,
        maxHearts: 0,
        stageKey: null,
        launchFn: run,
      });
      run();
    });

    // 题库检索
    let searchTimer = null;
    $("#bank-search-input").addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { bankPage = 1; renderBank(); }, 180);
    });
    $("#bank-chapter-filter").addEventListener("change", () => { bankPage = 1; renderBank(); });
    $("#bank-only-starred").addEventListener("change", () => { bankPage = 1; renderBank(); });

    // 答题工作台控制
    $("#btn-exit-quiz").addEventListener("click", () => {
      stopTimer();
      const target = quiz?.mode === "chapter" ? "chapters" : quiz?.mode === "mistakes" ? "mistakes" : "home";
      switchView(target);
    });
    $("#chk-study-mode").addEventListener("change", (e) => {
      if (!quiz) return;
      quiz.studyMode = e.target.checked;
      renderQuestion();
    });
    $("#btn-star-q").addEventListener("click", () => {
      if (!quiz) return;
      const q = quiz.questions[quiz.idx];
      if (state.starred[q.id]) {
        delete state.starred[q.id];
        showToast("已取消收藏");
      } else {
        state.starred[q.id] = true;
        showToast("★ 已加入收藏夹");
      }
      saveState();
      renderQuestion();
    });
    $("#btn-remove-mistake-inline").addEventListener("click", () => {
      if (!quiz) return;
      const q = quiz.questions[quiz.idx];
      delete state.mistakes[q.id];
      saveState();
      updateGlobalBadges();
      showToast("✓ 已移出错题本");
      renderQuestion();
    });
    $("#btn-prev-q").addEventListener("click", () => {
      if (quiz && quiz.idx > 0) {
        quiz.idx--;
        renderQuestion();
      }
    });
    $("#btn-next-q").addEventListener("click", () => {
      if (!quiz) return;
      if (quiz.idx < quiz.questions.length - 1) {
        quiz.idx++;
        renderQuestion();
      } else {
        finishQuiz();
      }
    });
    $("#btn-finish-quiz").addEventListener("click", finishQuiz);

    // 结算页控制
    $("#btn-res-retry").addEventListener("click", () => {
      if (lastLaunchSpec && typeof lastLaunchSpec.launchFn === "function") {
        lastLaunchSpec.launchFn();
      } else {
        switchView("random");
      }
    });
    $("#btn-res-home").addEventListener("click", () => switchView("home"));

    // 首页新增快捷入口
    $("#hero-start-flashcards")?.addEventListener("click", () => switchView("flashcards"));
    $("#hero-start-exam")?.addEventListener("click", () => switchView("exam-setup"));

    // 绑定背诵卡片与模拟考事件
    bindFlashcardEvents();
    bindExamEvents();

    // 键盘快捷键（答题页 & 翻卡页生效）
    document.addEventListener("keydown", (e) => {
      if (e.target && ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) return;

      if (activeView === "quiz" && quiz) {
        const key = e.key.toLowerCase();
        const mapChoice = { a: 0, b: 1, c: 2, d: 3, "1": 0, "2": 1, "3": 2, "4": 3 };
        if (key in mapChoice) {
          e.preventDefault();
          handleAnswer(mapChoice[key]);
        } else if (key === "enter" || key === "arrowright") {
          e.preventDefault();
          $("#btn-next-q").click();
        } else if (key === "arrowleft") {
          e.preventDefault();
          $("#btn-prev-q").click();
        } else if (key === "s") {
          e.preventDefault();
          $("#btn-star-q").click();
        }
      } else if (activeView === "flashcards" && !fcState.listMode && fcState.deck.length > 0) {
        if (e.code === "Space") {
          e.preventDefault();
          $("#btn-fc-flip").click();
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          $("#btn-fc-next").click();
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          $("#btn-fc-prev").click();
        } else if (fcState.flipped && ["1", "2", "3"].includes(e.key)) {
          e.preventDefault();
          const mapRate = { "1": "hard", "2": "fuzzy", "3": "known" };
          rateCurrentFlashcard(mapRate[e.key]);
        }
      }
    });
  }

  // ==================== 8. 简答 / 材料分析背诵卡片引擎 ====================
  const fcState = {
    deck: FLASHCARDS.slice(),
    idx: 0,
    flipped: false,
    showHint: false,
    listMode: false,
  };

  function initFlashcardSelect() {
    const chs = Array.from(new Set(FLASHCARDS.map((c) => c.ch)));
    $("#fc-chapter-filter").innerHTML =
      `<option value="all">全部章节与专题</option>` +
      chs.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");
  }

  function rebuildFlashcardDeck(keepOrder = false) {
    const chVal = $("#fc-chapter-filter").value;
    const typeVal = $("#fc-type-filter").value;
    const onlyUn = $("#fc-only-unmastered").checked;

    let filtered = FLASHCARDS.filter((c) => {
      if (chVal !== "all" && c.ch !== chVal) return false;
      if (typeVal !== "all" && c.type !== typeVal) return false;
      if (onlyUn && state.flashcardStatus[c.id] === "known") return false;
      return true;
    });

    fcState.deck = keepOrder ? filtered : filtered;
    if (fcState.idx >= fcState.deck.length) fcState.idx = Math.max(0, fcState.deck.length - 1);
    fcState.flipped = false;
    fcState.showHint = false;
  }

  function renderFlashcardStats() {
    let known = 0, fuzzy = 0, todo = 0;
    FLASHCARDS.forEach((c) => {
      const st = state.flashcardStatus[c.id];
      if (st === "known") known++;
      else if (st === "fuzzy") fuzzy++;
      else todo++;
    });
    $("#fc-cnt-known").textContent = known;
    $("#fc-cnt-fuzzy").textContent = fuzzy;
    $("#fc-cnt-todo").textContent = todo;
    $("#fc-progress-fill").style.width = `${Math.round((known / Math.max(FLASHCARDS.length, 1)) * 100)}%`;
    updateGlobalBadges();
  }

  function renderFlashcards(skipRebuild = false) {
    if (!skipRebuild) rebuildFlashcardDeck(true);
    renderFlashcardStats();

    $("#fc-stage-wrap").classList.toggle("hidden", fcState.listMode);
    $("#fc-list-wrap").classList.toggle("hidden", !fcState.listMode);
    $("#btn-fc-toggle-layout").textContent = fcState.listMode ? "🎴 切换翻卡背诵" : "📋 切换列表速览";

    if (fcState.listMode) {
      renderFlashcardList();
      return;
    }

    const shell = $("#fc-card-shell");
    const emptyEl = $("#fc-empty-state");
    if (fcState.deck.length === 0) {
      shell.classList.add("hidden");
      emptyEl.classList.remove("hidden");
      return;
    }
    shell.classList.remove("hidden");
    emptyEl.classList.add("hidden");
    const card = fcState.deck[fcState.idx];
    const st = state.flashcardStatus[card.id];
    const stText = st === "known" ? "🟢 已背熟" : st === "fuzzy" ? "🟡 有点模糊" : st === "hard" ? "🔴 待重点重背" : "待背诵";

    $("#fc-card-ch").textContent = card.ch;
    $("#fc-card-type").textContent = card.type;
    $("#fc-card-page").textContent = `教材 ${card.page}`;
    $("#fc-card-status").textContent = stText;
    $("#fc-counter").textContent = `${fcState.idx + 1} / ${fcState.deck.length}`;
    $("#fc-question").textContent = card.title;

    $("#fc-hint-text").textContent = `记忆关键词：${card.hint}`;
    $("#fc-hint-text").classList.toggle("hidden", !fcState.showHint);
    $("#btn-fc-show-hint").textContent = fcState.showHint ? "💡 隐藏关键词提示" : "💡 显示记忆关键词提示";

    $("#fc-answer-lines").innerHTML = card.answer.map((ln) => `<p>${escapeHtml(ln)}</p>`).join("");
    $("#fc-tip-box").textContent = `📌 踩分策略：${card.tip}`;

    $("#fc-answer-panel").classList.toggle("hidden", !fcState.flipped);
    $("#fc-rate-bar").classList.toggle("hidden", !fcState.flipped);
    $("#btn-fc-flip").textContent = fcState.flipped ? "🔼 收起答案，重新回忆" : "🔄 翻转查看答案（快捷键 Space）";
    $("#btn-fc-prev").disabled = fcState.idx === 0;
    $("#btn-fc-next").disabled = fcState.idx >= fcState.deck.length - 1;
  }

  function renderFlashcardList() {
    const wrap = $("#fc-list-container");
    if (fcState.deck.length === 0) {
      wrap.innerHTML = `<div class="empty-state"><div class="empty-emoji">🎓</div><h3>当前筛选条件下没有未背熟卡片</h3></div>`;
      return;
    }
    wrap.innerHTML = fcState.deck.map((c, idx) => {
      const st = state.flashcardStatus[c.id];
      const badge = st === "known" ? `<span class="tag tag-green">已背熟</span>` : st === "fuzzy" ? `<span class="tag">有点模糊</span>` : `<span class="tag tag-red">待背诵</span>`;
      return `
        <details class="mistake-item fc-details-item">
          <summary style="cursor:pointer; font-weight:700; list-style:none;">
            <div class="mistake-head" style="margin-bottom:4px;">
              <div class="mistake-tags">
                <span class="tag tag-blue">${escapeHtml(c.ch)}</span>
                <span class="tag">${escapeHtml(c.type)}</span>
                <span class="tag">${escapeHtml(c.page)}</span>
                ${badge}
              </div>
              <span style="font-size:12px; color:var(--primary);">点击展开/收起答案 ▾</span>
            </div>
            <div>${idx + 1}. ${escapeHtml(c.title)}</div>
          </summary>
          <div style="margin-top:12px; padding-top:10px; border-top:1px dashed var(--border);">
            <div style="font-size:13px; color:var(--amber); font-weight:600; margin-bottom:8px;">💡 关键词：${escapeHtml(c.hint)}</div>
            <div class="fc-answer-lines">${c.answer.map((ln) => `<p>${escapeHtml(ln)}</p>`).join("")}</div>
            <div class="fc-tip-box">📌 ${escapeHtml(c.tip)}</div>
          </div>
        </details>
      `;
    }).join("");
  }

  function rateCurrentFlashcard(level) {
    if (fcState.deck.length === 0) return;
    const card = fcState.deck[fcState.idx];
    state.flashcardStatus[card.id] = level;
    saveState();

    const labelMap = { hard: "已标记「没记住」，稍后重点复盘", fuzzy: "已标记「有点模糊」", known: "太棒了！已标记「已背熟」" };
    showToast(labelMap[level]);

    const onlyUn = $("#fc-only-unmastered").checked;
    if (onlyUn && level === "known") {
      fcState.deck.splice(fcState.idx, 1);
      if (fcState.idx >= fcState.deck.length) fcState.idx = Math.max(0, fcState.deck.length - 1);
    } else if (fcState.idx < fcState.deck.length - 1) {
      fcState.idx++;
    }
    fcState.flipped = false;
    fcState.showHint = false;
    if (fcState.deck.length === 0) {
      // 自动切回全部卡片提示
      $("#fc-only-unmastered").checked = false;
      showToast("🎉 当前未背熟卡片已全部清空！");
      renderFlashcards(false);
    } else {
      renderFlashcards(true);
    }
  }

  function bindFlashcardEvents() {
    initFlashcardSelect();
    $("#fc-chapter-filter").addEventListener("change", () => { fcState.idx = 0; renderFlashcards(false); });
    $("#fc-type-filter").addEventListener("change", () => { fcState.idx = 0; renderFlashcards(false); });
    $("#fc-only-unmastered").addEventListener("change", () => {
      fcState.idx = 0;
      rebuildFlashcardDeck(true);
      if (fcState.deck.length === 0) {
        showToast("当前筛选下全部卡片均已背熟！");
        $("#fc-only-unmastered").checked = false;
        rebuildFlashcardDeck(true);
      }
      renderFlashcards(true);
    });
    $("#btn-fc-shuffle").addEventListener("click", () => {
      fcState.deck = shuffle(fcState.deck);
      fcState.idx = 0;
      fcState.flipped = false;
      fcState.showHint = false;
      showToast("卡片顺序已随机洗牌");
      renderFlashcards(true);
    });
    $("#btn-fc-toggle-layout").addEventListener("click", () => {
      fcState.listMode = !fcState.listMode;
      renderFlashcards(true);
    });
    $("#btn-fc-show-hint").addEventListener("click", () => {
      fcState.showHint = !fcState.showHint;
      renderFlashcards(true);
    });
    $("#btn-fc-flip").addEventListener("click", () => {
      fcState.flipped = !fcState.flipped;
      renderFlashcards(true);
    });
    $$("#fc-rate-bar [data-rate]").forEach((btn) => {
      btn.addEventListener("click", () => rateCurrentFlashcard(btn.dataset.rate));
    });
    $("#btn-fc-prev").addEventListener("click", () => {
      if (fcState.idx > 0) {
        fcState.idx--;
        fcState.flipped = false;
        fcState.showHint = false;
        renderFlashcards(true);
      }
    });
    $("#btn-fc-next").addEventListener("click", () => {
      if (fcState.idx < fcState.deck.length - 1) {
        fcState.idx++;
        fcState.flipped = false;
        fcState.showHint = false;
        renderFlashcards(true);
      }
    });
    $("#btn-fc-expand-all").addEventListener("click", () => {
      $$("#fc-list-container details").forEach((d) => (d.open = true));
    });
    $("#btn-fc-collapse-all").addEventListener("click", () => {
      $$("#fc-list-container details").forEach((d) => (d.open = false));
    });
  }

  // ==================== 9. 全真模拟考试倒计时组卷引擎 ====================
  const examCfg = {
    type: "full",   // 'full' | 'objective'
    minutes: 120,
  };
  let exam = null;
  let examTimerHandle = null;

  function stopExamTimer() {
    if (examTimerHandle) {
      clearInterval(examTimerHandle);
      examTimerHandle = null;
    }
  }

  function renderExamSetup() {
    const bp = $("#exam-blueprint-box");
    if (examCfg.type === "full") {
      bp.innerHTML = `
        <div class="bp-item"><strong>一、单项选择题（20分）</strong><span>20题 × 1分 · 按8章权重抽题 · 自动判分</span></div>
        <div class="bp-item"><strong>二、简答题（20分）</strong><span>2题 × 10分 · 考纲一级知识点 · 采分自评</span></div>
        <div class="bp-item"><strong>三、材料分析题（40分）</strong><span>2题 × 20分 · 情景材料+双问 · 采分自评</span></div>
        <div class="bp-item"><strong>四、随堂调研题（20分）</strong><span>1题 × 20分 · 青年热点调研 · 框架自评</span></div>
      `;
    } else {
      bp.innerHTML = `
        <div class="bp-item"><strong>全卷单选题（100分）</strong><span>50题 × 2分 · 按8大章节考纲权重分层抽题</span></div>
        <div class="bp-item"><strong>闭卷倒计时仿真</strong><span>答题期屏蔽解析，支持标旗复查与交卷秒出精准分数</span></div>
        <div class="bp-item"><strong>错题自动联动</strong><span>本卷所有答错单选自动收录至错题本，方便考后清零</span></div>
      `;
    }

    const histWrap = $("#exam-history-list");
    const hist = state.examHistory || [];
    if (hist.length === 0) {
      histWrap.innerHTML = `<div class="empty-state"><div class="empty-emoji">📝</div><h3>暂无模拟考试记录</h3><p>点击上方“生成新试卷并开始计时”完成第一次全真闭卷自测吧！</p></div>`;
    } else {
      histWrap.innerHTML = hist.slice().reverse().map((h) => {
        const dt = new Date(h.at).toLocaleString("zh-CN", { hour12: false });
        const rankCls = h.totalScore >= 85 ? "tag-green" : h.totalScore >= 60 ? "tag-blue" : "tag-red";
        const rankTxt = h.totalScore >= 90 ? "优秀" : h.totalScore >= 80 ? "良好" : h.totalScore >= 60 ? "及格" : "待加强";
        return `
          <div class="mistake-item">
            <div class="mistake-head" style="margin-bottom:0;">
              <div class="mistake-tags">
                <span class="tag tag-blue">${escapeHtml(h.typeLabel)}</span>
                <span class="tag ${rankCls}">总分 ${h.totalScore} / 100（${rankTxt}）</span>
                <span class="tag">客观 ${h.objScore}/${h.objMax}</span>
                ${h.subjMax > 0 ? `<span class="tag">主观自评 ${h.subjScore}/${h.subjMax}</span>` : ""}
                <span class="tag">用时 ${formatTime(h.usedSec)}</span>
              </div>
              <span style="font-size:12px; color:var(--text-muted);">${dt}</span>
            </div>
          </div>
        `;
      }).join("");
    }
  }

  function sampleWeightedMCQs(totalCount) {
    // 按8章题库占比分配抽题数，保证每章全覆盖
    const totalPool = QUESTIONS.length;
    const rawAlloc = CHAPTERS.map((ch) => Math.max(1, Math.round((ch.questions.length / totalPool) * totalCount)));
    let diff = totalCount - rawAlloc.reduce((a, b) => a + b, 0);
    // 微调使总和严格等于 totalCount
    let ptr = 1;
    while (diff !== 0) {
      const idx = ptr % CHAPTERS.length;
      if (diff > 0) { rawAlloc[idx]++; diff--; }
      else if (rawAlloc[idx] > 1) { rawAlloc[idx]--; diff++; }
      ptr++;
    }
    const picked = [];
    CHAPTERS.forEach((ch, i) => {
      picked.push(...shuffle(ch.questions).slice(0, rawAlloc[i]));
    });
    return picked;
  }

  function startMockExam() {
    const isFull = examCfg.type === "full";
    const mcqs = sampleWeightedMCQs(isFull ? 20 : 50);
    const shortAnswers = isFull ? shuffle(MOCK_SUBJECTIVE.shortAnswers).slice(0, 2) : [];
    const materials = isFull ? shuffle(MOCK_SUBJECTIVE.materials).slice(0, 2) : [];
    const surveys = isFull ? shuffle(MOCK_SUBJECTIVE.surveys).slice(0, 1) : [];

    exam = {
      type: examCfg.type,
      typeLabel: isFull ? "全真闭卷综合卷" : "客观题限时冲刺卷",
      totalSec: examCfg.minutes * 60,
      remainSec: examCfg.minutes * 60,
      mcqPoint: isFull ? 1 : 2,
      mcqs,
      shortAnswers,
      materials,
      surveys,
      mcqAnswers: {},   // { [idx]: optIdx }
      subjAnswers: {},  // { [key]: text }
      flags: {},        // { [key]: true }
      subjScores: {},   // { [key]: number }
      saved: false,
      objScore: 0,
      objWrongCount: 0,
    };

    $("#exam-run-title").textContent = `${exam.typeLabel}（${examCfg.minutes}分钟）`;
    switchView("exam-run");
    renderExamPaper();
    renderExamSheet();
    updateExamCountdownDisplay();
    startExamTimer();
  }

  function startExamTimer() {
    stopExamTimer();
    examTimerHandle = setInterval(() => {
      if (!exam) return;
      exam.remainSec--;
      updateExamCountdownDisplay();
      if (exam.remainSec <= 0) {
        stopExamTimer();
        showToast("⏰ 考试时间到，系统已自动交卷！");
        submitMockExam(true);
      }
    }, 1000);
  }

  function updateExamCountdownDisplay() {
    if (!exam) return;
    const el = $("#exam-countdown");
    el.textContent = `⏱ ${formatTime(Math.max(0, exam.remainSec))}`;
    el.classList.toggle("urgent", exam.remainSec <= 600);
  }

  function getExamTotalItems() {
    if (!exam) return 0;
    return exam.mcqs.length + exam.shortAnswers.length + exam.materials.length + exam.surveys.length;
  }

  function getExamDoneItems() {
    if (!exam) return 0;
    const mcqDone = Object.keys(exam.mcqAnswers).length;
    const subjDone = Object.values(exam.subjAnswers).filter((v) => v && v.trim().length > 0).length;
    return mcqDone + subjDone;
  }

  function renderExamPaper() {
    const body = $("#exam-paper-body");
    const sections = [];

    // 一、单选题
    const mcqHtml = exam.mcqs.map((q, i) => {
      const key = `mcq-${i}`;
      const chosen = exam.mcqAnswers[i];
      return `
        <div class="exam-q-block" id="eq-${key}">
          <div class="exam-q-head">
            <div class="exam-q-stem">${i + 1}. ${escapeHtml(q.q)} <span class="tag">${exam.mcqPoint}分</span></div>
            <button class="flag-btn ${exam.flags[key] ? "flagged" : ""}" data-flag="${key}">🚩 标旗</button>
          </div>
          <div class="exam-opt-grid">
            ${q.opts.map((o, oi) => `
              <button class="exam-opt ${chosen === oi ? "selected" : ""}" data-emcq="${i}" data-eopt="${oi}">
                <span class="opt-letter">${LETTERS[oi]}</span>
                <span>${escapeHtml(o)}</span>
              </button>
            `).join("")}
          </div>
        </div>
      `;
    }).join("");
    sections.push(`
      <div class="exam-section-card">
        <h2 class="exam-section-title">一、单项选择题（共 ${exam.mcqs.length} 题，每题 ${exam.mcqPoint} 分，共 ${exam.mcqs.length * exam.mcqPoint} 分）</h2>
        ${mcqHtml}
      </div>
    `);

    // 二、简答题
    if (exam.shortAnswers.length > 0) {
      const saHtml = exam.shortAnswers.map((item, i) => {
        const key = `sa-${i}`;
        const val = exam.subjAnswers[key] || "";
        return `
          <div class="exam-q-block" id="eq-${key}">
            <div class="exam-q-head">
              <div class="exam-q-stem">${i + 1}. ${escapeHtml(item.q)} <span class="tag">${item.score}分</span></div>
              <button class="flag-btn ${exam.flags[key] ? "flagged" : ""}" data-flag="${key}">🚩 标旗</button>
            </div>
            <textarea class="exam-textarea" data-esubj="${key}" placeholder="请分条作答核心要点（第一、第二、第三……）">${escapeHtml(val)}</textarea>
            <div class="textarea-meta" id="wc-${key}">已输入 ${val.length} 字</div>
          </div>
        `;
      }).join("");
      sections.push(`
        <div class="exam-section-card">
          <h2 class="exam-section-title">二、简答题（共 2 题，每题 10 分，共 20 分）</h2>
          ${saHtml}
        </div>
      `);
    }

    // 三、材料分析题
    if (exam.materials.length > 0) {
      const maHtml = exam.materials.map((item, i) => {
        const key = `ma-${i}`;
        const val = exam.subjAnswers[key] || "";
        return `
          <div class="exam-q-block" id="eq-${key}">
            <div class="exam-q-head">
              <div class="exam-q-stem">${i + 1}. 【材料主题】${escapeHtml(item.title)} <span class="tag">${item.score}分</span></div>
              <button class="flag-btn ${exam.flags[key] ? "flagged" : ""}" data-flag="${key}">🚩 标旗</button>
            </div>
            <div class="exam-material-box">${escapeHtml(item.material)}</div>
            <ul class="exam-subq-list">${item.questions.map((sq) => `<li>${escapeHtml(sq)}</li>`).join("")}</ul>
            <textarea class="exam-textarea" style="min-height:175px;" data-esubj="${key}" placeholder="建议按“亮原理 → 展开教材要点 → 紧扣材料分析 → 谈方法论启示”分问作答...">${escapeHtml(val)}</textarea>
            <div class="textarea-meta" id="wc-${key}">已输入 ${val.length} 字</div>
          </div>
        `;
      }).join("");
      sections.push(`
        <div class="exam-section-card">
          <h2 class="exam-section-title">三、材料分析题（共 2 题，每题 20 分，共 40 分）</h2>
          ${maHtml}
        </div>
      `);
    }

    // 四、随堂调研题
    if (exam.surveys.length > 0) {
      const svHtml = exam.surveys.map((item, i) => {
        const key = `sv-${i}`;
        const val = exam.subjAnswers[key] || "";
        return `
          <div class="exam-q-block" id="eq-${key}">
            <div class="exam-q-head">
              <div class="exam-q-stem">${escapeHtml(item.q)} <span class="tag">${item.score}分</span></div>
              <button class="flag-btn ${exam.flags[key] ? "flagged" : ""}" data-flag="${key}">🚩 标旗</button>
            </div>
            <textarea class="exam-textarea" style="min-height:190px;" data-esubj="${key}" placeholder="结合真实社会观察/微调研，嵌套至少两个马原基本原理展开论述并提出青年行动建议...">${escapeHtml(val)}</textarea>
            <div class="textarea-meta" id="wc-${key}">已输入 ${val.length} 字</div>
          </div>
        `;
      }).join("");
      sections.push(`
        <div class="exam-section-card">
          <h2 class="exam-section-title">四、随堂调研题（共 1 题，20 分）</h2>
          ${svHtml}
        </div>
      `);
    }

    body.innerHTML = sections.join("");

    // 绑定单选题选项
    body.querySelectorAll("[data-emcq]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const qi = Number(btn.dataset.emcq);
        const oi = Number(btn.dataset.eopt);
        exam.mcqAnswers[qi] = oi;
        const parent = btn.closest(".exam-opt-grid");
        parent.querySelectorAll(".exam-opt").forEach((el, idx) => el.classList.toggle("selected", idx === oi));
        renderExamSheet();
      });
    });

    // 绑定标旗
    body.querySelectorAll("[data-flag]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.flag;
        if (exam.flags[key]) delete exam.flags[key];
        else exam.flags[key] = true;
        btn.classList.toggle("flagged", !!exam.flags[key]);
        renderExamSheet();
      });
    });

    // 绑定主观题输入
    body.querySelectorAll("[data-esubj]").forEach((ta) => {
      ta.addEventListener("input", () => {
        const key = ta.dataset.esubj;
        exam.subjAnswers[key] = ta.value;
        const wc = $(`#wc-${key}`);
        if (wc) wc.textContent = `已输入 ${ta.value.trim().length} 字`;
        renderExamSheet();
      });
    });
  }

  function renderExamSheet() {
    if (!exam) return;
    $("#exam-done-meta").textContent = `已作答 ${getExamDoneItems()} / ${getExamTotalItems()}`;
    const groups = [];

    const makeCells = (items, prefix, labelOffset = 0) => items.map((_, i) => {
      const key = `${prefix}-${i}`;
      const isDone = prefix === "mcq" ? exam.mcqAnswers[i] !== undefined : !!(exam.subjAnswers[key] && exam.subjAnswers[key].trim());
      const isFlag = !!exam.flags[key];
      return `<button class="sheet-cell ${isDone ? "answered" : ""} ${isFlag ? "flagged" : ""}" data-scroll-eq="eq-${key}">${i + 1 + labelOffset}</button>`;
    }).join("");

    groups.push(`<div class="exam-sheet-group"><div class="exam-sheet-group-lbl">一、单选题（${exam.mcqs.length}）</div><div class="sheet-grid" style="max-height:none;">${makeCells(exam.mcqs, "mcq")}</div></div>`);
    if (exam.shortAnswers.length) {
      groups.push(`<div class="exam-sheet-group"><div class="exam-sheet-group-lbl">二、简答题（2）</div><div class="sheet-grid" style="max-height:none;">${makeCells(exam.shortAnswers, "sa")}</div></div>`);
    }
    if (exam.materials.length) {
      groups.push(`<div class="exam-sheet-group"><div class="exam-sheet-group-lbl">三、材料分析（2）</div><div class="sheet-grid" style="max-height:none;">${makeCells(exam.materials, "ma")}</div></div>`);
    }
    if (exam.surveys.length) {
      groups.push(`<div class="exam-sheet-group"><div class="exam-sheet-group-lbl">四、随堂调研（1）</div><div class="sheet-grid" style="max-height:none;">${makeCells(exam.surveys, "sv")}</div></div>`);
    }

    const wrap = $("#exam-sheet-sections");
    wrap.innerHTML = groups.join("");
    wrap.querySelectorAll("[data-scroll-eq]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = document.getElementById(btn.dataset.scrollEq);
        if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  }

  function submitMockExam(force = false) {
    if (!exam) return;
    const undone = getExamTotalItems() - getExamDoneItems();
    if (!force && undone > 0) {
      if (!confirm(`还有 ${undone} 道题未作答，确定现在交卷并进入批改吗？`)) return;
    }
    stopExamTimer();

    // 1. 客观题自动判分 + 错题入库
    const now = Date.now();
    let objOk = 0;
    let objWrong = 0;
    exam.mcqs.forEach((q, i) => {
      const chosen = exam.mcqAnswers[i];
      const isOk = chosen === q.ans;
      if (isOk) {
        objOk++;
      } else {
        objWrong++;
        const prevM = state.mistakes[q.id];
        state.mistakes[q.id] = {
          count: (prevM?.count || 0) + 1,
          lastChoice: chosen !== undefined ? chosen : null,
          lastAt: now,
        };
      }
      if (chosen !== undefined) {
        const prevA = state.answered[q.id];
        state.answered[q.id] = {
          ok: isOk,
          choice: chosen,
          attempts: (prevA?.attempts || 0) + 1,
          lastAt: now,
        };
      }
    });
    exam.objScore = objOk * exam.mcqPoint;
    exam.objWrongCount = objWrong;
    exam.usedSec = Math.max(1, exam.totalSec - Math.max(0, exam.remainSec));

    // 默认主观题初始自评分（写了字默认给60%，空白给0分，用户可自由拉滑块）
    const initSubj = (list, prefix) => list.forEach((item, i) => {
      const key = `${prefix}-${i}`;
      const txt = (exam.subjAnswers[key] || "").trim();
      exam.subjScores[key] = txt.length >= 20 ? Math.round(item.score * 0.7) : txt.length > 0 ? Math.round(item.score * 0.4) : 0;
    });
    initSubj(exam.shortAnswers, "sa");
    initSubj(exam.materials, "ma");
    initSubj(exam.surveys, "sv");

    saveState();
    updateGlobalBadges();
    renderExamGradeView();
    switchView("exam-grade");

    // 如果是纯客观题卷，自动归档成绩
    if (exam.type === "objective") {
      archiveExamRecord();
    }
  }

  function recalcExamGradeHeader() {
    if (!exam) return;
    const objMax = exam.mcqs.length * exam.mcqPoint;
    const subjMax = 100 - objMax;
    const subjSum = Object.values(exam.subjScores).reduce((a, b) => a + Number(b || 0), 0);
    const total = exam.objScore + subjSum;
    const rank = total >= 90 ? "优秀" : total >= 80 ? "良好" : total >= 60 ? "及格" : "待加强";

    $("#grade-total-score").textContent = total;
    $("#grade-rank").textContent = rank;
    $("#grade-obj-score").textContent = `${exam.objScore} / ${objMax}`;
    $("#grade-subj-score").textContent = subjMax > 0 ? `${subjSum} / ${subjMax}` : "无主观题";
    $("#grade-obj-wrong").textContent = `${exam.objWrongCount} 题`;
    $("#grade-used-time").textContent = formatTime(exam.usedSec);
  }

  function renderExamGradeView() {
    $("#grade-exam-type").textContent = exam.typeLabel;
    $("#grade-headline").textContent = exam.type === "objective" ? "客观题冲刺卷 · 自动判分完成" : "全真综合卷 · 客观题已判分，请完成主观题自评";
    $("#grade-sub").textContent = exam.type === "objective"
      ? "所有答错单选题已自动收录至错题本，成绩已归档。"
      : "所有答错单选题已自动收录至错题本。请对照下方采分点拖动滑块自评主观题分数，点击底部「确认最终成绩并归档」。";

    // 主观题自评区
    const subjWrap = $("#grade-subjective-section");
    const allSubjBlocks = [
      ...exam.shortAnswers.map((it, i) => ({ key: `sa-${i}`, label: `简答题 ${i + 1}`, title: it.q, max: it.score, points: it.points })),
      ...exam.materials.map((it, i) => ({ key: `ma-${i}`, label: `材料分析题 ${i + 1}`, title: `${it.title} — ${it.questions.join(" ")}`, max: it.score, points: it.points })),
      ...exam.surveys.map((it, i) => ({ key: `sv-${i}`, label: `随堂调研题`, title: it.q, max: it.score, points: it.points })),
    ];

    if (allSubjBlocks.length > 0) {
      subjWrap.innerHTML = `<h2 style="margin:24px 0 8px; font-size:18px;">主观题对照采分点自评</h2>` + allSubjBlocks.map((b) => {
        const myTxt = (exam.subjAnswers[b.key] || "").trim() || "（未作答）";
        const curScore = exam.subjScores[b.key] || 0;
        return `
          <div class="self-grade-card">
            <div class="mistake-head">
              <div class="mistake-tags">
                <span class="tag tag-blue">${b.label}</span>
                <span class="tag">满分 ${b.max} 分</span>
              </div>
            </div>
            <div style="font-weight:700; margin-bottom:10px;">${escapeHtml(b.title)}</div>
            <div class="grade-compare-grid">
              <div class="grade-col">
                <div class="grade-col-title">✍️ 你的作答</div>
                <div style="white-space:pre-wrap; color:var(--text-muted);">${escapeHtml(myTxt)}</div>
              </div>
              <div class="grade-col">
                <div class="grade-col-title" style="color:var(--primary);">📋 标准采分细则</div>
                ${b.points.map((pt) => `<div style="margin-bottom:6px;">• ${escapeHtml(pt)}</div>`).join("")}
              </div>
            </div>
            <div class="grade-slider-row">
              <span style="font-size:13px; font-weight:700;">本题自评分：</span>
              <input type="range" min="0" max="${b.max}" step="1" value="${curScore}" data-grade-slider="${b.key}" />
              <span class="score-pill-val" id="gval-${b.key}">${curScore} / ${b.max}分</span>
            </div>
          </div>
        `;
      }).join("");

      subjWrap.querySelectorAll("[data-grade-slider]").forEach((sl) => {
        sl.addEventListener("input", () => {
          const key = sl.dataset.gradeSlider;
          const val = Number(sl.value);
          exam.subjScores[key] = val;
          $(`#gval-${key}`).textContent = `${val} / ${sl.max}分`;
          recalcExamGradeHeader();
        });
      });
    } else {
      subjWrap.innerHTML = "";
    }

    // 客观题逐题批改复盘
    const objWrap = $("#grade-objective-review");
    const wrongList = exam.mcqs
      .map((q, i) => ({ q, i, chosen: exam.mcqAnswers[i] }))
      .filter((x) => x.chosen !== x.q.ans);

    objWrap.innerHTML = `
      <h2 style="margin:24px 0 10px; font-size:18px;">单选题错题复盘（共错 ${wrongList.length} / ${exam.mcqs.length} 题）</h2>
      ${wrongList.length === 0
        ? `<div class="empty-state" style="padding:26px;"><div class="empty-emoji">💯</div><h3>单选题全部正确！</h3></div>`
        : wrongList.map(({ q, i, chosen }) => `
          <div class="mistake-item" style="margin-bottom:10px;">
            <div style="font-weight:700; margin-bottom:6px;">第 ${i + 1} 题（#${q.id}）${escapeHtml(q.q)}</div>
            <div style="font-size:13px; color:var(--red); margin-bottom:4px;">你的选择：${chosen !== undefined ? `${LETTERS[chosen]}. ${escapeHtml(q.opts[chosen])}` : "未作答"}</div>
            <div style="font-size:13px; color:var(--green); font-weight:700; margin-bottom:6px;">正确答案：${LETTERS[q.ans]}. ${escapeHtml(q.opts[q.ans])}</div>
            <div style="font-size:13px; color:var(--text-muted);">解析：${escapeHtml(q.exp)}</div>
          </div>
        `).join("")}
    `;

    $("#btn-save-exam-grade").classList.toggle("hidden", exam.type === "objective");
    recalcExamGradeHeader();
  }

  function archiveExamRecord() {
    if (!exam || exam.saved) return;
    const objMax = exam.mcqs.length * exam.mcqPoint;
    const subjMax = 100 - objMax;
    const subjSum = Object.values(exam.subjScores).reduce((a, b) => a + Number(b || 0), 0);
    state.examHistory = state.examHistory || [];
    state.examHistory.push({
      at: Date.now(),
      typeLabel: exam.typeLabel,
      totalScore: exam.objScore + subjSum,
      objScore: exam.objScore,
      objMax,
      subjScore: subjSum,
      subjMax,
      usedSec: exam.usedSec,
    });
    exam.saved = true;
    saveState();
  }

  function bindExamEvents() {
    $$("#exam-type-pills .pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        $$("#exam-type-pills .pill").forEach((x) => x.classList.remove("active"));
        btn.classList.add("active");
        examCfg.type = btn.dataset.val;
        // 切换客观冲刺卷时智能建议60分钟，综合卷建议120分钟
        const suggest = examCfg.type === "objective" ? 60 : 120;
        examCfg.minutes = suggest;
        $$("#exam-duration-chips .chip").forEach((c) => c.classList.toggle("active", Number(c.dataset.val) === suggest));
        renderExamSetup();
      });
    });

    $$("#exam-duration-chips .chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        $$("#exam-duration-chips .chip").forEach((x) => x.classList.remove("active"));
        btn.classList.add("active");
        examCfg.minutes = Number(btn.dataset.val);
      });
    });

    $("#btn-start-exam").addEventListener("click", startMockExam);
    $("#btn-abort-exam").addEventListener("click", () => {
      if (!confirm("确定放弃当前模拟考试吗？未交卷进度不会保存。")) return;
      stopExamTimer();
      exam = null;
      switchView("exam-setup");
    });
    $("#btn-submit-exam").addEventListener("click", () => submitMockExam(false));
    $("#btn-submit-exam-side").addEventListener("click", () => submitMockExam(false));

    $("#btn-save-exam-grade").addEventListener("click", () => {
      archiveExamRecord();
      showToast("💾 最终模考成绩已归档！");
      switchView("exam-setup");
    });
    $("#btn-exam-again").addEventListener("click", () => switchView("exam-setup"));
    $("#btn-grade-home").addEventListener("click", () => switchView("home"));
  }

  // 启动应用
  initChapterSelects();
  bindEvents();
  applyTheme(state.theme);
  renderHome();
})();
