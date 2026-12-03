import {
	DEFAULT_MAX_BALES_PER_BAY,
	getMaxBalesPerBay,
	getMaxBalesPerIsle,
	OLDS_LOCATION_ID,
	SIMPLY_LOCATION_ID,
} from "./locations.js";

export function capitalize(word) {
	return word.charAt(0).toUpperCase() + word.slice(1);
}

export const HAY_TYPES = [
	{ id: "alfalfa", label: "Alfalfa Hay", stackLabel: "Alfalfa" },
	{ id: "dehy-alfalfa", label: "Dehy Alfalfa", stackLabel: "Dehy Alf" },
	{ id: "timothy-straw", label: "Timothy Straw" },
	{ id: "dehy-timothy", label: "Dehy Timothy", stackLabel: "Dehy Tim" },
	{ id: "timothy", label: "Timothy Hay", stackLabel: "Timothy" },
	{ id: "wheat-straw", label: "Wheat Straw" },
	{ id: "barley-straw", label: "Barley Straw" },
	{ id: "canola-straw", label: "Canola Straw" },
	{ id: "corn-stalks", label: "Corn Stalks", stackLabel: "Corn Stalks" },
	{ id: "mixed-hay", label: "Mixed Hay", stackLabel: "Mix Hay" },
	{ id: "tmr", label: "TMR", stackLabel: "TMR" },
	{ id: "orchard", label: "Orchard", stackLabel: "Orchard" },
];

export function getHayTypeLabel(type) {
	return HAY_TYPES.find((entry) => entry.id === type)?.label ?? capitalize(type.replace(/-/g, " "));
}

export function getHayTypeIdFromLabel(label = "") {
	const normalized = String(label).trim();
	if (!normalized) return null;

	const exact = HAY_TYPES.find((entry) => entry.label === normalized);
	if (exact) return exact.id;

	const loose = HAY_TYPES.find((entry) => getHayTypeLabel(entry.id) === normalized);
	return loose?.id ?? null;
}

export function isStackAfterBoth(stackEl) {
	if (!stackEl) return false;
	if (stackEl.dataset.afterBoth === "true") return true;
	return Boolean(stackEl.closest(".shed__bay-stack-tail"));
}

export function captureStackSnapshot(stackEl) {
	if (!stackEl?.isConnected) return null;

	const { contract } = parseStackKey(stackEl.dataset.stackKey || "");
	const snap = {
		type: getStackType(stackEl),
		contract,
		bales: parseInt(stackEl.dataset.bales, 10) || 0,
		rejected: stackEl.dataset.rejected === "true",
		fill: stackEl.dataset.fill === "true",
		front: isStackFront(stackEl),
		grade: stackEl.dataset.grade || "",
		comment: stripBayFrontCommentTokens(stackEl.dataset.comment || ""),
	};
	if (isStackFront(stackEl) && stackEl.dataset.frontRank) {
		snap.frontRank = Number(stackEl.dataset.frontRank) || 1;
	}
	if (isStackAfterBoth(stackEl)) snap.afterBoth = true;
	return snap;
}

export function getHayTypeStackLabel(type, locationId = OLDS_LOCATION_ID) {
	if (type === "mixed-hay" && locationId === SIMPLY_LOCATION_ID) {
		return "Mixed";
	}

	const entry = HAY_TYPES.find((item) => item.id === type);
	const label = entry?.label ?? capitalize(type.replace(/-/g, " "));

	if (/\bstraw\b/i.test(label)) {
		return label.replace(/\bStraw\b/, "Str");
	}

	return entry?.stackLabel ?? label;
}

export function formatStackKey(type, contract) {
	return `${type}-${contract}`;
}

export function parseStackKey(stackKey = "") {
	const known = HAY_TYPES.find((entry) => stackKey.startsWith(`${entry.id}-`));
	if (known) {
		return { type: known.id, contract: stackKey.slice(known.id.length + 1) };
	}

	const parts = stackKey.split("-");
	return { type: parts[0] || "", contract: parts.slice(1).join("-") };
}

export const BAYS_PER_SHED = 12;

export const MAX_BALES_PER_BAY = DEFAULT_MAX_BALES_PER_BAY;
export const MAX_BALES_PER_ISLE = MAX_BALES_PER_BAY / 2;

function getBayStackLocationId(bayStackEl) {
	return bayStackEl?.dataset?.location || OLDS_LOCATION_ID;
}

export function getIsleMaxBales(isle, locationId = OLDS_LOCATION_ID) {
	return getMaxBalesPerIsle(isle, locationId);
}

const LAYOUT = {
	stackGap: 6,
	stackPaddingTop: 10,
	stackPaddingBottom: 10,
	stackAreaDesktop: 500,
	stackAreaMobile: 450,
	stackAreaMobileBreakpoint: 768,
	shortViewportMax: 560,
	bayChrome: 64,
	minStack: 48,
	baleStep: 50,
	minScaleBales: 100,
	baleSegmentMax: MAX_BALES_PER_ISLE,
};

function isMobileStackLayout() {
	return window.matchMedia(`(max-width: ${LAYOUT.stackAreaMobileBreakpoint}px)`).matches;
}

const SHED_SCROLL_PREF_KEY = "hayshed.shedScrollLayout";
let allowShedScrollPref = false;
let shedScrollOverride = null;

export function isShedScrollLayoutPreferred() {
	return shedScrollOverride === true;
}

export function setShedScrollLayoutPreferred(on) {
	shedScrollOverride = on ? true : false;
	try {
		localStorage.setItem(SHED_SCROLL_PREF_KEY, on ? "1" : "0");
	} catch {
	}
}

export function clearShedScrollLayoutOverride() {
	shedScrollOverride = null;
	try {
		localStorage.removeItem(SHED_SCROLL_PREF_KEY);
	} catch {
	}
}

export function setAllowShedScrollPref(allow) {
	allowShedScrollPref = Boolean(allow);
	if (!allowShedScrollPref) {
		shedScrollOverride = null;
	}
}

function getIdealStackHeightPx(stackEl, bayStackEl) {
	const bales = parseInt(stackEl.dataset.bales, 10) || 0;
	const locationId = getBayStackLocationId(bayStackEl);
	const isle = stackEl.dataset.isle || "both";
	const areaBudget = getStackAreaBudgetValue();
	const bayMax = getMaxBalesPerBay(locationId);
	const pct = getStackHeightPercent(
		bales,
		getIsleMaxBales(isle, locationId),
		areaBudget,
		bayMax,
	);
	const pctPx = Math.max(1, Math.round((pct / 100) * areaBudget));
	if (isStackFill(stackEl)) {
		return Math.max(LAYOUT.minStack, pctPx);
	}
	return Math.max(pctPx, estimateStackRequiredHeight(stackEl));
}

function measureIdealStacksBlockHeight(stacks, bayStackEl) {
	if (!stacks.length) return 0;
	let total = 0;
	stacks.forEach((stack, index) => {
		total += getIdealStackHeightPx(stack, bayStackEl);
		if (index < stacks.length - 1) total += LAYOUT.stackGap;
	});
	return total;
}

function splitBayDirectStacks(bayStackEl) {
	const islesRow = bayStackEl.querySelector(":scope > .shed__isles");
	const directStacks = getDirectStacks(bayStackEl);
	const before = [];
	const after = [];
	const front = [];

	directStacks.forEach((stack) => {
		if (stack.classList.contains("hay-stack--bay-front")) {
			front.push(stack);
			return;
		}
		if (isStackBeforeIslesRow(stack, islesRow)) before.push(stack);
		else after.push(stack);
	});

	return { before, after, front };
}

function sumBaySectionHeights(sectionHeights) {
	let total = 0;
	let sections = 0;
	sectionHeights.forEach((height) => {
		if (!(height > 0)) return;
		if (sections) total += LAYOUT.stackGap;
		total += height;
		sections++;
	});
	return { total, sections };
}

function measureIslePairHeight(bayStackEl, rowEl, measureFn) {
	if (!rowEl) return 0;
	const isle1Stacks = getDirectStacks(rowEl.querySelector(":scope > .shed__isle--1"));
	const isle2Stacks = getDirectStacks(rowEl.querySelector(":scope > .shed__isle--2"));
	return Math.max(measureFn(isle1Stacks, bayStackEl), measureFn(isle2Stacks, bayStackEl));
}

function measureIdealBayContentHeight(bayStackEl) {
	if (!bayStackEl) return 0;

	const { before, after, front } = splitBayDirectStacks(bayStackEl);
	const islesHeight = measureIslePairHeight(
		bayStackEl,
		bayStackEl.querySelector(":scope > .shed__isles"),
		measureIdealStacksBlockHeight,
	);
	const frontIslesHeight = measureIslePairHeight(
		bayStackEl,
		bayStackEl.querySelector(":scope > .shed__bay-stack-tail"),
		measureIdealStacksBlockHeight,
	);
	const { total, sections } = sumBaySectionHeights([
		measureIdealStacksBlockHeight(before, bayStackEl),
		islesHeight,
		measureIdealStacksBlockHeight(after, bayStackEl),
		measureIdealStacksBlockHeight(front, bayStackEl),
		frontIslesHeight,
	]);
	if (!sections) return 0;

	const { top, bottom } = getBayStackPadding(bayStackEl);
	return total + top + bottom;
}

function columnsContentNeedsScroll(columns, chrome) {
	const minBay = LAYOUT.minStack + LAYOUT.stackPaddingTop + LAYOUT.stackPaddingBottom;
	const columnsCap = getAvailableColumnsHeight(columns);
	const bayCap = Math.max(minBay, columnsCap - chrome - 12);

	let maxIdeal = 0;
	columns.querySelectorAll(".shed__bay-stack").forEach((bayStack) => {
		maxIdeal = Math.max(maxIdeal, measureIdealBayContentHeight(bayStack));
	});
	return maxIdeal > bayCap + 2;
}

function reflectShedLayoutToggle(scrollOn) {
	const toggle = document.getElementById("shedLayoutScrollSwitch");
	if (!toggle || toggle.hidden) return;
	toggle.setAttribute("aria-checked", scrollOn ? "true" : "false");
	toggle.setAttribute(
		"aria-label",
		scrollOn ? "Switch to fit-to-screen shed layout" : "Switch to scrollable shed layout",
	);
	toggle.title = scrollOn ? "Layout: scroll (auto)" : "Layout: fit to screen (auto)";
	if (shedScrollOverride !== null) {
		toggle.title = scrollOn ? "Layout: scroll (manual)" : "Layout: fit to screen (manual)";
	}
}

function shouldFitColumnsToViewport(columns = null, chrome = LAYOUT.bayChrome) {
	if (allowShedScrollPref && shedScrollOverride !== null) {
		return !shedScrollOverride;
	}

	const vh = getViewportHeight();
	if (vh > 0 && vh <= LAYOUT.shortViewportMax) return false;
	if (window.matchMedia("(orientation: landscape) and (max-height: 700px)").matches) {
		return false;
	}
	if (columns && columnsContentNeedsScroll(columns, chrome)) return false;
	return true;
}

function isFittingColumnsToViewport() {
	return !document.body.classList.contains("page--shed-scroll");
}

export function getStackAreaBudgetValue() {
	return isMobileStackLayout() ? LAYOUT.stackAreaMobile : LAYOUT.stackAreaDesktop;
}

export function getStandardBayStackContentHeight() {
	const budget = getStackAreaBudgetValue();
	return budget + LAYOUT.stackPaddingTop + LAYOUT.stackPaddingBottom;
}

export function getBaseColumnHeight() {
	return getStandardBayStackContentHeight() + LAYOUT.bayChrome;
}

function getViewportHeight() {
	return Math.round(window.visualViewport?.height || window.innerHeight || document.documentElement.clientHeight || 0);
}

function getWrapperBottomPadding() {
	const wrapper = document.querySelector(".page__wrapper");
	if (!wrapper) return 12;

	const style = getComputedStyle(wrapper);
	return (
		parseFloat(style.paddingBottom) ||
		parseFloat(style.paddingTop) ||
		12
	);
}

function getAvailableColumnsHeight(columns) {
	const vh = getViewportHeight();
	if (!columns || vh <= 0) return getBaseColumnHeight();

	const sheds = columns.closest("#Sheds");
	if (sheds) {
		sheds.style.removeProperty("padding-bottom");
	}

	const absTop =
		columns.getBoundingClientRect().top + (window.scrollY || window.pageYOffset || 0);

	let bottomReserve = getWrapperBottomPadding();
	const panel = columns.closest(".shed-tabs__panel");
	if (panel) {
		bottomReserve += parseFloat(getComputedStyle(panel).paddingBottom) || 0;
	}
	if (sheds) {
		bottomReserve += parseFloat(getComputedStyle(sheds).paddingBottom) || 0;
	}

	const available = Math.floor(vh - absTop - bottomReserve);
	return Math.max(160, available);
}

function getBayChromeForColumns(columns) {
	if (!columns) return LAYOUT.bayChrome;

	const stored = parseFloat(columns.dataset.bayChrome);
	if (!Number.isNaN(stored) && stored > 0) return stored;

	return LAYOUT.bayChrome;
}

function measureBayChromeForColumns(columns) {
	let maxChrome = LAYOUT.bayChrome;

	columns?.querySelectorAll(".shed__bay").forEach((bay) => {
		const label = bay.querySelector(".shed__bay-label");
		if (!label) return;

		const stats = bay.querySelector(".shed__bay-stats");
		const labelStyle = window.getComputedStyle(label);
		const marginBottom = parseFloat(labelStyle.marginBottom) || 0;
		const exit = bay.querySelector(".shed__bay-exit");
		const exitHeight = exit ? exit.offsetHeight : 0;
		const statsHeight = stats ? stats.offsetHeight : 0;
		const chrome = label.offsetHeight + marginBottom + exitHeight + statsHeight;

		if (chrome > maxChrome) maxChrome = chrome;
	});

	return maxChrome;
}

function getMinStackPercent(areaBudget) {
	return (LAYOUT.minStack / areaBudget) * 100;
}

function getScaleTiers(baleCount) {
	if (baleCount < LAYOUT.minScaleBales) return 0;
	return Math.floor((baleCount - LAYOUT.minScaleBales) / LAYOUT.baleStep) + 1;
}

function getMaxScaleTiersForSegment(segmentMax) {
	if (segmentMax < LAYOUT.minScaleBales) return 1;
	return Math.floor((segmentMax - LAYOUT.minScaleBales) / LAYOUT.baleStep) + 1;
}

function percentForScaleTiers(tier, maxTiers, maxPercent, areaBudget) {
	const minPct = getMinStackPercent(areaBudget);
	if (tier <= 0) return minPct;
	const pct = minPct + (tier / Math.max(1, maxTiers)) * (maxPercent - minPct);
	return Math.round(pct * 100) / 100;
}

export function getStackHeightPercent(baleCount, maxBales, areaBudget = LAYOUT.stackAreaDesktop, bayMax = MAX_BALES_PER_BAY) {
	if (baleCount <= 0) return 0;

	const segmentMax = maxBales >= bayMax ? bayMax / 2 : maxBales;
	const halfPercent = 50;
	const maxTiers = getMaxScaleTiersForSegment(segmentMax);

	if (maxBales <= segmentMax || baleCount <= segmentMax) {
		return percentForScaleTiers(getScaleTiers(baleCount), maxTiers, halfPercent, areaBudget);
	}

	const secondOffset = baleCount - segmentMax;
	const secondMaxTiers = Math.max(1, Math.ceil(segmentMax / LAYOUT.baleStep));
	const secondTier = Math.min(Math.ceil(secondOffset / LAYOUT.baleStep), secondMaxTiers);
	return Math.round((halfPercent + (secondTier / secondMaxTiers) * halfPercent) * 100) / 100;
}

export function getStackHeightPx(baleCount, maxBales, areaBudget = LAYOUT.stackAreaDesktop, bayMax = MAX_BALES_PER_BAY) {
	const pct = getStackHeightPercent(baleCount, maxBales, areaBudget, bayMax);
	return Math.round((pct / 100) * areaBudget);
}

export function getBayFillPercent(total, maxBales = DEFAULT_MAX_BALES_PER_BAY) {
	if (total <= 0) return 0;
	if (total >= maxBales) return 100;
	const percent = Math.floor((total / maxBales) * 100);
	return Math.max(percent, 1);
}

function getDirectStacks(container) {
	if (!container) return [];
	return [...container.children].filter((el) => el.classList.contains("hay-stack"));
}

function applyAllStackHeights(bayStackEl) {
	const locationId = getBayStackLocationId(bayStackEl);

	getDirectStacks(bayStackEl).forEach((stack) => {
		const bales = parseInt(stack.dataset.bales, 10) || 0;
		setStackHeight(stack, bales, getIsleMaxBales("both", locationId));
	});

	["1", "2"].forEach((isleNum) => {
		[
			getMainIsleContainer(bayStackEl, isleNum),
			bayStackEl.querySelector(`:scope > .shed__bay-stack-tail > .shed__isle--${isleNum}`),
		].forEach((isleEl) => {
			getDirectStacks(isleEl).forEach((stack) => {
				const bales = parseInt(stack.dataset.bales, 10) || 0;
				setStackHeight(stack, bales, getIsleMaxBales(isleNum, locationId));
			});
		});
	});
}

function redistributeBayStackHeights(bayStackEl) {
	applyAllStackHeights(bayStackEl);
}

function getBayStackPadding(bayStackEl) {
	const style = getComputedStyle(bayStackEl);
	return {
		top: parseFloat(style.paddingTop) || LAYOUT.stackPaddingTop,
		bottom: parseFloat(style.paddingBottom) || LAYOUT.stackPaddingBottom,
	};
}

function getStackAreaBudgetForBay(bayStackEl) {
	if (!bayStackEl) return getStackAreaBudgetValue();

	const val = getComputedStyle(bayStackEl).getPropertyValue("--stack-area-height").trim();
	const parsed = parseFloat(val);
	return parsed > 0 ? parsed : getStackAreaBudgetValue();
}

function getStackAreaBudgetForStack(stackEl) {
	if (!stackEl) return getStackAreaBudgetValue();

	const own = stackEl.style.getPropertyValue("--stack-area-height").trim();
	const ownParsed = parseFloat(own);
	if (ownParsed > 0) return ownParsed;

	return getStackAreaBudgetForBay(stackEl.closest(".shed__bay-stack"));
}

function getVerticalStackGaps(stackCount) {
	return Math.max(0, stackCount - 1) * LAYOUT.stackGap;
}

function measureBayGapReserve(bayStackEl) {
	const { before, after, front } = splitBayDirectStacks(bayStackEl);
	const mainIsles = bayStackEl.querySelector(":scope > .shed__isles");
	const frontIsles = bayStackEl.querySelector(":scope > .shed__bay-stack-tail");
	const isle1 = getDirectStacks(mainIsles?.querySelector(":scope > .shed__isle--1"));
	const isle2 = getDirectStacks(mainIsles?.querySelector(":scope > .shed__isle--2"));
	const front1 = getDirectStacks(frontIsles?.querySelector(":scope > .shed__isle--1"));
	const front2 = getDirectStacks(frontIsles?.querySelector(":scope > .shed__isle--2"));
	const blocks = [
		before.length,
		Math.max(isle1.length, isle2.length),
		after.length,
		front.length,
		Math.max(front1.length, front2.length),
	];

	let gaps = 0;
	blocks.forEach((count) => {
		if (count > 1) gaps += count - 1;
	});
	const sections = blocks.filter((count) => count > 0).length;
	if (sections > 1) gaps += sections - 1;
	return gaps * LAYOUT.stackGap;
}

function applyBayStackAreaBudget(bayStackEl, { fitToBay = true } = {}) {
	if (!bayStackEl || bayStackEl.clientHeight <= 0) return;

	bayStackEl.querySelectorAll(".hay-stack").forEach((stack) => {
		stack.style.removeProperty("--stack-area-height");
	});

	const base = getStackAreaBudgetValue();
	if (!fitToBay) {
		bayStackEl.style.setProperty("--stack-area-height", `${base}px`);
		return;
	}

	const { top, bottom } = getBayStackPadding(bayStackEl);
	const gapReserve = measureBayGapReserve(bayStackEl);
	const inner = Math.max(
		LAYOUT.minStack,
		bayStackEl.clientHeight - top - bottom - gapReserve,
	);
	bayStackEl.style.setProperty("--stack-area-height", `${inner}px`);
}

function bayStackContentOverflows(bayStackEl) {
	if (!bayStackEl || bayStackEl.clientHeight <= 0) return false;
	return measureBayContentHeightRaw(bayStackEl) > bayStackEl.clientHeight + 1;
}

function fitBayContentToHeight(bayStackEl) {
	if (!bayStackEl || bayStackEl.clientHeight <= 0) return false;
	if (!bayStackContentOverflows(bayStackEl)) return false;

	const stacks = [...getBayStacks(bayStackEl)].filter((stack) => !isStackFill(stack));
	if (!stacks.length) {
		softenFillStackMinimums(bayStackEl);
		expandFillStacksToFreeSpace(bayStackEl);
		return bayStackContentOverflows(bayStackEl);
	}

	const available = bayStackEl.clientHeight;
	const needed = measureBayContentHeightRaw(bayStackEl);
	const { top, bottom } = getBayStackPadding(bayStackEl);
	const innerAvail = Math.max(LAYOUT.minStack, available - top - bottom);
	const innerNeeded = Math.max(1, needed - top - bottom);
	const scale = Math.max(0.05, Math.min(1, innerAvail / innerNeeded));

	stacks.forEach((stack) => {
		const h = stack.offsetHeight || parseFloat(stack.style.height) || MIN_FIT_STACK_PX;
		applyStackBoxHeight(stack, Math.max(MIN_FIT_STACK_PX, h * scale));
	});

	softenFillStackMinimums(bayStackEl);
	expandFillStacksToFreeSpace(bayStackEl);
	fitAllStackFontsInBay(bayStackEl);
	return true;
}

function measureBayContentHeightRaw(bayStackEl) {
	if (!bayStackEl) return 0;

	const { before, after, front } = splitBayDirectStacks(bayStackEl);
	const islesHeight = measureIslePairHeight(
		bayStackEl,
		bayStackEl.querySelector(":scope > .shed__isles"),
		measureStacksBlockHeight,
	);
	const frontIslesHeight = measureIslePairHeight(
		bayStackEl,
		bayStackEl.querySelector(":scope > .shed__bay-stack-tail"),
		measureStacksBlockHeight,
	);

	const { total, sections } = sumBaySectionHeights([
		measureStacksBlockHeight(before, bayStackEl),
		islesHeight,
		measureStacksBlockHeight(after, bayStackEl),
		measureStacksBlockHeight(front, bayStackEl),
		frontIslesHeight,
	]);
	if (!sections) return 0;

	const { top, bottom } = getBayStackPadding(bayStackEl);
	return total + top + bottom;
}

function scaleStackAreaBudgets(bayStackEl, scale) {
	if (!(scale > 0) || scale >= 0.999) return;

	const shrink = (el) => {
		const current =
			parseFloat(el.style.getPropertyValue("--stack-area-height")) ||
			getStackAreaBudgetForBay(bayStackEl);
		el.style.setProperty("--stack-area-height", `${Math.max(8, current * scale)}px`);
	};

	shrink(bayStackEl);
	bayStackEl.querySelectorAll(".hay-stack").forEach((stack) => {
		if (stack.style.getPropertyValue("--stack-area-height").trim()) {
			shrink(stack);
		}
	});
}

const MIN_FIT_STACK_PX = 18;
const STACK_FONT_MAX_PX = 12;
const STACK_FONT_MAX_FULL_PX = 12;
const STACK_FONT_MIN_PX = 10;
const STACK_PAD_Y = 10;
const STACK_LINE_GAP = 2;
const STACK_LINE_HEIGHT = 1.2;

function getVisibleStackTextEls(stackEl) {
	return [
		...stackEl.querySelectorAll(
			".hay-stack__type, .hay-stack__contract, .hay-stack__grade, .hay-stack__count, .hay-stack__comment",
		),
	].filter((el) => !el.hidden && !el.hasAttribute("hidden") && String(el.textContent || "").trim());
}

function countStackTextLines(stackEl) {
	let lines = 0;
	getVisibleStackTextEls(stackEl).forEach((el) => {
		if (el.classList.contains("hay-stack__comment")) {
			const words = [...el.querySelectorAll(".hay-stack__comment-word")].filter(
				(word) => !word.hidden && !word.hasAttribute("hidden") && String(word.textContent || "").trim(),
			);
			lines += words.length <= 1 ? 1 : 2;
			return;
		}
		lines += 1;
	});
	return Math.max(1, lines);
}

function getStackFontSizeForBales(baleCount) {
	const bales = Math.max(0, parseInt(baleCount, 10) || 0);
	if (bales < 50) return 10;
	if (bales <= 200) return 10.5;
	if (bales <= 350) return 11;
	if (bales <= 500) return 11.5;
	return 12;
}

function getStackFontSizeForStack(stackEl) {
	const bales = parseInt(stackEl?.dataset.bales, 10) || 0;
	const maxPx = stackEl?.classList.contains("hay-stack--full")
		? STACK_FONT_MAX_FULL_PX
		: STACK_FONT_MAX_PX;
	return Math.min(maxPx, getStackFontSizeForBales(bales));
}

function estimateStackRequiredHeight(stackEl) {
	const fontPx = getStackFontSizeForStack(stackEl);
	const line = fontPx * STACK_LINE_HEIGHT;
	const lines = Math.max(1, countStackTextLines(stackEl));
	return Math.ceil(STACK_PAD_Y + lines * line + Math.max(0, lines - 1) * STACK_LINE_GAP);
}

function measureStackTextHeightPx(stackEl) {
	if (!stackEl) return MIN_FIT_STACK_PX;

	applyStackFontSize(stackEl, getStackFontSizeForStack(stackEl));

	const prev = {
		height: stackEl.style.height,
		minHeight: stackEl.style.minHeight,
		maxHeight: stackEl.style.maxHeight,
		justify: stackEl.style.justifyContent,
	};

	stackEl.style.height = "auto";
	stackEl.style.minHeight = "0";
	stackEl.style.maxHeight = "none";
	stackEl.style.justifyContent = "flex-start";
	void stackEl.offsetHeight;

	const measured = Math.ceil(Math.max(stackEl.scrollHeight || 0, stackEl.offsetHeight || 0));

	stackEl.style.height = prev.height;
	stackEl.style.minHeight = prev.minHeight;
	stackEl.style.maxHeight = prev.maxHeight;
	if (prev.justify) stackEl.style.justifyContent = prev.justify;
	else stackEl.style.removeProperty("justify-content");

	return Math.max(
		MIN_FIT_STACK_PX,
		measured,
		estimateStackRequiredHeight(stackEl),
	);
}

function applyStackBoxHeight(stackEl, px) {
	const h = Math.max(MIN_FIT_STACK_PX, Math.round(px));
	stackEl.style.height = `${h}px`;
	stackEl.style.minHeight = `${h}px`;
	stackEl.style.maxHeight = `${h}px`;
	stackEl.dataset.contentMinHeight = String(h);
}

function lockNonFillStackHeight(stackEl) {
	if (!stackEl || isStackFill(stackEl)) return;

	const bayStack = stackEl.closest(".shed__bay-stack");
	if (!bayStack) return;

	const bales = parseInt(stackEl.dataset.bales, 10) || 0;
	const locationId = getBayStackLocationId(bayStack);
	const maxBales = getIsleMaxBales(stackEl.dataset.isle || "both", locationId);
	const areaBudget = getStackAreaBudgetForStack(stackEl);
	const bayMax = getMaxBalesPerBay(locationId);
	const pct = getStackHeightPercent(bales, maxBales, areaBudget, bayMax);
	const pctPx = Math.max(1, Math.round((pct / 100) * areaBudget));
	const required = measureStackTextHeightPx(stackEl);
	const px = Math.max(pctPx, required);

	stackEl.style.setProperty("--stack-height", String(pct));
	applyStackBoxHeight(stackEl, px);
	stackEl.dataset.contentMinHeight = String(required);
}

function softenFillStackMinimums(bayStackEl) {
	[...getBayStacks(bayStackEl)].forEach((stack) => {
		if (!isStackFill(stack)) return;
		stack.style.setProperty("--stack-height", "0");
		stack.style.removeProperty("height");
		stack.style.removeProperty("max-height");
		stack.style.minHeight = `${LAYOUT.minStack}px`;
		delete stack.dataset.contentMinHeight;
	});
}

function stackTextOverflowsBox(stackEl) {
	const desc = stackEl.querySelector(".hay-stack__desc");
	const comment = stackEl.querySelector(".hay-stack__comment");
	const prev = {
		justify: stackEl.style.justifyContent,
		descJustify: desc?.style.justifyContent || "",
		commentHeight: comment?.style.height || "",
		commentOverflow: comment?.style.overflow || "",
	};

	stackEl.style.justifyContent = "flex-start";
	if (desc) desc.style.justifyContent = "flex-start";
	if (comment) {
		comment.style.height = "auto";
		comment.style.overflow = "visible";
	}
	void stackEl.offsetHeight;

	const overflows =
		stackEl.scrollHeight > stackEl.clientHeight + 1 ||
		(desc && desc.scrollHeight > stackEl.clientHeight - STACK_PAD_Y + 1);

	stackEl.style.justifyContent = prev.justify;
	if (!prev.justify) stackEl.style.removeProperty("justify-content");
	if (desc) {
		if (prev.descJustify) desc.style.justifyContent = prev.descJustify;
		else desc.style.removeProperty("justify-content");
	}
	if (comment) {
		if (prev.commentHeight) comment.style.height = prev.commentHeight;
		else comment.style.removeProperty("height");
		if (prev.commentOverflow) comment.style.overflow = prev.commentOverflow;
		else comment.style.removeProperty("overflow");
	}

	return overflows;
}

function stackTextOverflowsWidth(stackEl) {
	return getVisibleStackTextEls(stackEl).some((el) => {
		if (el.classList.contains("hay-stack__comment")) return false;
		return el.scrollWidth > el.clientWidth + 1;
	});
}

function applyStackFontSize(stackEl, fontPx) {
	const px = Math.round(fontPx * 10) / 10;
	stackEl.style.setProperty("--stack-font-size", `${px}px`);
	stackEl.style.fontSize = `${px}px`;
	return px;
}

function fitStackFontToBox(stackEl) {
	let fontPx = getStackFontSizeForStack(stackEl);
	applyStackFontSize(stackEl, fontPx);

	while (fontPx > STACK_FONT_MIN_PX && stackTextOverflowsWidth(stackEl)) {
		fontPx = Math.round((fontPx - 0.5) * 10) / 10;
		applyStackFontSize(stackEl, fontPx);
	}

	return fontPx;
}

function growStackToFitText(stackEl) {
	if (!stackEl || isStackFill(stackEl)) return false;

	fitStackFontToBox(stackEl);
	if (!stackTextOverflowsBox(stackEl)) return false;

	const current = parseFloat(stackEl.style.height) || stackEl.clientHeight || 0;
	const needed = Math.ceil(
		Math.max(current + 2, measureStackTextHeightPx(stackEl) + 2),
	);
	if (needed <= current + 1) return false;

	applyStackBoxHeight(stackEl, needed);
	fitStackFontToBox(stackEl);
	return true;
}

function fitAllStackFontsInBay(bayStackEl) {
	[...getBayStacks(bayStackEl)].forEach((stack) => fitStackFontToBox(stack));
}

function ensureBayStackTextFits(bayStackEl) {
	[...getBayStacks(bayStackEl)].forEach((stack) => {
		growStackToFitText(stack);
	});

	[...getBayStacks(bayStackEl)].forEach((stack) => {
		fitStackFontToBox(stack);
		if (stackTextOverflowsBox(stack)) growStackToFitText(stack);
	});

	if (isFittingColumnsToViewport()) {
		expandFillStacksToFreeSpace(bayStackEl);
		fitAllStackFontsInBay(bayStackEl);
	}
}

function compressBayStacksToFit(bayStackEl) {
	if (!bayStackEl || bayStackEl.clientHeight <= 0) return;
	if ([...getBayStacks(bayStackEl)].some(isStackFill)) {
		softenFillStackMinimums(bayStackEl);
	}
}

function expandFillStacksToFreeSpace(bayStackEl) {
	if (!bayStackEl || bayStackEl.clientHeight <= 0) return;

	const fillStacks = [...getBayStacks(bayStackEl)].filter(isStackFill);
	if (!fillStacks.length) return;

	bayStackEl.classList.add("shed__bay-stack--has-fill");
	fillStacks.forEach((stack) => {
		stack.style.marginTop = "0";
	});

	const { top, bottom } = getBayStackPadding(bayStackEl);
	const inner = Math.max(0, bayStackEl.clientHeight - top - bottom);

	const islesRow = bayStackEl.querySelector(":scope > .shed__isles");
	const frontIslesRow = bayStackEl.querySelector(":scope > .shed__bay-stack-tail");
	const isleHasStacks = Boolean(islesRow?.querySelector(".hay-stack"));
	const frontIsleHasStacks = Boolean(frontIslesRow?.querySelector(".hay-stack"));
	const isleBlock = isleHasStacks ? (islesRow?.getBoundingClientRect().height || 0) : 0;
	const frontIsleBlock = frontIsleHasStacks
		? (frontIslesRow?.getBoundingClientRect().height || 0)
		: 0;

	const directStacks = getDirectStacks(bayStackEl);
	const directNonFill = directStacks.filter((stack) => !isStackFill(stack));
	const directFill = directStacks.filter(isStackFill);

	let used = getVerticalStackGaps(directStacks.length);
	if (isleHasStacks && directStacks.length) used += LAYOUT.stackGap;
	if (frontIsleHasStacks && (directStacks.length || isleHasStacks)) used += LAYOUT.stackGap;
	directNonFill.forEach((stack) => {
		used += stack.offsetHeight || parseFloat(stack.style.height) || 0;
	});
	used += isleBlock;
	used += frontIsleBlock;

	["1", "2"].forEach((isleNum) => {
		[
			getMainIsleContainer(bayStackEl, isleNum),
			frontIslesRow?.querySelector(`:scope > .shed__isle--${isleNum}`),
		].forEach((isleEl) => {
			if (!isleEl) return;
			const isleFills = getDirectStacks(isleEl).filter(isStackFill);
			if (!isleFills.length) return;

			const isleStacks = getDirectStacks(isleEl);
			const isleNonFill = isleStacks.filter((stack) => !isStackFill(stack));
			let isleUsed = getVerticalStackGaps(isleStacks.length);
			isleNonFill.forEach((stack) => {
				isleUsed += stack.offsetHeight || parseFloat(stack.style.height) || 0;
			});
			const isleInner = Math.max(0, isleEl.clientHeight || 0);
			const isleRemaining = Math.max(MIN_FIT_STACK_PX, isleInner - isleUsed);
			const eachIsle = Math.floor(isleRemaining / isleFills.length);
			isleFills.forEach((stack) => {
				applyStackBoxHeight(stack, eachIsle);
				stack.style.marginTop = "0";
			});
		});
	});

	if (!directFill.length) return;

	const remaining = Math.max(MIN_FIT_STACK_PX, inner - used);
	const each = Math.floor(remaining / directFill.length);
	directFill.forEach((stack) => {
		applyStackBoxHeight(stack, each);
		stack.style.marginTop = "0";
	});
}

function finalizeBayStackLayout(bayStackEl) {
	const fitViewport = isFittingColumnsToViewport();

	[...getBayStacks(bayStackEl)].forEach((stack) => {
		stack.style.removeProperty("min-height");
		stack.style.removeProperty("height");
		stack.style.removeProperty("max-height");
		stack.style.removeProperty("margin-top");
		stack.style.removeProperty("font-size");
		stack.style.removeProperty("--stack-font-size");
		delete stack.dataset.contentMinHeight;
	});
	syncFillLayoutClasses(bayStackEl);
	applyBayStackAreaBudget(bayStackEl, { fitToBay: fitViewport });
	applyAllStackHeights(bayStackEl);
	[...getBayStacks(bayStackEl)].forEach((stack) => {
		if (!isStackFill(stack)) lockNonFillStackHeight(stack);
	});

	if (fitViewport) {
		compressBayStacksToFit(bayStackEl);
		expandFillStacksToFreeSpace(bayStackEl);

		const available = bayStackEl.clientHeight;
		if (measureBayContentHeightRaw(bayStackEl) > available + 1) {
			compressBayStacksToFit(bayStackEl);
			expandFillStacksToFreeSpace(bayStackEl);
		}

		fitAllStackFontsInBay(bayStackEl);
		ensureBayStackTextFits(bayStackEl);
		return;
	}

	fitAllStackFontsInBay(bayStackEl);
	[...getBayStacks(bayStackEl)].forEach((stack) => {
		if (!isStackFill(stack)) growStackToFitText(stack);
	});
}

function getStackAbsoluteHeightPx(stack, bayStackEl) {
	const styleHeight = parseFloat(stack.style.height) || 0;
	if (styleHeight > 0) return styleHeight;

	const bales = parseInt(stack.dataset.bales, 10) || 0;
	const isle = stack.dataset.isle || "both";
	const locationId = getBayStackLocationId(bayStackEl);
	const bayMax = getMaxBalesPerBay(locationId);
	const areaBudget = getStackAreaBudgetForStack(stack);
	const pct = getStackHeightPercent(bales, getIsleMaxBales(isle, locationId), areaBudget, bayMax);
	const pctHeight = Math.round((pct / 100) * areaBudget);
	const minHeight = parseFloat(stack.dataset.contentMinHeight) || 0;

	if (isStackFill(stack)) {
		const styleMin = parseFloat(stack.style.minHeight) || 0;
		return Math.max(pctHeight, minHeight, styleMin);
	}

	const actualHeight = stack.offsetHeight || 0;
	return Math.max(pctHeight, minHeight, actualHeight);
}

function measureStacksBlockHeight(stacks, bayStackEl) {
	if (!stacks.length) return 0;

	let total = 0;
	stacks.forEach((stack, index) => {
		total += getStackAbsoluteHeightPx(stack, bayStackEl);
		if (index < stacks.length - 1) total += LAYOUT.stackGap;
	});
	return total;
}

export function measureBayStackContent(bayStackEl) {
	if (!bayStackEl) return 0;

	const { before, after, front } = splitBayDirectStacks(bayStackEl);
	const islesHeight = measureIslePairHeight(
		bayStackEl,
		bayStackEl.querySelector(":scope > .shed__isles"),
		measureStacksBlockHeight,
	);
	const frontIslesHeight = measureIslePairHeight(
		bayStackEl,
		bayStackEl.querySelector(":scope > .shed__bay-stack-tail"),
		measureStacksBlockHeight,
	);

	const { total, sections } = sumBaySectionHeights([
		measureStacksBlockHeight(before, bayStackEl),
		islesHeight,
		measureStacksBlockHeight(after, bayStackEl),
		measureStacksBlockHeight(front, bayStackEl),
		frontIslesHeight,
	]);

	if (!sections) return 0;

	const { top, bottom } = getBayStackPadding(bayStackEl);
	const measured = total + top + bottom;
	const standard = getStandardBayStackContentHeight();

	return Math.max(measured, standard);
}

function measureMaxBayStackContentHeight(columns) {
	let maxContent = getStandardBayStackContentHeight();

	columns.querySelectorAll(".shed__bay-stack").forEach((bayStack) => {
		maxContent = Math.max(maxContent, measureBayStackContent(bayStack));
	});

	return maxContent;
}

function applyStackAreaHeight(bayStack) {
	bayStack.style.setProperty("--stack-area-height", `${getStackAreaBudgetValue()}px`);
}

function applyUniformBayStackHeights(columns, contentHeight) {
	columns.querySelectorAll(".shed__bay-stack").forEach((bayStack) => {
		applyStackAreaHeight(bayStack);
		bayStack.style.height = `${contentHeight}px`;
		bayStack.style.minHeight = `${contentHeight}px`;
	});
}

function measureBayStackRenderedHeight(bayStackEl) {
	return measureBayStackContent(bayStackEl);
}

function measureMaxBayStackRenderedHeight(columns) {
	let maxContent = getStandardBayStackContentHeight();

	columns.querySelectorAll(".shed__bay-stack").forEach((bayStack) => {
		maxContent = Math.max(maxContent, measureBayStackRenderedHeight(bayStack));
	});

	return maxContent;
}

function reconcileColumnsLayout(columns, bayStackCap = Infinity, columnsCap = Infinity) {
	const targetBay = Number.isFinite(bayStackCap) ? bayStackCap : measureMaxBayStackRenderedHeight(columns);
	const targetColumns = Number.isFinite(columnsCap)
		? columnsCap
		: Math.ceil(targetBay + getBayChromeForColumns(columns) + 12) + 16;

	columns.querySelectorAll(".shed__bay-stack").forEach((bayStack) => {
		bayStack.style.height = `${targetBay}px`;
		bayStack.style.minHeight = `${targetBay}px`;
	});

	columns.style.height = `${targetColumns}px`;
	return targetBay;
}

function layoutShedColumnsFit(columns, chrome, minBay) {
	const columnsCap = getAvailableColumnsHeight(columns);
	const bayStackCap = Math.max(minBay, columnsCap - chrome - 12);

	columns.style.height = `${columnsCap}px`;
	columns.style.removeProperty("min-height");
	columns.offsetHeight;

	applyUniformBayStackHeights(columns, bayStackCap);
	columns.querySelectorAll(".shed__bay-stack").forEach((bayStack) => {
		finalizeBayStackLayout(bayStack);
	});
	reconcileColumnsLayout(columns, bayStackCap, columnsCap);

	return [...columns.querySelectorAll(".shed__bay-stack")].some(bayStackContentOverflows);
}

function layoutShedColumnsScroll(columns, chrome, minBay) {
	columns.style.removeProperty("height");
	columns.style.removeProperty("max-height");

	const naturalBay = Math.max(minBay, getStandardBayStackContentHeight());
	applyUniformBayStackHeights(columns, naturalBay);
	columns.querySelectorAll(".shed__bay-stack").forEach((bayStack) => {
		finalizeBayStackLayout(bayStack);
	});

	const contentBay = Math.max(naturalBay, measureMaxBayStackRenderedHeight(columns));
	columns.querySelectorAll(".shed__bay-stack").forEach((bayStack) => {
		bayStack.style.height = `${contentBay}px`;
		bayStack.style.minHeight = `${contentBay}px`;
	});
	columns.querySelectorAll(".shed__bay-stack").forEach((bayStack) => {
		finalizeBayStackLayout(bayStack);
	});

	const finalBay = Math.max(contentBay, measureMaxBayStackRenderedHeight(columns));
	columns.querySelectorAll(".shed__bay-stack").forEach((bayStack) => {
		bayStack.style.height = `${finalBay}px`;
		bayStack.style.minHeight = `${finalBay}px`;
	});
	columns.style.height = "auto";
	columns.style.minHeight = `${Math.ceil(finalBay + chrome + 12)}px`;
}

function layoutDehyYardPads(columns) {
	columns.querySelectorAll(".shed__bay-stack").forEach(repairBayLayout);
	columns.dataset.bayChrome = String(measureBayChromeForColumns(columns));

	const chrome = getBayChromeForColumns(columns);
	const minBay =
		LAYOUT.minStack + LAYOUT.stackPaddingTop + LAYOUT.stackPaddingBottom;

	layoutShedColumnsScroll(columns, chrome, minBay);
	columns.style.height = "auto";
	columns.style.removeProperty("min-height");
	columns.style.removeProperty("max-height");
}

function syncShedColumnsLayout(columns) {
	if (columns.offsetParent === null) return;

	if (columns.classList.contains("dehy-yard__pads")) {
		layoutDehyYardPads(columns);
		return;
	}

	columns.querySelectorAll(".shed__bay-stack").forEach(repairBayLayout);

	columns.dataset.bayChrome = String(measureBayChromeForColumns(columns));

	const chrome = getBayChromeForColumns(columns);
	let fitViewport = shouldFitColumnsToViewport(columns, chrome);
	const minBay =
		LAYOUT.minStack + LAYOUT.stackPaddingTop + LAYOUT.stackPaddingBottom;
	const forceFit = allowShedScrollPref && shedScrollOverride === false;

	document.body.classList.toggle("page--shed-scroll", !fitViewport);
	reflectShedLayoutToggle(!fitViewport);

	if (fitViewport) {
		const overflows = layoutShedColumnsFit(columns, chrome, minBay);
		if (overflows && !forceFit) {
			fitViewport = false;
			document.body.classList.add("page--shed-scroll");
			reflectShedLayoutToggle(true);
			layoutShedColumnsScroll(columns, chrome, minBay);
			return;
		}
		if (overflows && forceFit) {
			columns.querySelectorAll(".shed__bay-stack").forEach(fitBayContentToHeight);
		}
		return;
	}

	layoutShedColumnsScroll(columns, chrome, minBay);
}

export function refreshAllStackHeights() {
	document.querySelectorAll(".shed__bay-stack").forEach((bayStack) => {
		if (bayStack.closest(".shed__columns")?.offsetParent === null) return;
		redistributeBayStackHeights(bayStack);
	});
}

export function syncAllShedLayouts() {
	document.querySelectorAll(".shed__columns").forEach(syncShedColumnsLayout);
}

let shedLayoutSyncTimer = 0;
let shedLayoutSyncRaf = 0;

export function scheduleShedLayoutSync(delayMs = 32) {
	if (shedLayoutSyncTimer) {
		clearTimeout(shedLayoutSyncTimer);
		shedLayoutSyncTimer = 0;
	}
	if (shedLayoutSyncRaf) {
		cancelAnimationFrame(shedLayoutSyncRaf);
		shedLayoutSyncRaf = 0;
	}

	shedLayoutSyncTimer = window.setTimeout(() => {
		shedLayoutSyncTimer = 0;
		shedLayoutSyncRaf = requestAnimationFrame(() => {
			shedLayoutSyncRaf = 0;
			syncAllShedLayouts();
		});
	}, delayMs);
}

export function syncAllShedLayoutsAfterPaint() {
	scheduleShedLayoutSync(32);
}

export function setStackHeight(stackEl, baleCount, maxBales) {
	const areaBudget = getStackAreaBudgetForStack(stackEl);
	const bayStack = stackEl.closest(".shed__bay-stack");
	const bayMax = getMaxBalesPerBay(getBayStackLocationId(bayStack));
	const pct = getStackHeightPercent(baleCount, maxBales, areaBudget, bayMax);
	const px = Math.max(1, Math.round((pct / 100) * areaBudget));
	stackEl.style.setProperty("--stack-height", String(pct));

	if (isStackFill(stackEl)) {
		stackEl.style.removeProperty("height");
		stackEl.style.removeProperty("max-height");
		stackEl.style.minHeight = `${px}px`;
		delete stackEl.dataset.contentMinHeight;
		return;
	}

	const contentMin = parseFloat(stackEl.dataset.contentMinHeight) || 0;
	const locked = Math.max(px, contentMin);
	stackEl.style.height = `${locked}px`;
	stackEl.style.maxHeight = `${locked}px`;
	stackEl.style.minHeight = `${locked}px`;
}

function ensureFrontIslesRow(bayStackEl) {
	if (!bayStackEl) return null;

	let tail = bayStackEl.querySelector(":scope > .shed__bay-stack-tail");
	if (!tail) {
		tail = document.createElement("div");
		tail.className = "shed__bay-stack-tail";
		bayStackEl.appendChild(tail);
	}

	["1", "2"].forEach((isleNum) => {
		if (tail.querySelector(`:scope > .shed__isle--${isleNum}`)) return;
		const isleEl = document.createElement("div");
		isleEl.className = `shed__isle shed__isle--${isleNum}`;
		isleEl.dataset.isle = isleNum;
		tail.appendChild(isleEl);
	});

	return tail;
}

function getMainIsleContainer(bayStackEl, isle) {
	return bayStackEl?.querySelector(`:scope > .shed__isles > .shed__isle--${isle}`) || null;
}

function getFrontIsleContainer(bayStackEl, isle) {
	const tail = ensureFrontIslesRow(bayStackEl);
	return tail?.querySelector(`:scope > .shed__isle--${isle}`) || null;
}

function placeBothStackInBay(stackEl, bayStackEl) {
	const islesRow = bayStackEl.querySelector(":scope > .shed__isles");
	const tail = ensureFrontIslesRow(bayStackEl);
	const isleHasStacks = Boolean(islesRow?.querySelector(".hay-stack"));

	if (!isleHasStacks) {
		bayStackEl.insertBefore(stackEl, islesRow);
		return;
	}

	const firstFront = [...bayStackEl.children].find((el) =>
		el.classList?.contains("hay-stack--bay-front"),
	);
	if (firstFront) {
		bayStackEl.insertBefore(stackEl, firstFront);
	} else if (tail) {
		bayStackEl.insertBefore(stackEl, tail);
	} else {
		bayStackEl.appendChild(stackEl);
	}
}

export function applyIsleLayout(stackEl, isle, bayStackEl, { afterBoth = false } = {}) {
	stackEl.dataset.isle = isle;
	stackEl.classList.remove("hay-stack--full", "hay-stack--isle-1", "hay-stack--isle-2");

	if (isle === "both") {
		delete stackEl.dataset.afterBoth;
		stackEl.classList.add("hay-stack--full");
		placeBothStackInBay(stackEl, bayStackEl);
		return;
	}

	stackEl.classList.add(`hay-stack--isle-${isle}`);
	if (afterBoth) {
		stackEl.dataset.afterBoth = "true";
		getFrontIsleContainer(bayStackEl, isle)?.appendChild(stackEl);
		return;
	}

	delete stackEl.dataset.afterBoth;
	getMainIsleContainer(bayStackEl, isle)?.appendChild(stackEl);
}

function isStackBeforeIslesRow(stackEl, islesRow) {
	if (!islesRow || !stackEl) return true;
	const pos = stackEl.compareDocumentPosition(islesRow);
	if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return true;
	if (pos & Node.DOCUMENT_POSITION_PRECEDING) return false;
	return true;
}

function getStackIsle(stackEl) {
	const isle = stackEl.dataset.isle;
	if (isle === "1" || isle === "2") return isle;
	return "both";
}

function getFrontRank(stackEl) {
	const rank = parseFloat(stackEl?.dataset.frontRank);
	return Number.isFinite(rank) ? rank : 0;
}

function setFrontRank(stackEl, rank) {
	if (!stackEl) return;
	stackEl.dataset.frontRank = String(rank);
}

function clearFrontRank(stackEl) {
	if (!stackEl) return;
	delete stackEl.dataset.frontRank;
}

function listBayFrontStacks(bayStackEl) {
	if (!bayStackEl) return [];
	return [...bayStackEl.querySelectorAll(".hay-stack--bay-front")];
}

function nextFrontRank(bayStackEl) {
	const ranks = listBayFrontStacks(bayStackEl).map(getFrontRank);
	return ranks.length ? Math.max(...ranks) + 1 : 1;
}

function normalizeFrontRanks(bayStackEl) {
	const stacks = listBayFrontStacks(bayStackEl).sort((a, b) => getFrontRank(a) - getFrontRank(b));
	stacks.forEach((stack, index) => setFrontRank(stack, index + 1));
}

export function reorderFrontAgainst(movedEl, targetEl, clientY) {
	const bayStack = movedEl?.closest(".shed__bay-stack");
	if (!bayStack || !targetEl?.classList.contains("hay-stack--bay-front")) return false;
	if (movedEl === targetEl) return false;
	if (!movedEl.classList.contains("hay-stack--bay-front")) return false;
	if (!bayStack.contains(targetEl)) return false;

	const fronts = listBayFrontStacks(bayStack).sort((a, b) => getFrontRank(a) - getFrontRank(b));
	const placeBefore = resolvePlaceBefore(movedEl, targetEl, clientY, fronts);
	const targetRank = getFrontRank(targetEl);
	setFrontRank(movedEl, placeBefore ? targetRank - 0.5 : targetRank + 0.5);
	normalizeFrontRanks(bayStack);
	repairBayLayout(bayStack);
	return true;
}

export function placeFullFrontBehindIsles(stackEl, bayStackEl) {
	if (!stackEl || !bayStackEl) return false;
	if (getStackIsle(stackEl) !== "both") return false;
	if (!stackEl.classList.contains("hay-stack--bay-front")) return false;

	const isleFronts = listBayFrontStacks(bayStackEl).filter(
		(el) => el !== stackEl && getStackIsle(el) !== "both",
	);
	if (isleFronts.length) {
		const minIsleRank = Math.min(...isleFronts.map(getFrontRank));
		setFrontRank(stackEl, minIsleRank - 0.5);
	} else {
		const fullFronts = [...bayStackEl.querySelectorAll(":scope > .hay-stack--bay-front")].filter(
			(el) => el !== stackEl,
		);
		if (fullFronts.length) {
			const minRank = Math.min(...fullFronts.map(getFrontRank));
			setFrontRank(stackEl, minRank - 0.5);
		} else {
			setFrontRank(stackEl, 1);
		}
	}
	normalizeFrontRanks(bayStackEl);
	repairBayLayout(bayStackEl);
	return true;
}

function resolvePlaceBefore(movedEl, targetEl, clientY, siblings) {
	const rect = targetEl.getBoundingClientRect();
	let placeBefore = clientY < rect.top + rect.height / 2;
	const fromIdx = siblings.indexOf(movedEl);
	const toIdx = siblings.indexOf(targetEl);
	if (fromIdx < 0 || toIdx < 0) return placeBefore;

	const wouldNoOp = placeBefore ? fromIdx === toIdx - 1 : fromIdx === toIdx + 1;
	if (wouldNoOp) placeBefore = !placeBefore;
	return placeBefore;
}

export function reorderBothAgainst(movedEl, targetEl, clientY, bayStackEl) {
	if (!movedEl || !targetEl || !bayStackEl) return false;
	if (movedEl === targetEl) return false;
	if (!bayStackEl.contains(targetEl)) return false;
	if (targetEl.parentElement !== bayStackEl && getStackIsle(targetEl) !== "both") return false;

	const siblings = [...bayStackEl.querySelectorAll(":scope > .hay-stack")];
	const placeBefore = resolvePlaceBefore(movedEl, targetEl, clientY, siblings);

	applyIsleLayout(movedEl, "both", bayStackEl);
	if (targetEl.parentElement !== bayStackEl) return false;

	if (placeBefore) bayStackEl.insertBefore(movedEl, targetEl);
	else targetEl.after(movedEl);

	const targetFront = targetEl.classList.contains("hay-stack--bay-front");
	if (targetFront) {
		movedEl.classList.add("hay-stack--bay-front");
		movedEl.dataset.front = "true";
		const targetRank = getFrontRank(targetEl);
		setFrontRank(movedEl, placeBefore ? targetRank - 0.5 : targetRank + 0.5);
		normalizeFrontRanks(bayStackEl);
	} else {
		movedEl.classList.remove("hay-stack--bay-front");
		movedEl.dataset.front = "false";
		clearFrontRank(movedEl);
	}

	repairBayLayout(bayStackEl);
	return true;
}

export function placeIsleInFrontOfBoth(isleStack, bothStack, bayStackEl, clientY) {
	if (!isleStack || !bothStack || !bayStackEl) return false;
	if (!bayStackEl.contains(isleStack) || !bayStackEl.contains(bothStack)) return false;
	if (getStackIsle(bothStack) !== "both") return false;
	if (isleStack === bothStack) return false;

	const isle = getStackIsle(isleStack);
	if (isle === "both") return false;

	const rect = bothStack.getBoundingClientRect();
	const placeInFront = clientY == null || clientY >= rect.top + rect.height / 2;

	if (placeInFront) {
		if (bothStack.classList.contains("hay-stack--bay-front")) {
			applyStackFront(bothStack, false);
		}
		applyIsleLayout(isleStack, isle, bayStackEl, { afterBoth: true });
	} else {
		applyIsleLayout(isleStack, isle, bayStackEl, { afterBoth: false });
	}

	repairBayLayout(bayStackEl);
	return true;
}

function splitFullFrontsAroundIsles(fullFronts, isleFronts) {
	if (!isleFronts.length) {
		return { behind: [], ahead: [...fullFronts] };
	}

	const minIsleRank = Math.min(...isleFronts.map(getFrontRank));
	const maxIsleRank = Math.max(...isleFronts.map(getFrontRank));
	const isleMid = (minIsleRank + maxIsleRank) / 2;
	const behind = [];
	const ahead = [];

	fullFronts.forEach((stack) => {
		const rank = getFrontRank(stack);
		if (rank < minIsleRank || (rank <= maxIsleRank && rank <= isleMid)) {
			behind.push(stack);
		} else {
			ahead.push(stack);
		}
	});

	behind.sort((a, b) => getFrontRank(a) - getFrontRank(b));
	ahead.sort((a, b) => getFrontRank(a) - getFrontRank(b));
	return { behind, ahead };
}

function orderFrontStacksLast(container) {
	if (!container) return;

	container.querySelector(":scope > .shed__stack-spacer")?.remove();
	container.classList.remove(
		"shed__bay-stack--front-behind-isles",
		"shed__bay-stack--has-isle-regulars",
	);

	const isBayStack = container.classList.contains("shed__bay-stack");
	const stacks = isBayStack
		? [...container.querySelectorAll(":scope > .hay-stack")]
		: [...container.children].filter((el) => el.classList.contains("hay-stack"));

	if (!stacks.length) return;

	const regular = stacks.filter((stack) => !stack.classList.contains("hay-stack--bay-front"));
	const front = stacks
		.filter((stack) => stack.classList.contains("hay-stack--bay-front"))
		.sort((a, b) => getFrontRank(a) - getFrontRank(b));

	if (isBayStack) {
		const islesRow = container.querySelector(":scope > .shed__isles");
		const tail = ensureFrontIslesRow(container);
		const insertBeforeTail = (node) => {
			if (tail) container.insertBefore(node, tail);
			else container.appendChild(node);
		};
		const regularBefore = [];
		const regularAfter = [];

		regular.forEach((stack) => {
			if (isStackBeforeIslesRow(stack, islesRow)) regularBefore.push(stack);
			else regularAfter.push(stack);
		});

		regularBefore.forEach((stack) => {
			container.insertBefore(stack, islesRow ?? container.firstChild);
		});

		const isleFronts = islesRow
			? [...islesRow.querySelectorAll(".hay-stack--bay-front")]
			: [];
		const { behind, ahead } = splitFullFrontsAroundIsles(front, isleFronts);

		behind.forEach((stack) => {
			container.insertBefore(stack, islesRow);
		});

		const isleHasStacks = Boolean(islesRow?.querySelector(".hay-stack"));
		const hasFill = stacks.some(isStackFill);
		if (ahead.length && regularBefore.length && !regularAfter.length && !isleHasStacks && !hasFill) {
			const spacer = document.createElement("div");
			spacer.className = "shed__stack-spacer";
			spacer.setAttribute("aria-hidden", "true");
			insertBeforeTail(spacer);
		}

		regularAfter.forEach((stack) => {
			insertBeforeTail(stack);
		});

		ahead.forEach((stack) => {
			insertBeforeTail(stack);
		});

		container.classList.toggle("shed__bay-stack--front-behind-isles", behind.length > 0);
		return;
	}

	if (stacks.length < 2 || !front.length) return;

	[...regular, ...front].forEach((stack) => container.appendChild(stack));
}

function ensureIsleFrontLayout(isleEl) {
	if (!isleEl?.classList.contains("shed__isle")) return;

	const stacks = [...isleEl.children].filter((el) => el.classList.contains("hay-stack"));
	const regular = stacks.filter((stack) => !stack.classList.contains("hay-stack--bay-front"));
	const front = stacks.filter((stack) => stack.classList.contains("hay-stack--bay-front"));
	let spacer = isleEl.querySelector(":scope > .shed__stack-spacer");

	const hasSplit = regular.length > 0 && front.length > 0;
	const frontOnly = front.length > 0 && regular.length === 0;
	const hasFill = stacks.some(isStackFill);

	isleEl.classList.toggle("shed__isle--has-front-split", hasSplit);
	isleEl.classList.toggle("shed__isle--front-only", frontOnly);

	if (!hasSplit || hasFill) {
		spacer?.remove();
		return;
	}

	if (!spacer) {
		spacer = document.createElement("div");
		spacer.className = "shed__stack-spacer";
		spacer.setAttribute("aria-hidden", "true");
	}

	isleEl.insertBefore(spacer, front[0]);
}

function ensureBayStackFrontLayout(bayStackEl) {
	const directStacks = getDirectStacks(bayStackEl);
	const regular = directStacks.filter((stack) => !stack.classList.contains("hay-stack--bay-front"));
	const front = directStacks.filter((stack) => stack.classList.contains("hay-stack--bay-front"));
	const islesRow = bayStackEl.querySelector(":scope > .shed__isles");
	const isleHasStacks = Boolean(islesRow?.querySelector(".hay-stack"));
	const isleFronts = islesRow
		? [...islesRow.querySelectorAll(".hay-stack--bay-front")]
		: [];
	const { behind, ahead } = splitFullFrontsAroundIsles(front, isleFronts);
	const needsSplit =
		(ahead.length > 0 && (regular.length > 0 || isleHasStacks))
		|| (behind.length > 0 && isleHasStacks);

	bayStackEl.classList.toggle("shed__bay-stack--has-front-split", needsSplit);
	bayStackEl.classList.toggle("shed__bay-stack--front-behind-isles", behind.length > 0);

	if (!needsSplit || isleHasStacks || behind.length) {
		bayStackEl.querySelector(":scope > .shed__stack-spacer")?.remove();
	}
}

export function repairBayLayout(bayStackEl) {
	const islesRow = bayStackEl.querySelector(":scope > .shed__isles");
	if (!islesRow) return;
	const tail = ensureFrontIslesRow(bayStackEl);

	const ordered = [...bayStackEl.querySelectorAll(".hay-stack")];
	const bothBefore = [];
	const bothAfter = [];
	const groups = { "1": [], "2": [] };
	const frontGroups = { "1": [], "2": [] };
	let seenIsle = false;

	ordered.forEach((stack) => {
		const isle = getStackIsle(stack);
		if (isle === "1" || isle === "2") {
			seenIsle = true;
			if (isStackAfterBoth(stack)) frontGroups[isle].push(stack);
			else groups[isle].push(stack);
			return;
		}
		if (seenIsle) bothAfter.push(stack);
		else bothBefore.push(stack);
	});

	const markBoth = (stack) => {
		stack.dataset.isle = "both";
		delete stack.dataset.afterBoth;
		stack.classList.remove("hay-stack--isle-1", "hay-stack--isle-2");
		stack.classList.add("hay-stack--full");
	};

	bothBefore.forEach((stack) => {
		markBoth(stack);
		bayStackEl.insertBefore(stack, islesRow);
	});

	["1", "2"].forEach((isleNum) => {
		const isleEl = getMainIsleContainer(bayStackEl, isleNum);
		if (!isleEl) return;

		groups[isleNum].forEach((stack) => {
			stack.dataset.isle = isleNum;
			delete stack.dataset.afterBoth;
			stack.classList.remove("hay-stack--full", "hay-stack--isle-1", "hay-stack--isle-2");
			stack.classList.add(`hay-stack--isle-${isleNum}`);
			isleEl.appendChild(stack);
		});
	});

	bothAfter.forEach((stack) => {
		markBoth(stack);
		if (tail) bayStackEl.insertBefore(stack, tail);
		else bayStackEl.appendChild(stack);
	});

	["1", "2"].forEach((isleNum) => {
		const isleEl = getFrontIsleContainer(bayStackEl, isleNum);
		if (!isleEl) return;

		frontGroups[isleNum].forEach((stack) => {
			stack.dataset.isle = isleNum;
			stack.dataset.afterBoth = "true";
			stack.classList.remove("hay-stack--full", "hay-stack--isle-1", "hay-stack--isle-2");
			stack.classList.add(`hay-stack--isle-${isleNum}`);
			isleEl.appendChild(stack);
		});
	});

	orderFrontStacksLast(bayStackEl);
	["1", "2"].forEach((isleNum) => {
		orderFrontStacksLast(getMainIsleContainer(bayStackEl, isleNum));
		orderFrontStacksLast(getFrontIsleContainer(bayStackEl, isleNum));
	});

	ensureBayStackFrontLayout(bayStackEl);
	["1", "2"].forEach((isleNum) => {
		ensureIsleFrontLayout(getMainIsleContainer(bayStackEl, isleNum));
		ensureIsleFrontLayout(getFrontIsleContainer(bayStackEl, isleNum));
	});

	bayStackEl.classList.remove("shed__bay-stack--isle-front");

	islesRow.classList.remove("shed__front-anchor");
	bayStackEl
		.querySelectorAll(":scope > .hay-stack")
		.forEach((el) => el.classList.remove("shed__front-anchor"));

	bayStackEl
		.querySelectorAll(":scope > .hay-stack--bay-front")
		.forEach((el) => el.classList.add("shed__front-anchor"));

	syncFillLayoutClasses(bayStackEl);
}

export function repairAllBayLayouts() {
	document.querySelectorAll(".shed__bay-stack").forEach(repairBayLayout);
}

export function placeStackInContainer(stackEl, container, beforeStack, clientY) {
	if (!container) return false;

	const isle = getStackIsle(stackEl);
	const isIsleContainer = container.classList.contains("shed__isle");
	const isBayStack = container.classList.contains("shed__bay-stack");

	if (isle !== "both" && !isIsleContainer) return false;
	if (isle === "both" && isIsleContainer) return false;
	if (isle === "both" && !isBayStack) return false;

	if (beforeStack && beforeStack !== stackEl && beforeStack.parentElement === container) {
		const rect = beforeStack.getBoundingClientRect();
		const insertBefore = clientY < rect.top + rect.height / 2;
		if (insertBefore) {
			container.insertBefore(stackEl, beforeStack);
		} else {
			beforeStack.after(stackEl);
		}
		return true;
	}

	container.appendChild(stackEl);
	return true;
}

export function restoreStackPosition(stackEl, origin) {
	if (!stackEl || !origin?.bayStack) return;

	applyIsleLayout(stackEl, origin.fromIsle, origin.bayStack);
	const container = getIsleContainer(origin.bayStack, origin.fromIsle);
	if (!container) return;

	const stacks = [...container.querySelectorAll(":scope > .hay-stack")].filter((el) => el !== stackEl);
	const insertAt = Math.min(Math.max(origin.index ?? stacks.length, 0), stacks.length);

	if (insertAt >= stacks.length) {
		container.appendChild(stackEl);
	} else {
		container.insertBefore(stackEl, stacks[insertAt]);
	}
}

export const STACK_GRADES = [
	{ id: "premium", label: "Premium" },
	{ id: "low-premium", label: "LP" },
	{ id: "1a", label: "#1A" },
	{ id: "1", label: "#1" },
	{ id: "low-1", label: "Low #1" },
	{ id: "standard", label: "Standard" },
	{ id: "economy", label: "Economy" },
];

export function getStackGradeLabel(gradeId = "") {
	return STACK_GRADES.find((entry) => entry.id === gradeId)?.label ?? "";
}

export function normalizeStackGrade(value = "") {
	const id = String(value).trim();
	if (!id) return "";
	return STACK_GRADES.some((entry) => entry.id === id) ? id : "";
}

export function applyStackGrade(stackEl, gradeId = "") {
	if (!stackEl) return;

	const normalizedGrade = normalizeStackGrade(gradeId);
	stackEl.dataset.grade = normalizedGrade;

	const gradeEl = stackEl.querySelector(".hay-stack__grade");
	if (gradeEl) {
		gradeEl.textContent = "";
		gradeEl.hidden = true;
	}

	const bayStack = stackEl.closest(".shed__bay-stack");
	if (bayStack) {
		finalizeBayStackLayout(bayStack);
	}
}

export function normalizeStackComment(value = "") {
	const words = String(value).trim().split(/\s+/).filter(Boolean).slice(0, 3);
	return words.join(" ");
}

export function isBayFrontComment(comment = "") {
	const words = String(comment).trim().toLowerCase().split(/\s+/).filter(Boolean);
	if (words.includes("fr")) return true;

	for (let i = 0; i < words.length - 1; i++) {
		if (words[i] === "bay" && words[i + 1] === "front") return true;
	}

	return false;
}

export function stripBayFrontCommentTokens(comment = "") {
	const words = String(comment).trim().split(/\s+/).filter(Boolean);
	const out = [];

	for (let i = 0; i < words.length; i++) {
		const w = words[i].toLowerCase();
		if (w === "fr") continue;
		if (w === "bay" && words[i + 1]?.toLowerCase() === "front") {
			i += 1;
			continue;
		}
		out.push(words[i]);
	}

	return normalizeStackComment(out.join(" "));
}

export function resolveStackFrontFlag(stackData = {}) {
	if (stackData.front === true || stackData.front === "true") return true;
	if (isBayFrontComment(stackData.comment || "")) return true;
	if (stackData.frontRank != null && stackData.frontRank !== "") return true;
	return false;
}

export function sanitizeCommentInput(value = "") {
	let v = String(value).replace(/^\s+/, "").replace(/\s+/g, " ");
	const parts = v.split(" ");
	const words = parts.filter(Boolean).slice(0, 3);

	if (words.length === 0) return "";

	const trailingSpace =
		v.endsWith(" ") && parts.length > words.length && words.length < 3;

	const cleaned = stripBayFrontCommentTokens(words.join(" "));
	if (!cleaned) return "";

	const cleanedWords = cleaned.split(/\s+/).filter(Boolean).slice(0, 3);
	let out = cleanedWords.join(" ");
	if (trailingSpace && cleanedWords.length < 3) out += " ";
	return out.slice(0, 24);
}

function renderStackCommentElement(commentEl, normalizedComment) {
	const firstEl = commentEl.querySelector(".hay-stack__comment-word--first");
	const secondEl = commentEl.querySelector(".hay-stack__comment-word--second");
	const thirdEl = commentEl.querySelector(".hay-stack__comment-word--third");
	const wordEls = [firstEl, secondEl, thirdEl];

	if (!normalizedComment) {
		commentEl.hidden = true;
		wordEls.forEach((el) => {
			if (!el) return;
			el.textContent = "";
			el.hidden = true;
		});
		return;
	}

	const words = normalizedComment.split(" ");

	wordEls.forEach((el, index) => {
		if (!el) return;
		const word = words[index];
		if (word) {
			el.textContent = word;
			el.hidden = false;
		} else {
			el.textContent = "";
			el.hidden = true;
		}
	});

	commentEl.hidden = false;
}

export function formatStackCountLabel(baleCount, rejected = false) {
	const count = String(baleCount);
	return rejected ? `${count} - Rej.` : count;
}

function updateStackCountDisplay(stackEl, baleCount = stackEl?.dataset.bales) {
	if (!stackEl) return;
	const countEl = stackEl.querySelector(".hay-stack__count");
	if (!countEl) return;
	const rejected = stackEl.dataset.rejected === "true";
	countEl.textContent = formatStackCountLabel(baleCount, rejected);
}

export function applyStackRejected(stackEl, rejected) {
	if (!stackEl) return;
	stackEl.classList.toggle("hay-stack--rejected", rejected);
	stackEl.dataset.rejected = rejected ? "true" : "false";
	updateStackCountDisplay(stackEl);
}

export function applyStackFill(stackEl, fill) {
	if (!stackEl) return;

	const on = !!fill;
	stackEl.classList.toggle("hay-stack--fill", on);
	stackEl.dataset.fill = on ? "true" : "false";

	const bayStack = stackEl.closest(".shed__bay-stack");
	if (!bayStack) return;

	syncFillLayoutClasses(bayStack);
	repairBayLayout(bayStack);
	finalizeBayStackLayout(bayStack);
}

function isStackFill(stackEl) {
	return stackEl?.dataset.fill === "true" || stackEl?.classList.contains("hay-stack--fill");
}

export function isStackFront(stackEl) {
	return (
		stackEl?.dataset.front === "true"
		|| stackEl?.classList.contains("hay-stack--bay-front")
	);
}

export function applyStackFront(stackEl, front) {
	if (!stackEl) return;

	const wasFront = stackEl.classList.contains("hay-stack--bay-front");
	const on = !!front;
	stackEl.classList.toggle("hay-stack--bay-front", on);
	stackEl.dataset.front = on ? "true" : "false";

	if (on) {
		const bayStack = stackEl.closest(".shed__bay-stack");
		if (bayStack && (!wasFront || !stackEl.dataset.frontRank)) {
			setFrontRank(stackEl, nextFrontRank(bayStack));
		}
	} else {
		clearFrontRank(stackEl);
	}

	const bayStack = stackEl.closest(".shed__bay-stack");
	if (bayStack) {
		repairBayLayout(bayStack);
		finalizeBayStackLayout(bayStack);
	}
}

function syncFillLayoutClasses(bayStackEl) {
	if (!bayStackEl) return;

	const directFill = getDirectStacks(bayStackEl).some(isStackFill);
	let isleHasFill = false;

	["1", "2"].forEach((isleNum) => {
		[getMainIsleContainer(bayStackEl, isleNum), getFrontIsleContainer(bayStackEl, isleNum)].forEach(
			(isleEl) => {
				if (!isleEl) return;
				const hasFill = getDirectStacks(isleEl).some(isStackFill);
				isleEl.classList.toggle("shed__isle--has-fill", hasFill);
				if (hasFill) isleHasFill = true;
			},
		);
	});

	bayStackEl.classList.toggle("shed__bay-stack--has-fill", directFill);
	bayStackEl.classList.toggle("shed__bay-stack--isle-has-fill", isleHasFill);
}

export function applyStackComment(stackEl, comment = "") {
	if (!stackEl) return;

	const normalizedComment = stripBayFrontCommentTokens(comment);
	stackEl.dataset.comment = normalizedComment;

	const commentEl = stackEl.querySelector(".hay-stack__comment");
	if (commentEl) {
		renderStackCommentElement(commentEl, normalizedComment);
	}
}

export function createHayStack(
	type,
	contract,
	baleCount,
	isle,
	bayStackEl,
	{ rejected = false, fill = false, front = false, comment = "", grade = "", afterBoth = false } = {},
) {
	const tpl = document.getElementById("hayStackTemplate");
	if (!tpl || !bayStackEl) return null;

	const stack = tpl.content.firstElementChild.cloneNode(true);
	stack.classList.add(`hay-stack--${type}`);
	stack.dataset.stackKey = formatStackKey(type, contract);
	stack.dataset.bales = String(baleCount);
	const locationId = getBayStackLocationId(bayStackEl);
	stack.querySelector(".hay-stack__type").textContent = getHayTypeStackLabel(type, locationId);
	stack.querySelector(".hay-stack__contract").textContent = contract;
	applyStackRejected(stack, rejected);
	applyStackGrade(stack, grade);
	stack.classList.toggle("hay-stack--fill", !!fill);
	stack.dataset.fill = fill ? "true" : "false";
	updateStackCountDisplay(stack, baleCount);
	setStackHeight(stack, baleCount, getIsleMaxBales(isle, locationId));
	applyIsleLayout(stack, isle, bayStackEl, { afterBoth: !!afterBoth && isle !== "both" });
	applyStackComment(stack, comment);
	applyStackFront(stack, front || isBayFrontComment(comment));
	return stack;
}

export function updateHayStack(stackEl, type, contract, baleCount) {
	const isle = stackEl.dataset.isle || "both";
	HAY_TYPES.forEach((entry) => stackEl.classList.remove(`hay-stack--${entry.id}`));
	stackEl.classList.add(`hay-stack--${type}`);
	stackEl.dataset.stackKey = formatStackKey(type, contract);
	stackEl.dataset.bales = String(baleCount);
	const bayStack = stackEl.closest(".shed__bay-stack");
	const locationId = getBayStackLocationId(bayStack);
	stackEl.querySelector(".hay-stack__type").textContent = getHayTypeStackLabel(type, locationId);
	stackEl.querySelector(".hay-stack__contract").textContent = contract;
	updateStackCountDisplay(stackEl, baleCount);
	setStackHeight(stackEl, baleCount, getIsleMaxBales(isle, locationId));
}

export function getStackType(stackEl) {
	return HAY_TYPES.find((entry) => stackEl.classList.contains(`hay-stack--${entry.id}`))?.id ?? "";
}

export function getBayStacks(bayStackEl) {
	if (!bayStackEl) return [];
	return [...bayStackEl.querySelectorAll(".hay-stack")];
}

export function getIsleContainer(bayStackEl, isle) {
	if (isle === "both") return bayStackEl;
	return getMainIsleContainer(bayStackEl, isle) || bayStackEl.querySelector(`.shed__isle--${isle}`);
}

export function listStacksInContainer(container) {
	if (!container) return [];

	if (container.classList.contains("shed__bay-stack")) {
		return [...container.querySelectorAll(".hay-stack")];
	}

	return [...container.children].filter((el) => el.classList.contains("hay-stack"));
}

export function findStackInContainer(container, stackKey, { rejected = null, excludeStack = null } = {}) {
	if (!container) return null;
	const bayLevel = container.classList.contains("shed__bay-stack");
	return listStacksInContainer(container).find((s) => {
		if (excludeStack && s === excludeStack) return false;
		if (s.dataset.stackKey !== stackKey) return false;
		if (bayLevel && (s.dataset.isle || "both") !== "both") return false;
		if (rejected === null) return true;
		return (s.dataset.rejected === "true") === !!rejected;
	}) || null;
}

export function findMatchingStackInContainer(container, stackKey, snap = null) {
	if (!container) return null;

	const stacks = listStacksInContainer(container).filter((s) => s.dataset.stackKey === stackKey);
	if (!stacks.length) return null;
	if (!snap) return stacks[0];

	const score = (stackEl) => {
		const current = captureStackSnapshot(stackEl);
		if (!current) return -1;

		let points = 0;
		if (current.bales === (parseInt(snap.bales, 10) || 0)) points += 8;
		if ((current.comment || "") === (snap.comment || "")) points += 4;
		if ((current.grade || "") === (snap.grade || "")) points += 2;
		if (!!current.rejected === !!snap.rejected) points += 1;
		if (!!current.fill === !!snap.fill) points += 1;
		if (!!current.front === !!snap.front) points += 1;
		if (!!current.afterBoth === !!snap.afterBoth) points += 2;
		if (current.type === snap.type) points += 1;
		return points;
	};

	return [...stacks].sort((a, b) => score(b) - score(a))[0];
}

export function sumBalesInContainer(container) {
	if (!container) return 0;
	let total = 0;

	if (container.classList.contains("shed__bay-stack")) {
		getBayStacks(container).forEach((stack) => {
			total += parseInt(stack.dataset.bales, 10) || 0;
		});
		return total;
	}

	container.querySelectorAll(":scope > .hay-stack").forEach((stack) => {
		total += parseInt(stack.dataset.bales, 10) || 0;
	});
	return total;
}

export function formatIsleLabel(isle) {
	if (isle === "both") return "Both";
	if (isle === "1") return "Isle 1";
	if (isle === "2") return "Isle 2";
	return isle;
}

export function createReportRow(entry, { showGrade = false, showProduct = false } = {}) {
	const tpl = document.getElementById("reportRowTemplate");
	if (!tpl) return null;

	const row = tpl.content.firstElementChild.cloneNode(true);
	const fields = {
		contract: entry.contract,
		product: entry.product || "—",
		shed: entry.shed,
		bay: entry.bay,
		bales: formatStackCountLabel(entry.bales, entry.rejected),
		grade: getStackGradeLabel(entry.grade) || "—",
	};

	row.querySelectorAll("[data-field]").forEach((cell) => {
		const key = cell.dataset.field;
		if (key in fields) cell.textContent = fields[key];
	});

	row.querySelectorAll(".reports__col-grade").forEach((cell) => {
		cell.hidden = !showGrade;
	});

	row.querySelectorAll(".reports__col-product").forEach((cell) => {
		cell.hidden = !showProduct;
	});

	if (entry.rejected) {
		row.classList.add("log-table__row--rejected");
	}

	if (entry.shedId != null && entry.bayIndex != null && entry.stackKey) {
		row.classList.add("log-table__row--report-link");
		row.dataset.shedId = entry.shedId;
		row.dataset.bayIndex = String(entry.bayIndex);
		row.dataset.stackKey = entry.stackKey;
		row.dataset.rejected = entry.rejected ? "true" : "false";
		row.dataset.isle = entry.isle || "both";
		row.dataset.bales = String(entry.bales || 0);
		row.tabIndex = 0;
		row.setAttribute("role", "link");
		row.title = "Open stack in shed";
	}

	return row;
}

export function createLogRow(entry, { logIndex = null, canUndo = false } = {}) {
	const tpl = document.getElementById("logRowTemplate");
	if (!tpl) return null;

	const row = tpl.content.firstElementChild.cloneNode(true);
	const fields = {
		dateTime: entry.dateTime,
		person: entry.person,
		reportedBy: entry.reportedBy || "—",
		action: entry.action,
		type: entry.type,
		contract: entry.contract,
		bay: entry.bay ?? entry.row,
		isle: entry.isle ? formatIsleLabel(entry.isle) : "—",
		shed: entry.shed,
		bales: entry.bales,
	};

	row.querySelectorAll("[data-field]").forEach((cell) => {
		const key = cell.dataset.field;
		if (key in fields) cell.textContent = fields[key];
	});

	const undoCell = row.querySelector(".log-table__cell--undo");
	const undoBtn = row.querySelector(".log__undo-btn");
	if (undoCell && undoBtn) {
		const showUndo = canUndo && entry.action !== "Undo" && logIndex !== null;
		undoCell.classList.toggle("log-table__cell--undo-hidden", !showUndo);
		if (showUndo) {
			undoBtn.dataset.logIndex = String(logIndex);
		} else {
			delete undoBtn.dataset.logIndex;
		}
	}

	return row;
}

export function restoreHayStack(stackData, bayStackEl) {
	const parsed = parseStackKey(stackData.stackKey || "");
	const type = stackData.type || parsed.type || "alfalfa";
	const contract = parsed.contract || "";
	const bales = parseInt(stackData.bales, 10) || 0;
	const isle = stackData.isle || "both";
	const rejected = stackData.rejected === true || stackData.rejected === "true";
	const fill = stackData.fill === true || stackData.fill === "true";
	const front = resolveStackFrontFlag(stackData);
	const comment = stripBayFrontCommentTokens(stackData.comment || "");
	const grade = stackData.grade || "";

	const afterBoth =
		(stackData.afterBoth === true || stackData.afterBoth === "true") && isle !== "both";
	const stack = createHayStack(type, contract, bales, isle, bayStackEl, {
		rejected,
		fill,
		front,
		comment,
		grade,
		afterBoth,
	});
	if (!stack) return null;

	if (
		stack.classList.contains("hay-stack--bay-front")
		&& stackData.frontRank != null
		&& stackData.frontRank !== ""
	) {
		setFrontRank(stack, Number(stackData.frontRank) || 1);
		repairBayLayout(bayStackEl);
	}

	if (stackData.desc && !contract) {
		const match = stackData.desc.match(/^([A-Za-z]+)\s*\((.+)\)$/);
		if (match) {
			stack.querySelector(".hay-stack__type").textContent = match[1];
			stack.querySelector(".hay-stack__contract").textContent = match[2];
		}
	}

	return stack;
}
