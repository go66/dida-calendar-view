// ==UserScript==
// @name         滴答清单日历视图
// @namespace    https://dida365.com/
// @version      1.0.0.20260609
// @description  打开“所有”清单，点击右下角的打开日历按钮即可
// @author       https://github.com/go66/dida-calendar-view
// @match        https://dida365.com/webapp/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
    "use strict";

    const GLOBAL_KEY = "__DIDA_CALENDAR__";
    const HOST_ID = "dida-dom-calendar-host";
    const HIGHLIGHT_ATTR = "data-dida-calendar-highlight";
    const SUPPORTED_ROUTE_RE = /^#q\/.+\/tasks/;
    const WEEKDAY_LABELS = ["日", "一", "二", "三", "四", "五", "六"];
    const WEEKDAY_INDEX = {
        "一": 1,
        "二": 2,
        "三": 3,
        "四": 4,
        "五": 5,
        "六": 6,
        "日": 0,
        "天": 0,
    };

    if (window[GLOBAL_KEY] && typeof window[GLOBAL_KEY].destroy === "function") {
        window[GLOBAL_KEY].destroy();
    }

    const SELECTORS = {
        officialView: "#task-list-view",
        taskRow: "li[taskid]",
        taskAnchor: "a[projectid]",
        taskRoot: ".l-task",
        taskFocusTarget: ".l-task, [tabindex='0']",
        title: ".tasklist-static-title-editor",
        titleFallback: ".title-wrap",
        projectName: ".project-name",
        dueHint: ".tip.date-hint .due-date, .date-hint .due-date, .due-date",
        note: ".t-content",
        sectionHeading: "h6",
    };

    const state = {
        open: false,
        overviewOpen: false,
        loading: false,
        error: "",
        dataset: null,
        datasetStale: false,
        routeSnapshot: "",
        monthCursor: startOfMonth(new Date()),
        refreshTimer: null,
        mutationObserver: null,
        pauseMutationRefreshUntil: 0,
        shell: null,
        hashHandler: null,
        keyHandler: null,
    };

    function init() {
        mountShell();
        bindGlobalEvents();
        syncRouteState();
    }

    function destroy() {
        restoreOfficialView();

        if (state.refreshTimer) {
            clearTimeout(state.refreshTimer);
            state.refreshTimer = null;
        }

        if (state.hashHandler) {
            window.removeEventListener("hashchange", state.hashHandler);
        }

        if (state.keyHandler) {
            window.removeEventListener("keydown", state.keyHandler, true);
        }

        if (state.mutationObserver) {
            state.mutationObserver.disconnect();
            state.mutationObserver = null;
        }

        const host = document.getElementById(HOST_ID);
        if (host) {
            host.remove();
        }

        delete window[GLOBAL_KEY];
    }

    function bindGlobalEvents() {
        state.hashHandler = () => {
            syncRouteState();
        };
        window.addEventListener("hashchange", state.hashHandler);

        state.keyHandler = (event) => {
            if (event.key === "Escape" && state.open) {
                closeOverlay();
            }
        };
        window.addEventListener("keydown", state.keyHandler, true);

        state.mutationObserver = new MutationObserver(() => {
            ensureShell();
            if (!isSupportedRoute()) {
                return;
            }
            if (Date.now() < state.pauseMutationRefreshUntil) {
                return;
            }
            if (!document.querySelector(SELECTORS.taskRow)) {
                return;
            }
            state.datasetStale = true;
            if (state.open && !state.loading) {
                scheduleRefresh("mutation");
            }
            render();
        });
        state.mutationObserver.observe(document.documentElement, {
            childList: true,
            subtree: true,
        });
    }

    function mountShell() {
        const existing = document.getElementById(HOST_ID);
        if (existing) {
            existing.remove();
        }

        const host = document.createElement("div");
        host.id = HOST_ID;
        getMountTarget().appendChild(host);

        const shadow = host.attachShadow({ mode: "open" });
        shadow.innerHTML = `
      <style>${getStyles()}</style>
      <div class="root">
        <div class="launcher">
          <button class="launcher-button launcher-open" type="button" data-action="open">打开日历</button>
          <button class="launcher-button launcher-close" type="button" data-action="close">关闭日历</button>
        </div>
        <div class="overlay" hidden>
          <div class="backdrop" data-action="close"></div>
          <section class="panel" role="dialog" aria-modal="true" aria-label="Dida 日历浏览">
            <header class="toolbar">
              <div class="brand">
                <div class="eyebrow">Dida365</div>
                    <div class="brand-copy">
                        <h2 class="title">日历视图</h2>
                        <a
                            class="repo-link"
                            href="https://github.com/go66/dida-calendar-view"
                            target="_blank"
                            rel="noreferrer noopener"
                        >https://github.com/go66/dida-calendar-view</a>
                        <p class="subtitle"></p>
                    </div>
              </div>
              <div class="actions">
                <button type="button" data-action="prev-month">上月</button>
                <button type="button" data-action="today">今天</button>
                <button type="button" data-action="next-month">下月</button>
                <button type="button" data-action="refresh">刷新</button>
                <button type="button" class="overview-toggle" data-action="toggle-overview" aria-expanded="false">概览</button>
              </div>
            </header>
            <div class="body">
              <section class="calendar-panel">
                <div class="month-bar">
                  <h3 class="month-label"></h3>
                  <span class="month-meta"></span>
                </div>
                <div class="weekdays"></div>
                <div class="grid"></div>
              </section>
            </div>
            <aside class="overview-popover" hidden>
              <section class="summary-card"></section>
              <section class="unscheduled-card">
                <div class="card-header">
                  <h3>未定日期</h3>
                  <span class="unscheduled-count"></span>
                </div>
                <div class="unscheduled-list"></div>
              </section>
            </aside>
          </section>
        </div>
      </div>
    `;

        const shell = {
            host,
            shadow,
            launcher: shadow.querySelector(".launcher"),
            openButton: shadow.querySelector(".launcher-open"),
            closeButton: shadow.querySelector(".launcher-close"),
            overlay: shadow.querySelector(".overlay"),
            subtitle: shadow.querySelector(".subtitle"),
            overviewToggle: shadow.querySelector(".overview-toggle"),
            overviewPopover: shadow.querySelector(".overview-popover"),
            monthLabel: shadow.querySelector(".month-label"),
            monthMeta: shadow.querySelector(".month-meta"),
            weekdays: shadow.querySelector(".weekdays"),
            grid: shadow.querySelector(".grid"),
            summaryCard: shadow.querySelector(".summary-card"),
            unscheduledCount: shadow.querySelector(".unscheduled-count"),
            unscheduledList: shadow.querySelector(".unscheduled-list"),
        };

        shadow.addEventListener("click", (event) => {
            const target = event.target.closest("[data-action], [data-taskid]");
            if (!target) {
                return;
            }

            const action = target.getAttribute("data-action");
            if (action === "open") {
                openOverlay();
                return;
            }
            if (action === "close") {
                closeOverlay();
                return;
            }
            if (action === "prev-month") {
                state.monthCursor = addMonths(state.monthCursor, -1);
                render();
                return;
            }
            if (action === "next-month") {
                state.monthCursor = addMonths(state.monthCursor, 1);
                render();
                return;
            }
            if (action === "today") {
                state.monthCursor = startOfMonth(new Date());
                render();
                return;
            }
            if (action === "refresh") {
                refreshData("manual");
                return;
            }
            if (action === "toggle-overview") {
                state.overviewOpen = !state.overviewOpen;
                render();
                return;
            }

            const taskId = target.getAttribute("data-taskid");
            if (taskId) {
                const entry = findEntryByTaskId(taskId);
                if (entry) {
                    navigateToTask(entry);
                }
            }
        });

        WEEKDAY_LABELS.forEach((label) => {
            const cell = document.createElement("div");
            cell.className = "weekday";
            cell.textContent = `周${label}`;
            shell.weekdays.appendChild(cell);
        });

        state.shell = shell;
        render();
    }

    function ensureShell() {
        if (!state.shell || !state.shell.host.isConnected) {
            mountShell();
            return;
        }

        const target = getMountTarget();
        if (target && state.shell.host.parentElement !== target) {
            target.appendChild(state.shell.host);
        }
    }

    function syncRouteState() {
        const supported = isSupportedRoute();
        if (!supported) {
            state.open = false;
            state.overviewOpen = false;
            state.loading = false;
            state.error = "";
            state.dataset = null;
            state.datasetStale = false;
        } else if (state.routeSnapshot && state.routeSnapshot !== location.hash) {
            state.datasetStale = true;
            state.dataset = null;
        }

        render();

        if (supported && state.open) {
            refreshData("route-change");
        }
    }

    function isSupportedRoute(routeHash) {
        return SUPPORTED_ROUTE_RE.test(routeHash || location.hash || "");
    }

    function openOverlay() {
        if (!isSupportedRoute()) {
            return;
        }
        state.open = true;
        render();
        if (!state.dataset || state.datasetStale || state.routeSnapshot !== location.hash) {
            refreshData("open");
        }
    }

    function closeOverlay() {
        state.open = false;
        state.overviewOpen = false;
        render();
    }

    function getOfficialView() {
        return document.querySelector(SELECTORS.officialView);
    }

    function getMountTarget() {
        return getOfficialView() || document.documentElement;
    }

    function syncOfficialView(open) {
        const officialView = getOfficialView();
        const host = state.shell?.host;
        if (!officialView || !host || host.parentElement !== officialView) {
            return;
        }

        Array.from(officialView.children).forEach((child) => {
            if (child === host) {
                return;
            }

            if (open) {
                if (!child.hasAttribute("data-dida-calendar-prev-display")) {
                    child.setAttribute("data-dida-calendar-prev-display", child.style.display || "");
                }
                child.style.display = "none";
                child.setAttribute("aria-hidden", "true");
            } else if (child.hasAttribute("data-dida-calendar-prev-display")) {
                const previousDisplay = child.getAttribute("data-dida-calendar-prev-display") || "";
                if (previousDisplay) {
                    child.style.display = previousDisplay;
                } else {
                    child.style.removeProperty("display");
                }
                child.removeAttribute("data-dida-calendar-prev-display");
                child.removeAttribute("aria-hidden");
            }
        });
    }

    function restoreOfficialView() {
        syncOfficialView(false);
    }

    function scheduleRefresh(reason) {
        if (state.refreshTimer) {
            clearTimeout(state.refreshTimer);
        }
        state.refreshTimer = window.setTimeout(() => {
            state.refreshTimer = null;
            if (state.open) {
                refreshData(reason);
            }
        }, 700);
    }

    async function refreshData(reason) {
        if (!isSupportedRoute()) {
            return;
        }
        if (state.loading) {
            return;
        }

        state.loading = true;
        state.error = "";
        state.pauseMutationRefreshUntil = Date.now() + 1500;
        render();

        try {
            const collected = await collectRawTasks();
            const dataset = buildNormalizedDataset(collected);
            dataset.reason = reason;
            state.dataset = dataset;
            state.datasetStale = false;
            state.routeSnapshot = location.hash;
        } catch (error) {
            state.error = error instanceof Error ? error.message : String(error);
            state.dataset = null;
        } finally {
            state.loading = false;
            state.pauseMutationRefreshUntil = Date.now() + 500;
            render();
        }
    }

    async function collectRawTasks() {
        const scroller = await waitForTaskScroller(8000);
        if (!scroller) {
            throw new Error("未找到任务列表。请先打开滴答清单的任务列表页面。");
        }

        const originalScrollTop = scroller.scrollTop;
        const routeHash = location.hash;
        const rowsByTaskId = new Map();
        const headersByKey = new Map();
        const positions = buildScanPositions(scroller);

        state.pauseMutationRefreshUntil = Date.now() + 5000;

        for (const position of positions) {
            scroller.scrollTop = position;
            await settleDom(220);
            collectVisibleHeaders(scroller, headersByKey);
            collectVisibleRows(scroller, rowsByTaskId);
        }

        scroller.scrollTop = originalScrollTop;
        await settleDom(160);

        const headers = Array.from(headersByKey.values()).sort((left, right) => left.top - right.top);
        const tasks = Array.from(rowsByTaskId.values())
            .map((task) => ({
                ...task,
                sectionTitle: task.sectionTitle || resolveSectionTitleForTop(task.rowTop, headers),
            }))
            .sort((left, right) => left.rowTop - right.rowTop);

        return {
            routeHash,
            collectedAt: new Date().toISOString(),
            headers,
            tasks,
            totals: {
                visibleRowsSampled: rowsByTaskId.size,
                sections: headers.length,
            },
        };
    }

    function collectVisibleRows(scroller, rowsByTaskId) {
        const rows = Array.from(scroller.querySelectorAll(SELECTORS.taskRow));
        rows.forEach((row) => {
            const taskId = row.getAttribute("taskid");
            if (!taskId) {
                return;
            }

            const record = {
                taskId,
                projectId: row.querySelector(SELECTORS.taskAnchor)?.getAttribute("projectid") || "",
                title: pickText(row, SELECTORS.title) || pickText(row, SELECTORS.titleFallback) || normalizeText(row.textContent),
                projectName: pickText(row, SELECTORS.projectName),
                dueText: pickText(row, SELECTORS.dueHint),
                noteText: pickText(row, SELECTORS.note),
                isSubtask: row.classList.contains("subtask"),
                sectionTitle: findNearestVisibleSectionTitle(row),
                rowTop: readAbsoluteTop(row, scroller),
                sourceHash: location.hash,
            };

            const existing = rowsByTaskId.get(taskId);
            rowsByTaskId.set(taskId, mergeTaskRecords(existing, record));
        });
    }

    function collectVisibleHeaders(scroller, headersByKey) {
        const headings = Array.from(scroller.querySelectorAll(SELECTORS.sectionHeading));
        headings.forEach((heading) => {
            const title = normalizeText(heading.textContent);
            if (!title) {
                return;
            }
            const top = readAbsoluteTop(heading, scroller);
            const key = `${Math.round(top)}:${title}`;
            if (!headersByKey.has(key)) {
                headersByKey.set(key, { title, top });
            }
        });
    }

    function mergeTaskRecords(existing, incoming) {
        if (!existing) {
            return incoming;
        }
        return {
            ...existing,
            ...incoming,
            title: incoming.title || existing.title,
            projectId: incoming.projectId || existing.projectId,
            projectName: incoming.projectName || existing.projectName,
            dueText: incoming.dueText || existing.dueText,
            noteText: incoming.noteText || existing.noteText,
            sectionTitle: incoming.sectionTitle || existing.sectionTitle,
            rowTop: Number.isFinite(incoming.rowTop) ? incoming.rowTop : existing.rowTop,
            isSubtask: existing.isSubtask || incoming.isSubtask,
        };
    }

    function buildNormalizedDataset(collected) {
        const today = startOfDay(new Date());
        const events = [];
        const unscheduled = [];
        const byDate = new Map();

        collected.tasks.forEach((task) => {
            const resolved = resolveTaskSchedule(task, today);
            const entry = {
                ...task,
                timeText: resolved.timeText,
                dateKey: resolved.dateKey,
                dateLabel: resolved.dateLabel,
                sortableTime: resolved.sortableTime,
                unscheduledReason: resolved.unscheduledReason,
            };

            if (entry.dateKey) {
                events.push(entry);
                if (!byDate.has(entry.dateKey)) {
                    byDate.set(entry.dateKey, []);
                }
                byDate.get(entry.dateKey).push(entry);
            } else {
                unscheduled.push(entry);
            }
        });

        const compareEvents = (left, right) => {
            if (left.dateKey !== right.dateKey) {
                return left.dateKey.localeCompare(right.dateKey);
            }
            if (left.sortableTime !== right.sortableTime) {
                return left.sortableTime - right.sortableTime;
            }
            return left.title.localeCompare(right.title, "zh-CN");
        };

        events.sort(compareEvents);
        unscheduled.sort((left, right) => left.title.localeCompare(right.title, "zh-CN"));
        byDate.forEach((items) => items.sort(compareEvents));

        return {
            routeHash: collected.routeHash,
            collectedAt: collected.collectedAt,
            headers: collected.headers,
            tasks: collected.tasks,
            events,
            unscheduled,
            byDate,
            counts: {
                tasks: collected.tasks.length,
                dated: events.length,
                unscheduled: unscheduled.length,
                sections: collected.headers.length,
            },
        };
    }

    function resolveTaskSchedule(task, referenceDate) {
        const dueText = normalizeText(task.dueText);
        const sectionTitle = normalizeText(task.sectionTitle);

        const explicitDate = parseDateText(dueText, referenceDate, sectionTitle);
        if (explicitDate.kind === "date") {
            return {
                dateKey: explicitDate.dateKey,
                dateLabel: explicitDate.dateLabel,
                timeText: explicitDate.timeText,
                sortableTime: explicitDate.sortableTime,
            };
        }

        if (explicitDate.kind === "unscheduled") {
            return {
                dateKey: "",
                dateLabel: "",
                timeText: "",
                sortableTime: Number.MAX_SAFE_INTEGER,
                unscheduledReason: explicitDate.unscheduledReason,
            };
        }

        if (explicitDate.kind === "time") {
            const sectionDate = parseSectionDate(sectionTitle, referenceDate);
            if (sectionDate.dateKey) {
                return {
                    dateKey: sectionDate.dateKey,
                    dateLabel: sectionDate.dateLabel,
                    timeText: explicitDate.timeText,
                    sortableTime: explicitDate.sortableTime,
                };
            }
            return {
                dateKey: "",
                dateLabel: "",
                timeText: explicitDate.timeText,
                sortableTime: explicitDate.sortableTime,
                unscheduledReason: "time-without-date-context",
            };
        }

        const sectionDate = parseSectionDate(sectionTitle, referenceDate);
        if (sectionDate.unscheduledReason) {
            return {
                dateKey: "",
                dateLabel: "",
                timeText: "",
                sortableTime: Number.MAX_SAFE_INTEGER,
                unscheduledReason: sectionDate.unscheduledReason,
            };
        }
        if (sectionDate.dateKey) {
            return {
                dateKey: sectionDate.dateKey,
                dateLabel: sectionDate.dateLabel,
                timeText: "",
                sortableTime: 24 * 60,
            };
        }

        return {
            dateKey: "",
            dateLabel: "",
            timeText: "",
            sortableTime: Number.MAX_SAFE_INTEGER,
            unscheduledReason: "unresolved-date",
        };
    }

    function parseDateText(text, referenceDate, sectionTitle) {
        if (!text) {
            return { kind: "none" };
        }

        const timeMatch = text.match(/^(\d{1,2}:\d{2})$/);
        if (timeMatch) {
            return {
                kind: "time",
                timeText: timeMatch[1],
                sortableTime: toMinutes(timeMatch[1]),
            };
        }

        if (text === "无日期") {
            return { kind: "unscheduled", unscheduledReason: "no-date-label" };
        }

        const fullDate = text.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日$/);
        if (fullDate) {
            const date = buildDate(Number(fullDate[1]), Number(fullDate[2]), Number(fullDate[3]));
            return toResolvedDate(date);
        }

        const monthDay = text.match(/^(\d{1,2})月(\d{1,2})日$/);
        if (monthDay) {
            const inferredYear = inferYear(Number(monthDay[1]), Number(monthDay[2]), referenceDate, sectionTitle);
            const date = buildDate(inferredYear, Number(monthDay[1]), Number(monthDay[2]));
            return toResolvedDate(date);
        }

        if (text === "今天") {
            return toResolvedDate(referenceDate);
        }
        if (text === "明天") {
            return toResolvedDate(addDays(referenceDate, 1));
        }
        if (text === "后天") {
            return toResolvedDate(addDays(referenceDate, 2));
        }

        const weekday = parseWeekdayToken(text);
        if (weekday !== null) {
            const preferPast = /^已过期/.test(sectionTitle || "");
            return toResolvedDate(resolveWeekday(referenceDate, weekday, preferPast));
        }

        return { kind: "none" };
    }

    function parseSectionDate(sectionTitle, referenceDate) {
        if (!sectionTitle) {
            return { dateKey: "", dateLabel: "" };
        }
        if (sectionTitle === "无日期") {
            return { dateKey: "", dateLabel: "", unscheduledReason: "section-without-date" };
        }

        const leadingToken = sectionTitle.split(/\s+/)[0];
        const parsed = parseDateText(leadingToken, referenceDate, sectionTitle);
        if (parsed.kind === "date") {
            return parsed;
        }
        return { dateKey: "", dateLabel: "" };
    }

    function toResolvedDate(date) {
        return {
            kind: "date",
            dateKey: toDateKey(date),
            dateLabel: formatDateLabel(date),
            timeText: "",
            sortableTime: 24 * 60,
        };
    }

    function inferYear(month, day, referenceDate, sectionTitle) {
        const currentYear = referenceDate.getFullYear();
        const candidate = buildDate(currentYear, month, day);
        if (/^已过期/.test(sectionTitle || "")) {
            return currentYear;
        }
        const diffDays = differenceInDays(candidate, referenceDate);
        if (diffDays < -180) {
            return currentYear + 1;
        }
        return currentYear;
    }

    function render() {
        ensureShell();
        const shell = state.shell;
        const supported = isSupportedRoute();
        const shouldHideOfficialView = supported && state.open && !state.loading && !!state.dataset;

        shell.host.setAttribute("data-open", state.open ? "true" : "false");
        syncOfficialView(shouldHideOfficialView);

        shell.launcher.hidden = !supported;
        shell.openButton.hidden = state.open;
        shell.openButton.disabled = !supported || state.open;
        shell.closeButton.hidden = !state.open;
        shell.closeButton.disabled = !supported || !state.open;

        shell.overlay.hidden = !state.open;
        shell.overviewPopover.hidden = !state.open || !state.overviewOpen;
        shell.overviewToggle.setAttribute("aria-expanded", state.overviewOpen ? "true" : "false");
        shell.subtitle.textContent = buildSubtitle(supported);
        shell.monthLabel.textContent = formatMonthLabel(state.monthCursor);

        if (!supported) {
            shell.monthMeta.textContent = "仅在任务列表页面可用";
            shell.summaryCard.replaceChildren(createMessageBlock("请先打开任务列表，例如 #q/all/tasks。"));
            shell.grid.replaceChildren();
            shell.unscheduledList.replaceChildren();
            shell.unscheduledCount.textContent = "0";
            return;
        }

        if (state.loading) {
            shell.monthMeta.textContent = "正在扫描任务列表...";
            shell.summaryCard.replaceChildren(createMessageBlock("正在采集任务与日期信息，请稍候。", true));
            shell.grid.replaceChildren(createGridMessage("正在生成日历..."));
            shell.unscheduledList.replaceChildren(createMessageBlock("正在整理未定日期任务..."));
            shell.unscheduledCount.textContent = "...";
            return;
        }

        if (state.error) {
            shell.monthMeta.textContent = "采集失败";
            shell.summaryCard.replaceChildren(createMessageBlock(state.error));
            shell.grid.replaceChildren(createGridMessage("请刷新或切回任务列表后重试。"));
            shell.unscheduledList.replaceChildren(createMessageBlock("当前没有可展示的数据。"));
            shell.unscheduledCount.textContent = "0";
            return;
        }

        if (!state.dataset) {
            shell.monthMeta.textContent = "等待采集";
            shell.summaryCard.replaceChildren(createMessageBlock("点击刷新或打开日历后将自动采集当前任务列表。"));
            shell.grid.replaceChildren(createGridMessage("尚未采集任何任务。"));
            shell.unscheduledList.replaceChildren(createMessageBlock("未定日期任务会显示在这里。"));
            shell.unscheduledCount.textContent = "0";
            return;
        }

        shell.monthMeta.textContent = `${state.dataset.counts.dated} 个有日期任务 · ${state.dataset.counts.unscheduled} 个未定日期`;
        shell.summaryCard.replaceChildren(buildSummaryCard(state.dataset));
        shell.unscheduledList.replaceChildren(buildUnscheduledList(state.dataset.unscheduled));
        shell.unscheduledCount.textContent = String(state.dataset.unscheduled.length);
        shell.grid.replaceChildren(buildCalendarGrid(state.dataset, state.monthCursor));
    }

    function buildSubtitle(supported) {
        if (!supported) {
            return "仅支持滴答清单任务列表路由";
        }
        if (state.dataset && state.dataset.routeHash === location.hash) {
            return `${location.hash} · ${state.datasetStale ? "数据待刷新" : "数据已同步"}`;
        }
        return `${location.hash || "任务列表"} · 点击刷新重新采集`;
    }

    function buildSummaryCard(dataset) {
        const wrapper = el("div", "summary-content");
        const title = el("h3", "summary-title", "当前视图概览");
        const meta = el(
            "p",
            "summary-meta",
            `${formatCollectedAt(dataset.collectedAt)} · ${dataset.headers.length} 个分组 · ${dataset.tasks.length} 个任务`
        );
        const stats = el("div", "summary-stats");
        stats.appendChild(buildStat("有日期", String(dataset.counts.dated)));
        stats.appendChild(buildStat("未定日期", String(dataset.counts.unscheduled)));
        stats.appendChild(buildStat("总任务", String(dataset.counts.tasks)));
        wrapper.append(title, meta, stats);
        return wrapper;
    }

    function buildStat(label, value) {
        const item = el("div", "stat");
        item.append(el("span", "stat-value", value), el("span", "stat-label", label));
        return item;
    }

    function buildCalendarGrid(dataset, monthCursor) {
        const fragment = document.createDocumentFragment();
        const monthStart = startOfMonth(monthCursor);
        const gridStart = startOfWeek(monthStart);

        for (let index = 0; index < 42; index += 1) {
            const date = addDays(gridStart, index);
            const dateKey = toDateKey(date);
            const items = dataset.byDate.get(dateKey) || [];
            const cell = el("section", "day-cell");
            if (date.getMonth() !== monthStart.getMonth()) {
                cell.classList.add("muted");
            }
            if (dateKey === toDateKey(startOfDay(new Date()))) {
                cell.classList.add("today");
            }

            const header = el("header", "day-header");
            header.append(el("span", "day-number", String(date.getDate())), el("span", "day-count", items.length ? String(items.length) : ""));
            cell.appendChild(header);

            const list = el("div", "day-events");
            if (!items.length) {
                list.appendChild(el("div", "empty-slot", ""));
            } else {
                items.forEach((item) => list.appendChild(buildEventButton(item)));
            }
            cell.appendChild(list);
            fragment.appendChild(cell);
        }

        return fragment;
    }

    function buildEventButton(entry) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "event";
        button.setAttribute("data-taskid", entry.taskId);

        const accent = colorFromSeed(entry.projectId || entry.projectName || entry.taskId);
        button.style.setProperty("--accent", accent);

        const line = el("div", "event-line");
        line.append(
            el("span", "event-time", entry.timeText || "全天"),
            el("span", "event-title", entry.title || "未命名任务"),
            el("span", "event-project", entry.projectName || "未命名清单")
        );
        button.append(line);

        const tooltipLines = [entry.title || "未命名任务", `时间：${entry.timeText || "全天"}`, entry.projectName || "未命名清单"];
        if (entry.noteText) {
            tooltipLines.push(entry.noteText);
        }
        button.title = tooltipLines.join("\n");

        return button;
    }

    function buildUnscheduledList(items) {
        if (!items.length) {
            return createMessageBlock("当前没有未定日期任务。");
        }

        const list = el("div", "unscheduled-items");
        items.forEach((item) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "unscheduled-item";
            button.setAttribute("data-taskid", item.taskId);
            const accent = colorFromSeed(item.projectId || item.projectName || item.taskId);
            button.style.setProperty("--accent", accent);
            button.append(
                el("div", "unscheduled-title", item.title || "未命名任务"),
                el("div", "unscheduled-meta", `${item.projectName || "未命名清单"} · ${item.sectionTitle || "未识别分组"}`)
            );
            if (item.noteText) {
                button.append(el("div", "unscheduled-note", item.noteText));
            }
            list.appendChild(button);
        });
        return list;
    }

    function createMessageBlock(message, subtle) {
        const block = el("div", subtle ? "message subtle" : "message", message);
        return block;
    }

    function createGridMessage(message) {
        const wrapper = el("div", "grid-message");
        wrapper.appendChild(el("div", "message", message));
        return wrapper;
    }

    function findEntryByTaskId(taskId) {
        if (!state.dataset) {
            return null;
        }
        return state.dataset.tasks.find((task) => task.taskId === taskId) || null;
    }

    async function navigateToTask(entry) {
        closeOverlay();
        if (entry.sourceHash && location.hash !== entry.sourceHash) {
            location.hash = entry.sourceHash;
            await settleDom(260);
        }

        const scroller = await waitForTaskScroller(4000);
        if (!scroller) {
            return;
        }

        if (Number.isFinite(entry.rowTop)) {
            scroller.scrollTop = Math.max(0, entry.rowTop - Math.floor(scroller.clientHeight * 0.25));
            await settleDom(240);
        }

        const escapedTaskId = cssEscape(entry.taskId);
        let row = document.querySelector(`${SELECTORS.taskRow}[taskid="${escapedTaskId}"]`);
        if (!row) {
            await settleDom(180);
            row = document.querySelector(`${SELECTORS.taskRow}[taskid="${escapedTaskId}"]`);
        }

        if (row) {
            highlightTask(row);
            row.querySelector(SELECTORS.taskFocusTarget)?.focus?.();
            row.scrollIntoView({ block: "center", behavior: "smooth" });
        }
    }

    function highlightTask(row) {
        row.setAttribute(HIGHLIGHT_ATTR, "true");
        row.style.outline = "2px solid #157f6b";
        row.style.outlineOffset = "2px";
        window.setTimeout(() => {
            row.removeAttribute(HIGHLIGHT_ATTR);
            row.style.outline = "";
            row.style.outlineOffset = "";
        }, 2600);
    }

    async function waitForTaskScroller(timeoutMs) {
        const startTime = Date.now();
        while (Date.now() - startTime < timeoutMs) {
            const scroller = findTaskScroller();
            if (scroller) {
                return scroller;
            }
            await settleDom(120);
        }
        return null;
    }

    function findTaskScroller() {
        const firstRow = document.querySelector(SELECTORS.taskRow);
        if (!firstRow) {
            return null;
        }

        let current = firstRow.parentElement;
        while (current) {
            const style = window.getComputedStyle(current);
            if ((style.overflowY === "auto" || style.overflowY === "scroll") && current.scrollHeight > current.clientHeight + 20) {
                return current;
            }
            current = current.parentElement;
        }
        return null;
    }

    function buildScanPositions(scroller) {
        const positions = [];
        const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        const step = Math.max(240, Math.floor(scroller.clientHeight * 0.75));
        for (let position = 0; position <= maxScrollTop; position += step) {
            positions.push(position);
        }
        if (!positions.length || positions[positions.length - 1] !== maxScrollTop) {
            positions.push(maxScrollTop);
        }
        return Array.from(new Set(positions));
    }

    function findNearestVisibleSectionTitle(row) {
        let current = row.previousElementSibling;
        while (current) {
            const heading = current.querySelector(SELECTORS.sectionHeading);
            if (heading) {
                return normalizeText(heading.textContent);
            }
            current = current.previousElementSibling;
        }
        return "";
    }

    function resolveSectionTitleForTop(rowTop, headers) {
        let match = "";
        headers.forEach((header) => {
            if (header.top <= rowTop) {
                match = header.title;
            }
        });
        return match;
    }

    function readAbsoluteTop(element, scroller) {
        const topFromStyle = Number.parseFloat(element.style.top || "");
        if (Number.isFinite(topFromStyle)) {
            return topFromStyle;
        }
        const scrollerRect = scroller.getBoundingClientRect();
        const elementRect = element.getBoundingClientRect();
        return elementRect.top - scrollerRect.top + scroller.scrollTop;
    }

    function pickText(root, selector) {
        const node = root.querySelector(selector);
        return normalizeText(node?.textContent || "");
    }

    function normalizeText(value) {
        return String(value || "")
            .replace(/\s+/g, " ")
            .replace(/^[\s\u00a0]+|[\s\u00a0]+$/g, "")
            .trim();
    }

    function parseWeekdayToken(text) {
        const match = text.match(/^(?:周|星期)([一二三四五六日天])$/);
        if (!match) {
            return null;
        }
        return WEEKDAY_INDEX[match[1]];
    }

    function resolveWeekday(referenceDate, weekday, preferPast) {
        const currentWeekday = referenceDate.getDay();
        if (preferPast) {
            let delta = currentWeekday - weekday;
            if (delta <= 0) {
                delta += 7;
            }
            return addDays(referenceDate, -delta);
        }
        const delta = (weekday - currentWeekday + 7) % 7;
        return addDays(referenceDate, delta);
    }

    function toMinutes(text) {
        const match = text.match(/^(\d{1,2}):(\d{2})$/);
        if (!match) {
            return Number.MAX_SAFE_INTEGER;
        }
        return Number(match[1]) * 60 + Number(match[2]);
    }

    function startOfDay(date) {
        const value = new Date(date);
        value.setHours(0, 0, 0, 0);
        return value;
    }

    function startOfMonth(date) {
        return new Date(date.getFullYear(), date.getMonth(), 1);
    }

    function startOfWeek(date) {
        const value = startOfDay(date);
        const weekday = value.getDay();
        const offset = -weekday;
        return addDays(value, offset);
    }

    function addMonths(date, diff) {
        return new Date(date.getFullYear(), date.getMonth() + diff, 1);
    }

    function addDays(date, diff) {
        const value = new Date(date);
        value.setDate(value.getDate() + diff);
        return startOfDay(value);
    }

    function buildDate(year, month, day) {
        return new Date(year, month - 1, day);
    }

    function differenceInDays(left, right) {
        const oneDay = 24 * 60 * 60 * 1000;
        return Math.round((startOfDay(left) - startOfDay(right)) / oneDay);
    }

    function toDateKey(date) {
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, "0");
        const day = String(date.getDate()).padStart(2, "0");
        return `${year}-${month}-${day}`;
    }

    function formatDateLabel(date) {
        return `${date.getMonth() + 1}月${date.getDate()}日`;
    }

    function formatMonthLabel(date) {
        return `${date.getFullYear()}年${date.getMonth() + 1}月`;
    }

    function formatCollectedAt(timestamp) {
        const date = new Date(timestamp);
        return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")} 更新`;
    }

    function el(tagName, className, text) {
        const node = document.createElement(tagName);
        if (className) {
            node.className = className;
        }
        if (text !== undefined) {
            node.textContent = text;
        }
        return node;
    }

    function colorFromSeed(seed) {
        let hash = 0;
        const value = String(seed || "fallback");
        for (let index = 0; index < value.length; index += 1) {
            hash = (hash * 31 + value.charCodeAt(index)) % 360;
        }
        return `hsl(${hash} 58% 42%)`;
    }

    function cssEscape(value) {
        if (window.CSS && typeof window.CSS.escape === "function") {
            return window.CSS.escape(value);
        }
        return String(value).replace(/"/g, '\\"');
    }

    function settleDom(delayMs) {
        return new Promise((resolve) => {
            window.setTimeout(resolve, delayMs);
        });
    }

    function getStyles() {
        return `
      :host {
        all: initial;
        position: fixed;
        right: 0;
        bottom: 0;
        width: 0;
        height: 0;
        display: block;
        overflow: visible;
        z-index: 40;
      }

      :host([data-open="true"]) {
        inset: 0;
        width: auto;
        height: auto;
        overflow: hidden;
      }

      .root {
        position: absolute;
        inset: 0;
        width: 0;
        height: 0;
        pointer-events: none;
        font-family: "Avenir Next", "PingFang SC", "Hiragino Sans GB", sans-serif;
      }

      :host([data-open="true"]) .root {
        width: auto;
        height: auto;
      }

      .launcher {
        position: fixed;
        right: 24px;
        bottom: 24px;
        display: flex;
        flex-direction: column;
        gap: 10px;
        pointer-events: none;
        z-index: 50;
      }

      .launcher-button {
        pointer-events: auto;
        border: 0;
        border-radius: 999px;
        padding: 14px 18px;
        font-size: 14px;
        font-weight: 700;
        letter-spacing: 0.04em;
        cursor: pointer;
        transition: transform 120ms ease, box-shadow 120ms ease, opacity 120ms ease;
        transform: translateY(-12px);
      }

      .launcher-button:hover {
        transform: translateY(-10px);
      }

      .launcher-button:disabled {
        opacity: 0.55;
        cursor: default;
        transform: none;
      }

      .launcher-open {
        background: linear-gradient(135deg, #0f766e, #1f6b75);
        color: #f8f6ef;
        box-shadow: 0 16px 42px rgba(15, 118, 110, 0.28);
      }

      .launcher-close {
        background: rgba(22, 56, 59, 0.96);
        color: #f8f6ef;
        box-shadow: 0 16px 42px rgba(12, 27, 31, 0.22);
      }

      .overlay {
        position: absolute;
        inset: 0;
        display: block;
        z-index: 10;
        pointer-events: none;
      }

      .backdrop {
        display: none;
      }

      .panel {
        position: absolute;
        inset: 0;
        width: auto;
        height: auto;
        display: flex;
        flex-direction: column;
        pointer-events: auto;
        border-radius: 0;
        overflow: hidden;
        background:
          linear-gradient(180deg, rgba(255, 251, 240, 0.98), rgba(247, 244, 235, 0.98)),
          #fff9ed;
        color: #19343a;
        box-shadow: none;
      }

      .toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 10px 16px;
        background: linear-gradient(180deg, rgba(22, 127, 107, 0.10), rgba(255, 255, 255, 0));
        border-bottom: 1px solid rgba(25, 52, 58, 0.08);
      }

      .brand {
        min-width: 0;
        display: flex;
                align-items: flex-start;
        gap: 10px;
        flex: 1;
      }

            .brand-copy {
                min-width: 0;
                display: flex;
                flex: 1;
                flex-direction: column;
                align-items: flex-start;
                gap: 2px;
            }

      .eyebrow {
        display: none;
      }

      .title {
        margin: 0;
        font-size: 18px;
        line-height: 1.1;
        white-space: nowrap;
      }

      .subtitle {
        margin: 0;
        color: #56706d;
        font-size: 12px;
        line-height: 1.3;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

            .repo-link {
                color: #0f766e;
                font-size: 12px;
                line-height: 1.35;
                text-decoration: none;
                word-break: break-all;
            }

            .repo-link:hover {
                text-decoration: underline;
            }

      .actions {
        display: flex;
        align-items: center;
        gap: 8px;
        justify-content: flex-end;
        flex-shrink: 0;
      }

      .actions button {
        border: 1px solid rgba(25, 52, 58, 0.12);
        background: rgba(255, 255, 255, 0.88);
        color: #16383b;
        border-radius: 999px;
        padding: 8px 12px;
        cursor: pointer;
        font-weight: 600;
        font-size: 13px;
      }

      .overview-toggle[aria-expanded="true"] {
        background: #16383b;
        color: #f8f6ef;
        border-color: transparent;
      }

      .body {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
      }

      .calendar-panel {
        flex: 1;
        min-width: 0;
        min-height: 0;
        padding: 12px 16px 16px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        overflow: hidden;
      }

      .month-bar {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 12px;
      }

      .month-label {
        margin: 0;
        font-size: 20px;
      }

      .month-meta {
        font-size: 12px;
        color: #56706d;
      }

      .weekdays,
      .grid {
        display: grid;
        grid-template-columns: repeat(7, minmax(0, 1fr));
        gap: 8px;
      }

      .weekday {
        padding: 4px 6px;
        text-align: right;
        color: #6b7e7a;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.06em;
      }
      .grid {
        flex: 1;
        min-height: 0;
        display: grid;
        grid-template-columns: repeat(7, minmax(0, 1fr));
        gap: 8px;
        overflow-y: auto;
        overflow-x: hidden;
        align-content: start;
        align-items: start;
        padding-right: 2px;
        scrollbar-gutter: stable;
        overscroll-behavior: contain;
        --day-cell-min-height: 104px;
        grid-auto-rows: max-content;
      }

      .day-cell {
        display: flex;
        flex-direction: column;
        align-self: start;
        height: auto;
        border-radius: 16px;
        background: rgba(255, 255, 255, 0.86);
        border: 1px solid rgba(25, 52, 58, 0.08);
        overflow: hidden;
        min-height: var(--day-cell-min-height);
      }

      .day-cell.today {
        border-color: rgb(255, 0, 0);
        box-shadow: inset 0 0 0 1px rgba(21, 127, 107, 0.16);
      }

      .day-cell.muted {
        opacity: 0.5;
      }

      .day-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 8px 10px 4px;
      }

      .day-number {
        font-weight: 800;
        font-size: 15px;
      }

      .day-count {
        min-width: 18px;
        text-align: center;
        font-size: 11px;
        color: #57726f;
      }

      .day-events {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 0 8px 8px;
      }

      .event,
      .unscheduled-item {
        width: 100%;
        text-align: left;
        border: 0;
        cursor: pointer;
        background: linear-gradient(180deg, rgba(255, 255, 255, 0.96), rgba(244, 247, 245, 0.94));
        box-shadow: inset 0 0 0 1px rgba(25, 52, 58, 0.08);
        position: relative;
        color: #173338;
      }

      .event {
        border-radius: 10px;
        padding: 6px 8px 6px 10px;
      }

      .unscheduled-item {
        border-radius: 14px;
        padding: 10px 11px;
      }

      .event::before,
      .unscheduled-item::before {
        content: "";
        position: absolute;
        left: 0;
        border-radius: 999px;
        background: var(--accent, #157f6b);
      }

      .event::before {
        top: 6px;
        bottom: 6px;
        width: 3px;
      }

      .unscheduled-item::before {
        top: 10px;
        bottom: 10px;
        width: 4px;
      }

      .event-line {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        align-items: center;
        gap: 6px;
        margin-left: 8px;
        min-width: 0;
      }

      .event-time {
        font-size: 10px;
        color: #617774;
        font-variant-numeric: tabular-nums;
      }

      .event-project {
        max-width: 72px;
        min-width: 0;
        font-size: 10px;
        color: #617774;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        justify-self: end;
      }

      .event-title,
      .unscheduled-title {
        min-width: 0;
        font-size: 13px;
        font-weight: 700;
        line-height: 1.35;
      }

      .event-title {
        font-size: 12px;
        line-height: 1.25;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .overview-popover {
        position: absolute;
        top: 54px;
        right: 16px;
        width: min(340px, calc(100vw - 32px));
        max-height: calc(100% - 70px);
        display: flex;
        flex-direction: column;
        gap: 12px;
        padding: 12px;
        border-radius: 24px;
        border: 1px solid rgba(25, 52, 58, 0.08);
        background: rgba(255, 249, 237, 0.94);
        box-shadow: 0 22px 56px rgba(12, 27, 31, 0.16);
        backdrop-filter: blur(14px);
        z-index: 20;
        pointer-events: auto;
      }

      .overview-popover[hidden] {
        display: none;
      }

      .unscheduled-title {
        margin-left: 8px;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }

      .summary-card,
      .unscheduled-card {
        border-radius: 22px;
        background: rgba(255, 255, 255, 0.88);
        box-shadow: inset 0 0 0 1px rgba(25, 52, 58, 0.08);
      }

      .summary-card {
        padding: 18px;
      }

      .summary-title,
      .card-header h3 {
        margin: 0;
        font-size: 18px;
      }

      .summary-meta {
        margin: 8px 0 0;
        color: #617774;
        font-size: 13px;
      }

      .summary-stats {
        margin-top: 14px;
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 10px;
      }

      .stat {
        padding: 10px;
        border-radius: 16px;
        background: linear-gradient(180deg, rgba(245, 247, 242, 0.98), rgba(252, 249, 240, 0.98));
      }

      .stat-value {
        display: block;
        font-size: 22px;
        font-weight: 800;
      }

      .stat-label {
        display: block;
        margin-top: 2px;
        font-size: 12px;
        color: #607674;
      }

      .unscheduled-card {
        min-height: 0;
        display: flex;
        flex-direction: column;
        flex: 1;
      }

      .card-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 16px 18px 10px;
        border-bottom: 1px solid rgba(25, 52, 58, 0.08);
      }

      .unscheduled-count {
        color: #5f7673;
        font-size: 13px;
      }

      .unscheduled-list {
        flex: 1;
        min-height: 0;
        overflow: auto;
        padding: 12px 14px 16px;
        scrollbar-gutter: stable;
        overscroll-behavior: contain;
      }

      .grid,
      .day-events,
      .unscheduled-list {
        scrollbar-width: thin;
        scrollbar-color: rgba(21, 127, 107, 0.42) transparent;
      }

      .grid::-webkit-scrollbar,
      .day-events::-webkit-scrollbar,
      .unscheduled-list::-webkit-scrollbar {
        width: 10px;
        height: 10px;
      }

      .grid::-webkit-scrollbar-track,
      .day-events::-webkit-scrollbar-track,
      .unscheduled-list::-webkit-scrollbar-track {
        background: transparent;
      }

      .grid::-webkit-scrollbar-thumb,
      .day-events::-webkit-scrollbar-thumb,
      .unscheduled-list::-webkit-scrollbar-thumb {
        background: rgba(21, 127, 107, 0.36);
        border-radius: 999px;
        border: 2px solid transparent;
        background-clip: padding-box;
      }

      .grid::-webkit-scrollbar-thumb:hover,
      .day-events::-webkit-scrollbar-thumb:hover,
      .unscheduled-list::-webkit-scrollbar-thumb:hover {
        background: rgba(21, 127, 107, 0.54);
        border: 2px solid transparent;
        background-clip: padding-box;
      }

      .unscheduled-items {
        display: flex;
        flex-direction: column;
        gap: 10px;
      }

      .unscheduled-meta,
      .unscheduled-note {
        margin-left: 8px;
        margin-top: 6px;
        color: #607674;
        font-size: 12px;
        line-height: 1.45;
      }

      .message,
      .grid-message {
        display: flex;
        align-items: center;
        justify-content: center;
        min-height: 120px;
        color: #59706d;
        font-size: 14px;
        text-align: center;
      }

      .message.subtle {
        min-height: 72px;
      }

      .empty-slot {
        flex: 1;
      }

      @media (max-width: 1080px) {
        .overview-popover {
          top: 50px;
          right: 12px;
          width: min(320px, calc(100vw - 24px));
          max-height: calc(100% - 62px);
        }
      }

      @media (max-width: 720px) {
        .toolbar {
          flex-direction: column;
          align-items: flex-start;
        }

        .brand {
          width: 100%;
        }

        .actions {
          width: 100%;
          justify-content: flex-start;
          flex-wrap: wrap;
        }

        .calendar-panel {
          padding: 12px;
        }

        .grid {
          --day-cell-min-height: 90px;
          gap: 6px;
        }

        .day-events {
          gap: 3px;
          padding: 0 6px 6px;
        }

        .event {
          padding: 5px 7px 5px 9px;
        }

        .event-line {
          gap: 4px;
          margin-left: 6px;
        }

        .event-project {
          display: none;
        }

        .overview-popover {
          top: 96px;
          left: 12px;
          right: 12px;
          width: auto;
          max-height: calc(100% - 108px);
        }
      }
    `;
    }

    window[GLOBAL_KEY] = {
        state,
        open: openOverlay,
        close: closeOverlay,
        refresh: () => refreshData("debug"),
        collectRawTasks,
        buildNormalizedDataset,
        destroy,
    };

    init();
})();