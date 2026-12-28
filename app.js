let rowsData = [];
let currentBalance = 0;
let totalReceived = 0;
let totalSpent = 0;
let totalCount = 0;
let categories = ['مواصلات', 'تصوير', 'شهادات ورسوم', 'أخرى'];
let currentUser = null;
let sessionToken = '';
let currentPage = 1;
let pageSize = 25;
let toastTimer;
let draftRowSequence = 0;
const LAST_ENTRY_DATE_KEY = 'ledger-last-entry-date';
let pendingReportImage = null;
let pendingDeleteId = null;
let pendingUserAction = null;
let categoryDialogTarget = null;
let apiQueue = Promise.resolve();

const sheetConfig = window.LEDGER_CONFIG || { webAppUrl: '' };
const isSheetConnected = Boolean(sheetConfig.webAppUrl);
const SESSION_STORAGE_KEY = 'ledgerDashboardSession';
const CREATE_CATEGORY_VALUE = '__create_category__';
const apiBridge = document.getElementById('apiBridge');
const apiBridgeForm = document.getElementById('apiBridgeForm');

const lockScreen = document.getElementById('lockScreen');
const app = document.getElementById('app');
const unlockForm = document.getElementById('unlockForm');
const loginMessage = document.getElementById('loginMessage');
const loginButton = document.getElementById('loginButton');
const authModeButton = document.getElementById('authModeButton');
const confirmPasswordField = document.getElementById('confirmPasswordField');
const txForm = document.getElementById('txForm');
const typeInput = document.getElementById('txType');
const categoryInput = document.getElementById('txCat');
const dialog = document.getElementById('transactionDialog');
const message = document.getElementById('formMsg');

let authMode = 'login';
let pendingBridgeRequest = null;
let pendingRegistration = null;

window.addEventListener('message', (event) => {
    if (!pendingBridgeRequest || !isTrustedBridgeOrigin(event.origin)) {
        return;
    }

    if (typeof event.data?.encoded !== 'string') {
        return;
    }

    try {
        const decoded = decodeBridgePayload(event.data.encoded);
        if (decoded.nonce !== pendingBridgeRequest.nonce) {
            return;
        }

        window.clearTimeout(pendingBridgeRequest.timeout);
        const request = pendingBridgeRequest;
        pendingBridgeRequest = null;
        request.resolve(decoded.response);
    } catch (error) {
        const request = pendingBridgeRequest;
        pendingBridgeRequest = null;
        window.clearTimeout(request.timeout);
        request.reject(new Error('تعذر قراءة رد الشيت. حاول مرة أخرى.'));
    }
});

function isTrustedBridgeOrigin(origin) {
    return origin === 'https://script.google.com'
        || /^https:\/\/[a-z0-9-]+\.script\.googleusercontent\.com$/.test(origin)
        || /^https:\/\/[a-z0-9-]+-script\.googleusercontent\.com$/.test(origin)
        || /^https:\/\/script\.googleusercontent\.com$/.test(origin);
}

function decodeBridgePayload(encoded) {
    const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
}

function createNonce() {
    return `${Date.now()}-${crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2)}`;
}

function apiCall(payload) {
    const runRequest = () => new Promise((resolve, reject) => {
        if (!isSheetConnected) {
            reject(new Error('رابط الشيت غير مضبوط في ملف config.js.'));
            return;
        }

        if (pendingBridgeRequest) {
            reject(new Error('فيه عملية تانية لسه شغالة. استنى لحظة وجرب تاني.'));
            return;
        }

        const origin = window.location.origin;
        if (origin === 'null') {
            reject(new Error('افتح الداشبورد من Laragon أو الاستضافة، مش مباشرةً كملف file://.'));
            return;
        }

        const nonce = createNonce();
        const requestPayload = { ...payload, origin, nonce };
        const formData = document.createElement('input');
        formData.type = 'hidden';
        formData.name = 'payload';
        formData.value = JSON.stringify(requestPayload);
        apiBridgeForm.replaceChildren(formData);
        apiBridgeForm.action = sheetConfig.webAppUrl;
        apiBridgeForm.target = apiBridge.name;
        apiBridgeForm.enctype = 'application/x-www-form-urlencoded';

        const timeout = window.setTimeout(() => {
            if (!pendingBridgeRequest || pendingBridgeRequest.nonce !== nonce) {
                return;
            }
            pendingBridgeRequest = null;
            reject(new Error('انتهى وقت الاتصال بالشيت. تحقق من الإنترنت وحاول مرة أخرى.'));
        }, 30000);

        pendingBridgeRequest = { nonce, resolve, reject, timeout };
        apiBridgeForm.submit();
    });

    const request = apiQueue.then(runRequest, runRequest);
    apiQueue = request.catch(() => undefined);
    return request.then((response) => {
        if (!response?.ok) {
            const error = new Error(response?.message || 'العملية لم تكتمل.');
            error.code = response?.error || 'REQUEST_FAILED';
            throw error;
        }
        return response;
    });
}

function applyLedgerPayload(payload) {
    rowsData = (payload.rows || []).map((row) => {
        const description = String(row.description || '');
        const separator = description.indexOf(': ');
        const category = separator > 0 ? description.slice(0, separator) : '';
        return {
            ...row,
            date: parseSheetDate(row.date),
            category,
            description: separator > 0 ? description.slice(separator + 2) : description,
            notes: row.notes || '—',
        };
    });
    currentBalance = Number(payload.balance) || 0;
    totalReceived = rowsData.reduce((sum, row) => sum + (Number(row.received) || 0), 0);
    totalSpent = rowsData.reduce((sum, row) => sum + (Number(row.spent) || 0), 0);
    totalCount = rowsData.length;
    categories = [...new Set(categories.concat(payload.categories || [], rowsData.map((row) => row.category).filter(Boolean)))];
    updateCategorySelects();
    updateStats();
    renderTable();
    updateDraftPreview();
    updateConnectionStatus('متصل بالشيت');
}

function updateConnectionStatus(text, failed = false) {
    const className = failed ? 'status-dot failed' : 'status-dot';
    document.getElementById('syncStatus').innerHTML = `<span class="${className}"></span>${text}`;
    document.getElementById('footerStatus').innerHTML = `<i class="${failed ? 'failed' : ''}"></i> ${text}`;
}

function formatMoney(value) {
    return new Intl.NumberFormat('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
}

function formatDate(value) {
    const [year, month, day] = value.split('-');
    return `${day}/${month}/${year}`;
}

function parseSheetDate(value) {
    const text = String(value || '');
    const isoDate = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return isoDate ? `${isoDate[3]}/${isoDate[2]}/${isoDate[1]}` : text;
}

async function loadSheetData() {
    if (!sessionToken) {
        throw new Error('سجّل الدخول الأول.');
    }
    const payload = await apiCall({ action: 'getLedger', token: sessionToken });
    applyLedgerPayload(payload);
    return payload;
}

async function sendSheetMutation(mutation) {
    if (!currentUser?.canWrite) {
        throw new Error('صلاحية حسابك مشاهدة فقط؛ لا يمكنك تسجيل أو تعديل أو حذف الحركات. اطلب من المالك صلاحية Editor على الشيت.');
    }

    const payload = await apiCall({ ...mutation, token: sessionToken });
    applyLedgerPayload(payload);
    return payload;
}

function displayApiError(error) {
    if (error?.code === 'READ_ONLY_USER') {
        return 'حسابك Viewer: تقدر تشوف الشيت لكن ما تقدرش تسجل أو تعدل أو تحذف. اطلب من المالك صلاحية Editor.';
    }
    if (error?.code === 'SHEET_ACCESS_REQUIRED') {
        return 'الإيميل ده مش واخد صلاحية على الشيت. اطلب من المالك إضافته، وبعدها جرّب تاني.';
    }
    if (error?.code === 'SESSION_EXPIRED' || error?.code === 'ACCOUNT_DISABLED') {
        clearLocalSession();
        showLogin(error.message || 'انتهت جلسة الدخول. سجّل الدخول مرة أخرى.');
        return error.message || 'انتهت جلسة الدخول. سجّل الدخول مرة أخرى.';
    }
    return error?.message || 'العملية لم تكتمل. تحقق من الاتصال وحاول مرة أخرى.';
}

function setButtonBusy(button, busy, busyLabel) {
    if (!button) {
        return () => {};
    }
    const originalLabel = button.textContent.trim();
    button.disabled = busy;
    button.classList.toggle('is-loading', busy);
    button.setAttribute('aria-busy', String(busy));
    button.textContent = busy ? busyLabel : originalLabel;
    return () => {
        button.disabled = false;
        button.classList.remove('is-loading');
        button.setAttribute('aria-busy', 'false');
        button.textContent = originalLabel;
    };
}

function dateForInput(value) {
    const [day, month, year] = value.split('/');
    return `${year}-${month}-${day}`;
}

function todayISO() {
    const now = new Date();
    return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function lastEntryDate() {
    const savedDate = window.localStorage.getItem(LAST_ENTRY_DATE_KEY);
    return savedDate && /^\d{4}-\d{2}-\d{2}$/.test(savedDate) ? savedDate : todayISO();
}

function rememberEntryDate(date) {
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
        window.localStorage.setItem(LAST_ENTRY_DATE_KEY, date);
    }
}

function setToday() {
    const localDate = todayISO();
    document.getElementById('txDate').value = localDate;
    document.getElementById('reportFrom').value = localDate;
    document.getElementById('reportTo').value = localDate;
}

function updateCategorySelects(selectedValues = new Map()) {
    const selects = [categoryInput, ...document.querySelectorAll('.draft-category')];
    selects.forEach((select) => {
        const selected = selectedValues.get(select) || select.value;
        const canCreate = true;
        select.replaceChildren();
        categories.forEach((category) => {
            const option = document.createElement('option');
            option.value = category;
            option.textContent = category;
            select.append(option);
        });
        const createOption = document.createElement('option');
        createOption.value = CREATE_CATEGORY_VALUE;
        createOption.textContent = '＋ إضافة تصنيف جديد';
        createOption.dataset.createCategory = 'true';
        select.append(createOption);
        select.value = categories.includes(selected) ? selected : (categories[0] || 'أخرى');
        if (!canCreate) {
            createOption.disabled = true;
        }
    });
}

function handleCategorySelectChange(select) {
    if (select.value !== CREATE_CATEGORY_VALUE) {
        return;
    }
    categoryDialogTarget = select;
    select.value = categories[0] || 'أخرى';
    document.getElementById('newCategoryName').value = '';
    document.getElementById('categoryMessage').textContent = '';
    document.getElementById('categoryDialog').showModal();
}

function normalizeSearch(value) {
    return String(value)
        .normalize('NFKC')
        .toLocaleLowerCase('ar')
        .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
        .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
        .replace(/[أإآ]/g, 'ا')
        .replace(/ى/g, 'ي')
        .replace(/[ًٌٍَُِّْـ]/g, '')
        .trim();
}

function updateStats() {
    const balanceElement = document.getElementById('statBalance');
    balanceElement.innerHTML = `${formatMoney(currentBalance)} <small>ج.م</small>`;
    balanceElement.classList.toggle('green', currentBalance >= 0);
    balanceElement.classList.toggle('red', currentBalance < 0);
    const reportStartDate = document.getElementById('reportFrom').value || todayISO();
    document.getElementById('statOpeningBalance').innerHTML = `${formatMoney(balanceBeforeDate(reportStartDate))} <small>ج.م</small>`;
    document.getElementById('statReceived').innerHTML = `${formatMoney(totalReceived)} <small>ج.م</small>`;
    document.getElementById('statSpent').innerHTML = `${formatMoney(totalSpent)} <small>ج.م</small>`;
    document.getElementById('statCount').textContent = new Intl.NumberFormat('ar-EG').format(totalCount);
}

function addCell(row, text, className = '') {
    const cell = document.createElement('td');
    cell.textContent = text;
    if (className) {
        cell.className = className;
    }
    row.append(cell);
}

function displayDescription(item) {
    return item.category ? `${item.category}: ${item.description}` : item.description;
}

function rowSearchText(item) {
    return normalizeSearch([
        item.id,
        item.date,
        displayDescription(item),
        item.category,
        item.received,
        item.spent,
        item.balance,
        item.notes,
    ].join(' '));
}

function renderTable() {
    const query = normalizeSearch(document.getElementById('searchInput').value);
    const filterType = document.getElementById('filterType').value;
    const body = document.getElementById('txBody');
    const filteredRows = [...rowsData].sort((first, second) => second.id - first.id).filter((row) => {
        if (filterType === 'spent' && row.spent <= 0) return false;
        if (filterType === 'received' && row.received <= 0) return false;
        return !query || rowSearchText(row).includes(query);
    });

    const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
    currentPage = Math.min(currentPage, totalPages);
    const startIndex = (currentPage - 1) * pageSize;
    const visibleRows = filteredRows.slice(startIndex, startIndex + pageSize);

    body.replaceChildren();
    visibleRows.forEach((item) => {
        const row = document.createElement('tr');
        addCell(row, item.id);
        addCell(row, item.date);
        addCell(row, displayDescription(item), 'description-cell');
        addCell(row, item.received > 0 ? formatMoney(item.received) : '—', item.received > 0 ? 'amount-cell green' : 'amount-cell muted-cell');
        addCell(row, item.spent > 0 ? formatMoney(item.spent) : '—', item.spent > 0 ? 'amount-cell red' : 'amount-cell muted-cell');
        addCell(row, formatMoney(item.balance), 'balance-cell');
        addCell(row, item.notes || '—', 'note-cell');

        const actionsCell = document.createElement('td');
        actionsCell.className = 'actions-cell';
        const actions = document.createElement('div');
        actions.className = 'table-actions';
        actions.innerHTML = `<button class="table-action" type="button" data-action="edit" data-id="${item.id}">تعديل</button><button class="table-action delete" type="button" data-action="delete" data-id="${item.id}">حذف</button>`;
        actionsCell.append(actions);
        row.append(actionsCell);
        body.append(row);
    });

    document.getElementById('emptyState').hidden = filteredRows.length > 0;
    document.getElementById('resultCount').textContent = `${new Intl.NumberFormat('ar-EG').format(filteredRows.length)} من ${new Intl.NumberFormat('ar-EG').format(totalCount)} حركة`;
    document.getElementById('pageStatus').textContent = `صفحة ${currentPage} من ${totalPages}`;
    document.getElementById('previousPage').disabled = currentPage <= 1;
    document.getElementById('nextPage').disabled = currentPage >= totalPages;
}

function addDraftRow() {
    const body = document.getElementById('draftBody');
    const row = document.createElement('tr');
    row.dataset.draftId = String(++draftRowSequence);
    row.innerHTML = `
        <td data-label="نوع الحركة"><select class="draft-type" aria-label="نوع الحركة"><option value="spent">مصروف</option><option value="received">استلام عهدة</option></select></td>
        <td data-label="التصنيف"><select class="draft-category" aria-label="التصنيف"></select></td>
        <td data-label="البيان"><input class="draft-description" type="text" placeholder="البيان" aria-label="البيان" required></td>
        <td data-label="المبلغ"><input class="draft-amount" type="number" min="0.01" step="0.01" placeholder="٠٫٠٠" aria-label="المبلغ" required></td>
        <td data-label="ملاحظات"><input class="draft-notes" type="text" placeholder="ملاحظات" aria-label="ملاحظات اختيارية"></td>
        <td class="draft-balance" data-label="الرصيد المتوقع">—</td>
        <td data-label="حفظ الحركة"><button class="btn btn-green draft-save" type="button" disabled>حفظ الحركة</button></td>
    `;
    body.append(row);
    updateCategorySelects();
    updateDraftPreview();
    row.querySelector('.draft-description').focus();
}

function readDraftRows() {
    return [...document.querySelectorAll('#draftBody tr[data-draft-id]')].map((row) => ({
        element: row,
        type: row.querySelector('.draft-type').value,
        category: row.querySelector('.draft-category').value,
        date: document.getElementById('dailyEntryDate').value,
        description: row.querySelector('.draft-description').value.trim(),
        amount: Number(row.querySelector('.draft-amount').value),
        notes: row.querySelector('.draft-notes').value.trim() || '—',
    }));
}

function updateDraftPreview() {
    const drafts = readDraftRows();
    const date = document.getElementById('dailyEntryDate').value;
    const carryoverBalance = balanceBeforeDate(date);
    let expectedBalance = balanceThroughDate(date);
    document.getElementById('dailyCarryoverAmount').textContent = `${formatMoney(carryoverBalance)} ج.م`;


    drafts.forEach((draft) => {
        const hasAmount = Number.isFinite(draft.amount) && draft.amount > 0;
        if (hasAmount) {
            expectedBalance += draft.type === 'received' ? draft.amount : -draft.amount;
        }

        const isValid = hasAmount && Boolean(draft.date) && Boolean(draft.description);
        draft.element.querySelector('.draft-balance').textContent = hasAmount ? formatMoney(expectedBalance) : '—';
        draft.element.querySelector('.draft-category').disabled = draft.type === 'received';
        draft.element.querySelector('.draft-save').disabled = !isValid;
    });
    document.getElementById('saveAllDailyRows').disabled = !drafts.some((draft) => Number.isFinite(draft.amount) && draft.amount > 0 && Boolean(draft.date) && Boolean(draft.description));

}

async function saveDraftRows(saveButton) {
    const row = saveButton.closest('tr[data-draft-id]');
    const draft = readDraftRows().find((item) => item.element === row);
    const batchMessage = document.getElementById('batchMessage');
    if (!draft || !Number.isFinite(draft.amount) || draft.amount <= 0 || !draft.date || !draft.description) {
        batchMessage.textContent = 'كمّل التاريخ والبيان والمبلغ قبل الحفظ.';
        draft?.element.querySelector('.draft-description').focus();
        return;
    }

    const restoreButton = setButtonBusy(saveButton, true, 'جارٍ الحفظ...');
    batchMessage.textContent = 'جارٍ تسجيل الحركة في الشيت...';
    try {
        await sendSheetMutation({
            action: 'add',
            type: draft.type,
            category: draft.category,
            date: draft.date,
            description: draft.description,
            received: draft.type === 'received' ? draft.amount : 0,
            spent: draft.type === 'spent' ? draft.amount : 0,
            notes: draft.notes,
        });
        rememberEntryDate(draft.date);
        draft.element.remove();
        addDraftRow();
        batchMessage.textContent = 'اتحفظت الحركة. أضفت لك سطر جديد للحركة التالية.';
        showToast('اتحفظت الحركة في Google Sheets.');
    } catch (error) {
        const errorMessage = displayApiError(error);
        batchMessage.textContent = errorMessage;
        showToast(errorMessage, 'error');
    } finally {
        restoreButton();
        updateDraftPreview();
    }
}

async function saveAllDraftRows(saveButton) {
    const drafts = readDraftRows();
    const batchMessage = document.getElementById('batchMessage');
    const occupied = drafts.filter((draft) => {
        const hasDescription = Boolean(draft.description);
        const hasAmountText = Boolean(draft.element.querySelector('.draft-amount').value.trim());
        const hasNotes = Boolean(draft.element.querySelector('.draft-notes').value.trim());
        return hasDescription || hasAmountText || hasNotes;
    });
    const incomplete = occupied.find((draft) => !draft.date || !draft.description || !Number.isFinite(draft.amount) || draft.amount <= 0);
    if (incomplete) {
        batchMessage.textContent = 'كمّل التاريخ والبيان والمبلغ في كل سطر مستخدم قبل حفظ الكل.';
        incomplete.element.querySelector(!incomplete.description ? '.draft-description' : '.draft-amount').focus();
        return;
    }
    if (!occupied.length) {
        batchMessage.textContent = 'أضف بيانات حركة واحدة على الأقل قبل حفظ الكل.';
        return;
    }

    const restoreButton = setButtonBusy(saveButton, true, 'جارٍ حفظ الكل...');
    batchMessage.textContent = `جارٍ حفظ ${occupied.length} حركة...`;
    let savedCount = 0;
    try {
        for (const draft of occupied) {
            await sendSheetMutation({
                action: 'add',
                type: draft.type,
                category: draft.category,
                date: draft.date,
                description: draft.description,
                received: draft.type === 'received' ? draft.amount : 0,
                spent: draft.type === 'spent' ? draft.amount : 0,
                notes: draft.notes,
            });
            rememberEntryDate(draft.date);
            draft.element.remove();
            savedCount += 1;
        }
        if (!document.querySelector('#draftBody tr[data-draft-id]')) addDraftRow();
        batchMessage.textContent = `اتحفظت كل الحركات (${savedCount})، والسطر جاهز للتسجيل التالي.`;
        showToast(`اتحفظت ${savedCount} حركة في Google Sheets.`);
        document.getElementById('dailyEntryDialog').close();
    } catch (error) {
        const errorMessage = displayApiError(error);
        batchMessage.textContent = savedCount
            ? `اتحفظت ${savedCount} حركة، ووقفت عند خطأ: ${errorMessage}`
            : errorMessage;
        showToast(errorMessage, 'error');
    } finally {
        restoreButton();
        updateDraftPreview();
    }
}

function showToast(text, kind = 'success') {
    const toast = document.getElementById('toast');
    toast.textContent = text;
    toast.className = `toast ${kind}`;
    toast.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
        toast.hidden = true;
    }, 3200);
}

function setDialogMode(item = null) {
    txForm.reset();
    message.textContent = '';
    message.className = 'form-message';
    categoryInput.disabled = false;
    document.getElementById('editingId').value = item ? String(item.id) : '';
    document.getElementById('dialogTitle').textContent = item ? 'تعديل الحركة' : 'إضافة حركة جديدة';
    document.getElementById('saveBtn').innerHTML = item ? '<span aria-hidden="true">✓</span> حفظ التعديلات' : '<span aria-hidden="true">＋</span> حفظ الحركة';

    if (!item) {
        document.getElementById('txDate').value = lastEntryDate();
        return;
    }

    typeInput.value = item.received > 0 ? 'received' : 'spent';
    categoryInput.value = item.category || 'أخرى';
    categoryInput.disabled = item.received > 0;
    document.getElementById('txAmount').value = item.received > 0 ? item.received : item.spent;
    document.getElementById('txDesc').value = item.description;
    document.getElementById('txNotes').value = item.notes === '—' ? '' : item.notes;
    document.getElementById('txDate').value = dateForInput(item.date);
}

function openDialog(item = null) {
    setDialogMode(item);
    dialog.showModal();
    window.setTimeout(() => document.getElementById('txAmount').focus(), 0);
}

function updateBalancesAfter(id, amountDelta) {
    rowsData.forEach((row) => {
        if (row.id > id) {
            row.balance += amountDelta;
        }
    });
}

function editTransaction(item) {
    const amount = Number(document.getElementById('txAmount').value);
    const description = document.getElementById('txDesc').value.trim();
    const notes = document.getElementById('txNotes').value.trim() || '—';
    const date = document.getElementById('txDate').value;
    const isReceived = typeInput.value === 'received';
    const updatedReceived = isReceived ? amount : 0;
    const updatedSpent = isReceived ? 0 : amount;
    const oldNet = item.received - item.spent;
    const newNet = updatedReceived - updatedSpent;
    const netDelta = newNet - oldNet;

    totalReceived += updatedReceived - item.received;
    totalSpent += updatedSpent - item.spent;
    currentBalance += netDelta;
    updateBalancesAfter(item.id, netDelta);

    item.date = formatDate(date);
    item.description = description;
    item.category = isReceived ? '' : categoryInput.value;
    item.received = updatedReceived;
    item.spent = updatedSpent;
    item.notes = notes;
    item.balance += netDelta;
}

function deleteTransaction(item) {
    const netDelta = item.received - item.spent;
    rowsData = rowsData.filter((row) => row.id !== item.id);
    currentBalance -= netDelta;
    totalReceived -= item.received;
    totalSpent -= item.spent;
    totalCount = Math.max(0, totalCount - 1);
    updateBalancesAfter(item.id, -netDelta);
    updateStats();
    renderTable();
    showToast('اتمسحت الحركة من معاينة هذا المتصفح.');
}

function requestDelete(item) {
    pendingDeleteId = item.id;
    document.getElementById('deleteMessage').textContent = `هل أنت متأكد من حذف «${displayDescription(item)}»؟`;
    document.getElementById('deleteDialog').showModal();
}

function sheetDateToIso(value) {
    const match = String(value || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    return match ? `${match[3]}-${match[2]}-${match[1]}` : String(value || '');
}

function ledgerBaseBalance() {
    const firstLedgerRow = [...rowsData].sort((first, second) => first.id - second.id)[0];
    return firstLedgerRow
        ? firstLedgerRow.balance - firstLedgerRow.received + firstLedgerRow.spent
        : 0;
}

function balanceBeforeDate(date) {
    if (!date) return currentBalance;
    return ledgerBaseBalance() + rowsData
        .filter((row) => sheetDateToIso(row.date) < date)
        .reduce((total, row) => total + row.received - row.spent, 0);
}

function balanceThroughDate(date) {
    if (!date) return currentBalance;
    return ledgerBaseBalance() + rowsData
        .filter((row) => sheetDateToIso(row.date) <= date)
        .reduce((total, row) => total + row.received - row.spent, 0);
}

function getPeriodRows(startDate, endDate) {
    return rowsData
        .filter((row) => {
            const date = sheetDateToIso(row.date);
            return date >= startDate && date <= endDate;
        })
        .sort((first, second) => first.id - second.id);
}

function roundedRect(context, x, y, width, height, radius, fill) {
    context.beginPath();
    context.roundRect(x, y, width, height, radius);
    context.fillStyle = fill;
    context.fill();
}

function wrapCanvasText(context, text, maxWidth) {
    const words = String(text || '—').split(/\s+/).filter(Boolean);
    const lines = [];
    let line = '';

    words.forEach((word) => {
        const candidate = line ? `${line} ${word}` : word;
        if (context.measureText(candidate).width <= maxWidth) {
            line = candidate;
            return;
        }

        if (line) {
            lines.push(line);
        }

        if (context.measureText(word).width <= maxWidth) {
            line = word;
            return;
        }

        let fragment = '';
        Array.from(word).forEach((character) => {
            const nextFragment = fragment + character;
            if (fragment && context.measureText(nextFragment).width > maxWidth) {
                lines.push(fragment);
                fragment = character;
            } else {
                fragment = nextFragment;
            }
        });
        line = fragment;
    });

    if (line) {
        lines.push(line);
    }

    return lines.length ? lines : ['—'];
}

async function exportPeriodImage() {
    const startDate = document.getElementById('reportFrom').value;
    const endDate = document.getElementById('reportTo').value;
    if (!startDate || !endDate || startDate > endDate) {
        showToast('اختار فترة صحيحة: تاريخ البداية قبل تاريخ النهاية.', 'error');
        return;
    }

    const button = document.getElementById('exportButton');
    const restoreButton = setButtonBusy(button, true, 'جارٍ تجهيز الصورة...');
    try {
        await renderPeriodImage(startDate, endDate);
    } catch (error) {
        showToast(error?.message || 'ماقدرتش أجهز الصورة، حاول تاني.', 'error');
    } finally {
        restoreButton();
    }
}

async function renderPeriodImage(startDate, endDate) {
    const reportRowsSource = getPeriodRows(startDate, endDate);
    const received = reportRowsSource.reduce((total, row) => total + row.received, 0);
    const spent = reportRowsSource.reduce((total, row) => total + row.spent, 0);
    const beforePeriod = rowsData
        .filter((row) => sheetDateToIso(row.date) < startDate)
        .reduce((total, row) => total + row.received - row.spent, 0);
    const openingBalance = ledgerBaseBalance() + beforePeriod;
    const closingBalance = openingBalance + received - spent;
    const width = 1600;
    const headerHeight = 250;
    const tableHeaderHeight = 58;
    const minimumRowHeight = 64;
    const lineHeight = 23;
    const footerHeight = 68;

    if (document.fonts?.ready) {
        await document.fonts.ready;
    }

    const columns = [
        { title: 'رقم', right: width - 58, width: 70 },
        { title: 'التاريخ', right: width - 145, width: 115 },
        { title: 'البيان', right: width - 290, width: 255 },
        { title: 'المستلم', right: width - 610, width: 145 },
        { title: 'المصروف', right: width - 790, width: 145 },
        { title: 'الرصيد', right: width - 970, width: 150 },
        { title: 'ملاحظات', right: 470, width: 400 },
    ];
    const reportRows = reportRowsSource.map((row) => {
        const description = displayDescription(row);
        const notes = row.notes || '—';
        return { row, description, notes };
    });
    const measureCanvas = document.createElement('canvas');
    const measureContext = measureCanvas.getContext('2d');
    measureContext.font = '600 14px Cairo, Tahoma, Arial';
    reportRows.forEach((item) => {
        item.descriptionLines = wrapCanvasText(measureContext, item.description, columns[2].width);
        item.noteLines = wrapCanvasText(measureContext, item.notes, columns[6].width);
        item.height = Math.max(minimumRowHeight, Math.max(item.descriptionLines.length, item.noteLines.length) * lineHeight + 22);
    });
    const rowHeightForEmptyState = reportRowsSource.length ? 0 : minimumRowHeight;
    const height = headerHeight + tableHeaderHeight + reportRows.reduce((total, item) => total + item.height, rowHeightForEmptyState) + footerHeight;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');

    context.fillStyle = '#f1f5f9';
    context.fillRect(0, 0, width, height);
    context.direction = 'rtl';
    context.textAlign = 'right';
    context.textBaseline = 'middle';
    context.fillStyle = '#142b4a';
    context.fillRect(0, 0, width, headerHeight);
    context.fillStyle = '#38bdf8';
    context.fillRect(width - 12, 0, 12, headerHeight);
    context.fillStyle = '#f8fafc';
    context.font = '800 32px Cairo, Tahoma, Arial';
    context.fillText(startDate === endDate ? 'ملخص مصروفات اليوم' : 'ملخص مصروفات الفترة', width - 52, 49);

    const readableStartDate = new Date(`${startDate}T12:00:00`).toLocaleDateString('ar-EG', { year: 'numeric', month: 'long', day: 'numeric' });
    const readableEndDate = new Date(`${endDate}T12:00:00`).toLocaleDateString('ar-EG', { year: 'numeric', month: 'long', day: 'numeric' });
    const readableDate = startDate === endDate ? readableStartDate : `من ${readableStartDate} إلى ${readableEndDate}`;
    context.fillStyle = '#cbd5e1';
    context.font = '600 18px Cairo, Tahoma, Arial';
    context.fillText(readableDate, width - 52, 91);

    const cardTop = 130;
    const cardWidth = 350;
    const cardGap = 18;
    const cardRightEdges = [width - 48, width - 48 - cardWidth - cardGap, width - 48 - (cardWidth + cardGap) * 2];
    const cards = [
        { title: 'إجمالي المستلم في الفترة', value: `${formatMoney(received)} ج.م`, color: '#15803d' },
        { title: 'إجمالي المصروف في الفترة', value: `${formatMoney(spent)} ج.م`, color: '#b91c1c' },
        { title: 'الرصيد في نهاية الفترة', value: `${formatMoney(closingBalance)} ج.م`, color: '#0369a1' },
        { title: 'رصيد بداية الفترة', value: `${formatMoney(openingBalance)} ج.م`, color: '#7c3aed' },
    ];

    cards.forEach((card, index) => {
        const right = cardRightEdges[index];
        roundedRect(context, right - cardWidth, cardTop, cardWidth, 92, 14, '#ffffff');
        context.fillStyle = '#475569';
        context.font = '600 16px Cairo, Tahoma, Arial';
        context.fillText(card.title, right - 20, cardTop + 27);
        context.fillStyle = card.color;
        context.font = '800 25px Cairo, Tahoma, Arial';
        context.fillText(card.value, right - 20, cardTop + 64);
    });

    const tableTop = headerHeight;
    roundedRect(context, 40, tableTop, width - 80, tableHeaderHeight, 12, '#dce5ef');
    context.font = '700 15px Cairo, Tahoma, Arial';
    context.fillStyle = '#334155';
    columns.forEach((column) => context.fillText(column.title, column.right, tableTop + tableHeaderHeight / 2));

    if (reportRowsSource.length === 0) {
        context.textAlign = 'center';
        context.fillStyle = '#64748b';
        context.font = '600 19px Cairo, Tahoma, Arial';
        context.fillText('لا توجد حركات مسجلة في هذا اليوم', width / 2, tableTop + tableHeaderHeight + 42);
    } else {
        let rowTop = tableTop + tableHeaderHeight;
        reportRows.forEach((item, index) => {
            const { row } = item;
            context.fillStyle = index % 2 === 0 ? '#ffffff' : '#f8fafc';
            context.fillRect(40, rowTop, width - 80, item.height);
            context.font = '600 14px Cairo, Tahoma, Arial';
            context.fillStyle = '#1e293b';
            const values = [
                String(row.id),
                row.date,
                item.description,
                row.received > 0 ? formatMoney(row.received) : '—',
                row.spent > 0 ? formatMoney(row.spent) : '—',
                formatMoney(row.balance),
                item.notes,
            ];
            columns.forEach((column, columnIndex) => {
                context.fillStyle = columnIndex === 3 && row.received > 0 ? '#15803d' : columnIndex === 4 && row.spent > 0 ? '#b91c1c' : '#1e293b';
                const lines = columnIndex === 2 ? item.descriptionLines : columnIndex === 6 ? item.noteLines : [values[columnIndex]];
                const firstLineY = rowTop + (item.height - (lines.length - 1) * lineHeight) / 2;
                lines.forEach((line, lineIndex) => {
                    context.fillText(line, column.right, firstLineY + lineIndex * lineHeight);
                });
            });
            rowTop += item.height;
        });
    }

    const footerY = height - 34;
    context.fillStyle = '#475569';
    context.font = '600 13px Cairo, Tahoma, Arial';
    context.fillText(`رصيد بداية الفترة: ${formatMoney(openingBalance)} ج.م`, width - 48, footerY);
    context.textAlign = 'left';
    context.fillText(new Intl.NumberFormat('en-US').format(reportRowsSource.length), 48, footerY);

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) {
        showToast('ماقدرتش أجهز الصورة، حاول تاني.', 'error');
        return;
    }

    pendingReportImage = { blob, filename: `ledger-${startDate}-to-${endDate}.jpg` };
    const preview = document.getElementById('reportImagePreview');
    if (preview.dataset.objectUrl) URL.revokeObjectURL(preview.dataset.objectUrl);
    preview.dataset.objectUrl = URL.createObjectURL(blob);
    preview.src = preview.dataset.objectUrl;
    document.getElementById('imagePreviewDialog').showModal();
}

function downloadPendingReportImage() {
    if (!pendingReportImage) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(pendingReportImage.blob);
    link.download = pendingReportImage.filename;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    document.getElementById('imagePreviewDialog').close();
    showToast('اتحفظت صورة التقرير على جهازك.');
}

function clearLocalSession() {
    window.localStorage.removeItem(SESSION_STORAGE_KEY);
    sessionToken = '';
    currentUser = null;
}

function showLogin(text = '') {
    app.hidden = true;
    lockScreen.hidden = false;
    loginMessage.textContent = text;
}

function setAuthMode(mode) {
    authMode = mode;
    const isRegister = mode === 'register';
    const isVerify = mode === 'verify';
    const verificationField = document.getElementById('verificationField');
    const emailField = document.getElementById('loginEmail').closest('label');
    const passwordField = document.getElementById('loginPassword').closest('label');
    const passwordLabel = passwordField.querySelector('span');
    const lockTitle = document.getElementById('lockTitle');
    const lockDescription = document.querySelector('.lock-description');
    verificationField.hidden = !isVerify;
    emailField.hidden = isVerify;
    passwordField.hidden = isVerify;
    confirmPasswordField.hidden = !isRegister;
    document.getElementById('verificationCode').required = isVerify;
    document.getElementById('loginEmail').required = !isVerify;
    document.getElementById('loginPassword').required = !isVerify;
    document.getElementById('confirmPassword').required = isRegister;
    document.getElementById('loginPassword').autocomplete = isRegister ? 'new-password' : 'current-password';
    document.getElementById('loginEmail').readOnly = isVerify;
    passwordLabel.textContent = isRegister ? 'أنشئ كلمة مرور' : 'كلمة المرور';
    lockTitle.textContent = isVerify ? 'تأكيد الإيميل' : isRegister ? 'إنشاء كلمة مرور' : 'دخول الداشبورد';
    lockDescription.textContent = isVerify
        ? 'اكتب رمز التحقق الذي أرسلناه إلى إيميلك'
        : isRegister
            ? 'اكتب كلمة مرور جديدة من 8 أحرف أو أكثر، ثم أكدها'
            : 'استخدم نفس الإيميل المضاف في صلاحيات الشيت';
    loginButton.textContent = isVerify ? 'تأكيد الإيميل' : isRegister ? 'إرسال رمز التحقق' : 'تسجيل الدخول';
    authModeButton.hidden = isVerify;
    authModeButton.textContent = isRegister ? 'رجوع لتسجيل الدخول' : 'أول مرة؟ أنشئ كلمة مرور';
    loginMessage.textContent = '';
    if (isRegister) {
        document.getElementById('loginPassword').value = '';
        document.getElementById('confirmPassword').value = '';
        window.requestAnimationFrame(() => document.getElementById('loginPassword').focus());
    }
}

function activateSession(payload) {
    sessionToken = payload.token || sessionToken;
    if (!sessionToken) {
        throw new Error('السيرفر لم يرجع جلسة دخول صالحة.');
    }
    currentUser = {
        email: payload.email,
        role: payload.role,
        canWrite: Boolean(payload.canWrite),
        isOwner: Boolean(payload.isOwner),
    };
    if (payload.token) {
        window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ token: sessionToken, expiresAt: payload.expiresAt }));
    }
    applyLedgerPayload(payload);
    const roleLabel = currentUser.isOwner ? 'المالك' : currentUser.canWrite ? 'محرر' : 'مشاهد فقط';
    document.getElementById('currentUser').textContent = `${currentUser.email} · ${roleLabel}`;
    document.getElementById('manageUsersButton').hidden = !currentUser.isOwner;
    lockScreen.hidden = true;
    app.hidden = false;
    updateConnectionStatus(currentUser.canWrite ? 'متصل بالشيت · صلاحية تسجيل' : 'متصل بالشيت · مشاهدة فقط');
}

async function restoreSavedSession() {
    const saved = window.localStorage.getItem(SESSION_STORAGE_KEY);
    if (!saved) {
        return;
    }

    try {
        const storedSession = JSON.parse(saved);
        if (!storedSession.token || Number(storedSession.expiresAt) <= Date.now()) {
            clearLocalSession();
            return;
        }
        sessionToken = storedSession.token;
        loginMessage.textContent = 'بنستعيد جلسة الدخول...';
        const payload = await loadSheetData();
        activateSession(payload);
    } catch (error) {
        if (error.code === 'SESSION_EXPIRED' || error.code === 'ACCOUNT_DISABLED' || error.code === 'SHEET_ACCESS_REQUIRED') {
            clearLocalSession();
        }
        loginMessage.textContent = displayApiError(error);
    }
}

unlockForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = authMode === 'verify' ? pendingRegistration?.email : document.getElementById('loginEmail').value.trim();
    const password = authMode === 'verify' ? pendingRegistration?.password : document.getElementById('loginPassword').value;
    if (!email || !password) {
        loginMessage.textContent = 'اكتب الإيميل وكلمة المرور.';
        return;
    }
    if (authMode === 'register' && password !== document.getElementById('confirmPassword').value) {
        loginMessage.textContent = 'كلمتا المرور غير متطابقتين.';
        return;
    }

    const action = authMode === 'verify' ? 'verifyRegistration' : authMode;
    const restoreButton = setButtonBusy(loginButton, true, authMode === 'verify' ? 'جارٍ التحقق...' : authMode === 'register' ? 'جارٍ إرسال الرمز...' : 'جارٍ تسجيل الدخول...');
    loginMessage.textContent = authMode === 'verify' ? 'بنتحقق من الرمز...' : 'بنتحقق من صلاحية الإيميل على الشيت...';
    try {
        let payload;
        if (authMode === 'verify') {
            payload = await apiCall({
                action,
                email,
                password,
                challengeId: pendingRegistration.challengeId,
                code: document.getElementById('verificationCode').value.trim(),
            });
            pendingRegistration = null;
        } else {
            payload = await apiCall({ action, email, password });
        }
        if (payload.verificationRequired) {
            pendingRegistration = { email, password, challengeId: payload.challengeId };
            setAuthMode('verify');
            loginMessage.textContent = `بعتنا رمز تحقق إلى ${email}. اكتب الرمز خلال 10 دقائق.`;
            return;
        }
        activateSession(payload);
        showToast('تم تسجيل الدخول والتحقق من صلاحية الشيت.');
    } catch (error) {
        loginMessage.textContent = displayApiError(error);
        if (error.code === 'ACCOUNT_EXISTS' || error.code === 'ACCOUNT_DISABLED') {
            pendingRegistration = null;
            setAuthMode('login');
        }
    } finally {
        restoreButton();
        if (authMode === 'verify') {
            loginButton.textContent = 'تأكيد الإيميل';
        }
    }
});

document.querySelectorAll('[data-password-target]').forEach((toggle) => {
    toggle.addEventListener('click', () => {
        const passwordInput = document.getElementById(toggle.dataset.passwordTarget);
        const isVisible = passwordInput.type === 'text';
        passwordInput.type = isVisible ? 'password' : 'text';
        toggle.textContent = isVisible ? 'إظهار' : 'إخفاء';
        toggle.setAttribute('aria-label', isVisible ? 'إظهار كلمة المرور' : 'إخفاء كلمة المرور');
        toggle.setAttribute('aria-pressed', String(!isVisible));
    });
});
authModeButton.addEventListener('click', () => {
    pendingRegistration = null;
    document.getElementById('verificationCode').value = '';
    setAuthMode(authMode === 'login' ? 'register' : 'login');
});

document.getElementById('logoutButton').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const restoreButton = setButtonBusy(button, true, 'جارٍ تسجيل الخروج...');
    try {
        if (sessionToken) {
            await apiCall({ action: 'logout', token: sessionToken });
        }
    } catch (error) {
        showToast('اتقفل الدخول على الجهاز، لكن تعذر تأكيد إنهاء الجلسة على الشيت.', 'error');
    } finally {
        clearLocalSession();
        showLogin('تم تسجيل الخروج.');
        restoreButton();
    }
});

document.getElementById('refreshButton').addEventListener('click', async (event) => {
    const restoreButton = setButtonBusy(event.currentTarget, true, 'جارٍ التحديث...');
    try {
        await loadSheetData();
        showToast('اتحدثت البيانات من Google Sheets.');
    } catch (error) {
        const errorMessage = displayApiError(error);
        updateConnectionStatus(errorMessage, true);
        showToast(errorMessage, 'error');
    } finally {
        restoreButton();
    }
});

document.getElementById('addButton').addEventListener('click', () => document.getElementById('entryModeDialog').showModal());
document.getElementById('singleEntryMode').addEventListener('click', () => {
    document.getElementById('entryModeDialog').close();
    openDialog();
});
document.getElementById('dayEntryMode').addEventListener('click', () => {
    document.getElementById('entryModeDialog').close();
    document.getElementById('dailyEntryDate').value = lastEntryDate();
    if (!document.querySelector('#draftBody tr[data-draft-id]')) addDraftRow();
    updateDraftPreview();
    document.getElementById('dailyEntryDialog').showModal();
    window.setTimeout(() => document.querySelector('#draftBody .draft-description')?.focus(), 0);
});
document.getElementById('closeEntryMode').addEventListener('click', () => document.getElementById('entryModeDialog').close());
document.getElementById('cancelEntryMode').addEventListener('click', () => document.getElementById('entryModeDialog').close());
document.getElementById('closeDailyEntry').addEventListener('click', () => document.getElementById('dailyEntryDialog').close());
document.getElementById('cancelDailyEntry').addEventListener('click', () => document.getElementById('dailyEntryDialog').close());
document.getElementById('addDailyRow').addEventListener('click', addDraftRow);
document.getElementById('saveAllDailyRows').addEventListener('click', (event) => saveAllDraftRows(event.currentTarget));
document.getElementById('dailyEntryDate').addEventListener('change', updateDraftPreview);
document.getElementById('closeDialog').addEventListener('click', () => dialog.close());
document.getElementById('cancelDialog').addEventListener('click', () => dialog.close());
document.getElementById('exportButton').addEventListener('click', exportPeriodImage);
document.getElementById('downloadReportImage').addEventListener('click', downloadPendingReportImage);
document.getElementById('closeImagePreview').addEventListener('click', () => document.getElementById('imagePreviewDialog').close());
document.getElementById('cancelImageDownload').addEventListener('click', () => document.getElementById('imagePreviewDialog').close());
document.getElementById('reportFrom').addEventListener('change', () => {
    updateStats();
    showToast('اختر تاريخ النهاية ثم اضغط «حفظ صورة الفترة».');
});
document.getElementById('reportTo').addEventListener('change', () => showToast('اضغط «حفظ صورة الفترة» لإنشاء التقرير.'));

document.getElementById('cancelDelete').addEventListener('click', () => {
    pendingDeleteId = null;
    document.getElementById('deleteDialog').close();
});

document.getElementById('confirmDelete').addEventListener('click', async (event) => {
    const item = rowsData.find((row) => row.id === pendingDeleteId);
    if (!item) {
        document.getElementById('deleteDialog').close();
        return;
    }

    const button = event.currentTarget;
    const restoreButton = setButtonBusy(button, true, 'جارٍ الحذف...');
    const deleteMessage = document.getElementById('deleteMessage');
    try {
        await sendSheetMutation({ action: 'delete', id: item.id });
        pendingDeleteId = null;
        document.getElementById('deleteDialog').close();
        showToast('اتحذفت الحركة من Google Sheets.');
    } catch (error) {
        const errorMessage = displayApiError(error);
        deleteMessage.textContent = errorMessage;
        deleteMessage.classList.add('error');
        showToast(errorMessage, 'error');
    } finally {
        restoreButton();
    }
});

typeInput.addEventListener('change', () => {
    categoryInput.disabled = typeInput.value === 'received';
});
categoryInput.addEventListener('change', () => handleCategorySelectChange(categoryInput));

document.getElementById('searchInput').addEventListener('input', () => {
    currentPage = 1;
    renderTable();
});
document.getElementById('filterType').addEventListener('change', () => {
    currentPage = 1;
    renderTable();
});
document.getElementById('pageSize').addEventListener('change', (event) => {
    pageSize = Number(event.currentTarget.value) || 25;
    currentPage = 1;
    renderTable();
});
document.getElementById('previousPage').addEventListener('click', () => {
    currentPage = Math.max(1, currentPage - 1);
    renderTable();
});
document.getElementById('nextPage').addEventListener('click', () => {
    currentPage += 1;
    renderTable();
});
document.getElementById('draftBody').addEventListener('input', updateDraftPreview);
document.getElementById('draftBody').addEventListener('change', (event) => {
    if (event.target.matches('.draft-category')) {
        handleCategorySelectChange(event.target);
    }
    updateDraftPreview();
});
document.getElementById('draftBody').addEventListener('click', (event) => {
    const button = event.target.closest('.draft-save');
    if (button) {
        saveDraftRows(button);
    }
});
document.getElementById('txBody').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) {
        return;
    }
    const item = rowsData.find((row) => row.id === Number(button.dataset.id));
    if (!item) {
        return;
    }
    if (button.dataset.action === 'edit') {
        openDialog(item);
    } else if (button.dataset.action === 'delete') {
        requestDelete(item);
    }
});

txForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const amount = Number(document.getElementById('txAmount').value);
    const description = document.getElementById('txDesc').value.trim();
    const notes = document.getElementById('txNotes').value.trim() || '—';
    const date = document.getElementById('txDate').value;
    const isReceived = typeInput.value === 'received';
    const saveButton = document.getElementById('saveBtn');

    if (!Number.isFinite(amount) || amount <= 0 || !description || !date) {
        message.textContent = 'راجع المبلغ والبيان والتاريخ.';
        message.className = 'form-message error';
        return;
    }

    const editingId = Number(document.getElementById('editingId').value);
    const restoreButton = setButtonBusy(saveButton, true, editingId ? 'جارٍ حفظ التعديل...' : 'جارٍ تسجيل الحركة...');
    message.textContent = 'بنأكد تسجيل الحركة في الشيت...';
    message.className = 'form-message';
    try {
        const mutation = {
            action: editingId ? 'edit' : 'add',
            id: editingId || undefined,
            type: isReceived ? 'received' : 'spent',
            category: categoryInput.value,
            date,
            description,
            received: isReceived ? amount : 0,
            spent: isReceived ? 0 : amount,
            notes,
        };
        await sendSheetMutation(mutation);
        if (!editingId) rememberEntryDate(date);
        dialog.close();
        showToast(editingId ? 'اتحفظت التعديلات في Google Sheets.' : 'اتضافت الحركة إلى Google Sheets.');
    } catch (error) {
        const errorMessage = displayApiError(error);
        message.textContent = errorMessage;
        message.className = 'form-message error';
    } finally {
        restoreButton();
    }
});

async function createCategory() {
    const input = document.getElementById('newCategoryName');
    const button = document.getElementById('saveCategory');
    const categoryMessage = document.getElementById('categoryMessage');
    const value = input.value.trim();
    if (!value) {
        categoryMessage.textContent = 'اكتب اسم التصنيف.';
        categoryMessage.className = 'form-message error';
        return;
    }

    const restoreButton = setButtonBusy(button, true, 'جارٍ إضافة التصنيف...');
    try {
        const payload = await apiCall({ action: 'createCategory', category: value, token: sessionToken });
        if (!categories.some((item) => item.toLocaleLowerCase('ar') === payload.category.toLocaleLowerCase('ar'))) {
            categories.push(payload.category);
        }
        const selected = new Map();
        if (categoryDialogTarget) {
            selected.set(categoryDialogTarget, payload.category);
        }
        updateCategorySelects(selected);
        document.getElementById('categoryDialog').close();
        showToast(`اتضاف التصنيف «${payload.category}».`);
    } catch (error) {
        categoryMessage.textContent = displayApiError(error);
        categoryMessage.className = 'form-message error';
    } finally {
        restoreButton();
        categoryDialogTarget = null;
    }
}

document.getElementById('categoryForm').addEventListener('submit', (event) => {
    event.preventDefault();
    createCategory();
});
document.getElementById('closeCategoryDialog').addEventListener('click', () => document.getElementById('categoryDialog').close());
document.getElementById('cancelCategory').addEventListener('click', () => document.getElementById('categoryDialog').close());

function renderUsers(users) {
    const body = document.getElementById('usersBody');
    body.replaceChildren();
    if (!users.length) {
        const row = document.createElement('tr');
        const cell = document.createElement('td');
        cell.colSpan = 4;
        cell.textContent = 'لسه مفيش حسابات مسجلة.';
        row.append(cell);
        body.append(row);
        return;
    }

    users.forEach((user) => {
        const row = document.createElement('tr');
        const emailCell = document.createElement('td');
        emailCell.textContent = user.email;
        const statusCell = document.createElement('td');
        statusCell.textContent = user.status === 'active' ? 'نشط' : 'موقوف';
        const createdCell = document.createElement('td');
        createdCell.textContent = user.createdAt ? new Date(user.createdAt).toLocaleDateString('ar-EG') : '—';
        const actionCell = document.createElement('td');
        const isOwner = user.email.toLowerCase() === currentUser.email.toLowerCase();
        if (isOwner) {
            actionCell.textContent = 'المالك';
        } else {
            const button = document.createElement('button');
            button.className = user.status === 'active' ? 'table-action delete' : 'table-action';
            button.type = 'button';
            button.dataset.email = user.email;
            button.dataset.status = user.status === 'active' ? 'disabled' : 'active';
            button.textContent = user.status === 'active' ? 'حذف المستخدم' : 'إعادة التفعيل';
            actionCell.append(button);
        }
        row.append(emailCell, statusCell, createdCell, actionCell);
        body.append(row);
    });
}

async function loadUsers() {
    const messageElement = document.getElementById('usersMessage');
    messageElement.textContent = '';
    try {
        const payload = await apiCall({ action: 'listUsers', token: sessionToken });
        renderUsers(payload.users || []);
    } catch (error) {
        messageElement.textContent = displayApiError(error);
        messageElement.className = 'form-message error';
    }
}

document.getElementById('manageUsersButton').addEventListener('click', async () => {
    document.getElementById('usersDialog').showModal();
    await loadUsers();
});
document.getElementById('closeUsersDialog').addEventListener('click', () => document.getElementById('usersDialog').close());
document.getElementById('usersBody').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-email]');
    if (!button) {
        return;
    }
    pendingUserAction = { email: button.dataset.email, status: button.dataset.status };
    const deleting = pendingUserAction.status === 'disabled';
    document.getElementById('userActionTitle').textContent = deleting ? 'حذف المستخدم؟' : 'إعادة تفعيل المستخدم؟';
    document.getElementById('userActionMessage').textContent = deleting
        ? `هيتوقف دخول ${pendingUserAction.email} للداشبورد وتُنهى جلساته الحالية. مشاركة الشيت نفسها لن تتغير.`
        : `هيرجع ${pendingUserAction.email} يقدر يسجل الدخول إذا كانت مشاركته على الشيت ما زالت موجودة.`;
    document.getElementById('confirmUserAction').textContent = deleting ? 'حذف المستخدم' : 'إعادة التفعيل';
    document.getElementById('confirmUserAction').classList.toggle('btn-danger', deleting);
    document.getElementById('confirmUserAction').classList.toggle('btn-green', !deleting);
    document.getElementById('userActionDialog').showModal();
});
document.getElementById('cancelUserAction').addEventListener('click', () => {
    pendingUserAction = null;
    document.getElementById('userActionDialog').close();
});
document.getElementById('confirmUserAction').addEventListener('click', async (event) => {
    if (!pendingUserAction) {
        return;
    }
    const button = event.currentTarget;
    const restoreButton = setButtonBusy(button, true, 'جارٍ التحديث...');
    try {
        const payload = await apiCall({
            action: 'setUserStatus',
            email: pendingUserAction.email,
            status: pendingUserAction.status,
            token: sessionToken,
        });
        renderUsers(payload.users || []);
        document.getElementById('userActionDialog').close();
        showToast(pendingUserAction.status === 'disabled' ? 'اتوقف حساب المستخدم.' : 'اتفعّل حساب المستخدم.');
        pendingUserAction = null;
    } catch (error) {
        document.getElementById('userActionMessage').textContent = displayApiError(error);
    } finally {
        restoreButton();
    }
});

setToday();
updateCategorySelects();
updateStats();
renderTable();
addDraftRow();
setAuthMode('login');
restoreSavedSession();
