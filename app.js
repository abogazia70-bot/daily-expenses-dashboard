let rowsData = [];
let currentBalance = 0;
let totalReceived = 0;
let totalSpent = 0;
let totalCount = 0;
let toastTimer;
let draftRowSequence = 0;
let pendingDeleteId = null;
let sheetRequestSequence = 0;

const sheetConfig = window.LEDGER_CONFIG || { webAppUrl: '' };
const isSheetConnected = Boolean(sheetConfig.webAppUrl);
const googleAuthLink = document.getElementById('googleAuthLink');

if (isSheetConnected && googleAuthLink) {
    const authorizationUrl = new URL(sheetConfig.webAppUrl);
    authorizationUrl.searchParams.set('authorize', '1');
    googleAuthLink.href = authorizationUrl.toString();
}

const lockScreen = document.getElementById('lockScreen');
const app = document.getElementById('app');
const unlockForm = document.getElementById('unlockForm');
const txForm = document.getElementById('txForm');
const typeInput = document.getElementById('txType');
const categoryInput = document.getElementById('txCat');
const dialog = document.getElementById('transactionDialog');
const message = document.getElementById('formMsg');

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

function loadSheetData() {
    if (!isSheetConnected) {
        return Promise.reject(new Error('SHEET_NOT_CONFIGURED'));
    }

    return new Promise((resolve, reject) => {
        const callbackName = `ledgerCallback${Date.now()}${++sheetRequestSequence}`;
        const script = document.createElement('script');
        const timeout = window.setTimeout(() => {
            delete window[callbackName];
            script.remove();
            reject(new Error('SHEET_READ_TIMEOUT'));
        }, 15000);

        window[callbackName] = (payload) => {
            window.clearTimeout(timeout);
            delete window[callbackName];
            script.remove();
            if (!payload?.ok) {
                reject(new Error(payload?.error || 'SHEET_READ_FAILED'));
                return;
            }

            rowsData = payload.rows.map((row) => {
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
            updateStats();
            renderTable();
            updateDraftPreview();
            document.getElementById('syncStatus').innerHTML = '<span class="status-dot"></span>متصل بشيت العُهد والمصروفات';
            document.getElementById('footerStatus').innerHTML = '<i></i> متصل بالشيت';
            resolve(payload);
        };

        script.onerror = () => {
            window.clearTimeout(timeout);
            delete window[callbackName];
            script.remove();
            reject(new Error('SHEET_READ_FAILED'));
        };

        const url = new URL(sheetConfig.webAppUrl);
        url.searchParams.set('callback', callbackName);
        url.searchParams.set('t', String(Date.now()));
        script.src = url.toString();
        document.head.append(script);
    });
}

async function sendSheetMutation(mutation) {
    if (!isSheetConnected) {
        return false;
    }

    try {
        await fetch(sheetConfig.webAppUrl, {
            method: 'POST',
            mode: 'no-cors',
            credentials: 'include',
            headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
            body: JSON.stringify(mutation),
        });
        await new Promise((resolve) => window.setTimeout(resolve, 900));
        await loadSheetData();
        return true;
    } catch (error) {
        document.getElementById('syncStatus').innerHTML = '<span class="status-dot"></span>تعذر الاتصال بالشيت';
        document.getElementById('footerStatus').innerHTML = '<i></i> فشل الاتصال بالشيت';
        showToast('تأكد من تسجيل الدخول بحساب Google المصرّح ومن اتصال الإنترنت.', 'error');
        return false;
    }
}

function dateForInput(value) {
    const [day, month, year] = value.split('/');
    return `${year}-${month}-${day}`;
}

function todayISO() {
    const now = new Date();
    return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function setToday() {
    const localDate = todayISO();
    document.getElementById('txDate').value = localDate;
    document.getElementById('reportDate').value = localDate;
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

    body.replaceChildren();
    filteredRows.forEach((item) => {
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
}

function addDraftRow() {
    const body = document.getElementById('draftBody');
    const row = document.createElement('tr');
    const today = todayISO();
    row.dataset.draftId = String(++draftRowSequence);
    row.innerHTML = `
        <td data-label="نوع الحركة"><select class="draft-type" aria-label="نوع الحركة"><option value="spent">مصروف</option><option value="received">استلام عهدة</option></select></td>
        <td data-label="التصنيف"><select class="draft-category" aria-label="التصنيف"><option value="مواصلات">مواصلات</option><option value="تصوير">تصوير</option><option value="شهادات ورسوم">شهادات ورسوم</option><option value="أخرى">أخرى</option></select></td>
        <td data-label="التاريخ"><input class="draft-date" type="date" value="${today}" aria-label="التاريخ" required></td>
        <td data-label="البيان"><input class="draft-description" type="text" placeholder="البيان" aria-label="البيان" required></td>
        <td data-label="المبلغ"><input class="draft-amount" type="number" min="0.01" step="0.01" placeholder="٠٫٠٠" aria-label="المبلغ" required></td>
        <td data-label="ملاحظات"><input class="draft-notes" type="text" placeholder="ملاحظات" aria-label="ملاحظات اختيارية"></td>
        <td class="draft-balance" data-label="الرصيد المتوقع">—</td>
        <td data-label="حفظ الحركة"><button id="saveDraftRows" class="btn btn-green draft-save" type="button" disabled>حفظ الحركة</button></td>
    `;
    body.append(row);
    updateDraftPreview();
    row.querySelector('.draft-description').focus();
}

function readDraftRows() {
    return [...document.querySelectorAll('#draftBody tr[data-draft-id]')].map((row) => ({
        element: row,
        type: row.querySelector('.draft-type').value,
        category: row.querySelector('.draft-category').value,
        date: row.querySelector('.draft-date').value,
        description: row.querySelector('.draft-description').value.trim(),
        amount: Number(row.querySelector('.draft-amount').value),
        notes: row.querySelector('.draft-notes').value.trim() || '—',
    }));
}

function updateDraftPreview() {
    const drafts = readDraftRows();
    let expectedBalance = currentBalance;
    let allDraftsAreValid = drafts.length > 0;

    drafts.forEach((draft) => {
        const hasAmount = Number.isFinite(draft.amount) && draft.amount > 0;
        if (hasAmount) {
            expectedBalance += draft.type === 'received' ? draft.amount : -draft.amount;
        }

        const isValid = hasAmount && Boolean(draft.date) && Boolean(draft.description);
        if (!isValid) {
            allDraftsAreValid = false;
        }
        draft.element.querySelector('.draft-balance').textContent = hasAmount ? formatMoney(expectedBalance) : '—';
        draft.element.querySelector('.draft-category').disabled = draft.type === 'received';
    });

    const saveButton = document.getElementById('saveDraftRows');
    saveButton.textContent = 'حفظ الحركة';
    saveButton.disabled = !allDraftsAreValid;
}

async function saveDraftRows() {
    const drafts = readDraftRows();
    const batchMessage = document.getElementById('batchMessage');
    const invalidDraft = drafts.find((draft) => !Number.isFinite(draft.amount) || draft.amount <= 0 || !draft.date || !draft.description);

    if (drafts.length === 0 || invalidDraft) {
        batchMessage.textContent = 'كمّل التاريخ والبيان والمبلغ قبل الحفظ.';
        invalidDraft?.element.querySelector('.draft-description').focus();
        return;
    }

    const draft = drafts[0];
    const received = draft.type === 'received' ? draft.amount : 0;
    const spent = draft.type === 'spent' ? draft.amount : 0;

    if (isSheetConnected) {
        const saved = await sendSheetMutation({
            action: 'add',
            type: draft.type,
            category: draft.category,
            date: draft.date,
            description: draft.description,
            received,
            spent,
            notes: draft.notes,
        });
        if (!saved) return;

        draft.element.querySelector('.draft-type').value = 'spent';
        draft.element.querySelector('.draft-category').value = 'مواصلات';
        draft.element.querySelector('.draft-date').value = todayISO();
        draft.element.querySelector('.draft-description').value = '';
        draft.element.querySelector('.draft-amount').value = '';
        draft.element.querySelector('.draft-notes').value = '';
        updateDraftPreview();
        document.getElementById('batchMessage').textContent = 'اتحفظت الحركة في الشيت. السطر جاهز للحركة التالية.';
        showToast('اتحفظت الحركة في Google Sheets.');
        draft.element.querySelector('.draft-description').focus();
        return;
    }

    currentBalance += received - spent;
    totalReceived += received;
    totalSpent += spent;
    totalCount += 1;
    rowsData.push({
        id: Math.max(0, ...rowsData.map((row) => row.id)) + 1,
        date: formatDate(draft.date),
        description: draft.description,
        category: draft.type === 'spent' ? draft.category : '',
        received,
        spent,
        balance: currentBalance,
        notes: draft.notes,
    });

    const draftRow = draft.element;
    draftRow.querySelector('.draft-type').value = 'spent';
    draftRow.querySelector('.draft-category').value = 'مواصلات';
    draftRow.querySelector('.draft-date').value = todayISO();
    draftRow.querySelector('.draft-description').value = '';
    draftRow.querySelector('.draft-amount').value = '';
    draftRow.querySelector('.draft-notes').value = '';
    updateStats();
    renderTable();
    updateDraftPreview();
    batchMessage.textContent = 'اتحفظت الحركة في المعاينة. السطر جاهز للحركة التالية.';
    showToast('اتحفظت الحركة في المعاينة.');
    draftRow.querySelector('.draft-description').focus();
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
        setToday();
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

function getDailyRows(date) {
    return rowsData.filter((row) => row.date === formatDate(date)).sort((first, second) => second.id - first.id);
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

async function exportDailyImage() {
    const date = document.getElementById('reportDate').value;
    if (!date) {
        showToast('اختار اليوم اللي عايز صورته.', 'error');
        return;
    }

    const dailyRows = getDailyRows(date);
    const received = dailyRows.reduce((total, row) => total + row.received, 0);
    const spent = dailyRows.reduce((total, row) => total + row.spent, 0);
    const closingBalance = dailyRows[0]?.balance ?? 0;
    const openingBalance = closingBalance - received + spent;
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
    const reportRows = dailyRows.map((row) => {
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
    const rowHeightForEmptyState = dailyRows.length ? 0 : minimumRowHeight;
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
    context.fillText('ملخص مصروفات اليوم', width - 52, 49);

    const reportDay = new Date(`${date}T12:00:00`);
    const readableDate = reportDay.toLocaleDateString('ar-EG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
    context.fillStyle = '#cbd5e1';
    context.font = '600 18px Cairo, Tahoma, Arial';
    context.fillText(readableDate, width - 52, 91);

    const cardTop = 130;
    const cardWidth = 350;
    const cardGap = 18;
    const cardRightEdges = [width - 48, width - 48 - cardWidth - cardGap, width - 48 - (cardWidth + cardGap) * 2];
    const cards = [
        { title: 'إجمالي المستلم اليوم', value: `${formatMoney(received)} ج.م`, color: '#15803d' },
        { title: 'إجمالي المصروف اليوم', value: `${formatMoney(spent)} ج.م`, color: '#b91c1c' },
        { title: 'الرصيد', value: `${formatMoney(closingBalance)} ج.م`, color: '#0369a1' },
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

    if (dailyRows.length === 0) {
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
    context.fillText(`رصيد بداية اليوم: ${formatMoney(openingBalance)} ج.م`, width - 48, footerY);
    context.textAlign = 'left';
    context.fillText(new Intl.NumberFormat('en-US').format(dailyRows.length), 48, footerY);

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) {
        showToast('ماقدرتش أجهز الصورة، حاول تاني.', 'error');
        return;
    }

    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `daily-ledger-${date}.png`;
    link.click();
    URL.revokeObjectURL(link.href);
    showToast(`اتحفظت صورة يوم ${readableDate}.`);
}

unlockForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const loginMessage = document.getElementById('loginMessage');
    const submitButton = unlockForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    loginMessage.textContent = 'بنتحقق من حساب Google وصلاحية الشيت...';

    try {
        await loadSheetData();
        lockScreen.hidden = true;
        app.hidden = false;
    } catch (error) {
        loginMessage.textContent = 'مافيش صلاحية لقراءة الشيت. افتح تسجيل الدخول بحساب Google، ولو الحساب مش مشارك في الشيت اطلب من المالك يضيفه، وبعدها ارجع واضغط متابعة.';
    } finally {
        submitButton.disabled = false;
    }
});

document.getElementById('lockButton').addEventListener('click', () => {
    app.hidden = true;
    lockScreen.hidden = false;
});

document.getElementById('refreshButton').addEventListener('click', async () => {
    if (isSheetConnected) {
        try {
            await loadSheetData();
            showToast('اتحدثت البيانات من Google Sheets.');
        } catch (error) {
            document.getElementById('syncStatus').innerHTML = '<span class="status-dot"></span>تعذر الاتصال بالشيت';
            showToast('ماقدرتش أقرأ الشيت. تأكد من تسجيل الدخول بحساب Google المصرّح.', 'error');
        }
        return;
    }

    updateStats();
    renderTable();
    document.getElementById('syncStatus').innerHTML = '<span class="status-dot"></span>معاينة التصميم — لا يوجد اتصال بالشيت حاليًا';
    showToast('تم تحديث بيانات المعاينة.');
});

document.getElementById('addButton').addEventListener('click', () => {
    document.getElementById('batchPanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
    document.querySelector('#draftBody .draft-description')?.focus();
});
document.getElementById('closeDialog').addEventListener('click', () => dialog.close());
document.getElementById('cancelDialog').addEventListener('click', () => dialog.close());
document.getElementById('exportButton').addEventListener('click', exportDailyImage);
document.getElementById('reportDate').addEventListener('change', () => showToast('اختر اليوم ثم اضغط «حفظ صورة اليوم».'));

document.getElementById('cancelDelete').addEventListener('click', () => {
    pendingDeleteId = null;
    document.getElementById('deleteDialog').close();
});

document.getElementById('confirmDelete').addEventListener('click', async () => {
    const item = rowsData.find((row) => row.id === pendingDeleteId);
    if (item) {
        if (isSheetConnected) {
            const deleted = await sendSheetMutation({ action: 'delete', id: item.id });
            if (deleted) showToast('اتحذفت الحركة من Google Sheets.');
        } else {
            deleteTransaction(item);
        }
    }
    pendingDeleteId = null;
    document.getElementById('deleteDialog').close();
});

typeInput.addEventListener('change', () => {
    categoryInput.disabled = typeInput.value === 'received';
});

document.getElementById('searchInput').addEventListener('input', renderTable);
document.getElementById('filterType').addEventListener('change', renderTable);
document.getElementById('draftBody').addEventListener('input', updateDraftPreview);
document.getElementById('draftBody').addEventListener('change', updateDraftPreview);
document.getElementById('draftBody').addEventListener('click', (event) => {
    if (event.target.closest('#saveDraftRows')) {
        saveDraftRows();
    }
});
document.getElementById('txBody').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;

    const item = rowsData.find((row) => row.id === Number(button.dataset.id));
    if (!item) return;

    if (button.dataset.action === 'edit') {
        openDialog(item);
    }

    if (button.dataset.action === 'delete') {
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

    if (!Number.isFinite(amount) || amount <= 0 || !description || !date) {
        message.textContent = 'راجع المبلغ والبيان والتاريخ.';
        message.className = 'form-message error';
        return;
    }

    const editingId = Number(document.getElementById('editingId').value);
    if (editingId) {
        const item = rowsData.find((row) => row.id === editingId);
        if (!item) return;

        if (isSheetConnected) {
            const saved = await sendSheetMutation({
                action: 'edit',
                id: editingId,
                type: isReceived ? 'received' : 'spent',
                category: categoryInput.value,
                date,
                description,
                received: isReceived ? amount : 0,
                spent: isReceived ? 0 : amount,
                notes,
            });
            if (!saved) return;
            dialog.close();
            showToast('اتحفظت التعديلات في Google Sheets.');
            return;
        }

        editTransaction(item);
        updateStats();
        renderTable();
        dialog.close();
        showToast('اتعدلت الحركة في معاينة هذا المتصفح.');
        return;
    }

    const received = isReceived ? amount : 0;
    const spent = isReceived ? 0 : amount;

    if (isSheetConnected) {
        const saved = await sendSheetMutation({
            action: 'add',
            type: isReceived ? 'received' : 'spent',
            category: categoryInput.value,
            date,
            description,
            received,
            spent,
            notes,
        });
        if (saved) {
            dialog.close();
            showToast('اتضافت الحركة إلى Google Sheets.');
        }
        return;
    }

    currentBalance += received - spent;
    totalReceived += received;
    totalSpent += spent;
    totalCount += 1;
    const id = Math.max(0, ...rowsData.map((row) => row.id)) + 1;
    rowsData.unshift({
        id,
        date: formatDate(date),
        description,
        category: isReceived ? '' : categoryInput.value,
        received,
        spent,
        balance: currentBalance,
        notes,
    });

    updateStats();
    renderTable();
    dialog.close();
    showToast('اتضافت الحركة للمعاينة فقط؛ لم تُرسل إلى Google Sheets.');
});

setToday();
updateStats();
renderTable();
addDraftRow();
if (isSheetConnected) {
    loadSheetData().catch(() => {
        document.getElementById('syncStatus').innerHTML = '<span class="status-dot"></span>تعذر الاتصال بالشيت';
        document.getElementById('footerStatus').innerHTML = '<i></i> فشل الاتصال بالشيت';
        showToast('ماقدرتش أتصل بالشيت. تأكد من تسجيل الدخول بحساب Google المصرّح.', 'error');
    });
}
