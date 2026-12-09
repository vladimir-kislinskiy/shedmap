import { initializeApp } from "firebase/app";
import { getDatabase, ref, set, onValue } from "firebase/database";
import { onIdTokenChanged } from "firebase/auth";
import {
	initAuth,
	login,
	logout,
	isAdminUser,
	canAccessDehy,
	canEditLocation,
	REQUIRE_AUTH,
} from "./auth.js";
import { clearSessionToken, setSessionToken, LOGIN_PATH } from "./session.js";
import { bindStackDrag } from "./drag-drop.js";
import { createRangePicker, formatRangeLabel } from "./log-range-picker.js";
import { initPwa } from "./pwa.js";
import { getFirebaseConfig } from "./firebase-config.js";
import {
	cacheHayShedState,
	formatCacheTimestamp,
	loadCachedHayShedState,
	validateHayShedState,
	normalizeHayShedState,
	sanitizeForFirebase,
	isLegacyHayShedRoot,
} from "./state-cache.js";
import { LOCATION_IDS, getLocationConfig, getLocationFirebasePath, OLDS_LOCATION_ID, getMaxBalesPerBay, getMaxBalesPerIsle } from "./locations.js";
import {
	getCurrentLocationId,
	setCurrentLocationId,
	loc,
	locQuery,
	locQueryAll,
	getLocationPanel,
	getBayColumnEl,
	getBayDisplayNumberForLocation,
	formatBayLabel,
	formatBayRef,
	getShedLabel,
	scopedId,
} from "./location-ui.js";
import {
	capitalize,
	applyStackComment,
	applyStackFront,
	applyStackGrade,
	applyStackRejected,
	applyStackFill,
	applyIsleLayout,
	createHayStack,
	createLogRow,
	createReportRow,
	findMatchingStackInContainer,
	findStackInContainer,
	formatIsleLabel,
	formatStackCountLabel,
	formatStackKey,
	getBayStacks,
	getBayFillPercent,
	getHayTypeLabel,
	getHayTypeIdFromLabel,
	captureStackSnapshot,
	getIsleContainer,
	getStackType,
	getStackGradeLabel,
	isStackFront,
	isBayFrontComment,
	normalizeStackComment,
	normalizeStackGrade,
	parseStackKey,
	resolveStackFrontFlag,
	stripBayFrontCommentTokens,
	restoreHayStack,
	restoreStackPosition,
	setStackHeight,
	STACK_GRADES,
	sumBalesInContainer,
	syncAllShedLayouts,
	syncAllShedLayoutsAfterPaint,
	sanitizeCommentInput,
	updateHayStack,
	setShedScrollLayoutPreferred,
	clearShedScrollLayoutOverride,
	setAllowShedScrollPref,
} from "./dom.js";

if (location.pathname === "/app.html" || location.pathname === "/app") {
	history.replaceState(null, "", "/");
} else if (location.search && /(?:^|[?&])authed=/.test(location.search)) {
	history.replaceState(null, "", location.pathname || "/");
}

const app = initializeApp(getFirebaseConfig());
const db = getDatabase(app);
const auth = initAuth(app, handleAuthChange);

function buildEmptyShedState(locationId = getCurrentLocationId()) {
	const locationConfig = getLocationConfig(locationId);
	const sheds = {};

	locationConfig.sheds.forEach((shed) => {
		const colsData = {};
		for (let i = 0; i < locationConfig.bayCount; i++) {
			colsData[`${shed}-col-${i}`] = [];
		}
		sheds[shed] = colsData;
	});

	return { changeLog: [], sheds };
}

function stampStateForWrite(state) {
	return { ...state, updatedAt: Date.now() };
}

function clearAllBaysUI(locationId = getCurrentLocationId()) {
	const locationConfig = getLocationConfig(locationId);
	locationConfig.sheds.forEach((shed) => {
		for (let i = 0; i < locationConfig.bayCount; i++) {
			const colEl = getBayColumnEl(shed, i, locationId);
			if (!colEl) continue;
			colEl.querySelectorAll(".hay-stack").forEach((stack) => stack.remove());
			updateBayStats(colEl);
		}
	});

	changeLogs[locationId] = [];
	updateLogTable(locationId);
	syncAllShedLayouts();
}

async function resetAllBays({ confirm = true, locationId = getCurrentLocationId() } = {}) {
	if (!canEdit(locationId)) {
		alert("Sign in to reset all bays.");
		return false;
	}

	const locationLabel = getLocationConfig(locationId).label;
	if (confirm && !window.confirm(`Clear all bays and the change log for ${locationLabel}?`)) {
		return false;
	}

	clearAllBaysUI(locationId);
	hasRemoteStateByLocation[locationId] = true;

	try {
		const emptyState = buildEmptyShedState(locationId);
		const payload = sanitizeForFirebase(stampStateForWrite(emptyState));
		rememberPendingWrite(locationId, payload);
		try {
			await set(ref(db, getLocationFirebasePath(locationId)), payload);
		} catch (err) {
			forgetPendingWrite(locationId, payload);
			throw err;
		}
		await cacheHayShedState(locationId, emptyState);
		if (location.search.includes("reset=")) {
			history.replaceState(null, "", location.pathname);
		}
		return true;
	} catch (err) {
		console.error("Error resetting state:", err);
		alert("Failed to save cleared state.");
		return false;
	}
}

function getPendingResetLocation() {
	const value = new URLSearchParams(location.search).get("reset");
	if (!value) return null;
	if (value === "all") return getCurrentLocationId();
	if (LOCATION_IDS.includes(value)) return value;
	return null;
}

let pendingResetLocation = getPendingResetLocation();

const changeLogs = Object.fromEntries(LOCATION_IDS.map((locationId) => [locationId, []]));
let isAuthenticated = false;
let currentUserEmail = null;
let currentPerson = null;
let transferSource = null;
let firebaseConnected = true;
let currentTab = "Sheds";
let offlineBannerTimer = null;
const OFFLINE_BANNER_DELAY_MS = 4000;
let cacheSavedAtByLocation = Object.fromEntries(LOCATION_IDS.map((locationId) => [locationId, null]));
let hasRemoteStateByLocation = Object.fromEntries(LOCATION_IDS.map((locationId) => [locationId, false]));
const pendingWriteFingerprintsByLocation = Object.fromEntries(LOCATION_IDS.map((locationId) => [locationId, []]));
const pendingFrontMigrationByLocation = Object.fromEntries(LOCATION_IDS.map((locationId) => [locationId, false]));
const localUpdatedAtByLocation = Object.fromEntries(LOCATION_IDS.map((locationId) => [locationId, 0]));
const unsyncedPayloadByLocation = Object.fromEntries(LOCATION_IDS.map((locationId) => [locationId, null]));
const queuedRemoteByLocation = Object.fromEntries(LOCATION_IDS.map((locationId) => [locationId, null]));
const MAX_PENDING_WRITE_FINGERPRINTS = 20;
const MAX_CHANGE_LOG_ENTRIES = 3000;
const UNSYNCED_STORAGE_KEY = "hayshed.unsyncedPayloads";
let adminBackupModule = null;
let conflictNoticeShown = false;

function trimChangeLog(log) {
	if (!Array.isArray(log)) return [];
	if (log.length <= MAX_CHANGE_LOG_ENTRIES) return log;
	return log.slice(log.length - MAX_CHANGE_LOG_ENTRIES);
}

function getStateUpdatedAt(state) {
	const value = Number(state?.updatedAt);
	return Number.isFinite(value) ? value : 0;
}

function hasUnsyncedChanges(locationId) {
	if (locationId) return Boolean(unsyncedPayloadByLocation[locationId]);
	return LOCATION_IDS.some((id) => Boolean(unsyncedPayloadByLocation[id]));
}

function isDragInProgress() {
	return document.body.classList.contains("page--dragging");
}

function persistUnsyncedPayloads() {
	const out = {};
	LOCATION_IDS.forEach((locationId) => {
		if (unsyncedPayloadByLocation[locationId]) {
			out[locationId] = unsyncedPayloadByLocation[locationId];
		}
	});
	try {
		if (Object.keys(out).length) {
			localStorage.setItem(UNSYNCED_STORAGE_KEY, JSON.stringify(out));
		} else {
			localStorage.removeItem(UNSYNCED_STORAGE_KEY);
		}
	} catch {
	}
}

function restoreUnsyncedPayloads() {
	try {
		const raw = localStorage.getItem(UNSYNCED_STORAGE_KEY);
		if (!raw) return;
		const parsed = JSON.parse(raw);
		LOCATION_IDS.forEach((locationId) => {
			const payload = parsed?.[locationId];
			if (payload && validateHayShedState(payload, locationId)) {
				unsyncedPayloadByLocation[locationId] = payload;
				localUpdatedAtByLocation[locationId] = Math.max(
					localUpdatedAtByLocation[locationId] || 0,
					getStateUpdatedAt(payload),
				);
			}
		});
	} catch {
	}
}

function getStateFingerprint(state) {
	try {
		return JSON.stringify(sanitizeForFirebase(state), (_, value) => {
			if (value && typeof value === "object" && !Array.isArray(value)) {
				return Object.keys(value)
					.sort()
					.reduce((sorted, key) => {
						sorted[key] = value[key];
						return sorted;
					}, {});
			}
			return value;
		});
	} catch {
		return null;
	}
}

function rememberPendingWrite(locationId, payload) {
	const fingerprint = getStateFingerprint(payload);
	if (!fingerprint || !pendingWriteFingerprintsByLocation[locationId]) return;

	const pending = pendingWriteFingerprintsByLocation[locationId];
	pending.push(fingerprint);
	while (pending.length > MAX_PENDING_WRITE_FINGERPRINTS) {
		pending.shift();
	}
}

function forgetPendingWrite(locationId, payload) {
	const fingerprint = getStateFingerprint(payload);
	if (!fingerprint || !pendingWriteFingerprintsByLocation[locationId]) return;

	const pending = pendingWriteFingerprintsByLocation[locationId];
	const index = pending.lastIndexOf(fingerprint);
	if (index !== -1) pending.splice(index, 1);
}

function consumePendingWriteEcho(locationId, state) {
	const fingerprint = getStateFingerprint(state);
	if (!fingerprint || !pendingWriteFingerprintsByLocation[locationId]) return false;

	const pending = pendingWriteFingerprintsByLocation[locationId];
	const index = pending.indexOf(fingerprint);
	if (index === -1) return false;

	pending.splice(index, 1);
	return true;
}

function getCurrentLocation() {
	return getCurrentLocationId();
}

function getCurrentLocationConfig() {
	return getLocationConfig(getCurrentLocation());
}

function getLocationChangeLog(locationId = getCurrentLocation()) {
	if (!Array.isArray(changeLogs[locationId])) {
		changeLogs[locationId] = [];
	}
	return changeLogs[locationId];
}

function canEdit(locationId = getCurrentLocation()) {
	return isAuthenticated && canEditLocation(currentUserEmail, locationId);
}

function requiresAuthGate() {
	return REQUIRE_AUTH && !isAuthenticated;
}

function redirectToLoginGate({ denied = false } = {}) {
	const leaveKey = "hayshed.leaveApp";

	try {
		sessionStorage.setItem(leaveKey, "1");
	} catch {
	}

	const target = denied
		? `${LOGIN_PATH}?error=unauthorized`
		: `${LOGIN_PATH}?signedout=1`;

	void clearSessionToken().finally(() => {
		window.location.replace(target);
	});
}

async function refreshSessionCookie(force = false) {
	const user = auth.currentUser;
	if (!user) return;
	try {
		await setSessionToken(await user.getIdToken(force));
	} catch (err) {
		console.error("Session cookie refresh failed:", err);
	}
}

function refreshAuthGate() {
	const gated = requiresAuthGate();
	document.body.classList.toggle("page--auth-gate", gated);

	if (gated) {
		setInventoryControlsOpen(false);
		redirectToLoginGate();
		return;
	}

	const hint = document.getElementById("authModalHint");
	if (hint) {
		hint.textContent = "Sign in to manage inventory and make changes.";
	}
}

function getScopedElement(id, locationId = getCurrentLocation()) {
	return loc(id, locationId) || document.getElementById(id);
}

async function syncAdminBackupUI(authenticated, email) {
	if (!authenticated || !isAdminUser(email)) {
		adminBackupModule?.unmountAdminBackup();
		adminBackupModule = null;
		return;
	}

	if (!adminBackupModule) {
		adminBackupModule = await import("./admin-backup.js");
	}

	adminBackupModule.mountAdminBackup(email, {
		collectAppState: collectAllAppState,
		restoreState: restoreAppStateToFirebase,
		exportedBy: currentPerson,
	});
}

function clearTransferSource() {
	transferSource = null;
}

function setTransferSource(stackEl) {
	const bayStack = stackEl?.closest(".shed__bay-stack");
	if (!bayStack) {
		clearTransferSource();
		return;
	}

	transferSource = {
		stackEl,
		locationId: bayStack.dataset.location || getCurrentLocation(),
		shed: bayStack.dataset.shed,
		bay: bayStack.dataset.bay,
		isle: stackEl.dataset.isle || "both",
	};
}

function setActiveTab(tabId) {
	currentTab = tabId;
	saveMainTabPreference(tabId);

	document.querySelectorAll(".tabs__group .tabs__btn").forEach((tabBtn) => {
		tabBtn.classList.toggle("tabs__btn--active", tabBtn.dataset.tab === tabId);
	});

	LOCATION_IDS.forEach((locId) => {
		const panelRoot = getLocationPanel(locId);
		if (!panelRoot) return;
		const activePanel = loc(tabId, locId);
		panelRoot.querySelectorAll(".tabs__panel").forEach((panel) => {
			panel.classList.toggle("tabs__panel--active", panel === activePanel);
		});
	});

	document.body.classList.toggle("tab-overview", tabId === "Overview");

	if (tabId === "Overview") {
		updateCrmStats();
	}

	if (tabId === "Sheds") {
		syncAllShedLayouts();
	}

	if (tabId === "Reports") {
		updateReportsTable(getCurrentLocation());
	}
}

function setActiveShedTab(panelId, btn, { bay } = {}, locationId = getCurrentLocation()) {
	const panelRoot = getLocationPanel(locationId);
	if (!panelRoot) return;

	const config = getLocationConfig(locationId);
	const requestedShed =
		config.sheds.find((shedId) => panelId?.endsWith(`${shedId}-shed-tab`)) || config.defaultShed;
	if (requestedShed === "dehy" && !canAccessDehy(currentUserEmail)) {
		const fallbackShed = config.defaultShed || config.sheds.find((shed) => shed !== "dehy");
		const fallbackBtn = panelRoot.querySelector(`.shed-tabs__btn[data-subtab$="${fallbackShed}-shed-tab"]`);
		if (fallbackBtn && fallbackBtn !== btn) {
			setActiveShedTab(fallbackBtn.dataset.subtab, fallbackBtn, { bay }, locationId);
		}
		return;
	}

	panelRoot.querySelectorAll(".shed-tabs__panel").forEach((panel) => {
		panel.classList.remove("shed-tabs__panel--active");
	});
	panelRoot.querySelectorAll(".shed-tabs__btn").forEach((tabBtn) => {
		tabBtn.classList.remove("shed-tabs__btn--active");
	});
	document.getElementById(panelId)?.classList.add("shed-tabs__panel--active");
	btn?.classList.add("shed-tabs__btn--active");

	const shedSelect = getScopedElement("shedSelect", locationId);
	if (shedSelect && panelId) {
		shedSelect.value = requestedShed;
		saveShedTabPreference(locationId, requestedShed);
		updateBaySelectForShed(requestedShed, selectedBayOrNull(bay), locationId);
	}

	clearShedScrollLayoutOverride();
	syncAllShedLayouts();
}

function initGrabToScroll() {
	const useGrabScroll = window.matchMedia("(pointer: fine)").matches;

	document.querySelectorAll(".shed__columns").forEach((slider) => {
		if (!useGrabScroll) return;

		let isDown = false;
		let startX = 0;
		let scrollLeft = 0;
		let activePointerId = null;
		let pendingX = null;
		let rafId = 0;

		const shouldSkip = (e) =>
			e.target.closest(".hay-stack") ||
			document.body.classList.contains("page--dragging");

		const flushScroll = () => {
			rafId = 0;
			if (!isDown || pendingX == null) return;
			slider.scrollLeft = scrollLeft - (pendingX - startX);
			pendingX = null;
		};

		const queueScroll = (clientX) => {
			pendingX = clientX - slider.offsetLeft;
			if (!rafId) rafId = requestAnimationFrame(flushScroll);
		};

		const stopGrabMouse = () => {
			isDown = false;
			pendingX = null;
			if (rafId) {
				cancelAnimationFrame(rafId);
				rafId = 0;
			}
			slider.classList.remove("shed__columns--grabbing");
		};

		slider.addEventListener("mousedown", (e) => {
			if (shouldSkip(e)) return;
			isDown = true;
			slider.classList.add("shed__columns--grabbing");
			startX = e.pageX - slider.offsetLeft;
			scrollLeft = slider.scrollLeft;
		});

		slider.addEventListener("mouseup", stopGrabMouse);
		slider.addEventListener("mouseleave", stopGrabMouse);

		slider.addEventListener("mousemove", (e) => {
			if (!isDown) return;
			e.preventDefault();
			queueScroll(e.pageX);
		});

		slider.addEventListener("pointerdown", (e) => {
			if (shouldSkip(e) || e.pointerType === "touch") return;
			isDown = true;
			activePointerId = e.pointerId;
			slider.classList.add("shed__columns--grabbing");
			startX = e.pageX - slider.offsetLeft;
			scrollLeft = slider.scrollLeft;
		});

		const stopGrab = (e) => {
			if (e.pointerId !== activePointerId) return;
			isDown = false;
			activePointerId = null;
			pendingX = null;
			if (rafId) {
				cancelAnimationFrame(rafId);
				rafId = 0;
			}
			slider.classList.remove("shed__columns--grabbing");
		};

		slider.addEventListener("pointerup", stopGrab);
		slider.addEventListener("pointercancel", stopGrab);

		slider.addEventListener("pointermove", (e) => {
			if (!isDown || e.pointerId !== activePointerId || e.pointerType === "touch") return;
			e.preventDefault();
			queueScroll(e.pageX);
		});
	});
}

function selectedBayOrNull(bay) {
	return bay === undefined ? null : bay;
}

function getBayColumn(shed, bay) {
	return getBayColumnEl(shed, bay, getCurrentLocation());
}

function findRejectedStackInContainer(container, stackKey, excludeStack = null) {
	return findStackInContainer(container, stackKey, {
		rejected: true,
		excludeStack,
	});
}

function stackIsInContainer(stackEl, container) {
	if (!stackEl || !container) return false;
	if (container.classList.contains("shed__isle")) {
		return stackEl.parentElement === container;
	}
	return container.contains(stackEl);
}

function resolveTargetStack(container, stackKey, locationId, { shed, bay, rejected = null } = {}) {
	const selectedCandidates = [];

	if (transferSource?.stackEl?.isConnected) {
		selectedCandidates.push(transferSource.stackEl);
	}

	document.querySelectorAll(".hay-stack--selected").forEach((stackEl) => {
		if (!selectedCandidates.includes(stackEl)) {
			selectedCandidates.push(stackEl);
		}
	});

	for (const stackEl of selectedCandidates) {
		if (stackEl.dataset.stackKey !== stackKey) continue;
		if (rejected !== null && (stackEl.dataset.rejected === "true") !== !!rejected) continue;

		const bayStack = stackEl.closest(".shed__bay-stack");
		if (!bayStack) continue;

		const stackLocationId = bayStack.dataset.location || getCurrentLocation();
		if (stackLocationId !== locationId) continue;
		if (bayStack.dataset.shed !== shed || String(bayStack.dataset.bay) !== String(bay)) continue;
		if (!stackIsInContainer(stackEl, container)) continue;

		return stackEl;
	}

	return findStackInContainer(container, stackKey, { rejected });
}

function resolveSelectedStack(locationId, { shed, bay, container } = {}) {
	const selectedCandidates = [];

	if (transferSource?.stackEl?.isConnected) {
		selectedCandidates.push(transferSource.stackEl);
	}

	document.querySelectorAll(".hay-stack--selected").forEach((stackEl) => {
		if (!selectedCandidates.includes(stackEl)) {
			selectedCandidates.push(stackEl);
		}
	});

	for (const stackEl of selectedCandidates) {
		const bayStack = stackEl.closest(".shed__bay-stack");
		if (!bayStack) continue;

		const stackLocationId = bayStack.dataset.location || getCurrentLocation();
		if (stackLocationId !== locationId) continue;
		if (shed !== undefined && bayStack.dataset.shed !== shed) continue;
		if (bay !== undefined && String(bayStack.dataset.bay) !== String(bay)) continue;
		if (container && !stackIsInContainer(stackEl, container)) continue;

		return stackEl;
	}

	return null;
}

function listStacksWithContract(locationId, contract) {
	if (!contract || contract === NO_TAGS_CONTRACT) return [];

	return [...locQueryAll(".hay-stack", locationId)].filter((stack) => {
		const { contract: stackContract } = parseStackKey(stack.dataset.stackKey || "");
		return stackContract === contract;
	});
}

function formatStackLocationLabel(stackEl, locationId) {
	const bayStack = stackEl?.closest(".shed__bay-stack");
	if (!bayStack) return "?";
	const shed = bayStack.dataset.shed;
	const bay = bayStack.dataset.bay;
	const isle = stackEl.dataset.isle || "both";
	return `${getShedLabel(shed, locationId)} ${formatBayRef(shed, bay, locationId)} (${formatIsleLabel(isle)})`;
}

function validateContractProductBinding(type, contract, locationId, excludeStacks = null) {
	if (!contract || contract === NO_TAGS_CONTRACT) return true;

	const excluded = new Set(
		Array.isArray(excludeStacks) ? excludeStacks : excludeStacks ? [excludeStacks] : [],
	);

	for (const stack of locQueryAll(".hay-stack", locationId)) {
		if (excluded.has(stack)) continue;

		const { type: stackType, contract: stackContract } = parseStackKey(stack.dataset.stackKey);
		if (stackContract === contract && stackType !== type) {
			alert(
				`Contract #${contract} is already registered as ${getHayTypeLabel(stackType)}. You cannot use it as ${getHayTypeLabel(type)}.`,
			);
			return false;
		}
	}

	return true;
}

function getSelectedIsle(locationId = getCurrentLocation()) {
	const isle1 = getScopedElement("isle1", locationId)?.checked;
	const isle2 = getScopedElement("isle2", locationId)?.checked;

	if (!isle1 && !isle2) {
		alert("Select at least one isle.");
		return null;
	}
	if (isle1 && isle2) return "both";
	return isle1 ? "1" : "2";
}

function setIsleCheckboxes(isle, locationId = getCurrentLocation()) {
	const isle1 = getScopedElement("isle1", locationId);
	const isle2 = getScopedElement("isle2", locationId);
	if (!isle1 || !isle2) return;
	isle1.checked = isle === "both" || isle === "1";
	isle2.checked = isle === "both" || isle === "2";
}

function syncInventoryActionFields(locationId = getCurrentLocation()) {
	const action = getScopedElement("actionSelect", locationId)?.value;
	const baleCount = getScopedElement("baleCount", locationId);
	if (!baleCount) return;

	if (action === "update") {
		baleCount.value = "";
		baleCount.placeholder = "—";
		baleCount.disabled = true;
	} else if (action === "transfer") {
		baleCount.placeholder = "Bales to transfer";
		baleCount.disabled = false;
	} else {
		baleCount.placeholder = "Bales";
		baleCount.disabled = false;
	}
}

const GRADE_ELIGIBLE_TYPES = new Set(["alfalfa", "timothy"]);
const GRADE_UI_ENABLED = false;
const NO_TAGS_CONTRACT = "No Tags";

function isGradeEligibleType(type) {
	return GRADE_UI_ENABLED && GRADE_ELIGIBLE_TYPES.has(type);
}

function syncNoTagsState(locationId = getCurrentLocation()) {
	const noTags = getScopedElement("noTagsCheck", locationId)?.checked ?? false;
	const contractInput = getScopedElement("contractNumber", locationId);
	if (!contractInput) return;

	contractInput.disabled = noTags;
	if (noTags) {
		contractInput.value = "";
		contractInput.placeholder = NO_TAGS_CONTRACT;
	} else {
		contractInput.placeholder = "e.g. 25-xxxx";
	}
}

function syncGradeFieldVisibility(type = getScopedElement("hayType")?.value || "", locationId = getCurrentLocation()) {
	const gradeEl = getScopedElement("stackGrade", locationId);
	if (!gradeEl) return;

	const rejected = getScopedElement("rejectCheck", locationId)?.checked ?? false;
	const show = !rejected && isGradeEligibleType(type);
	gradeEl.hidden = !show;

	if (!show) {
		gradeEl.value = "";
	}
}

function resetSelectToDefault(selectEl) {
	if (!selectEl) return;
	if (selectEl.querySelector('option[value=""]')) {
		selectEl.value = "";
	} else {
		selectEl.selectedIndex = 0;
	}
}

function getActiveShedId(locationId = getCurrentLocation()) {
	const config = getLocationConfig(locationId);
	const panelRoot = getLocationPanel(locationId);
	const activeTabBtn = panelRoot?.querySelector(".shed-tabs__btn--active");

	if (activeTabBtn?.dataset.subtab) {
		const panelId = activeTabBtn.dataset.subtab;
		const shed = config.sheds.find((shedId) => panelId.endsWith(`${shedId}-shed-tab`));
		if (shed) return shed;
	}

	const shedSelect = getScopedElement("shedSelect", locationId);
	if (shedSelect?.value && config.sheds.includes(shedSelect.value)) {
		return shedSelect.value;
	}

	return config.defaultShed;
}

function resetInventoryFormFields() {
	const locationId = getCurrentLocation();

	resetSelectToDefault(getScopedElement("reportedBy", locationId));
	resetSelectToDefault(getScopedElement("hayType", locationId));
	resetSelectToDefault(getScopedElement("actionSelect", locationId));

	const contractNumber = getScopedElement("contractNumber", locationId);
	if (contractNumber) {
		contractNumber.value = "";
		contractNumber.disabled = false;
	}

	const baleCount = getScopedElement("baleCount", locationId);
	if (baleCount) {
		baleCount.value = "";
		baleCount.disabled = false;
	}

	const rejectCheck = getScopedElement("rejectCheck", locationId);
	if (rejectCheck) rejectCheck.checked = false;

	const noTagsCheck = getScopedElement("noTagsCheck", locationId);
	if (noTagsCheck) noTagsCheck.checked = false;
	syncNoTagsState(locationId);

	const separateStackCheck = getScopedElement("separateStackCheck", locationId);
	if (separateStackCheck) separateStackCheck.checked = false;

	const fullStackCheck = getScopedElement("fullStackCheck", locationId);
	if (fullStackCheck) fullStackCheck.checked = false;

	const frontStackCheck = getScopedElement("frontStackCheck", locationId);
	if (frontStackCheck) frontStackCheck.checked = false;

	const stackComment = getScopedElement("stackComment", locationId);
	if (stackComment) stackComment.value = "";

	const stackGrade = getScopedElement("stackGrade", locationId);
	if (stackGrade) stackGrade.value = "";

	setIsleCheckboxes("both", locationId);

	const currentShed = getActiveShedId(locationId);
	const shedSelect = getScopedElement("shedSelect", locationId);
	if (shedSelect) {
		shedSelect.value = currentShed;
		updateBaySelectForShed(currentShed, null, locationId);
	}

	syncInventoryActionFields(locationId);
	syncGradeFieldVisibility("", locationId);

	document.querySelectorAll(".hay-stack--selected").forEach((el) => {
		el.classList.remove("hay-stack--selected");
	});

	clearTransferSource();
	updateStackInteractionState();
}

function setInventoryShedAndBay(shed, bay, locationId = getCurrentLocation()) {
	const shedSelect = getScopedElement("shedSelect", locationId);
	if (shedSelect) shedSelect.value = shed;

	const tabBtn = locQuery(`.shed-tabs__btn[data-subtab$="${shed}-shed-tab"]`, locationId);
	if (tabBtn) {
		setActiveShedTab(tabBtn.dataset.subtab || scopedId(`${shed}-shed-tab`, locationId), tabBtn, { bay }, locationId);
	} else {
		updateBaySelectForShed(shed, bay, locationId);
	}
}

function resetInventoryForm() {
	resetInventoryFormFields();
}

function fillFormFromEmptyBay(bayStackEl) {
	const locationId = bayStackEl?.dataset.location || getCurrentLocation();
	if (!canEdit(locationId) || !bayStackEl) return;
	if (getBayStacks(bayStackEl).length > 0) return;

	const shed = bayStackEl.dataset.shed;
	const bay = bayStackEl.dataset.bay;
	if (!shed || bay === undefined) return;

	setCurrentLocationId(locationId);
	resetInventoryFormFields();
	setInventoryShedAndBay(shed, bay, locationId);
	clearTransferSource();
	setInventoryControlsOpen(true);
}

function fillFormFromStack(stackEl) {
	const bayStack = stackEl.closest(".shed__bay-stack");
	if (!bayStack) return;

	const locationId = bayStack.dataset.location || getCurrentLocation();
	if (!canEdit(locationId)) return;

	const type = getStackType(stackEl);
	const { contract } = parseStackKey(stackEl.dataset.stackKey || "");
	const bales = stackEl.dataset.bales || "";
	const isle = stackEl.dataset.isle || "both";
	const shed = bayStack.dataset.shed;
	const bay = bayStack.dataset.bay;

	setCurrentLocationId(locationId);
	getScopedElement("hayType", locationId).value = type;

	const isNoTags = contract === NO_TAGS_CONTRACT;
	const noTagsCheck = getScopedElement("noTagsCheck", locationId);
	if (noTagsCheck) noTagsCheck.checked = isNoTags;
	syncNoTagsState(locationId);

	const contractInput = getScopedElement("contractNumber", locationId);
	if (contractInput && !isNoTags) contractInput.value = contract;

	getScopedElement("baleCount", locationId).value = bales;
	getScopedElement("shedSelect", locationId).value = shed;
	setIsleCheckboxes(isle, locationId);

	const rejected = stackEl.dataset.rejected === "true";
	const rejectCheck = getScopedElement("rejectCheck", locationId);
	if (rejectCheck) rejectCheck.checked = rejected;

	const fill = stackEl.dataset.fill === "true";
	const fullStackCheck = getScopedElement("fullStackCheck", locationId);
	if (fullStackCheck) fullStackCheck.checked = fill;

	const frontStackCheck = getScopedElement("frontStackCheck", locationId);
	if (frontStackCheck) frontStackCheck.checked = isStackFront(stackEl);

	const stackCommentEl = getScopedElement("stackComment", locationId);
	if (stackCommentEl) {
		stackCommentEl.value = stripBayFrontCommentTokens(stackEl.dataset.comment || "");
	}

	const stackGradeEl = getScopedElement("stackGrade", locationId);
	if (stackGradeEl) stackGradeEl.value = stackEl.dataset.grade || "";

	syncGradeFieldVisibility(type, locationId);

	const tabBtn = locQuery(`.shed-tabs__btn[data-subtab$="${shed}-shed-tab"]`, locationId);
	if (tabBtn) {
		setActiveShedTab(tabBtn.dataset.subtab || scopedId(`${shed}-shed-tab`, locationId), tabBtn, { bay }, locationId);
	} else {
		updateBaySelectForShed(shed, bay, locationId);
	}

	document.querySelectorAll(".hay-stack--selected").forEach((el) => {
		el.classList.remove("hay-stack--selected");
	});
	stackEl.classList.add("hay-stack--selected");
	setTransferSource(stackEl);

	const actionSelect = getScopedElement("actionSelect", locationId);
	if (actionSelect) actionSelect.value = "";
	syncInventoryActionFields(locationId);

	setInventoryControlsOpen(true);
}

function bindEmptyBaySelect(bayEl) {
	if (bayEl._emptyBayBound) return;
	bayEl._emptyBayBound = true;

	const bayStack = bayEl.matches(".shed__bay-stack")
		? bayEl
		: bayEl.querySelector(".shed__bay-stack");
	if (!bayStack) return;

	bayEl.addEventListener("click", (e) => {
		const locationId = bayStack?.dataset.location || getCurrentLocation();
		if (!canEdit(locationId) || e.target.closest(".hay-stack")) return;
		fillFormFromEmptyBay(bayStack);
	});
}

function initEmptyBaySelect(locationId = getCurrentLocation()) {
	locQueryAll(".shed__bay", locationId).forEach(bindEmptyBaySelect);
}

function isMobileViewport() {
	return window.matchMedia("(max-width: 768px)").matches;
}

function getStackDetailModal() {
	return document.getElementById("stackDetailModal");
}

function setStackDetailRow(rowId, valueElId, text) {
	const row = document.getElementById(rowId);
	const valueEl = document.getElementById(valueElId);
	if (!row || !valueEl) return;
	const show = Boolean(text);
	row.hidden = !show;
	valueEl.textContent = text || "";
}

let stackDetailScrollY = 0;

function lockBodyScrollForStackDetail() {
	stackDetailScrollY = window.scrollY || document.documentElement.scrollTop || 0;
	document.documentElement.classList.add("stack-detail-scroll-lock");
	document.body.classList.add("stack-detail-scroll-lock");
	document.body.style.top = `-${stackDetailScrollY}px`;
}

function unlockBodyScrollForStackDetail() {
	document.documentElement.classList.remove("stack-detail-scroll-lock");
	document.body.classList.remove("stack-detail-scroll-lock");
	document.body.style.top = "";
	window.scrollTo(0, stackDetailScrollY);
}

function closeStackDetail() {
	const modal = getStackDetailModal();
	if (!modal) return;
	const wasOpen = modal.classList.contains("stack-detail--open");
	modal.classList.remove("stack-detail--open");
	modal.setAttribute("aria-hidden", "true");
	modal.setAttribute("inert", "");
	document.querySelectorAll(".hay-stack--selected").forEach((el) => {
		el.classList.remove("hay-stack--selected");
	});
	if (wasOpen) unlockBodyScrollForStackDetail();
}

function openStackDetail(stackEl) {
	const modal = getStackDetailModal();
	if (!modal || !stackEl) return;

	const bayStack = stackEl.closest(".shed__bay-stack");
	if (!bayStack) return;

	const locationId = bayStack.dataset.location || getCurrentLocation();
	const type = getStackType(stackEl);
	const { contract } = parseStackKey(stackEl.dataset.stackKey || "");
	const bales = parseInt(stackEl.dataset.bales, 10) || 0;
	const rejected = stackEl.dataset.rejected === "true";
	const fill = stackEl.dataset.fill === "true";
	const grade = GRADE_UI_ENABLED ? getStackGradeLabel(stackEl.dataset.grade || "") : "";
	const comment = stackEl.dataset.comment || "";
	const isle = stackEl.dataset.isle || "both";
	const shed = bayStack.dataset.shed;
	const bay = bayStack.dataset.bay;
	const bayLabel = formatBayLabel(shed, bay, locationId);
	const shedLabel = getShedLabel(shed, locationId);
	const locationParts = [`${shedLabel}`, bayLabel];
	if (isle && isle !== "both") locationParts.push(formatIsleLabel(isle));
	const locationLine = locationParts.join(" · ");
	const flags = [
		rejected ? "Rejected" : "",
		fill ? "Full" : "",
		isStackFront(stackEl) ? "Front" : "",
		contract === NO_TAGS_CONTRACT ? "No tags" : "",
	].filter(Boolean);

	const productEl = document.getElementById("stackDetailProduct");
	const contractEl = document.getElementById("stackDetailContract");
	const balesEl = document.getElementById("stackDetailBales");
	const locationEl = document.getElementById("stackDetailLocation");

	if (productEl) productEl.textContent = getHayTypeLabel(type) || "—";
	if (contractEl) {
		contractEl.textContent = contract === NO_TAGS_CONTRACT ? "No tags" : (contract || "—");
	}
	if (balesEl) balesEl.textContent = formatStackCountLabel(bales, rejected);
	if (locationEl) locationEl.textContent = locationLine;

	setStackDetailRow("stackDetailGradeRow", "stackDetailGrade", grade);
	setStackDetailRow(
		"stackDetailCommentRow",
		"stackDetailComment",
		stripBayFrontCommentTokens(comment),
	);
	setStackDetailRow("stackDetailFlagsRow", "stackDetailFlags", flags.join(" · "));

	document.querySelectorAll(".hay-stack--selected").forEach((el) => {
		el.classList.remove("hay-stack--selected");
	});
	stackEl.classList.add("hay-stack--selected");

	const alreadyOpen = modal.classList.contains("stack-detail--open");
	modal.classList.add("stack-detail--open");
	modal.removeAttribute("inert");
	modal.setAttribute("aria-hidden", "false");
	if (!alreadyOpen) lockBodyScrollForStackDetail();
}

function initStackDetailModal() {
	const modal = getStackDetailModal();
	if (!modal || modal._bound) return;
	modal._bound = true;

	const close = () => closeStackDetail();
	document.getElementById("stackDetailOverlay")?.addEventListener("click", close);
	document.getElementById("stackDetailClose")?.addEventListener("click", close);
	document.addEventListener("keydown", (event) => {
		if (event.key === "Escape" && modal.classList.contains("stack-detail--open")) {
			close();
		}
	});
}

function bindStackSelect(stackEl) {
	if (stackEl._selectBound) return;
	stackEl._selectBound = true;
	stackEl.addEventListener("click", () => {
		const locationId = stackEl.closest(".shed__bay-stack")?.dataset.location || getCurrentLocation();
		if (stackEl._justDragged) return;

		if (canEdit(locationId)) {
			fillFormFromStack(stackEl);
			openCrmSidebar();
			return;
		}

		if (!isMobileViewport()) return;
		openStackDetail(stackEl);
	});
}

function updateStackInteractionState() {
	document.querySelectorAll(".hay-stack--selected").forEach((stack) => {
		const locationId = stack.closest(".shed__bay-stack")?.dataset.location || getCurrentLocation();
		if (!canEdit(locationId)) stack.classList.remove("hay-stack--selected");
	});
}

function updateBayStats(bayStackEl) {
	if (!bayStackEl) return;
	const bayEl = bayStackEl.closest(".shed__bay");
	const totalEl = bayEl?.querySelector(".shed__bay-total-val");
	const fillEl = bayEl?.querySelector(".shed__bay-fill");
	const total = sumBalesInContainer(bayStackEl);

	if (totalEl) totalEl.textContent = total;
	if (fillEl) {
		const locationId = bayStackEl.dataset.location || getCurrentLocation();
		fillEl.textContent = `${getBayFillPercent(total, getMaxBalesPerBay(locationId))}% full`;
	}

	scheduleCrmStats();
}

function getReportedByValue(locationId = getCurrentLocation()) {
	return getScopedElement("reportedBy", locationId)?.value.trim() || "";
}

function canDragStack(stackEl) {
	const locationId = stackEl?.closest(".shed__bay-stack")?.dataset.location || getCurrentLocation();
	return canEdit(locationId);
}

function makeStackDraggable(stackEl) {
	bindStackSelect(stackEl);
	bindStackDrag(stackEl, {
		canDrag: () => canDragStack(stackEl),
		onReorder: ({ stackEl: movedStack, fromIsle, toIsle, origin }) => {
			const bayStack = movedStack.closest(".shed__bay-stack");
			const locationId = bayStack?.dataset.location || getCurrentLocation();

			if (!getReportedByValue(locationId)) {
				alert("Please select who reported this change (or N/A).");
				restoreStackPosition(movedStack, origin);
				if (bayStack) updateBayStats(bayStack);
				syncAllShedLayouts();
				return;
			}

			if (bayStack) updateBayStats(bayStack);
			syncAllShedLayouts();

			if (canEdit(locationId) && currentPerson && bayStack) {
				const type = getStackType(movedStack);
				const { contract } = parseStackKey(movedStack.dataset.stackKey || "");
				const bales = parseInt(movedStack.dataset.bales, 10) || 0;
				const shed = bayStack.dataset.shed;
				const bay = bayStack.dataset.bay;
				const bayLabel = getBayDisplayNumberForLocation(shed, bay, locationId);
				const typeLabel = getHayTypeLabel(type);
				const stackKey = movedStack.dataset.stackKey || formatStackKey(type, contract);
				const snap = captureStackSnapshot(movedStack);
				const note = fromIsle !== toIsle
					? `${typeLabel} ${contract} (${bales} bales) moved from ${formatIsleLabel(fromIsle)} to ${formatIsleLabel(toIsle)}`
					: `${typeLabel} ${contract} (${bales} bales) reordered in ${formatIsleLabel(toIsle)}`;

				logChange(
					currentPerson,
					"Move",
					type,
					contract,
					bayLabel,
					toIsle,
					shed,
					bales,
					note,
					locationId,
					fromIsle !== toIsle
						? {
								undo: [
									makeUndoPatch(shed, bay, fromIsle, stackKey, snap, null),
									makeUndoPatch(shed, bay, toIsle, stackKey, null, snap),
								],
							}
						: undefined,
				);
			}

			setCurrentLocationId(locationId);
			saveState(locationId);
			resetInventoryForm();
		},
	});
}

function handleHay() {
	const locationId = getCurrentLocation();
	if (!canEdit(locationId) || !currentPerson) return;

	const type = getScopedElement("hayType", locationId).value;
	const noTags = getScopedElement("noTagsCheck", locationId)?.checked ?? false;
	const contract = noTags ? NO_TAGS_CONTRACT : getScopedElement("contractNumber", locationId).value.trim();
	const baleCountRaw = getScopedElement("baleCount", locationId).value.trim();
	const baleCount = baleCountRaw === "" ? NaN : parseInt(baleCountRaw, 10);
	const shed = getScopedElement("shedSelect", locationId).value;
	const bay = getScopedElement("baySelect", locationId).value;
	const action = getScopedElement("actionSelect", locationId).value;
	const reportedBy = getReportedByValue(locationId);
	const rejected = getScopedElement("rejectCheck", locationId)?.checked ?? false;
	const separateStack = getScopedElement("separateStackCheck", locationId)?.checked ?? false;
	const fill = getScopedElement("fullStackCheck", locationId)?.checked ?? false;
	const frontStack = getScopedElement("frontStackCheck", locationId)?.checked ?? false;
	const stackComment = stripBayFrontCommentTokens(
		normalizeStackComment(getScopedElement("stackComment", locationId)?.value || ""),
	);
	const stackGrade = !GRADE_UI_ENABLED || rejected
		? ""
		: normalizeStackGrade(getScopedElement("stackGrade", locationId)?.value || "");

	if (!reportedBy) {
		alert("Please select who reported this change (or N/A).");
		return;
	}

	if (!type) {
		alert("Please select a product.");
		return;
	}

	if (!noTags && !isValidContract(contract)) {
		alert("Contract number must be in format: 26-2222 or 26-2222A");
		return;
	}

	if (!action) {
		alert("Please select an action.");
		return;
	}

	const bayStackEl = getBayColumn(shed, bay);
	if (!bayStackEl) return;

	const stackKey = formatStackKey(type, contract);

	if (action === "update") {
		const foundStack = resolveSelectedStack(locationId, { shed, bay });
		if (!foundStack) {
			alert("Select a stack on the map to update.");
			return;
		}

		const stackBayEl = foundStack.closest(".shed__bay-stack") || bayStackEl;
		const foundShed = stackBayEl.dataset.shed;
		const foundBay = stackBayEl.dataset.bay;
		const foundIsle = foundStack.dataset.isle || "both";
		const targetContainer = getIsleContainer(stackBayEl, foundIsle);
		const oldType = getStackType(foundStack);
		const { contract: oldContract } = parseStackKey(foundStack.dataset.stackKey || "");
		const newStackKey = formatStackKey(type, contract);
		const typeChanged = oldType !== type;
		const contractChanged = oldContract !== contract;
		const identityChanged = typeChanged || contractChanged;
		const bulkTypeFix =
			typeChanged
			&& !contractChanged
			&& oldContract
			&& oldContract !== NO_TAGS_CONTRACT;
		const relatedStacks = bulkTypeFix
			? listStacksWithContract(locationId, oldContract)
			: [foundStack];

		if (!validateContractProductBinding(type, contract, locationId, relatedStacks)) {
			return;
		}

		if (identityChanged) {
			const foundRejected = foundStack.dataset.rejected === "true";
			const duplicateStack = findStackInContainer(targetContainer, newStackKey, {
				rejected: foundRejected,
			});
			if (
				duplicateStack
				&& duplicateStack !== foundStack
				&& !relatedStacks.includes(duplicateStack)
			) {
				alert("A stack with this product and contract already exists in this isle.");
				return;
			}

			const changeLines = [];
			if (typeChanged) {
				changeLines.push(`Product: ${getHayTypeLabel(oldType)} → ${getHayTypeLabel(type)}`);
			}
			if (contractChanged) {
				changeLines.push(`Contract: ${oldContract} → ${contract}`);
			}
			if (relatedStacks.length > 1) {
				changeLines.push(
					`This will update ${relatedStacks.length} stacks with contract #${oldContract}:`,
				);
				relatedStacks.forEach((stack) => {
					changeLines.push(`• ${formatStackLocationLabel(stack, locationId)}`);
				});
			}
			if (!window.confirm(`Update?\n\n${changeLines.join("\n")}`)) {
				return;
			}
		}

		const undoPatches = [];
		const touchedBays = new Set();
		let selectedBales = parseInt(foundStack.dataset.bales, 10) || 0;

		relatedStacks.forEach((stack) => {
			const bayEl = stack.closest(".shed__bay-stack");
			const stackShed = bayEl?.dataset.shed || foundShed;
			const stackBay = bayEl?.dataset.bay ?? foundBay;
			const stackIsle = stack.dataset.isle || "both";
			const stackBales = parseInt(stack.dataset.bales, 10) || 0;
			const beforeSnap = captureStackSnapshot(stack);

			updateHayStack(stack, type, contract, stackBales);

			if (stack === foundStack) {
				applyStackRejected(stack, rejected);
				applyStackFill(stack, fill);
				applyStackFront(stack, frontStack);
				applyStackComment(stack, stackComment);
				applyStackGrade(stack, stackGrade);
				selectedBales = parseInt(stack.dataset.bales, 10) || selectedBales;
			}

			const afterSnap = captureStackSnapshot(stack);
			undoPatches.push(
				makeUndoPatch(stackShed, stackBay, stackIsle, newStackKey, beforeSnap, afterSnap),
			);
			if (bayEl) touchedBays.add(bayEl);
		});

		const updateNotes = [];
		if (identityChanged) {
			if (typeChanged) {
				updateNotes.push(`${getHayTypeLabel(oldType)} → ${getHayTypeLabel(type)}`);
			}
			if (contractChanged) {
				updateNotes.push(`${oldContract} → ${contract}`);
			}
			if (relatedStacks.length > 1) {
				updateNotes.push(`${relatedStacks.length} stacks`);
			}
		}
		if (rejected) updateNotes.push("Rejected");
		if (fill) updateNotes.push("Full");
		if (frontStack) updateNotes.push("Front");
		if (stackGrade) updateNotes.push(getStackGradeLabel(stackGrade));
		const commentNote = stackComment;
		if (commentNote) updateNotes.push(commentNote);

		logChange(
			currentPerson,
			"Update",
			type,
			contract,
			getBayDisplayNumberForLocation(foundShed, foundBay, locationId),
			foundIsle,
			foundShed,
			selectedBales,
			updateNotes.join(" — ") || "Stack updated",
			locationId,
			{ undo: undoPatches },
		);

		touchedBays.forEach((bayEl) => updateBayStats(bayEl));
		syncAllShedLayouts();
		saveState(locationId);
		resetInventoryForm();
		return;
	}

	if (action === "transfer") {
		if (!transferSource?.stackEl?.isConnected) {
			alert("Select a stack on the map to transfer from.");
			return;
		}
		if (transferSource.locationId !== locationId) {
			alert("Select a source stack from the active location.");
			return;
		}

		if (!Number.isFinite(baleCount) || baleCount < 1) {
			alert("Please enter at least 1 bale to transfer.");
			return;
		}

		const sourceStack = transferSource.stackEl;
		const sourceShed = transferSource.shed;
		const sourceBay = transferSource.bay;
		const sourceIsle = transferSource.isle;
		const sourceBayStackEl = getBayColumn(sourceShed, sourceBay);
		if (!sourceBayStackEl) return;

		const sourceType = getStackType(sourceStack);
		const { contract: sourceContract } = parseStackKey(sourceStack.dataset.stackKey || "");
		if (type !== sourceType || contract !== sourceContract) {
			alert("Product and contract must match the selected source stack.");
			return;
		}

		const destIsle = getSelectedIsle();
		if (!destIsle) return;

		const isSameBay = sourceShed === shed && sourceBay === bay;
		const isSameIsle = sourceIsle === destIsle;

		if (isSameBay && isSameIsle && !rejected && !separateStack) {
			alert("Choose a different bay or isle for the transfer destination.");
			return;
		}

		const foundSource =
			sourceBayStackEl.contains(sourceStack) && sourceStack.dataset.stackKey === stackKey
				? sourceStack
				: null;
		if (!foundSource) {
			alert("Source stack not found. Reselect the stack to transfer.");
			return;
		}

		const currentSourceBales = parseInt(foundSource.dataset.bales, 10) || 0;
		if (baleCount > currentSourceBales) {
			alert(`Cannot transfer more than ${currentSourceBales} bales from this stack.`);
			return;
		}

		const destBayStackEl = getBayColumn(shed, bay);
		if (!destBayStackEl) return;

		const destContainer = getIsleContainer(destBayStackEl, destIsle);
		const isRejectSplitInPlace = isSameBay && isSameIsle && rejected && !separateStack;
		const isSplitInPlace = isSameBay && isSameIsle && (rejected || separateStack);

		if (!isSplitInPlace) {
			const destBayTotal = sumBalesInContainer(destBayStackEl);
			const destIsleTotal = destIsle === "both" ? destBayTotal : sumBalesInContainer(destContainer);
			const destBayMax = getMaxBalesPerBay(locationId);
			const destIsleMax = getMaxBalesPerIsle(destIsle, locationId);

			if (!isSameBay) {
				if (destBayTotal + baleCount > destBayMax) {
					alert(`Cannot add more than ${destBayMax} bales in the destination bay.`);
					return;
				}
				if (destIsleTotal + baleCount > destIsleMax) {
					alert(`Cannot add more than ${destIsleMax} bales in the destination isle.`);
					return;
				}
			} else if (destIsle !== "both" && destIsle !== sourceIsle) {
				if (destIsleTotal + baleCount > destIsleMax) {
					alert(`Cannot add more than ${destIsleMax} bales in the destination isle.`);
					return;
				}
			}
		} else if (isSameBay && !isSameIsle) {
			const destIsleTotal = destIsle === "both"
				? sumBalesInContainer(destBayStackEl)
				: sumBalesInContainer(destContainer);
			const destIsleMax = getMaxBalesPerIsle(destIsle, locationId);

			if (destIsle !== "both" && destIsleTotal + baleCount > destIsleMax) {
				alert(`Cannot add more than ${destIsleMax} bales in the destination isle.`);
				return;
			}
		}

		const sourceGrade = foundSource.dataset.grade || "";
		const sourceComment = foundSource.dataset.comment || "";
		const sourceFront = isStackFront(foundSource);
		const transferGrade = rejected ? "" : stackGrade || sourceGrade;
		const transferComment = stripBayFrontCommentTokens(stackComment || sourceComment);
		const transferFront = frontStack || sourceFront;

		let destBeforeStack = null;
		if (!separateStack) {
			if (isRejectSplitInPlace) {
				destBeforeStack = findRejectedStackInContainer(destContainer, stackKey, foundSource);
			} else {
				destBeforeStack = findStackInContainer(destContainer, stackKey, {
					rejected,
					excludeStack: foundSource,
				});
			}
		}
		const sourceBeforeSnap = captureStackSnapshot(foundSource);
		const destBeforeSnap = captureStackSnapshot(destBeforeStack);

		const newSourceCount = currentSourceBales - baleCount;
		const promoteSourceToDest =
			isSameBay
			&& !destBeforeStack
			&& !separateStack
			&& newSourceCount === 0
			&& sourceIsle !== destIsle
			&& foundSource.isConnected;

		let existingDest = destBeforeStack;
		let createdDestStack = null;

		if (promoteSourceToDest) {
			applyIsleLayout(foundSource, destIsle, destBayStackEl);
			applyStackRejected(foundSource, rejected);
			applyStackFill(foundSource, fill);
			applyStackFront(foundSource, transferFront);
			applyStackComment(foundSource, transferComment);
			applyStackGrade(foundSource, transferGrade);
			setStackHeight(
				foundSource,
				currentSourceBales,
				getMaxBalesPerIsle(destIsle, locationId),
			);
			existingDest = foundSource;
		} else {
			if (newSourceCount === 0) {
				foundSource.remove();
			} else {
				updateHayStack(foundSource, sourceType, contract, newSourceCount);
			}

			if (existingDest) {
				const newDestCount = (parseInt(existingDest.dataset.bales, 10) || 0) + baleCount;
				updateHayStack(existingDest, type, contract, newDestCount);
				applyStackRejected(existingDest, rejected);
				applyStackFill(existingDest, fill);
				applyStackFront(existingDest, transferFront);
				applyStackComment(existingDest, transferComment);
				applyStackGrade(existingDest, transferGrade);
			} else {
				createdDestStack = createHayStack(type, contract, baleCount, destIsle, destBayStackEl, {
					rejected,
					fill,
					front: transferFront,
					comment: transferComment,
					grade: transferGrade,
				});
				makeStackDraggable(createdDestStack);
			}
		}

		if (sourceBayStackEl !== destBayStackEl) {
			updateBayStats(sourceBayStackEl);
		}
		updateBayStats(destBayStackEl);

		const sourceAfterSnap = foundSource.isConnected ? captureStackSnapshot(foundSource) : null;
		const destAfterSnap = captureStackSnapshot(existingDest || createdDestStack);

		const sourceBayLabel = getBayDisplayNumberForLocation(sourceShed, sourceBay, locationId);
		const destBayLabel = getBayDisplayNumberForLocation(shed, bay, locationId);
		const sourceBayRef = formatBayRef(sourceShed, sourceBay, locationId);
		const transferNotes = [
			isSplitInPlace
				? `Split in ${capitalize(sourceShed)} ${sourceBayRef} (${formatIsleLabel(sourceIsle)})`
				: `From ${capitalize(sourceShed)} ${sourceBayRef} (${formatIsleLabel(sourceIsle)})`,
		];
		if (rejected) transferNotes.push("Rejected");
		if (fill) transferNotes.push("Full");
		if (transferFront) transferNotes.push("Front");
		if (transferGrade) transferNotes.push(getStackGradeLabel(transferGrade));
		if (transferComment) transferNotes.push(transferComment);
		logChange(
			currentPerson,
			"Transfer",
			type,
			contract,
			`${sourceBayLabel} → ${destBayLabel}`,
			destIsle,
			shed,
			baleCount,
			transferNotes.join(" — "),
			locationId,
			{
				undo: [
					makeUndoPatch(sourceShed, sourceBay, sourceIsle, stackKey, sourceBeforeSnap, sourceAfterSnap),
					makeUndoPatch(shed, bay, destIsle, stackKey, destBeforeSnap, destAfterSnap),
				],
			},
		);

		syncAllShedLayouts();
		saveState(locationId);
		updateReportsTable();
		resetInventoryForm();
		return;
	}

	if (!Number.isFinite(baleCount) || baleCount < 1) {
		alert("Please enter at least 1 bale.");
		return;
	}

	if (action === "add") {
		const isle = getSelectedIsle();
		if (!isle) return;

		if (!noTags && !validateContractProductBinding(type, contract, locationId)) {
			return;
		}

		const targetContainer = getIsleContainer(bayStackEl, isle);
		const bayTotal = sumBalesInContainer(bayStackEl);
		const isleTotal = isle === "both" ? bayTotal : sumBalesInContainer(targetContainer);
		const bayMax = getMaxBalesPerBay(locationId);
		const isleMax = getMaxBalesPerIsle(isle, locationId);

		if (bayTotal + baleCount > bayMax) {
			alert(`Cannot add more than ${bayMax} bales in this bay.`);
			return;
		}

		if (isleTotal + baleCount > isleMax) {
			alert(`Cannot add more than ${isleMax} bales in this isle.`);
			return;
		}

		const existingStack = separateStack
			? null
			: resolveTargetStack(targetContainer, stackKey, locationId, { shed, bay, rejected });
		const beforeSnap = captureStackSnapshot(existingStack);
		let createdStack = null;

		if (existingStack) {
			const newCount = parseInt(existingStack.dataset.bales, 10) + baleCount;
			updateHayStack(existingStack, type, contract, newCount);
			applyStackRejected(existingStack, rejected);
			applyStackFill(existingStack, fill);
			applyStackFront(existingStack, frontStack);
			applyStackComment(existingStack, stackComment);
			applyStackGrade(existingStack, stackGrade);
		} else {
			createdStack = createHayStack(type, contract, baleCount, isle, bayStackEl, {
				rejected,
				fill,
				front: frontStack,
				comment: stackComment,
				grade: stackGrade,
			});
			makeStackDraggable(createdStack);
		}

		const afterSnap = captureStackSnapshot(existingStack || createdStack);
		const addNotes = [];
		if (rejected) addNotes.push("Rejected");
		if (fill) addNotes.push("Full");
		if (frontStack) addNotes.push("Front");
		if (stackGrade) addNotes.push(getStackGradeLabel(stackGrade));
		if (stackComment) addNotes.push(stackComment);
		logChange(
			currentPerson,
			"Add",
			type,
			contract,
			getBayDisplayNumberForLocation(shed, bay, locationId),
			isle,
			shed,
			baleCount,
			addNotes.join(" — "),
			locationId,
			{ undo: [makeUndoPatch(shed, bay, isle, stackKey, beforeSnap, afterSnap)] },
		);
	}

	if (action === "remove") {
		const isle = getSelectedIsle();
		if (!isle) return;

		const targetContainer = getIsleContainer(bayStackEl, isle);
		const foundStack = resolveTargetStack(targetContainer, stackKey, locationId, {
			shed,
			bay,
			rejected,
		});

		if (!foundStack) {
			alert("No matching stack found in the selected isle. Check contract, hay type, and isle selection.");
			return;
		}

		const foundType = getStackType(foundStack);
		const foundIsle = foundStack.dataset.isle || "both";
		const currentBales = parseInt(foundStack.dataset.bales, 10) || 0;
		const newCount = currentBales - baleCount;

		if (newCount < 0) {
			alert(`Cannot remove more than ${currentBales} bales from this stack.`);
			return;
		}

		if (baleCount === currentBales && !window.confirm(`Remove all ${currentBales} bales from this stack?`)) {
			return;
		}

		const beforeSnap = captureStackSnapshot(foundStack);

		if (newCount === 0) {
			foundStack.remove();
		} else {
			updateHayStack(foundStack, foundType, contract, newCount);
		}

		const afterSnap = newCount === 0 ? null : captureStackSnapshot(foundStack);
		logChange(
			currentPerson,
			"Remove",
			foundType,
			contract,
			getBayDisplayNumberForLocation(shed, bay, locationId),
			foundIsle,
			shed,
			baleCount,
			"",
			locationId,
			{ undo: [makeUndoPatch(shed, bay, foundIsle, formatStackKey(foundType, contract), beforeSnap, afterSnap)] },
		);
	}

	updateBayStats(bayStackEl);
	syncAllShedLayouts();
	saveState(locationId);
	updateReportsTable();
	resetInventoryForm();
}

function canUndoChangeLog() {
	return isAdminUser(currentUserEmail);
}

function makeUndoPatch(shedId, bayIndex, isle, stackKey, before, after) {
	return { shedId, bayIndex: String(bayIndex), isle, stackKey, before, after };
}

function resolveShedIdFromLabel(label, locationId) {
	const config = getLocationConfig(locationId);
	const normalized = String(label || "").trim();
	if (!normalized) return null;

	const byLabel = config.sheds.find((shedId) => getShedLabel(shedId, locationId) === normalized);
	if (byLabel) return byLabel;

	return config.sheds.includes(normalized) ? normalized : null;
}

function resolveBayIndexFromDisplay(shedId, bayDisplay, locationId) {
	const config = getLocationConfig(locationId);
	const target = String(bayDisplay ?? "").trim();
	if (!shedId || !target) return null;

	for (let i = 0; i < config.bayCount; i++) {
		if (getBayDisplayNumberForLocation(shedId, i, locationId) === target) {
			return String(i);
		}
	}

	return null;
}

function resolveUndoTargetStack(container, stackKey, before, after) {
	if (after) {
		const afterKey = formatStackKey(after.type, after.contract);
		const matchAfter = findMatchingStackInContainer(container, afterKey, after);
		if (matchAfter) return matchAfter;
	}

	if (before) {
		const beforeKey = formatStackKey(before.type, before.contract);
		const matchBefore = findMatchingStackInContainer(container, beforeKey, before);
		if (matchBefore) return matchBefore;
	}

	return findStackInContainer(container, stackKey);
}

function applyStackSnapshotAt(shedId, bayIndex, isle, stackKey, before, locationId, after = null) {
	const bayStackEl = getBayColumnEl(shedId, bayIndex, locationId);
	if (!bayStackEl) return false;

	const container = getIsleContainer(bayStackEl, isle);
	let existing = resolveUndoTargetStack(container, stackKey, before, after);
	if (!existing && isle !== "both") {
		existing = resolveUndoTargetStack(bayStackEl, stackKey, before, after);
	}

	if (!before) {
		existing?.remove();
		updateBayStats(bayStackEl);
		return true;
	}

	const { type, contract, bales, rejected, fill = false, front = false, grade, comment } = before;
	const resolvedFront = front || resolveStackFrontFlag(before);
	const afterBoth = before.afterBoth === true && isle !== "both";
	if (existing) {
		updateHayStack(existing, type, contract, bales);
		applyStackRejected(existing, rejected);
		applyStackFill(existing, fill);
		applyStackFront(existing, resolvedFront);
		applyStackComment(existing, comment);
		applyStackGrade(existing, grade);
		applyIsleLayout(existing, isle, bayStackEl, { afterBoth });
	} else {
		const stack = createHayStack(type, contract, bales, isle, bayStackEl, {
			rejected,
			fill,
			front: resolvedFront,
			comment,
			grade,
			afterBoth,
		});
		if (!stack) return false;
		makeStackDraggable(stack);
	}

	updateBayStats(bayStackEl);
	return true;
}

function applyUndoPatches(patches, locationId) {
	for (const patch of patches) {
		if (!applyStackSnapshotAt(
			patch.shedId,
			patch.bayIndex,
			patch.isle,
			patch.stackKey,
			patch.before,
			locationId,
			patch.after,
		)) {
			return false;
		}
	}
	return true;
}

function buildLegacyUndoPatches(entry, locationId) {
	const action = String(entry.action || "");
	const shedId = resolveShedIdFromLabel(entry.shed, locationId);
	const bayIndex = resolveBayIndexFromDisplay(shedId, entry.bay, locationId);
	const typeId = getHayTypeIdFromLabel(entry.type);
	const isle = entry.isle || "both";
	const bales = parseInt(entry.bales, 10) || 0;
	const contract = entry.contract || "";

	if (!shedId || bayIndex === null || !typeId || !contract || !bales) return null;

	const stackKey = formatStackKey(typeId, contract);
	const bayStackEl = getBayColumnEl(shedId, bayIndex, locationId);
	if (!bayStackEl) return null;

	const container = getIsleContainer(bayStackEl, isle);
	const current = findStackInContainer(container, stackKey);
	const afterSnap = captureStackSnapshot(current);

	if (action === "Remove") {
		const beforeSnap = afterSnap
			? { ...afterSnap, bales: afterSnap.bales + bales }
			: { type: typeId, contract, bales, rejected: false, fill: false, grade: "", comment: "" };
		return [makeUndoPatch(shedId, bayIndex, isle, stackKey, beforeSnap, afterSnap)];
	}

	if (action === "Add") {
		const beforeSnap = afterSnap
			? { ...afterSnap, bales: Math.max(0, afterSnap.bales - bales) }
			: null;
		if (beforeSnap && beforeSnap.bales === 0) {
			return [makeUndoPatch(shedId, bayIndex, isle, stackKey, null, afterSnap)];
		}
		return [makeUndoPatch(shedId, bayIndex, isle, stackKey, beforeSnap?.bales ? beforeSnap : null, afterSnap)];
	}

	return null;
}

function undoChangeLogEntry(locationId, logIndex) {
	if (!canUndoChangeLog()) return;

	const log = getLocationChangeLog(locationId);
	const entry = log[logIndex];
	if (!entry || entry.action === "Undo") return;

	const patches = entry.undo?.patches ?? buildLegacyUndoPatches(entry, locationId);
	if (!patches?.length) {
		alert("Cannot undo this entry — no restore data is available.");
		return;
	}

	const summary = `${entry.action} — ${entry.contract} (${entry.bales} bales)`;
	if (!window.confirm(`Undo this change?\n\n${summary}\n\nThe shed map will be restored to how it was before this entry.`)) {
		return;
	}

	setCurrentLocationId(locationId);
	if (!applyUndoPatches(patches, locationId)) {
		alert("Failed to undo this change. The map may be in an inconsistent state.");
		return;
	}

	syncAllShedLayouts();
	log.splice(logIndex, 1);

	const typeId = getHayTypeIdFromLabel(entry.type) || entry.type;
	logChange(
		currentPerson,
		"Undo",
		typeId,
		entry.contract,
		entry.bay,
		entry.isle,
		resolveShedIdFromLabel(entry.shed, locationId) || entry.shed,
		entry.bales,
		`Reverted ${entry.action} by ${entry.person}`,
		locationId,
	);

	saveState(locationId);
	updateReportsTable(locationId);
	updateCrmStats();
}

function logChange(person, action, type, contract, bay, isle, shed, bales, note = "", locationId = getCurrentLocation(), { undo } = {}) {
	const d = new Date();
	const date = `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
	const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", hour12: true });

	getLocationChangeLog(locationId).push({
		timestamp: d.getTime(),
		dateTime: `${date}, ${time}`,
		person,
		reportedBy: getReportedByValue(locationId) || "—",
		action,
		type: getHayTypeLabel(type),
		contract,
		bay,
		isle,
		shed: getShedLabel(shed, locationId),
		bales,
		note,
		...(undo ? { undo: { patches: undo } } : {}),
	});
	updateLogTable(locationId);
}

function parseLogTimestamp(entry) {
	if (entry.timestamp) return entry.timestamp;

	const match = String(entry.dateTime || "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
	if (!match) return null;

	const month = Number(match[1]);
	const day = Number(match[2]);
	const year = Number(match[3]);
	return new Date(year, month - 1, day).getTime();
}

const LOG_START_YEAR = 2026;

function getLogYearRange() {
	const currentYear = new Date().getFullYear();
	return { start: LOG_START_YEAR, end: Math.max(LOG_START_YEAR, currentYear) };
}

const logRangePickers = new Map();

function getLogDateRange(locationId = getCurrentLocation()) {
	return logRangePickers.get(locationId)?.getRange() ?? null;
}

function getCurrentMonthRange() {
	const now = new Date();
	return {
		from: new Date(now.getFullYear(), now.getMonth(), 1),
		to: new Date(now.getFullYear(), now.getMonth() + 1, 0),
	};
}

function isTimestampInRange(timestamp, range) {
	if (!timestamp) return false;
	const to = new Date(range.to.getFullYear(), range.to.getMonth(), range.to.getDate() + 1).getTime();
	return timestamp >= range.from.getTime() && timestamp < to;
}

function getLogFilterValues(locationId = getCurrentLocation()) {
	const productVal = getScopedElement("logFilterProduct", locationId)?.value ?? "all";
	const reportedByVal = getScopedElement("logFilterReportedBy", locationId)?.value ?? "all";

	return {
		product: productVal === "all" ? "" : productVal,
		reportedBy: reportedByVal === "all" ? "" : reportedByVal,
		range: getLogDateRange(locationId),
		contractQuery: getScopedElement("logContractSearch", locationId)?.value.trim().toLowerCase() ?? "",
	};
}

function matchesLogFilter(entry, filters) {
	const contractQuery = filters.contractQuery ?? "";
	if (contractQuery) {
		const contract = String(entry.contract || "").toLowerCase();
		if (!contract.includes(contractQuery)) return false;
	}

	if (filters.product && getHayTypeIdFromLabel(entry.type) !== filters.product) return false;
	if (filters.reportedBy && entry.reportedBy !== filters.reportedBy) return false;

	if (filters.range) return isTimestampInRange(parseLogTimestamp(entry), filters.range);

	return true;
}

function updateLogTable(locationId = getCurrentLocation()) {
	const logBody = getScopedElement("logBody", locationId);
	if (!logBody) return;

	const filters = getLogFilterValues(locationId);
	const locationLog = getLocationChangeLog(locationId);
	logBody.replaceChildren();

	for (let i = locationLog.length - 1; i >= 0; i--) {
		const entry = locationLog[i];
		if (!matchesLogFilter(entry, filters)) continue;

		const row = createLogRow(entry, { logIndex: i, canUndo: canUndoChangeLog() });
		if (row) logBody.appendChild(row);
	}
}

function fillLogSelectOptions(selectEl, allLabel, sourceSelect) {
	if (!selectEl) return;

	const options = [new Option(allLabel, "all")];
	if (sourceSelect) {
		for (const source of sourceSelect.options) {
			if (!source.value || source.disabled) continue;
			options.push(new Option(source.textContent.trim(), source.value));
		}
	}
	selectEl.replaceChildren(...options);
}

function populateLogFilterOptions(locationId = getCurrentLocation()) {
	fillLogSelectOptions(
		getScopedElement("logFilterProduct", locationId),
		"All products",
		getScopedElement("hayType", locationId),
	);
	fillLogSelectOptions(
		getScopedElement("logFilterReportedBy", locationId),
		"All reporters",
		getScopedElement("reportedBy", locationId),
	);
}

function resetLogFilters(locationId = getCurrentLocation()) {
	const contractEl = getScopedElement("logContractSearch", locationId);

	populateLogFilterOptions(locationId);
	if (contractEl) contractEl.value = "";
	logRangePickers.get(locationId)?.setRange(getCurrentMonthRange());
}

function getGradeSortIndex(gradeId = "") {
	if (!gradeId) return STACK_GRADES.length;
	const index = STACK_GRADES.findIndex((entry) => entry.id === gradeId);
	return index === -1 ? STACK_GRADES.length : index;
}

const reportRangePickers = new Map();

function getReportFilterOptions(locationId = getCurrentLocation()) {
	const rejectsOnly = getScopedElement("reportRejectsOnly", locationId)?.checked ?? false;

	return {
		gradeFilter: getScopedElement("reportGradeFilter", locationId)?.value || "all",
		includeRejected: rejectsOnly || (getScopedElement("reportIncludeRejected", locationId)?.checked ?? false),
		rejectsOnly,
		dateRange: reportRangePickers.get(locationId)?.getRange() ?? null,
	};
}

function syncReportGradeFilterVisibility(
	productId = getScopedElement("reportProductFilter")?.value || "",
	locationId = getCurrentLocation(),
) {
	const wrap = getScopedElement("reportGradeFilterWrap", locationId);
	const gradeEl = getScopedElement("reportGradeFilter", locationId);
	if (!wrap || !gradeEl) return;

	const show = productId !== "all" && isGradeEligibleType(productId);
	wrap.hidden = !show;
	if (!show) gradeEl.value = "all";
}

function setReportGradeColumnVisible(show, locationId = getCurrentLocation()) {
	locQueryAll(".reports__col-grade", locationId).forEach((el) => {
		el.hidden = !show;
	});
}

const STACK_ACTIVITY_ACTIONS = new Set(["Add", "Update", "Transfer"]);

function getStackActivityKey(shedLabel, bay, contract, typeLabel) {
	return `${shedLabel}|${bay}|${contract}|${typeLabel}`;
}

function buildStackActivityIndex(locationId = getCurrentLocation()) {
	const index = new Map();

	for (const entry of getLocationChangeLog(locationId)) {
		if (!STACK_ACTIVITY_ACTIONS.has(entry.action)) continue;

		const timestamp = parseLogTimestamp(entry);
		if (!timestamp) continue;

		const bay = String(entry.bay ?? "").split("→").pop().trim();
		const key = getStackActivityKey(entry.shed, bay, entry.contract, entry.type);
		if (timestamp > (index.get(key) ?? 0)) index.set(key, timestamp);
	}

	return index;
}

function createReportDateFilter(dateRange, locationId) {
	if (!dateRange) return null;

	const activity = buildStackActivityIndex(locationId);
	return (row) => {
		const key = getStackActivityKey(row.shed, String(row.bay), row.contract, row.product);
		return isTimestampInRange(activity.get(key), dateRange);
	};
}

function collectProductReport(typeId, { gradeFilter = "all", includeRejected = false, rejectsOnly = false, dateRange = null } = {}, locationId = getCurrentLocation()) {
	const inDateRange = createReportDateFilter(dateRange, locationId);
	const rows = [];
	const allProducts = typeId === "all";
	const sortByGrade = !allProducts && isGradeEligibleType(typeId);
	const locationConfig = getLocationConfig(locationId);

	locationConfig.sheds.forEach((shed, shedOrder) => {
		for (let bayIndex = 0; bayIndex < locationConfig.bayCount; bayIndex++) {
			const colEl = getBayColumnEl(shed, bayIndex, locationId);
			if (!colEl) continue;

			getBayStacks(colEl).forEach((stack) => {
				const type = getStackType(stack);
				if (!allProducts && type !== typeId) return;

				const rejected = stack.dataset.rejected === "true";
				if (!includeRejected && rejected) return;
				if (rejectsOnly && !rejected) return;

				const grade = stack.dataset.grade || "";
				if (sortByGrade && gradeFilter !== "all" && grade !== gradeFilter) return;

				const { contract } = parseStackKey(stack.dataset.stackKey || "");
				const bales = parseInt(stack.dataset.bales, 10) || 0;
				if (bales <= 0) return;

				const row = {
					contract,
					product: getHayTypeLabel(type),
					shed: getShedLabel(shed, locationId),
					bay: getBayDisplayNumberForLocation(shed, bayIndex, locationId),
					bales,
					grade,
					rejected,
					shedOrder,
					bayIndex,
					shedId: shed,
					stackKey: stack.dataset.stackKey || "",
					isle: stack.dataset.isle || "both",
					type,
				};
				if (inDateRange && !inDateRange(row)) return;
				rows.push(row);
			});
		}
	});

	rows.sort((a, b) => {
		if (allProducts) {
			const productDiff = (a.product || "").localeCompare(b.product || "", undefined, { sensitivity: "base" });
			if (productDiff !== 0) return productDiff;
		}
		if (sortByGrade) {
			const gradeDiff = getGradeSortIndex(a.grade) - getGradeSortIndex(b.grade);
			if (gradeDiff !== 0) return gradeDiff;
		}
		if (a.shedOrder !== b.shedOrder) return a.shedOrder - b.shedOrder;
		if (a.bayIndex !== b.bayIndex) return a.bayIndex - b.bayIndex;
		return a.contract.localeCompare(b.contract, undefined, { numeric: true });
	});

	return rows;
}

function formatContractSearch(raw) {
	const digits = (raw.match(/\d/g) || []).join("").slice(0, 6);
	const letterMatch = raw.match(/[a-zA-Z]/g);
	const letter = letterMatch ? letterMatch[letterMatch.length - 1].toUpperCase() : "";

	let out = digits.length > 2 ? `${digits.slice(0, 2)}-${digits.slice(2)}` : digits;
	if (letter && digits.length === 6) out += letter;
	return out;
}

function collectContractReport(query, { includeRejected = false, rejectsOnly = false, dateRange = null } = {}, locationId = getCurrentLocation()) {
	const needle = query.trim().toLowerCase();
	if (!needle) return [];

	const inDateRange = createReportDateFilter(dateRange, locationId);
	const rows = [];
	const locationConfig = getLocationConfig(locationId);

	locationConfig.sheds.forEach((shed, shedOrder) => {
		for (let bayIndex = 0; bayIndex < locationConfig.bayCount; bayIndex++) {
			const colEl = getBayColumnEl(shed, bayIndex, locationId);
			if (!colEl) continue;

			getBayStacks(colEl).forEach((stack) => {
				const rejected = stack.dataset.rejected === "true";
				if (!includeRejected && rejected) return;
				if (rejectsOnly && !rejected) return;

				const { type, contract } = parseStackKey(stack.dataset.stackKey || "");
				if (!contract.toLowerCase().includes(needle)) return;

				const bales = parseInt(stack.dataset.bales, 10) || 0;
				if (bales <= 0) return;

				const row = {
					contract,
					product: getHayTypeLabel(type),
					shed: getShedLabel(shed, locationId),
					bay: getBayDisplayNumberForLocation(shed, bayIndex, locationId),
					bales,
					grade: stack.dataset.grade || "",
					rejected,
					shedOrder,
					bayIndex,
					shedId: shed,
					stackKey: stack.dataset.stackKey || "",
					isle: stack.dataset.isle || "both",
					type,
				};
				if (inDateRange && !inDateRange(row)) return;
				rows.push(row);
			});
		}
	});

	rows.sort((a, b) => {
		const contractDiff = a.contract.localeCompare(b.contract, undefined, { numeric: true });
		if (contractDiff !== 0) return contractDiff;
		if (a.shedOrder !== b.shedOrder) return a.shedOrder - b.shedOrder;
		return a.bayIndex - b.bayIndex;
	});

	return rows;
}

function setReportProductColumnVisible(show, locationId = getCurrentLocation()) {
	locQueryAll(".reports__col-product", locationId).forEach((el) => {
		el.hidden = !show;
	});
}

function syncReportExportButtons(enabled, locationId = getCurrentLocation()) {
	const root = getLocationPanel(locationId) || document;
	root.querySelectorAll(".reports__export .reports__print-btn").forEach((btn) => {
		btn.disabled = !enabled;
		btn.setAttribute("aria-disabled", enabled ? "false" : "true");
		const label = (btn.textContent || "").trim() || "report";
		btn.title = enabled
			? `Export current report as ${label}`
			: "Select a product or search a contract to export a report";
	});
}

function getCurrentReportExport(locationId = getCurrentLocation()) {
	const filterEl = getScopedElement("reportProductFilter", locationId);
	const searchEl = getScopedElement("reportContractSearch", locationId);
	const { gradeFilter, includeRejected, rejectsOnly, dateRange } = getReportFilterOptions(locationId);
	const productId = filterEl?.value || (rejectsOnly ? "all" : "");
	const contractQuery = searchEl?.value.trim() ?? "";
	const dateRangeLabel = dateRange ? formatRangeLabel(dateRange) : null;

	if (contractQuery) {
		const rows = collectContractReport(contractQuery, { includeRejected, rejectsOnly, dateRange }, locationId);
		return {
			ok: rows.length > 0,
			emptyMessage: `No contracts matching “${contractQuery}” to export.`,
			payload: {
				productLabel: contractQuery,
				headingLabel: `Contract search: ${contractQuery}`,
				rows,
				showGrade: false,
				showProduct: true,
				includeRejected,
				rejectsOnly,
				dateRangeLabel,
			},
		};
	}

	if (!productId) {
		return {
			ok: false,
			emptyMessage: "Select a product or search a contract to export a report.",
			payload: null,
		};
	}

	const allProducts = productId === "all";
	const productLabel = allProducts ? "All products" : getHayTypeLabel(productId);
	const rows = collectProductReport(productId, { gradeFilter, includeRejected, rejectsOnly, dateRange }, locationId);

	return {
		ok: rows.length > 0,
		emptyMessage: rows.length ? null : `No ${productLabel} to export.`,
		payload: {
			productLabel,
			headingLabel: allProducts ? "All products" : null,
			rows,
			showGrade: !allProducts && isGradeEligibleType(productId),
			showProduct: allProducts,
			gradeFilter,
			includeRejected,
			rejectsOnly,
			dateRangeLabel,
		},
	};
}

function updateReportsTable(locationId = getCurrentLocation()) {
	const filterEl = getScopedElement("reportProductFilter", locationId);
	const searchEl = getScopedElement("reportContractSearch", locationId);
	const reportBody = getScopedElement("reportBody", locationId);
	const reportSummary = getScopedElement("reportSummary", locationId);
	const reportTableWrap = getScopedElement("reportTableWrap", locationId);
	const reportEmpty = getScopedElement("reportEmpty", locationId);
	if (!filterEl || !reportBody || !reportSummary || !reportTableWrap || !reportEmpty) return;

	const { gradeFilter, includeRejected, rejectsOnly, dateRange } = getReportFilterOptions(locationId);
	const productId = filterEl.value || (rejectsOnly ? "all" : "");
	const contractQuery = searchEl?.value.trim() ?? "";
	const searchMode = contractQuery.length > 0;
	const dateNote = dateRange ? ` (${formatRangeLabel(dateRange)})` : "";

	reportBody.replaceChildren();

	if (searchMode) {
		syncReportGradeFilterVisibility("", locationId);
		setReportGradeColumnVisible(false, locationId);
		setReportProductColumnVisible(true, locationId);

		const rows = collectContractReport(contractQuery, { includeRejected, rejectsOnly, dateRange }, locationId);
		const totalBales = rows.reduce((sum, row) => sum + row.bales, 0);

		if (rows.length === 0) {
			reportSummary.hidden = true;
			reportTableWrap.hidden = true;
			reportEmpty.hidden = false;
			syncReportExportButtons(false, locationId);
			const rejectNote = rejectsOnly ? " (rejected only)" : includeRejected ? "" : " (rejected excluded)";
			reportEmpty.textContent = `No contracts matching “${contractQuery}”${rejectNote}${dateNote}.`;
			return;
		}

		reportEmpty.hidden = true;
		reportSummary.hidden = false;
		reportSummary.textContent = `“${contractQuery}”: ${totalBales.toLocaleString()} bales in ${rows.length} location${rows.length === 1 ? "" : "s"}${dateNote}`;
		reportTableWrap.hidden = false;
		syncReportExportButtons(true, locationId);

		rows.forEach((entry) => {
			const row = createReportRow(entry, { showGrade: false, showProduct: true });
			if (row) reportBody.appendChild(row);
		});
		return;
	}

	const allProducts = productId === "all";
	setReportProductColumnVisible(allProducts, locationId);
	syncReportGradeFilterVisibility(productId, locationId);
	const showGrade = !allProducts && isGradeEligibleType(productId);
	setReportGradeColumnVisible(showGrade, locationId);

	if (!productId) {
		reportSummary.hidden = true;
		reportTableWrap.hidden = true;
		reportEmpty.hidden = false;
		reportEmpty.textContent = "Select a product or search a contract to view inventory locations.";
		syncReportExportButtons(false, locationId);
		return;
	}

	const rows = collectProductReport(productId, { gradeFilter, includeRejected, rejectsOnly, dateRange }, locationId);
	const totalBales = rows.reduce((sum, row) => sum + row.bales, 0);
	const baseLabel = allProducts ? "All products" : getHayTypeLabel(productId);
	const productLabel = rejectsOnly ? `Rejected, ${baseLabel}` : baseLabel;

	if (rows.length === 0) {
		reportSummary.hidden = true;
		reportTableWrap.hidden = true;
		reportEmpty.hidden = false;
		syncReportExportButtons(false, locationId);
		const gradeLabel = gradeFilter !== "all" ? getStackGradeLabel(gradeFilter) : "";
		const filterNote = gradeLabel ? ` for ${gradeLabel}` : "";
		const rejectNote = includeRejected ? "" : " (rejected excluded)";
		reportEmpty.textContent = `No ${productLabel} found${filterNote}${rejectNote}${dateNote}.`;
		return;
	}

	reportEmpty.hidden = true;
	reportSummary.hidden = false;
	reportSummary.textContent = `${productLabel}: ${totalBales.toLocaleString()} bales in ${rows.length} location${rows.length === 1 ? "" : "s"}${dateNote}`;
	reportTableWrap.hidden = false;
	syncReportExportButtons(true, locationId);

	rows.forEach((entry) => {
		const row = createReportRow(entry, { showGrade, showProduct: allProducts });
		if (row) reportBody.appendChild(row);
	});
}

function openPdfPreviewPlaceholder() {
	try {
		const win = window.open("about:blank", "_blank");
		if (!win) return null;
		try {
			win.document.write("<!doctype html><title>PDF</title><body></body>");
			win.document.close();
		} catch {
		}
		return win;
	} catch {
		return null;
	}
}

function closePdfPreviewPlaceholder(win) {
	if (!win || win.closed) return;
	try {
		win.close();
	} catch {
	}
}

async function printCurrentReportPdf(locationId = getCurrentLocation()) {
	const previewWindow = openPdfPreviewPlaceholder();

	try {
		const { ok, emptyMessage, payload } = getCurrentReportExport(locationId);
		if (!ok || !payload) {
			closePdfPreviewPlaceholder(previewWindow);
			alert(emptyMessage || "Nothing to export.");
			return;
		}
		if (payload.rows.length === 0) {
			closePdfPreviewPlaceholder(previewWindow);
			alert(emptyMessage || `No ${payload.productLabel} to export.`);
			return;
		}

		const { openReportPdf } = await import("./report-pdf.js");
		openReportPdf({
			...payload,
			previewWindow,
		});
	} catch (err) {
		closePdfPreviewPlaceholder(previewWindow);
		console.error("PDF export failed:", err);
		alert("Could not create the PDF report. Please try again.");
	}
}

async function exportCurrentReportCsv(locationId = getCurrentLocation()) {
	try {
		const { ok, emptyMessage, payload } = getCurrentReportExport(locationId);
		if (!ok || !payload) {
			alert(emptyMessage || "Nothing to export.");
			return;
		}
		if (payload.rows.length === 0) {
			alert(emptyMessage || `No ${payload.productLabel} to export.`);
			return;
		}

		const { downloadReportCsv } = await import("./report-excel.js");
		downloadReportCsv(payload);
	} catch (err) {
		console.error("CSV export failed:", err);
		alert("Could not create the CSV report. Please try again.");
	}
}

function findStackForReportNav({ shedId, bayIndex, stackKey, rejected, isle, bales }, locationId) {
	const bayEl = getBayColumnEl(shedId, bayIndex, locationId);
	if (!bayEl || !stackKey) return null;

	const wantRejected = rejected === true || rejected === "true";
	const wantIsle = isle || "both";
	const wantBales = String(parseInt(bales, 10) || 0);

	const matches = getBayStacks(bayEl).filter((stack) => {
		if (stack.dataset.stackKey !== stackKey) return false;
		if ((stack.dataset.rejected === "true") !== wantRejected) return false;
		return (stack.dataset.isle || "both") === wantIsle;
	});

	if (!matches.length) {
		return (
			getBayStacks(bayEl).find((stack) => {
				if (stack.dataset.stackKey !== stackKey) return false;
				return (stack.dataset.rejected === "true") === wantRejected;
			}) || null
		);
	}

	if (matches.length === 1) return matches[0];
	return (
		matches.find((stack) => String(parseInt(stack.dataset.bales, 10) || 0) === wantBales)
		|| matches[0]
	);
}

function centerStackInShedView(stackEl) {
	if (!stackEl) return;

	const bayCol = stackEl.closest(".shed__bay") || stackEl.closest(".shed__bay-stack");
	const columns = bayCol?.closest(".shed__columns");

	if (columns && bayCol) {
		const colRect = columns.getBoundingClientRect();
		const bayRect = bayCol.getBoundingClientRect();
		const bayCenter = bayRect.left + bayRect.width / 2;
		const viewCenter = colRect.left + colRect.width / 2;
		const maxLeft = Math.max(0, columns.scrollWidth - columns.clientWidth);
		const nextLeft = Math.max(
			0,
			Math.min(maxLeft, columns.scrollLeft + (bayCenter - viewCenter)),
		);
		columns.scrollTo({ left: nextLeft, behavior: "smooth" });
	}

	const stackRect = stackEl.getBoundingClientRect();
	const vh = window.innerHeight || document.documentElement.clientHeight || 0;
	if (vh > 0) {
		const stackCenter = stackRect.top + stackRect.height / 2;
		const nextTop = Math.max(0, window.scrollY + (stackCenter - vh / 2));
		window.scrollTo({ top: nextTop, behavior: "smooth" });
	}
}

function navigateToReportStack(row, locationId = getCurrentLocation()) {
	if (!row?.dataset?.shedId || row.dataset.bayIndex == null || !row.dataset.stackKey) return;

	const shedId = row.dataset.shedId;
	const bayIndex = Number(row.dataset.bayIndex);
	if (!Number.isFinite(bayIndex)) return;

	setActiveTab("Sheds");

	const tabBtn = locQuery(`.shed-tabs__btn[data-subtab$="${shedId}-shed-tab"]`, locationId);
	if (tabBtn) {
		setActiveShedTab(
			tabBtn.dataset.subtab || scopedId(`${shedId}-shed-tab`, locationId),
			tabBtn,
			{ bay: bayIndex },
			locationId,
		);
	} else {
		updateBaySelectForShed(shedId, bayIndex, locationId);
	}

	const stack = findStackForReportNav(
		{
			shedId,
			bayIndex,
			stackKey: row.dataset.stackKey,
			rejected: row.dataset.rejected,
			isle: row.dataset.isle,
			bales: row.dataset.bales,
		},
		locationId,
	);
	if (!stack) return;

	document.querySelectorAll(".hay-stack--selected").forEach((el) => {
		el.classList.remove("hay-stack--selected");
	});
	stack.classList.add("hay-stack--selected");

	requestAnimationFrame(() => {
		requestAnimationFrame(() => {
			centerStackInShedView(stack);
		});
	});
}

function initReports(locationId = getCurrentLocation()) {
	const filterEl = getScopedElement("reportProductFilter", locationId);
	if (!filterEl) return;

	const searchEl = getScopedElement("reportContractSearch", locationId);
	const reportBody = getScopedElement("reportBody", locationId);
	const refresh = () => updateReportsTable(locationId);

	const rangeBtn = getScopedElement("reportRangeBtn", locationId);
	const rangeLabel = getScopedElement("reportRangeLabel", locationId);
	const rangePanel = getScopedElement("reportRangePanel", locationId);
	if (rangeBtn && rangeLabel && rangePanel) {
		reportRangePickers.set(
			locationId,
			createRangePicker({
				button: rangeBtn,
				label: rangeLabel,
				panel: rangePanel,
				years: getLogYearRange,
				onChange: refresh,
			}),
		);
	}

	filterEl.addEventListener("change", () => {
		if (filterEl.value && searchEl) searchEl.value = "";
		refresh();
	});
	searchEl?.addEventListener("input", () => {
		const formatted = formatContractSearch(searchEl.value);
		if (searchEl.value !== formatted) {
			searchEl.value = formatted;
			searchEl.setSelectionRange(formatted.length, formatted.length);
		}
		if (searchEl.value.trim()) filterEl.value = "";
		refresh();
	});

	getScopedElement("reportGradeFilter", locationId)?.addEventListener("change", refresh);
	getScopedElement("reportIncludeRejected", locationId)?.addEventListener("change", refresh);
	getScopedElement("reportRejectsOnly", locationId)?.addEventListener("change", (event) => {
		const includeEl = getScopedElement("reportIncludeRejected", locationId);
		if (includeEl && event.target.checked) {
			includeEl.dataset.prev = includeEl.checked ? "1" : "0";
			includeEl.checked = true;
			includeEl.disabled = true;
		} else if (includeEl) {
			includeEl.checked = includeEl.dataset.prev === "1";
			includeEl.disabled = false;
		}
		refresh();
	});
	getScopedElement("reportPrintPdf", locationId)?.addEventListener("click", () => printCurrentReportPdf(locationId));
	getScopedElement("reportExportCsv", locationId)?.addEventListener("click", () => exportCurrentReportCsv(locationId));
	getScopedElement("reportExportExcel", locationId)?.addEventListener("click", () => exportCurrentReportCsv(locationId));

	reportBody?.addEventListener("click", (e) => {
		const row = e.target.closest(".log-table__row--report-link");
		if (!row || !reportBody.contains(row)) return;
		navigateToReportStack(row, locationId);
	});

	reportBody?.addEventListener("keydown", (e) => {
		if (e.key !== "Enter" && e.key !== " ") return;
		const row = e.target.closest(".log-table__row--report-link");
		if (!row || !reportBody.contains(row)) return;
		e.preventDefault();
		navigateToReportStack(row, locationId);
	});

	refresh();
}

function initLogFilters(locationId = getCurrentLocation()) {
	const productEl = getScopedElement("logFilterProduct", locationId);
	const reportedByEl = getScopedElement("logFilterReportedBy", locationId);
	const contractEl = getScopedElement("logContractSearch", locationId);
	const resetBtn = getScopedElement("logFilterReset", locationId);
	const rangeBtn = getScopedElement("logRangeBtn", locationId);
	const rangeLabel = getScopedElement("logRangeLabel", locationId);
	const rangePanel = getScopedElement("logRangePanel", locationId);

	const refresh = () => updateLogTable(locationId);

	if (rangeBtn && rangeLabel && rangePanel) {
		logRangePickers.set(
			locationId,
			createRangePicker({
				button: rangeBtn,
				label: rangeLabel,
				panel: rangePanel,
				years: getLogYearRange,
				onChange: refresh,
			}),
		);
	}

	resetLogFilters(locationId);

	productEl?.addEventListener("change", refresh);
	reportedByEl?.addEventListener("change", refresh);

	contractEl?.addEventListener("input", () => {
		const formatted = formatContractSearch(contractEl.value);
		if (contractEl.value !== formatted) {
			contractEl.value = formatted;
			contractEl.setSelectionRange(formatted.length, formatted.length);
		}
		refresh();
	});

	resetBtn?.addEventListener("click", () => {
		resetLogFilters(locationId);
		updateLogTable(locationId);
	});

	const logBody = getScopedElement("logBody", locationId);
	logBody?.addEventListener("click", (event) => {
		const btn = event.target.closest(".log__undo-btn");
		if (!btn || !canUndoChangeLog()) return;
		const logIndex = Number(btn.dataset.logIndex);
		if (!Number.isFinite(logIndex)) return;
		undoChangeLogEntry(locationId, logIndex);
	});

	updateLogTable(locationId);
}

function collectAppState(locationId = getCurrentLocation()) {
	const locationConfig = getLocationConfig(locationId);
	const state = {
		changeLog: trimChangeLog([...getLocationChangeLog(locationId)]),
		sheds: {},
	};

	locationConfig.sheds.forEach((shed) => {
		const colsData = {};
		for (let i = 0; i < locationConfig.bayCount; i++) {
			const colId = `${shed}-col-${i}`;
			const colEl = getBayColumnEl(shed, i, locationId);
			if (!colEl) continue;

			colsData[colId] = Array.from(getBayStacks(colEl)).map((stack) => {
				const isFront = isStackFront(stack);
				const data = {
					type: getStackType(stack),
					stackKey: stack.dataset.stackKey,
					bales: stack.dataset.bales,
					isle: stack.dataset.isle || "both",
					rejected: stack.dataset.rejected === "true",
					fill: stack.dataset.fill === "true",
					front: isFront,
					comment: stripBayFrontCommentTokens(stack.dataset.comment || ""),
					grade: stack.dataset.grade || "",
				};
				if (isFront && stack.dataset.frontRank) {
					data.frontRank = Number(stack.dataset.frontRank) || 1;
				}
				if (stack.dataset.afterBoth === "true") data.afterBoth = true;
				return data;
			});
		}
		state.sheds[shed] = colsData;
	});

	return state;
}

function collectAllAppState() {
	const fullState = {};
	LOCATION_IDS.forEach((locationId) => {
		fullState[locationId] = collectAppState(locationId);
	});
	return fullState;
}

function locationStateHasLegacyFrontComments(state) {
	const sheds = state?.sheds;
	if (!sheds || typeof sheds !== "object") return false;

	return Object.values(sheds).some((shedCols) => {
		if (!shedCols || typeof shedCols !== "object") return false;
		return Object.values(shedCols).some((stacks) => {
			if (!Array.isArray(stacks)) return false;
			return stacks.some((stackData) => isBayFrontComment(stackData?.comment || ""));
		});
	});
}

function applyAppState(locationId, state) {
	const normalized = normalizeHayShedState(state, locationId);
	const locationConfig = getLocationConfig(locationId);
	const shouldMigrateFrontComments = locationStateHasLegacyFrontComments(normalized);

	if (Array.isArray(normalized.changeLog)) {
		changeLogs[locationId] = trimChangeLog([...normalized.changeLog]);
		localUpdatedAtByLocation[locationId] = Math.max(
			localUpdatedAtByLocation[locationId] || 0,
			getStateUpdatedAt(normalized),
		);
		updateLogTable(locationId);
	}

	if (normalized.sheds) {
		locationConfig.sheds.forEach((shed) => {
			if (!normalized.sheds[shed]) return;

			for (let i = 0; i < locationConfig.bayCount; i++) {
				const colId = `${shed}-col-${i}`;
				const colEl = getBayColumnEl(shed, i, locationId);
				const savedStacks = normalized.sheds[shed][colId];
				if (!colEl) continue;

				colEl.querySelectorAll(".hay-stack").forEach((stack) => stack.remove());

				if (Array.isArray(savedStacks)) {
					savedStacks.forEach((stackData) => {
						const stack = restoreHayStack(stackData, colEl);
						if (stack) makeStackDraggable(stack);
					});
				}

				updateBayStats(colEl);
			}
		});
		syncAllShedLayoutsAfterPaint();
	}

	updateReportsTable(locationId);

	if (shouldMigrateFrontComments) {
		pendingFrontMigrationByLocation[locationId] = true;
		flushPendingFrontMigration(locationId);
	}
}

function flushPendingFrontMigration(locationId = getCurrentLocation()) {
	if (!pendingFrontMigrationByLocation[locationId]) return;
	if (!canEdit(locationId)) return;
	pendingFrontMigrationByLocation[locationId] = false;
	void saveState(locationId);
}

function renderSyncBanner() {
	const banner = document.getElementById("syncBanner");
	const textEl = document.getElementById("syncBannerText");
	if (!banner || !textEl) return;

	if (!firebaseConnected) {
		const activeLocation = getCurrentLocation();
		const cacheSavedAt = cacheSavedAtByLocation[activeLocation];
		const hasRemoteState = hasRemoteStateByLocation[activeLocation];
		const cacheHint = cacheSavedAt
			? ` Showing data cached at ${formatCacheTimestamp(cacheSavedAt)}.`
			: hasRemoteState
				? ""
				: " No cached data is available yet.";

		textEl.textContent = hasUnsyncedChanges()
			? `Firebase is unreachable.${cacheHint} Local changes are kept on this device and will sync when the connection returns.`
			: `Firebase is unreachable.${cacheHint} Viewing works; saving changes requires a connection.`;
		banner.hidden = false;
		document.body.classList.add("page--offline");
		return;
	}

	banner.hidden = true;
	document.body.classList.remove("page--offline");
}

function updateSyncBanner() {
	if (firebaseConnected) {
		if (offlineBannerTimer) {
			clearTimeout(offlineBannerTimer);
			offlineBannerTimer = null;
		}
		renderSyncBanner();
		return;
	}

	if (offlineBannerTimer) return;
	offlineBannerTimer = setTimeout(() => {
		offlineBannerTimer = null;
		if (!firebaseConnected) renderSyncBanner();
	}, OFFLINE_BANNER_DELAY_MS);
}

function applyCachedStateIfSafe(locationId, cached) {
	if (requiresAuthGate()) return false;
	if (hasRemoteStateByLocation[locationId]) return false;
	if (!cached?.state || !validateHayShedState(cached.state, locationId)) return false;
	cacheSavedAtByLocation[locationId] = cached.savedAt;
	applyAppState(locationId, cached.state);
	return true;
}

async function initLocalCache() {
	const activeLocationId = getCurrentLocation();
	applyCachedStateIfSafe(
		activeLocationId,
		await loadCachedHayShedState(activeLocationId),
	);

	for (const locationId of LOCATION_IDS) {
		if (locationId === activeLocationId) continue;
		applyCachedStateIfSafe(locationId, await loadCachedHayShedState(locationId));
	}
}

function applyRemoteState(locationId, state) {
	if (requiresAuthGate()) return;
	if (!state || !validateHayShedState(state, locationId)) {
		console.warn(`Ignoring invalid remote state for ${locationId}`, state);
		return;
	}

	hasRemoteStateByLocation[locationId] = true;
	const remoteAt = getStateUpdatedAt(state);

	if (consumePendingWriteEcho(locationId, state)) {
		unsyncedPayloadByLocation[locationId] = null;
		persistUnsyncedPayloads();
		localUpdatedAtByLocation[locationId] = remoteAt || Date.now();
		cacheHayShedState(locationId, state).then(() => {
			cacheSavedAtByLocation[locationId] = Date.now();
			updateSyncBanner();
		});
		return;
	}

	if (isDragInProgress()) {
		queuedRemoteByLocation[locationId] = state;
		return;
	}

	const localAt = localUpdatedAtByLocation[locationId] || 0;
	const unsynced = unsyncedPayloadByLocation[locationId];

	if (unsynced) {
		const unsyncedAt = getStateUpdatedAt(unsynced);
		if (remoteAt <= unsyncedAt || remoteAt <= localAt) {
			void flushUnsyncedLocation(locationId);
			return;
		}

		if (!conflictNoticeShown) {
			conflictNoticeShown = true;
			alert(
				"Another device saved newer shed data while this device had unsynced changes. The newer server data is shown. Re-apply any missing edits if needed.",
			);
		}
		unsyncedPayloadByLocation[locationId] = null;
		persistUnsyncedPayloads();
	}

	applyAppState(locationId, state);
	localUpdatedAtByLocation[locationId] = remoteAt || Date.now();
	cacheHayShedState(locationId, state).then(() => {
		cacheSavedAtByLocation[locationId] = Date.now();
		updateSyncBanner();
	});
}

async function flushUnsyncedLocation(locationId) {
	const payload = unsyncedPayloadByLocation[locationId];
	if (!payload || !firebaseConnected || !canEdit(locationId)) return false;

	rememberPendingWrite(locationId, payload);
	try {
		await set(ref(db, getLocationFirebasePath(locationId)), payload);
		hasRemoteStateByLocation[locationId] = true;
		localUpdatedAtByLocation[locationId] = getStateUpdatedAt(payload) || Date.now();
		unsyncedPayloadByLocation[locationId] = null;
		persistUnsyncedPayloads();
		updateSyncBanner();
		return true;
	} catch (err) {
		forgetPendingWrite(locationId, payload);
		console.error(`Error flushing unsynced ${locationId} state:`, err);
		updateSyncBanner();
		return false;
	}
}

async function flushAllUnsynced() {
	for (const locationId of LOCATION_IDS) {
		if (unsyncedPayloadByLocation[locationId]) {
			await flushUnsyncedLocation(locationId);
		}
	}
}

function flushQueuedRemoteStates() {
	LOCATION_IDS.forEach((locationId) => {
		const queued = queuedRemoteByLocation[locationId];
		if (!queued) return;
		queuedRemoteByLocation[locationId] = null;
		applyRemoteState(locationId, queued);
	});
}

function initFirebaseSync() {
	onValue(
		ref(db, "hayShedState"),
		(snapshot) => {
			const root = snapshot.val();
			if (!root) return;

			try {
				if (isLegacyHayShedRoot(root)) {
					applyRemoteState(OLDS_LOCATION_ID, root);
					return;
				}

				if (root.sheds && Array.isArray(root.changeLog) && !root.olds) {
					applyRemoteState(OLDS_LOCATION_ID, {
						changeLog: root.changeLog,
						sheds: root.sheds,
					});
				}
			} catch (e) {
				console.error("Error syncing legacy root state:", e);
			}
		},
		(err) => console.error("Firebase legacy read error:", err),
	);

	LOCATION_IDS.forEach((locationId) => {
		onValue(
			ref(db, getLocationFirebasePath(locationId)),
			(snapshot) => {
				const state = snapshot.val();
				if (!state) return;

				try {
					applyRemoteState(locationId, state);
				} catch (e) {
					console.error(`Error syncing ${locationId} state:`, e);
				}
			},
			(err) => console.error(`Firebase read error (${locationId}):`, err),
		);
	});
}

function initSyncStatus() {
	onValue(
		ref(db, ".info/connected"),
		(snap) => {
			const wasConnected = firebaseConnected;
			firebaseConnected = snap.val() === true;
			updateSyncBanner();
			if (!wasConnected && firebaseConnected) {
				void flushAllUnsynced();
			}
		},
		(err) => console.error("Connection status error:", err),
	);
}

async function saveState(locationId = getCurrentLocation()) {
	if (!canEdit(locationId)) return;

	const state = collectAppState(locationId);
	const payload = sanitizeForFirebase(stampStateForWrite(state));
	localUpdatedAtByLocation[locationId] = getStateUpdatedAt(payload) || Date.now();
	unsyncedPayloadByLocation[locationId] = payload;
	persistUnsyncedPayloads();
	rememberPendingWrite(locationId, payload);
	updateSyncBanner();

	try {
		await set(ref(db, getLocationFirebasePath(locationId)), payload);
		hasRemoteStateByLocation[locationId] = true;
		unsyncedPayloadByLocation[locationId] = null;
		persistUnsyncedPayloads();
	} catch (err) {
		console.error(`Error saving ${locationId} state:`, err);
		const reason =
			err?.code === "PERMISSION_DENIED"
				? "Permission denied. Sign in with an authorized account."
				: err?.message || "Unknown server error.";
		alert(
			`Failed to save changes to the server (${reason}). Changes stay on this device and will retry when the connection returns.`,
		);
	}

	await cacheHayShedState(locationId, state);
	updateSyncBanner();
}

function setInventoryControlsOpen(open) {
	const locationId = getCurrentLocation();
	const controls = loc("inventoryControls", locationId);
	if (!controls) return;

	if (open && currentTab !== "Sheds") {
		setActiveTab("Sheds");
	}

	controls.hidden = !open;
	controls.classList.toggle("inventory__form--hidden", !open);
}

function refreshEditAccess() {
	const editable = canEdit();
	document.body.classList.toggle("page--view-only", !editable);
	document.body.classList.toggle("page--log-undo", canUndoChangeLog());

	if (!editable) setInventoryControlsOpen(false);
	else closeStackDetail();
	updateStackInteractionState();

	syncCrmFormVisibility();
	LOCATION_IDS.forEach((locationId) => updateLogTable(locationId));
}

function setEditMode(authenticated, person = null, email = null) {
	isAuthenticated = authenticated;
	currentPerson = person;
	currentUserEmail = email;

	document.querySelectorAll(".hay-stack").forEach((stack) => makeStackDraggable(stack));
	refreshEditAccess();
	LOCATION_IDS.forEach((locationId) => flushPendingFrontMigration(locationId));
}

async function restoreAppStateToFirebase(state) {
	const rootState = isLegacyHayShedRoot(state) ? { olds: state } : state;
	const targets = LOCATION_IDS.filter((locationId) => rootState?.[locationId]);
	for (const locationId of targets) {
		const locationState = normalizeHayShedState(rootState[locationId], locationId);
		const payload = sanitizeForFirebase(stampStateForWrite(locationState));
		rememberPendingWrite(locationId, payload);
		try {
			await set(ref(db, getLocationFirebasePath(locationId)), payload);
		} catch (err) {
			forgetPendingWrite(locationId, payload);
			throw err;
		}
		await cacheHayShedState(locationId, locationState);
		hasRemoteStateByLocation[locationId] = true;
		cacheSavedAtByLocation[locationId] = Date.now();
		applyAppState(locationId, locationState);
	}
	updateSyncBanner();
}

function handleAuthChange(authenticated, person, email = null, options = {}) {
	if (REQUIRE_AUTH && !authenticated) {
		redirectToLoginGate({ denied: Boolean(options.denied) });
		return;
	}

	try {
		sessionStorage.removeItem("hayshed.enterOnce");
		sessionStorage.removeItem("hayshed.leaveApp");
	} catch {
	}

	setEditMode(authenticated, person, email);
	updateAuthUI(authenticated, person);
	syncShedLayoutToggleUI(authenticated, email);
	syncDehyAccessUI(authenticated, email);
	syncAdminBackupUI(authenticated, email);
	refreshAuthGate();

	if (authenticated) {
		void refreshSessionCookie();
	}

	if (authenticated && pendingResetLocation) {
		const locationId = pendingResetLocation;
		pendingResetLocation = null;
		resetAllBays({ confirm: false, locationId });
	}
}

function updateAuthUI(authenticated, person) {
	const authBar = document.getElementById("authBar");
	const sidebarAuth = document.getElementById("crmSidebarAuth");
	const sidebarUserName = document.getElementById("crmSidebarUserName");
	const sidebarAuthBtn = document.getElementById("crmSidebarAuthBtn");
	if (!authBar) return;

	authBar.classList.toggle("auth-bar--guest", !authenticated);
	authBar.classList.toggle("auth-bar--authenticated", authenticated && !!person);
	sidebarAuth?.classList.toggle("crm-sidebar__auth--authenticated", authenticated && !!person);

	if (sidebarAuthBtn) {
		if (authenticated && person) {
			sidebarAuthBtn.setAttribute("aria-label", "Sign out");
			sidebarAuthBtn.title = "Sign out";
			sidebarAuthBtn.classList.remove("auth-action--sign-in");
			sidebarAuthBtn.classList.add("auth-action--sign-out");
		} else {
			sidebarAuthBtn.setAttribute("aria-label", "Sign in");
			sidebarAuthBtn.title = "Sign in";
			sidebarAuthBtn.classList.add("auth-action--sign-in");
			sidebarAuthBtn.classList.remove("auth-action--sign-out");
		}
	}

	if (authenticated && person) {
		if (sidebarUserName) sidebarUserName.textContent = `Hi, ${person}`;
		closeAuthModal();
	} else if (sidebarUserName) {
		sidebarUserName.textContent = "";
	}
}

function syncShedLayoutToggleUI(authenticated, email) {
	const toggle = document.getElementById("shedLayoutScrollSwitch");
	if (!toggle) return;

	const allowed = Boolean(authenticated);
	setAllowShedScrollPref(allowed);
	toggle.hidden = !allowed;

	if (!allowed) {
		clearShedScrollLayoutOverride();
	}

	syncAllShedLayoutsAfterPaint();
}

function syncDehyAccessUI(authenticated, email) {
	const allowed = Boolean(authenticated) && canAccessDehy(email);

	document.querySelectorAll('.shed-tabs__btn[data-subtab$="dehy-shed-tab"]').forEach((btn) => {
		btn.hidden = !allowed;
	});

	document.querySelectorAll('select[id$="shedSelect"] option[value="dehy"]').forEach((option) => {
		option.hidden = !allowed;
		option.disabled = !allowed;
	});

	LOCATION_IDS.forEach((locationId) => {
		const config = getLocationConfig(locationId);
		if (!config.sheds.includes("dehy")) return;

		const panelRoot = getLocationPanel(locationId);
		if (!panelRoot) return;

		if (allowed) {
			if (getSavedShedTabs()[locationId] !== "dehy") return;
			const dehyBtn = panelRoot.querySelector('.shed-tabs__btn[data-subtab$="dehy-shed-tab"]');
			if (dehyBtn && !dehyBtn.classList.contains("shed-tabs__btn--active")) {
				setActiveShedTab(dehyBtn.dataset.subtab, dehyBtn, {}, locationId);
			}
			return;
		}

		const dehyPanel = panelRoot.querySelector("#dehy-shed-tab, [id$='dehy-shed-tab']");
		const onDehy =
			dehyPanel?.classList.contains("shed-tabs__panel--active")
			|| getScopedElement("shedSelect", locationId)?.value === "dehy";

		if (!onDehy) return;

		const fallbackShed = config.defaultShed || config.sheds.find((shed) => shed !== "dehy");
		const fallbackBtn = panelRoot.querySelector(
			`.shed-tabs__btn[data-subtab$="${fallbackShed}-shed-tab"]`,
		);
		if (fallbackBtn) {
			setActiveShedTab(fallbackBtn.dataset.subtab, fallbackBtn, {}, locationId);
		}
	});
}

function initShedLayoutToggle() {
	const toggle = document.getElementById("shedLayoutScrollSwitch");
	if (!toggle || toggle.dataset.bound === "1") return;
	toggle.dataset.bound = "1";

	toggle.addEventListener("click", () => {
		if (toggle.hidden) return;
		const next = toggle.getAttribute("aria-checked") !== "true";
		setShedScrollLayoutPreferred(next);
		syncAllShedLayouts();
	});
}

function clearAuthFields() {
	const email = document.getElementById("authEmail");
	const password = document.getElementById("authPassword");
	const toggle = document.getElementById("authPasswordToggle");
	if (email) {
		email.value = "";
		email.readOnly = true;
	}
	if (password) {
		password.value = "";
		password.type = "password";
		password.readOnly = true;
	}
	if (toggle) {
		toggle.setAttribute("aria-pressed", "false");
		toggle.setAttribute("aria-label", "Show password");
	}
}

function enableAuthFields() {
	document.getElementById("authEmail").readOnly = false;
	document.getElementById("authPassword").readOnly = false;
}

let authModalReturnFocus = null;
let authModalBlocking = false;

function openAuthModal({ blocking = false } = {}) {
	const modal = document.getElementById("authModal");
	const dialog = modal?.querySelector(".auth-modal__dialog");
	const errorEl = document.getElementById("authError");
	if (!modal) return;

	authModalBlocking = blocking || requiresAuthGate();
	authModalReturnFocus = document.activeElement;

	modal.classList.add("auth-modal--open");
	modal.classList.toggle("auth-modal--blocking", authModalBlocking);
	modal.removeAttribute("inert");
	modal.setAttribute("aria-hidden", "false");
	dialog?.setAttribute("aria-modal", "true");
	if (errorEl) {
		errorEl.hidden = true;
		errorEl.textContent = "";
	}
	clearAuthFields();
	requestAnimationFrame(() => {
		enableAuthFields();
		document.getElementById("authEmail")?.focus();
	});
}

function closeAuthModal() {
	if (authModalBlocking && requiresAuthGate()) return;

	const modal = document.getElementById("authModal");
	if (!modal) return;

	const dialog = modal.querySelector(".auth-modal__dialog");
	const returnFocus = authModalReturnFocus || document.getElementById("crmSidebarAuthBtn");
	const focused = document.activeElement;

	authModalBlocking = false;
	modal.classList.remove("auth-modal--open");
	modal.classList.remove("auth-modal--blocking");
	modal.setAttribute("inert", "");
	clearAuthFields();

	requestAnimationFrame(() => {
		if (focused instanceof HTMLElement && modal.contains(focused)) {
			focused.blur();
		}

		if (
			returnFocus instanceof HTMLElement &&
			returnFocus.id !== "crmSidebarAuthBtn" &&
			returnFocus.isConnected
		) {
			returnFocus.focus({ preventScroll: true });
		}

		modal.setAttribute("aria-hidden", "true");
		dialog?.removeAttribute("aria-modal");
		authModalReturnFocus = null;
	});
}

function handleAuthButtonClick() {
	if (isAuthenticated) {
		try {
			localStorage.removeItem("hayshed.wasAuthed");
		} catch {
		}
		void clearSessionToken()
			.catch(() => {})
			.finally(() => {
				logout(auth)
					.catch((err) => console.error("Sign out error:", err))
					.finally(() => {
						redirectToLoginGate();
					});
			});
	} else if (REQUIRE_AUTH) {
		redirectToLoginGate();
	} else {
		openAuthModal();
	}
}

function initAuthUI() {
	document.getElementById("crmSidebarAuthBtn")?.addEventListener("click", handleAuthButtonClick);

	document.getElementById("authForm")?.addEventListener("submit", async (e) => {
		e.preventDefault();
		const errorEl = document.getElementById("authError");
		try {
			await login(auth, document.getElementById("authEmail").value, document.getElementById("authPassword").value);
			await refreshSessionCookie();
		} catch (err) {
			if (errorEl) {
				errorEl.hidden = false;
				errorEl.textContent = "Invalid credentials. Please try again.";
			}
			console.error("Sign in error:", err);
		}
	});

	document.getElementById("authModalClose")?.addEventListener("click", closeAuthModal);
	document.getElementById("authModalOverlay")?.addEventListener("click", () => {
		if (authModalBlocking && requiresAuthGate()) return;
		closeAuthModal();
	});

	document.getElementById("authPasswordToggle")?.addEventListener("click", () => {
		const input = document.getElementById("authPassword");
		const btn = document.getElementById("authPasswordToggle");
		if (!input || !btn) return;
		const show = input.type === "password";
		input.type = show ? "text" : "password";
		btn.setAttribute("aria-pressed", show ? "true" : "false");
		btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
	});

	document.addEventListener("keydown", (e) => {
		if (e.key === "Escape") closeAuthModal();
	});
}

const LOCATION_STORAGE_KEY = "hayShedLocation";

function getSavedLocationId() {
	try {
		const saved = localStorage.getItem(LOCATION_STORAGE_KEY);
		if (saved && LOCATION_IDS.includes(saved)) return saved;
	} catch (e) {}
	return OLDS_LOCATION_ID;
}

function saveLocationPreference(locationId) {
	try {
		localStorage.setItem(LOCATION_STORAGE_KEY, locationId);
	} catch (e) {}
}

const MAIN_TAB_STORAGE_KEY = "hayShedMainTab";
const SHED_TAB_STORAGE_KEY = "hayShedShedTab";
const MAIN_TAB_IDS = ["Overview", "Sheds", "Log", "Reports"];

function getSavedMainTab() {
	try {
		const saved = localStorage.getItem(MAIN_TAB_STORAGE_KEY);
		if (saved && MAIN_TAB_IDS.includes(saved)) return saved;
	} catch (e) {}
	return "Sheds";
}

function saveMainTabPreference(tabId) {
	try {
		localStorage.setItem(MAIN_TAB_STORAGE_KEY, tabId);
	} catch (e) {}
}

function getSavedShedTabs() {
	try {
		const parsed = JSON.parse(localStorage.getItem(SHED_TAB_STORAGE_KEY) || "null");
		if (parsed && typeof parsed === "object") return parsed;
	} catch (e) {}
	return {};
}

function saveShedTabPreference(locationId, shed) {
	if (!locationId || !shed) return;
	try {
		const all = getSavedShedTabs();
		all[locationId] = shed;
		localStorage.setItem(SHED_TAB_STORAGE_KEY, JSON.stringify(all));
	} catch (e) {}
}

function getSavedShedForLocation(locationId) {
	const config = getLocationConfig(locationId);
	const shed = getSavedShedTabs()[locationId];
	if (shed && config.sheds.includes(shed)) return shed;
	return config.defaultShed;
}

function updateCrmLocBadge(locationId) {
	const nameEl = document.getElementById("crmLocBadgeName");
	if (!nameEl) return;
	const label = getLocationConfig(locationId).label;
	nameEl.textContent = label;
	nameEl.setAttribute("aria-label", `Current location: ${label}`);
}

function setActiveLocation(locationId, btn) {
	document.querySelectorAll(".location-tabs__btn[data-location]").forEach((tabBtn) => {
		tabBtn.classList.toggle("location-tabs__btn--active", tabBtn.dataset.location === locationId);
	});
	setCurrentLocationId(locationId);
	saveLocationPreference(locationId);
	updateCrmLocBadge(locationId);

	document.querySelectorAll(".location-panel").forEach((panel) => {
		const isActive = panel.id === `location-${locationId}`;
		panel.classList.toggle("location-panel--active", isActive);
		panel.hidden = !isActive;
		if (isActive) {
			panel.removeAttribute("inert");
		} else {
			panel.setAttribute("inert", "");
		}
	});

	clearShedScrollLayoutOverride();
	syncAllShedLayoutsAfterPaint();
	closeStackDetail();
	refreshEditAccess();
	setInventoryControlsOpen(false);
	updateLogTable(locationId);
	updateReportsTable(locationId);
}

function initLocationTabs() {
	document.querySelectorAll(".location-tabs__btn[data-location]").forEach((btn) => {
		btn.addEventListener("click", () => setActiveLocation(btn.dataset.location, btn));
	});

	const savedLocation = getSavedLocationId();
	const savedBtn = document.querySelector(`.location-tabs__btn[data-location="${savedLocation}"]`);
	setActiveLocation(savedLocation, savedBtn);
}

function initMainTabs() {
	document.querySelectorAll(".tabs__group .tabs__btn").forEach((btn) => {
		btn.addEventListener("click", () => setActiveTab(btn.dataset.tab));
	});
	setActiveTab(getSavedMainTab());
}

function initTabs(locationId = getCurrentLocation()) {
	const panelRoot = getLocationPanel(locationId);
	if (!panelRoot) return;

	panelRoot.querySelectorAll(".shed-tabs__btn").forEach((btn) => {
		btn.addEventListener("click", () => setActiveShedTab(btn.dataset.subtab, btn, {}, locationId));
	});

	getScopedElement("shedSelect", locationId)?.addEventListener("change", (e) => {
		updateBaySelectForShed(e.target.value, null, locationId);
		const tabBtn = panelRoot.querySelector(`.shed-tabs__btn[data-subtab$="${e.target.value}-shed-tab"]`);
		if (tabBtn) setActiveShedTab(tabBtn.dataset.subtab, tabBtn, {}, locationId);
	});

	initEmptyBaySelect(locationId);

	let savedShed = getSavedShedForLocation(locationId);
	if (savedShed === "dehy" && !canAccessDehy(currentUserEmail)) {
		savedShed = getLocationConfig(locationId).defaultShed;
	}
	const savedShedBtn = panelRoot.querySelector(`.shed-tabs__btn[data-subtab$="${savedShed}-shed-tab"]`);
	if (savedShedBtn && !savedShedBtn.hidden) {
		setActiveShedTab(savedShedBtn.dataset.subtab, savedShedBtn, {}, locationId);
	} else {
		updateBaySelectForShed(
			getScopedElement("shedSelect", locationId)?.value || getLocationConfig(locationId).defaultShed,
			null,
			locationId,
		);
	}
}

function bindDigitsOnlyInput(input, { maxDigits, format, minValue } = {}) {
	if (!input) return;

	const applyFormat = () => {
		let digits = input.value.replace(/\D/g, "").slice(0, maxDigits);
		if (minValue !== undefined) {
			digits = digits.replace(/^0+/, "");
		}
		input.value = format ? format(digits) : digits;
	};

	const wouldStartWithZero = () => {
		const start = input.selectionStart ?? input.value.length;
		const end = input.selectionEnd ?? input.value.length;
		const before = `${input.value.slice(0, start)}${input.value.slice(end)}`.replace(/\D/g, "");
		return before.length === 0;
	};

	input.addEventListener("beforeinput", (e) => {
		if (e.isComposing) return;
		if (e.inputType === "insertText" && e.data && !/^\d$/.test(e.data)) {
			e.preventDefault();
			return;
		}
		if (minValue !== undefined && e.inputType === "insertText" && e.data === "0" && wouldStartWithZero()) {
			e.preventDefault();
		}
	});

	input.addEventListener("keydown", (e) => {
		if (e.ctrlKey || e.metaKey || e.altKey) return;
		const allowed = ["Backspace", "Delete", "Tab", "Enter", "ArrowLeft", "ArrowRight", "Home", "End"];
		if (allowed.includes(e.key)) return;
		if (minValue !== undefined && e.key === "0" && wouldStartWithZero()) {
			e.preventDefault();
			return;
		}
		if (!/^\d$/.test(e.key)) e.preventDefault();
	});

	input.addEventListener("paste", (e) => {
		e.preventDefault();
		const pasted = (e.clipboardData?.getData("text") || "").replace(/\D/g, "");
		const start = input.selectionStart ?? input.value.length;
		const end = input.selectionEnd ?? input.value.length;
		const merged = `${input.value.slice(0, start)}${pasted}${input.value.slice(end)}`;
		input.value = merged;
		applyFormat();
	});

	input.addEventListener("input", applyFormat);
}

function isValidContract(contract) {
	return /^\d{2}-\d{4}[A-Z]?$/.test(contract.trim());
}

function formatContractValue(value) {
	const cleaned = value.toUpperCase().replace(/[^0-9A-Z]/g, "");
	const digits = cleaned.replace(/\D/g, "").slice(0, 6);
	let letter = "";

	if (digits.length === 6) {
		const letters = cleaned.replace(/[^A-Z]/g, "");
		if (letters) letter = letters.slice(-1);
	}

	if (digits.length <= 2) return digits;
	return `${digits.slice(0, 2)}-${digits.slice(2)}${letter}`;
}

function bindContractInput(input) {
	if (!input) return;

	const applyFormat = () => {
		input.value = formatContractValue(input.value);
	};

	const getDigitCount = () => input.value.replace(/\D/g, "").length;

	input.addEventListener("beforeinput", (e) => {
		if (e.isComposing) return;

		if (e.inputType === "insertText" && e.data) {
			if (/^\d$/.test(e.data)) return;

			if (/^[a-zA-Z]$/.test(e.data)) {
				if (getDigitCount() !== 6) {
					e.preventDefault();
				}
				return;
			}

			e.preventDefault();
		}
	});

	input.addEventListener("keydown", (e) => {
		if (e.ctrlKey || e.metaKey || e.altKey) return;

		const allowed = ["Backspace", "Delete", "Tab", "Enter", "ArrowLeft", "ArrowRight", "Home", "End"];
		if (allowed.includes(e.key)) return;

		if (/^\d$/.test(e.key)) {
			if (getDigitCount() >= 6 && !input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0).replace(/\D/g, "").length) {
				const suffix = input.value.replace(/^[\d-]+/, "");
				if (suffix) e.preventDefault();
			}
			return;
		}

		if (/^[a-zA-Z]$/.test(e.key)) {
			if (getDigitCount() !== 6) {
				e.preventDefault();
				return;
			}
			const suffix = input.value.replace(/^[\d-]+/, "");
			if (suffix) e.preventDefault();
			return;
		}

		e.preventDefault();
	});

	input.addEventListener("paste", (e) => {
		e.preventDefault();
		const pasted = (e.clipboardData?.getData("text") || "").toUpperCase();
		const start = input.selectionStart ?? input.value.length;
		const end = input.selectionEnd ?? input.value.length;
		const merged = `${input.value.slice(0, start)}${pasted}${input.value.slice(end)}`;
		input.value = merged;
		applyFormat();
	});

	input.addEventListener("input", applyFormat);
}

function syncHayTypeOptionsForShed(shed, locationId = getCurrentLocation()) {
	const select = getScopedElement("hayType", locationId);
	if (!select) return;

	const allowed = getLocationConfig(locationId).shedProducts?.[shed];
	const current = select.value;

	Array.from(select.options).forEach((option) => {
		if (!option.value) return;
		const show = !allowed || allowed.includes(option.value);
		option.hidden = !show;
		option.disabled = !show;
	});

	if (current && allowed && !allowed.includes(current)) {
		select.value = "";
		syncGradeFieldVisibility("", locationId);
	}
}

function syncDehyInventoryDefaults(shed, locationId = getCurrentLocation()) {
	if (shed !== "dehy") return;
	const rejectCheck = getScopedElement("rejectCheck", locationId);
	if (rejectCheck) rejectCheck.checked = true;
	syncDehyProductAndPad(locationId);
	syncGradeFieldVisibility(getScopedElement("hayType", locationId)?.value || "", locationId);
}

function getDehyPadProducts(locationId = getCurrentLocation()) {
	return getLocationConfig(locationId).shedBayProducts?.dehy || [];
}

function syncDehyProductAndPad(locationId = getCurrentLocation(), { fromProduct = false } = {}) {
	if (getScopedElement("shedSelect", locationId)?.value !== "dehy") return;

	const padProducts = getDehyPadProducts(locationId);
	if (!padProducts.length) return;

	const typeEl = getScopedElement("hayType", locationId);
	const bayEl = getScopedElement("baySelect", locationId);
	if (!typeEl || !bayEl) return;

	if (fromProduct) {
		const padIndex = padProducts.indexOf(typeEl.value);
		if (padIndex >= 0) bayEl.value = String(padIndex);
		return;
	}

	const bayIndex = Number(bayEl.value);
	const padProduct = padProducts[bayIndex];
	if (padProduct && typeEl.value !== padProduct) {
		typeEl.value = padProduct;
		syncGradeFieldVisibility(padProduct, locationId);
	}
}

function updateBaySelectForShed(shed, selectedBay = null, locationId = getCurrentLocation()) {
	const select = getScopedElement("baySelect", locationId);
	if (!select) return;
	const locationConfig = getLocationConfig(locationId);
	const disabledBays = locationConfig.disabledBays?.[shed] ?? [];
	const reversed = !!locationConfig.reverseSheds?.includes(shed);

	const options = Array.from(select.options);
	options.forEach((option, position) => {
		if (option.dataset.bayIndex === undefined) option.dataset.bayIndex = String(position);
		const index = Number(option.dataset.bayIndex);
		const isDisabled = disabledBays.includes(index);
		option.value = String(index);
		option.hidden = isDisabled;
		option.disabled = isDisabled;
		option.textContent = formatBayLabel(shed, index, locationId);
	});

	options
		.sort((a, b) =>
			reversed
				? Number(b.dataset.bayIndex) - Number(a.dataset.bayIndex)
				: Number(a.dataset.bayIndex) - Number(b.dataset.bayIndex)
		)
		.forEach((option) => select.appendChild(option));

	if (selectedBay !== null && selectedBay !== undefined && selectedBay !== "") {
		select.value = String(selectedBay);
	}

	const current = select.options[select.selectedIndex];
	if (!current || current.hidden) {
		const firstVisible = options.find((option) => !option.hidden);
		if (firstVisible) select.value = firstVisible.value;
	}

	syncHayTypeOptionsForShed(shed, locationId);
	syncDehyInventoryDefaults(shed, locationId);
}

function bindStackCommentInput(input) {
	if (!input) return;

	input.addEventListener("input", () => {
		const sanitized = sanitizeCommentInput(input.value);
		if (input.value !== sanitized) {
			input.value = sanitized;
		}
	});
}

function initInventoryForm(locationId = getCurrentLocation()) {
	getScopedElement("submitHay", locationId)?.addEventListener("click", () => {
		setCurrentLocationId(locationId);
		handleHay();
	});

	bindContractInput(getScopedElement("contractNumber", locationId));

	bindDigitsOnlyInput(getScopedElement("baleCount", locationId), {
		maxDigits: 4,
		minValue: 1,
	});

	bindStackCommentInput(getScopedElement("stackComment", locationId));

	getScopedElement("hayType", locationId)?.addEventListener("change", (e) => {
		syncDehyProductAndPad(locationId, { fromProduct: true });
		syncGradeFieldVisibility(e.target.value, locationId);
	});

	getScopedElement("baySelect", locationId)?.addEventListener("change", () => {
		syncDehyProductAndPad(locationId);
	});

	getScopedElement("rejectCheck", locationId)?.addEventListener("change", () => {
		syncGradeFieldVisibility(getScopedElement("hayType", locationId)?.value || "", locationId);
	});

	getScopedElement("noTagsCheck", locationId)?.addEventListener("change", () => syncNoTagsState(locationId));
	syncNoTagsState(locationId);

	syncGradeFieldVisibility("", locationId);

	getScopedElement("actionSelect", locationId)?.addEventListener("change", () => syncInventoryActionFields(locationId));
	syncInventoryActionFields(locationId);

	if (locationId === getCurrentLocation()) {
		setInventoryControlsOpen(false);
	}
}

const CRM_COLLAPSED_STORAGE_KEY = "uiCrmCollapsed";
const CRM_DARK_STORAGE_KEY = "uiCrmDark";
let crmStatsScheduled = false;

function saveCrmCollapsed(collapsed) {
	try {
		localStorage.setItem(CRM_COLLAPSED_STORAGE_KEY, collapsed ? "1" : "0");
	} catch (e) {}
}

function openCrmSidebar() {
	if (!document.body.classList.contains("theme-crm")) return;
	document.body.classList.remove("crm-collapsed");
	saveCrmCollapsed(false);
	syncAllShedLayoutsAfterPaint();
}

const crmOriginalParents = new WeakMap();

function getCrmEls() {
	return {
		navSlot: document.getElementById("crmNavSlot"),
		controlsSlot: document.getElementById("crmControlsSlot"),
		menuToggle: document.getElementById("crmMenuToggle"),
		darkSwitch: document.getElementById("crmThemeSwitch"),
		stats: document.getElementById("crmStats"),
	};
}

function rememberCrmHome(el) {
	if (el && !crmOriginalParents.has(el)) {
		crmOriginalParents.set(el, { parent: el.parentNode, next: el.nextSibling });
	}
}

function restoreCrmHome(el) {
	const home = crmOriginalParents.get(el);
	if (home?.parent) home.parent.insertBefore(el, home.next);
}

function moveActiveFormIntoSidebar() {
	const { controlsSlot } = getCrmEls();
	if (!controlsSlot) return;

	const activeForm = loc("inventoryControls", getCurrentLocation());

	LOCATION_IDS.forEach((locationId) => {
		const form = loc("inventoryControls", locationId);
		if (!form) return;
		if (form === activeForm) {
			rememberCrmHome(form);
			if (form.parentElement !== controlsSlot) controlsSlot.appendChild(form);
		} else if (form.parentElement === controlsSlot) {
			restoreCrmHome(form);
		}
	});

	syncCrmFormVisibility();
}

function syncCrmFormVisibility() {
	if (!document.body.classList.contains("theme-crm")) return;

	const editable = canEdit();
	const activeForm = loc("inventoryControls", getCurrentLocation());
	if (activeForm) {
		activeForm.hidden = false;
		activeForm.classList.remove("inventory__form--hidden");
		activeForm.inert = !editable;
	}
}

function applyUiTheme() {
	document.body.classList.add("theme-crm");
	moveActiveFormIntoSidebar();
	updateCrmStats();
	requestAnimationFrame(() => syncAllShedLayouts());
}

function setCrmText(id, value) {
	const el = document.getElementById(id);
	if (el) el.textContent = value;
}

function updateCrmStats() {
	const { stats } = getCrmEls();
	if (!stats || !document.body.classList.contains("theme-crm")) return;

	const locationId = getCurrentLocation();
	const panel = getLocationPanel(locationId);
	if (!panel) return;

	const maxPerBay = getMaxBalesPerBay(locationId);
	const sheds = new Map();
	let total = 0;
	let bayColumns = 0;

	panel.querySelectorAll(".shed__bay:not(.shed__bay--disabled) .shed__bay-stack").forEach((bayStack) => {
		bayColumns += 1;
		const shedId = bayStack.dataset.shed || "other";
		const bayTotal = sumBalesInContainer(bayStack);
		total += bayTotal;
		const entry = sheds.get(shedId) || { total: 0, count: 0 };
		entry.total += bayTotal;
		entry.count += 1;
		sheds.set(shedId, entry);
	});

	const capacity = bayColumns * maxPerBay;
	const available = Math.max(0, capacity - total);
	const occupiedPct = capacity ? Math.round((total / capacity) * 100) : 0;
	const availablePct = capacity ? Math.max(0, 100 - occupiedPct) : 0;

	setCrmText("crmStatTotal", total.toLocaleString());
	setCrmText("crmStatTotalPct", `${occupiedPct}% used`);
	setCrmText("crmStatAvailable", available.toLocaleString());
	setCrmText("crmStatAvailablePct", `${availablePct}% free`);
	setCrmText("crmStatCapacity", capacity.toLocaleString());

	const shedEntries = getLocationConfig(locationId).sheds.map((shedId) => {
		const entry = sheds.get(shedId) || { total: 0, count: 0 };
		const cap = entry.count * maxPerBay;
		const freeVal = Math.max(0, cap - entry.total);
		const freePct = cap ? Math.round((freeVal / cap) * 100) : 0;
		return {
			name: getShedLabel(shedId, locationId).replace(/\s+Shed$/, "") || shedId,
			freePct,
			freeVal,
			capacity: cap,
		};
	});

	renderCrmDonut(availablePct, available, occupiedPct, total);
	renderCrmShedBars(shedEntries);
}

function renderCrmDonut(freePct, freeVal, usedPct, usedVal) {
	const el = document.getElementById("crmDonut");
	if (!el) return;

	const targetDeg = (usedPct / 100) * 360;
	const gt50 = targetDeg > 180;

	el.innerHTML = `
		<div class="crm-donut__wrap" role="img"
			aria-label="Used ${usedPct}% (${usedVal.toLocaleString()}), free ${freePct}% (${freeVal.toLocaleString()})"
			title="Used: ${usedVal.toLocaleString()} (${usedPct}%) — Free: ${freeVal.toLocaleString()} (${freePct}%)">
			<div class="crm-donut__pie"></div>
			<div class="crm-donut__slice${gt50 ? " is-gt50" : ""}">
				<div class="crm-donut__bar"></div>
				<div class="crm-donut__fill"></div>
			</div>
			<div class="crm-donut__hole"></div>
			<div class="crm-donut__center">
				<span class="crm-donut__value">${freePct}%</span>
				<span class="crm-donut__caption">free</span>
			</div>
		</div>`;

	el.querySelector(".crm-donut__bar")?.style.setProperty("transform", `rotate(${targetDeg}deg)`);
	el.querySelector(".crm-donut__fill")?.style.setProperty("transform", `rotate(${gt50 ? 180 : 0}deg)`);
}

function renderCrmShedBars(shedEntries) {
	const el = document.getElementById("crmShedBars");
	if (!el) return;

	el.innerHTML = shedEntries
		.map(
			(shed) => `
		<div class="crm-bar" title="${shed.name}: ${shed.freeVal.toLocaleString()} free of ${shed.capacity.toLocaleString()}">
			<span class="crm-bar__name">${shed.name} Shed</span>
			<span class="crm-bar__pct">${shed.freePct}% free</span>
			<div class="crm-bar__track">
				<div class="crm-bar__fill"></div>
			</div>
		</div>`,
		)
		.join("");

	el.querySelectorAll(".crm-bar__fill").forEach((fill, index) => {
		const shed = shedEntries[index];
		if (!shed) return;
		const usedPct = Math.max(0, 100 - shed.freePct);
		fill.style.setProperty("transform", `scaleX(${usedPct / 100})`);
	});
}

function scheduleCrmStats() {
	if (crmStatsScheduled) return;
	crmStatsScheduled = true;
	requestAnimationFrame(() => {
		crmStatsScheduled = false;
		updateCrmStats();
	});
}

function initMobileInputScrollFix() {
	const isFormControl = (el) =>
		el instanceof HTMLInputElement
		|| el instanceof HTMLTextAreaElement
		|| el instanceof HTMLSelectElement;

	const mobileQuery = window.matchMedia("(max-width: 768px)");
	let savedScrollX = 0;
	let savedScrollY = 0;

	const restoreScroll = () => {
		window.scrollTo(savedScrollX, savedScrollY);
	};

	document.addEventListener(
		"focusin",
		(e) => {
			if (!mobileQuery.matches) return;

			const target = e.target;
			if (!isFormControl(target) || !target.closest(".crm-sidebar")) return;

			savedScrollX = window.scrollX;
			savedScrollY = window.scrollY;

			requestAnimationFrame(restoreScroll);
		},
		true,
	);

	window.visualViewport?.addEventListener("resize", () => {
		if (!mobileQuery.matches) return;
		const active = document.activeElement;
		if (!isFormControl(active) || !active.closest(".crm-sidebar")) return;
		requestAnimationFrame(restoreScroll);
	});
}

function initCrmTheme() {
	const { menuToggle, darkSwitch, navSlot } = getCrmEls();

	const applyDark = (dark, animate = true) => {
		const root = document.documentElement;
		if (animate) root.classList.add("theme-switching");
		else darkSwitch?.classList.add("theme-switch--instant");
		document.body.classList.toggle("theme-dark", dark);
		root.classList.toggle("theme-dark", dark);
		if (darkSwitch) {
			darkSwitch.setAttribute("aria-checked", dark ? "true" : "false");
			const label = dark ? "Switch to light theme" : "Switch to dark theme";
			darkSwitch.setAttribute("aria-label", label);
			darkSwitch.title = label;
		}
		if (animate) {
			window.setTimeout(() => {
				root.classList.remove("theme-switching");
			}, 220);
		} else {
			requestAnimationFrame(() => {
				darkSwitch?.classList.remove("theme-switch--instant");
			});
		}
	};
	let dark = false;
	try {
		dark = localStorage.getItem(CRM_DARK_STORAGE_KEY) === "1";
	} catch (e) {}
	applyDark(dark, false);
	darkSwitch?.addEventListener("click", () => {
		const next = !document.body.classList.contains("theme-dark");
		try {
			localStorage.setItem(CRM_DARK_STORAGE_KEY, next ? "1" : "0");
		} catch (e) {}
		applyDark(next);
	});

	const toggleSidebar = () => {
		const collapsed = document.body.classList.toggle("crm-collapsed");
		saveCrmCollapsed(collapsed);
		syncAllShedLayoutsAfterPaint();
	};
	menuToggle?.addEventListener("click", toggleSidebar);

	navSlot?.addEventListener("click", (e) => {
		if (!e.target.closest(".tabs__btn[data-tab]")) return;
		if (!window.matchMedia("(max-width: 900px)").matches) return;
		document.body.classList.add("crm-collapsed");
		saveCrmCollapsed(true);
		syncAllShedLayoutsAfterPaint();
	});

	document.querySelectorAll(".location-tabs__btn[data-location]").forEach((btn) => {
		btn.addEventListener("click", () => {
			requestAnimationFrame(() => {
				if (!document.body.classList.contains("theme-crm")) return;
				moveActiveFormIntoSidebar();
				updateCrmStats();
			});
		});
	});

	applyUiTheme();
}

window.resetAllBays = resetAllBays;
window.resetOlds = () => resetAllBays({ locationId: "olds" });
window.resetSiksika = () => resetAllBays({ locationId: "siksika" });

async function startApp() {
	initGrabToScroll();
	initAuthUI();
	initLocationTabs();
	initMainTabs();
	LOCATION_IDS.forEach((locationId) => {
		initTabs(locationId);
		initReports(locationId);
		initInventoryForm(locationId);
		initLogFilters(locationId);
	});

	await initLocalCache();
	restoreUnsyncedPayloads();
	initSyncStatus();
	initFirebaseSync();
	void flushAllUnsynced();

	document.querySelectorAll(".hay-stack").forEach((stack) => bindStackSelect(stack));
	updateStackInteractionState();
	syncAllShedLayoutsAfterPaint();
	updateLogTable(getCurrentLocation());
	updateReportsTable(getCurrentLocation());
	updateSyncBanner();
	initCrmTheme();
	initShedLayoutToggle();
	initMobileInputScrollFix();
	initStackDetailModal();
	initPwa();
	if (!REQUIRE_AUTH) refreshAuthGate();

	document.addEventListener("hayshed:dragend", () => {
		flushQueuedRemoteStates();
	});

	onIdTokenChanged(auth, (user) => {
		if (!user) return;
		void user
			.getIdToken()
			.then((token) => setSessionToken(token))
			.catch((err) => {
				console.error("Session cookie refresh failed:", err);
			});
	});

	const keepSessionFresh = () => {
		void refreshSessionCookie(true);
	};
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "visible") keepSessionFresh();
	});
	window.addEventListener("pageshow", keepSessionFresh);
	window.addEventListener("focus", keepSessionFresh);
}

if (document.readyState === "loading") {
	document.addEventListener("DOMContentLoaded", () => {
		void startApp();
	});
} else {
	void startApp();
}

let resizeTimer;
let orientationTimer;
window.addEventListener("resize", () => {
	clearTimeout(resizeTimer);
	resizeTimer = setTimeout(() => syncAllShedLayouts(), 150);
});
window.addEventListener("orientationchange", () => {
	clearShedScrollLayoutOverride();
	clearTimeout(orientationTimer);
	orientationTimer = setTimeout(() => syncAllShedLayouts(), 200);
});
