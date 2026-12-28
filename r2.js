const MAX_ITEMS_IN_BOX = 60;
const BOX_CODE_RE = /^TRBX\d{10}$/;     // коробка: TRBX + 10 цифр
const BOX_CODE_MAX = 14;                // длина стикера: 4 буквы + 10 цифр
let selectedBoxId = null;
let r2EventsBound = false;              // слушатели вешаем один раз (init может вызываться дважды)
let lastCreatedBoxCode = null;          // чтобы скан только что созданной коробки не шёл в поиск товара
let currentBoxMode = 'normal'; // 'normal' (Товары) или 'defective' (Брак)

// Переменные для флоу добавления
let tempItemToAdd = null;
let currentDefectPhotos = []; // Хранит base64 строк изображений (макс 4)

// --- Helper Functions ---
function playSuccessSound() { 
    const successSound = document.getElementById('success-sound');
    if (successSound) { 
        successSound.currentTime = 0;
        successSound.play().catch(e => console.error("Success sound play failed:", e)); 
    } 
}

function playScannerSound() {
    const scannerSound = document.getElementById('scanner-sound');
    if (scannerSound) {
        scannerSound.currentTime = 0;
        scannerSound.play().catch(e => {});
    }
}

// Воспроизведение одного звука
function playSingleSound(id) {
    const audio = document.getElementById(id);
    if (audio) {
        audio.currentTime = 0;
        audio.play().catch(e => console.error("Sound play failed:", e));
    }
}

// Последовательное воспроизведение звуков ошибок (сначала failScan, потом голосовой маркер)
function playTwoSounds(firstId, secondId) {
    const first = document.getElementById(firstId);
    const second = document.getElementById(secondId);
    if (first && second) {
        first.currentTime = 0;
        first.play().catch(e => console.error("First sound play failed:", e));
        first.onended = () => {
            second.currentTime = 0;
            second.play().catch(e => console.error("Second sound play failed:", e));
            first.onended = null;
        };
    } else if (second) {
        playSingleSound(secondId);
    }
}

// Только латиница и цифры, верхний регистр, максимум 14 символов (TRBX + 10 цифр)
function sanitizeBoxCode(v) {
    return String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, BOX_CODE_MAX);
}

// «TRBX1234567890» -> «TRBX» серым + «1234567890» чёрным (как в приёмке). Старые коды без TRBX — как есть.
function formatBoxCodeHTML(code) {
    const c = String(code || '');
    if (/^TRBX\d+$/.test(c)) {
        return `<span style="color:#b5b5b5;">${c.slice(0, 4)}</span> ${c.slice(4)}`;
    }
    return c;
}

const SURPLUS_NAME = 'Товар излишек';
const SURPLUS_IMG_HTML = '<span style="font-size:1.15rem;font-weight:600;line-height:1.2;color:#212121;text-align:center;padding:0 12px;">Товар - излишек</span>';

function isSurplusItem(it) {
    return !!(it && (it.source === 'surplus' || it.status === 'unassigned'));
}

// Firebase превращает массивы с «дырками» в объекты — приводим обратно
function r2ToArray(v) {
    if (Array.isArray(v)) return v.filter(x => x !== null && x !== undefined);
    if (v && typeof v === 'object') return Object.values(v).filter(x => x !== null && x !== undefined);
    return [];
}

function copyBoxId(id) {
    navigator.clipboard.writeText(id).then(() => {
        showAlert('ШК скопирован', false);
    }).catch(err => {
        console.error('Не удалось скопировать текст: ', err);
    });
}

// --- Initialization ---
function initVozvratKorobkiPage () {

    cleanupClosedBoxes(); 
    renderBoxStrip();
    toggleMainSplit(false); // Скрыть по умолчанию

    // init вызывается и из window.onload, и из p_shared.js (после загрузки данных):
    // рендер повторяем, а слушатели вешаем только один раз
    if (r2EventsBound) return;
    r2EventsBound = true;
    setupTabs();
    setupMobileMenu();
    
    // Create Box Events
    const submitBoxBtn = document.getElementById('submit-new-box-btn');
    if(submitBoxBtn) submitBoxBtn.addEventListener('click', createBox);
    
    const boxInput = document.getElementById('new-box-code');
    if (boxInput) {
        boxInput.addEventListener('input', () => {
            let v = sanitizeBoxCode(boxInput.value);
            if (/^\d/.test(v)) v = v.replace(/\D/g, '').slice(0, 10);   // начали с цифры — вводим 10 цифр ШК
            boxInput.maxLength = /^\d/.test(v) ? 10 : BOX_CODE_MAX;
            if (/^\d{10}$/.test(v)) { v = 'TRBX' + v; boxInput.maxLength = BOX_CODE_MAX; }
            boxInput.value = v;
        });
        boxInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') { r2MarkEnter(boxInput.value); createBox(); boxInput.value = ''; boxInput.maxLength = BOX_CODE_MAX; }
        });
    }
    
    const closeBoxModalBtn = document.getElementById('close-create-box-modal');
    if(closeBoxModalBtn) closeBoxModalBtn.addEventListener('click', () => toggleModal('create-box-modal', false));

    // Нажатие на "Вернуться к открытой коробке" (теперь закрывает интегрированное вью)
    const backBtn = document.getElementById('close-normal-return-btn');
    if (backBtn) backBtn.addEventListener('click', () => toggleNormalReturnView(false));

    // Search/Add Item Events
    const searchInput = document.getElementById('return-item-search');
    const addItemBtn = document.getElementById('add-item-to-box-btn');
    
    if(addItemBtn) addItemBtn.addEventListener('click', () => handleSearchInput(searchInput.value));
    if(searchInput) searchInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') { r2MarkEnter(searchInput.value); handleSearchInput(searchInput.value); searchInput.value = ''; }
    });

    // Close Modals logic
    document.querySelectorAll('.close-modal-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const modal = e.target.closest('.fullscreen-modal');
            if(modal) toggleModal(modal.id, false);
        });
    });

    // Ввод стикера с клавиатуры (по Enter)
    const stickerInput = document.getElementById('normal-return-sticker-input');
    if (stickerInput) {
        stickerInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') { r2MarkEnter(stickerInput.value); confirmNormalReturn(); stickerInput.value = ''; }
        });
    }

    // --- Defective Flow Setup ---
    const goToDefectBtn = document.getElementById('go-to-defective-form-btn');
    if(goToDefectBtn) goToDefectBtn.addEventListener('click', () => {
        toggleModal('defective-warning-modal', false);
        openDefectiveFormModal();
    });

    const reasonSelect = document.getElementById('defective-reason-select');
    if(reasonSelect) {
        reasonSelect.addEventListener('change', (e) => {
            const otherInput = document.getElementById('defective-reason-other-input');
            if(otherInput) otherInput.style.display = e.target.value === 'Другое' ? 'block' : 'none';
        });
    }

    // Photo Upload Logic
    const addPhotoBtn = document.getElementById('add-photo-btn');
    if(addPhotoBtn) addPhotoBtn.addEventListener('click', () => {
        const fileInput = document.getElementById('photo-input-hidden');
        if(fileInput) fileInput.click();
    });

    const photoInput = document.getElementById('photo-input-hidden');
    if(photoInput) photoInput.addEventListener('change', handlePhotoSelection);
    
    const submitDefectBtn = document.getElementById('submit-defective-full-btn');
    if(submitDefectBtn) submitDefectBtn.addEventListener('click', submitDefectiveForm);

    const dcAddBtn = document.getElementById('dc-add-btn');
    if(dcAddBtn) dcAddBtn.addEventListener('click', confirmDefectiveAdd);

    setInterval(r2KeepFocus, 300);

    // Global Scan Listener
    document.addEventListener('scan', (e) => {
        const code = e.detail.code;
        // код уже обработан полем в фокусе (по Enter) — второй раз не обрабатываем
        if (r2Norm(code) === r2LastEnter.code && Date.now() - r2LastEnter.time < 1000) return;
        
        // Если открыто новое вью нормального возврата -> ввод стикера
        const normalReturnView = document.getElementById('normal-return-view');
        if (normalReturnView && normalReturnView.style.display !== 'none') {
            const stkInput = document.getElementById('normal-return-sticker-input');
            if(stkInput) stkInput.value = code;
            playScannerSound();
            confirmNormalReturn();
            return;
        }

        // Если открыта модалка создания коробки
        if (document.getElementById('create-box-modal').classList.contains('visible')) {
             const nBoxInput = document.getElementById('new-box-code');
             // если поле в фокусе, код уже введён и отправлен по Enter — второй раз не создаём
             if (nBoxInput && document.activeElement === nBoxInput && String(code).length <= nBoxInput.maxLength) return;
             if(nBoxInput) nBoxInput.value = String(code).trim().toUpperCase();
             createBox();
             return;
        }

        // Стикер коробки (TRBX...) — это не товар: в поиск не отправляем
        const upCode = String(code).trim().toUpperCase();
        if (BOX_CODE_RE.test(upCode) || upCode === lastCreatedBoxCode) return;

        // Если коробка выбрана и нет модалок -> поиск
        if (selectedBoxId) {
            const anyModalVisible = document.querySelector('.fullscreen-modal.visible');
            if (!anyModalVisible) {
                const sInput = document.getElementById('return-item-search');
                if(sInput) {
                    sInput.value = code;
                    handleSearchInput(code);
                }
            }
        }
    });
}

// Нижнее меню «Еще» (телефон)
function setupMobileMenu() {
    const moreBtn = document.getElementById('mobile-more-btn');
    const moreMenu = document.getElementById('mobile-more-menu-content');
    if (moreBtn && moreMenu) {
        moreBtn.addEventListener('click', (e) => { e.stopPropagation(); moreMenu.classList.toggle('visible'); });
        document.addEventListener('click', (e) => {
            if (!moreBtn.contains(e.target) && !moreMenu.contains(e.target)) moreMenu.classList.remove('visible');
        });
    }
    const exitBtn = document.getElementById('mobile-exit-btn');
    if (exitBtn) exitBtn.addEventListener('click', () => {
        if (typeof performFullLogout === 'function') performFullLogout();
        else if (window.firebase && firebase.auth) firebase.auth().signOut();
    });
}

function cleanupClosedBoxes() {
    const userData = getUserData();
    let boxes = userData.returnBoxes || [];
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const initialLength = boxes.length;
    boxes = boxes.filter(box => {
        if (!box.isClosed) return true;
        if (!box.closedAt) return false; 
        const closedDate = new Date(box.closedAt);
        closedDate.setHours(0, 0, 0, 0);
        return closedDate.getTime() === todayStart.getTime();
    });

    if (boxes.length !== initialLength) {
        userData.returnBoxes = boxes;
        saveUserData(userData);
    }
}

// --- UI: Tabs & Modes ---
function setupTabs() {
    const tabNormal = document.getElementById('tab-normal');
    const tabDefective = document.getElementById('tab-defective');
    if(tabNormal) tabNormal.addEventListener('click', () => switchMode('normal'));
    if(tabDefective) tabDefective.addEventListener('click', () => switchMode('defective'));
}

function switchMode(mode) {
    currentBoxMode = mode;
    selectedBoxId = null;
    toggleMainSplit(false);
    toggleNormalReturnView(false); // Сбрасываем вью оформления при смене таба
    
    document.querySelectorAll('.box-tab-btn').forEach(btn => btn.classList.remove('active'));
    const activeTab = document.getElementById(`tab-${mode}`);
    if(activeTab) activeTab.classList.add('active');

    renderBoxStrip();
}

function toggleMainSplit(visible) {
    const split = document.getElementById('box-main-split');
    const placeholder = document.getElementById('no-box-selected-placeholder');
    if (split && placeholder) {
        if (visible) {
            split.style.display = 'flex';
            placeholder.style.display = 'none';
        } else {
            split.style.display = 'none';
            placeholder.style.display = 'flex';
        }
    }
}

// Переключение видимости вью оформления (замена старой модалке)
function toggleNormalReturnView(visible) {
    const workspace = document.querySelector('.box-workspace-layout');
    const returnView = document.getElementById('normal-return-view');
    
    if (!workspace || !returnView) return;

    if (visible) {
        workspace.style.display = 'none';
        returnView.style.display = 'flex';
    } else {
        workspace.style.display = ''; // Сброс к дефолту из CSS
        returnView.style.display = 'none';
    }
}

// --- Box Management ---
function showCreateBoxModal() {
    const title = document.getElementById('create-box-title');
    const input = document.getElementById('new-box-code');
    if(input) input.value = '';
    
    if(title) {
        title.textContent = 'Отсканируйте стикер коробки'; 
    }
    
    toggleModal('create-box-modal', true);
    
    playSingleSound('sound-scan-box');
    
    if(input) setTimeout(() => input.focus(), 100);
}

function createBox() {
    const input = document.getElementById('new-box-code');
    const code = r2Norm(input.value);
    
    // Коробка: TRBX и 10 цифр (например, TRBX1234567890)
    if (!BOX_CODE_RE.test(code)) {
        playTwoSounds('sound-fail', 'sound-incorrect-sticker');
        showAlert('Некорректный стикер. Формат: TRBX и 10 цифр', true); 
        return;
    }
    
    const userData = getUserData();
    let boxes = userData.returnBoxes || [];
    
    if (boxes.some(box => box.id === code)) {
        playTwoSounds('sound-fail', 'sound-box-exists');
        showAlert('Коробка уже принята', true);
        return;
    }
    
    const newBox = { 
        id: code, 
        createdAt: new Date().toISOString(), 
        closedAt: null, 
        items: [], 
        isClosed: false,
        type: currentBoxMode 
    };
    boxes.unshift(newBox);
    userData.returnBoxes = boxes;
    saveUserData(userData);
    lastCreatedBoxCode = code;
    setTimeout(() => { if (lastCreatedBoxCode === code) lastCreatedBoxCode = null; }, 3000);
    
    toggleModal('create-box-modal', false);
    renderBoxStrip();
    selectBox(code);
    showAlert(`Коробка ${code} создана`, false);
}

function renderBoxStrip() {
    const container = document.getElementById('box-strip-container');
    if(!container) return;
    container.innerHTML = '';

    const userData = getUserData();
    let boxes = userData.returnBoxes || [];

    const filteredBoxes = boxes.filter(b => {
        const type = b.type || 'normal';
        return type === currentBoxMode;
    });

    const openBoxes = filteredBoxes.filter(b => !b.isClosed);
    const closedBoxes = filteredBoxes.filter(b => b.isClosed);

    // 1. Create Button
    const createBtn = document.createElement('div');
    createBtn.className = `box-strip-item-new create-btn`;
    createBtn.onclick = showCreateBoxModal;
    createBtn.innerHTML = `
        <i class="fas fa-plus" style="font-size: 24px; color: #000;"></i>
        <div style="margin-top: 8px; font-weight: bold; color: #000; font-size: 1.1em;">Создать</div>
    `;
    container.appendChild(createBtn);

    // 2. Open Boxes
    openBoxes.forEach(box => container.appendChild(createBoxStripElement(box)));

    // 3. Closed Boxes
    closedBoxes.forEach(box => container.appendChild(createBoxStripElement(box)));
}

function createBoxStripElement(box) {
    const el = document.createElement('div');
    el.className = `box-strip-item-new ${box.isClosed ? 'closed' : 'open'}`;
    
    if (box.id === selectedBoxId) {
        el.style.boxShadow = '0 0 0 4px rgba(168, 85, 247, 0.4)';
    }
    
    el.innerHTML = `
        <div style="text-align: left; margin-right: 25px;">
            <div style="font-size: 0.9em; font-weight: 500; margin-bottom: 4px; color: #000;">Коробка</div>
            <div style="font-weight: bold; font-size: 1.2em; color: #000; white-space: nowrap;">${formatBoxCodeHTML(box.id)}</div>
        </div>
        <img src="copy.svg" class="copy-btn-svg" onclick="event.stopPropagation(); copyBoxId('${box.id}')" title="Скопировать ШК">
    `;
    el.onclick = () => selectBox(box.id);
    return el;
}

// Выбор активной коробки
function selectBox(boxId) {
    selectedBoxId = boxId;
    renderBoxStrip(); 
    toggleMainSplit(true);
    renderBoxDetails(boxId);
}

function downloadSticker(boxId) {
    const qrModal = document.getElementById('qr-code-modal');
    if (qrModal) {
        qrModal.innerHTML = `
            <div class="modal-content" style="text-align: center;">
                <button class="close-modal-btn" onclick="toggleModal('qr-code-modal', false)">&times;</button>
                <h2>Наклейка для коробки</h2>
                <div style="margin: 20px auto; padding: 20px; background: white; display: inline-block;">
                    <div style="width:250px; height:250px; border:2px dashed #6b21a8; display:flex; flex-direction:column; align-items:center; justify-content:center; background:#f3e8ff;">
                        <span style="font-size:1.2em; font-weight:bold; color:#6b21a8; margin-bottom: 10px;">QR CODE</span>
                        <span style="color:#555;">${BOX_CODE_RE.test(boxId) ? boxId : 'TRBX' + boxId}</span>
                    </div>
                </div>
                <p style="font-size: 1.8em; font-weight: bold; margin-top: 10px;">${formatBoxCodeHTML(boxId)}</p>
            </div>
        `;
        toggleModal('qr-code-modal', true);
    } else {
        alert(BOX_CODE_RE.test(boxId) ? boxId : `TRBX${boxId}`);
    }
}

function renderBoxDetails(boxId) {
    const userData = getUserData();
    const boxes = userData.returnBoxes || [];
    const box = boxes.find(b => b.id === boxId);
    if (!box) return;

    const detailsPanel = document.getElementById('box-details-panel');
    const contentContainer = document.getElementById('box-items-container');
    const searchContainer = document.getElementById('return-item-search-container');

    if(searchContainer) searchContainer.style.display = box.isClosed ? 'none' : 'flex';

    const closeBtnHTML = !box.isClosed 
        ? `<button class="primary-btn box-close-action-btn" onclick="closeBox('${box.id}')" style="margin-bottom: 10px; width: 100%;">Закрыть коробку</button>` 
        : '';

    const iconSrc = box.isClosed ? "box.svg" : "open-box.svg";

    if(detailsPanel) {
        detailsPanel.innerHTML = `
            <div class="bd-top-right">
                <div class="bd-small-label">Коробка</div>
                <div class="bd-large-id" style="${/^TRBX\d+$/.test(box.id) ? 'font-size: 1.3em; white-space: nowrap;' : ''}">${formatBoxCodeHTML(box.id)}</div>
            </div>
            
            <div class="bd-divider"></div>
            
            <div class="bd-icons">
                <img src="${iconSrc}" style="width: 24px; height: 24px;" alt="статус">
            </div>
            
            <div class="bd-occupancy-banner">
                <div style="color: #666; font-size: 0.9em; margin-bottom: 5px;">Занятость</div>
                <div class="bd-occupancy-val">${(box.items || []).length} / ${MAX_ITEMS_IN_BOX}</div>
            </div>
            
            <div style="flex-grow: 1;"></div>
            
            ${closeBtnHTML}
            <button class="download-sticker-btn" onclick="downloadSticker('${box.id}')">Скачать наклейку</button>
        `;
    }

    // Рендерим правую область
    if(contentContainer) {
        if (box.items && box.items.length > 0) {
            contentContainer.innerHTML = box.items.map(item => createBoxItemCard(item)).join('');
            contentContainer.style.display = 'grid';
        } else {
            contentContainer.style.display = 'block';
            contentContainer.innerHTML = `
                <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100%; min-height: 300px; color: #888;">
                    <img src="marketplace_box.png" alt="Пустая коробка" style="width: 120px; margin-bottom: 20px;">
                    <h2 style="color: #333; margin-bottom: 10px;">Коробка пуста.</h2>
                    <p>Отсканируйте товары для возврата.</p>
                </div>
            `;
        }
    }
}

function createBoxItemCard(item) {
    const sp = isSurplusItem(item);
    const src = item.isAdult ? 'adult.svg' : (item.image || item.img);
    const image = sp ? SURPLUS_IMG_HTML : (src ? `<img src="${src}" alt="">` : '📦');
    const code = String(item.newCode || item.code || '');
    const ribbon = item.isDefective
        ? `<div class="rc-defect-ribbon"><span>${'БРАК '.repeat(40)}</span></div>`
        : (item.notFound ? `<div class="rc-defect-ribbon rc-notfound-ribbon"><span>${'НАДО НАЙТИ · '.repeat(20)}</span></div>` : '');
    const extra = sp ? '' : [item.size && 'Размер: ' + r2Esc(item.size), item.color && 'Цвет: ' + r2Esc(item.color), item.barcode && 'Баркод: ' + r2Esc(item.barcode)]
        .filter(Boolean).map(t => `<div class="box-card-sub">${t}</div>`).join('');
    const price = !sp && item.price ? `<div class="v-price-row">${Number(item.price).toFixed(2)} <span class="byn-icon-css"></span></div>` : '';

    return `
        <div class="product-card vertical box-item-card">
            <div class="vertical-img-container">${image}${ribbon}</div>
            <div class="vertical-info">
                <div class="v-code-row">${code.slice(0, -4)} <b>${code.slice(-4)}</b></div>
                <div class="v-name-row">${sp ? SURPLUS_NAME : r2Esc(item.name || 'Товар')}</div>
                ${extra}${price}
            </div>
        </div>
    `;
}

function closeBox(boxId) {
    let m = document.getElementById('close-box-modal');
    if (!m) {
        m = document.createElement('div');
        m.id = 'close-box-modal';
        m.className = 'fullscreen-modal';
        document.body.appendChild(m);
    }
    m.innerHTML = `<div class="modal-content" style="max-width:420px;text-align:center;">
        <h2>Закрыть коробку?</h2>
        <p>${formatBoxCodeHTML(boxId)}<br>После закрытия добавить товары будет нельзя.</p>
        <div style="display:flex;gap:10px;margin-top:20px;">
            <button type="button" class="secondary-btn" style="flex:1;" data-a="no">Отмена</button>
            <button type="button" class="primary-btn" style="flex:1;justify-content:center;" data-a="yes">Закрыть коробку</button>
        </div>
    </div>`;
    m.onclick = e => {
        const btn = e.target.closest('[data-a]');
        if (!btn) return;
        toggleModal('close-box-modal', false);
        if (btn.dataset.a === 'yes') doCloseBox(boxId);
    };
    toggleModal('close-box-modal', true);
}

function doCloseBox(boxId) {
    const userData = getUserData();
    let boxes = userData.returnBoxes;
    const idx = boxes.findIndex(b => b.id === boxId);
    if (idx > -1) {
        boxes[idx].isClosed = true;
        boxes[idx].closedAt = new Date().toISOString();
        userData.returnBoxes = boxes;
        saveUserData(userData);
        
        playSingleSound('sound-box-closed');
        
        renderBoxStrip();
        renderBoxDetails(boxId);
    }
}

const r2LastEnter = { code: '', time: 0 };
function r2Norm(v) { return String(v || '').trim().toUpperCase().replace(/^(\d{10})$/, 'TRBX$1'); }
function r2MarkEnter(v) { r2LastEnter.code = r2Norm(v); r2LastEnter.time = Date.now(); }

// Постоянный фокус на нужном поле (только на компьютере, чтобы на телефоне не выскакивала клавиатура)
function r2KeepFocus() {
    if (!window.matchMedia('(pointer: fine)').matches) return;
    const a = document.activeElement;
    if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type !== 'radio' && a.offsetParent) return;
    const modal = document.querySelector('.fullscreen-modal.visible');
    let id = 'return-item-search';
    if (modal) {
        if (modal.id !== 'create-box-modal') return;
        id = 'new-box-code';
    } else if (document.getElementById('normal-return-view').style.display !== 'none') {
        id = 'normal-return-sticker-input';
    }
    const el = document.getElementById(id);
    if (el && el.offsetParent) el.focus({ preventScroll: true });
}

// --- MAIN SEARCH & ADD LOGIC ---
function handleSearchInput(val) {
    if (!selectedBoxId) { showAlert('Сначала выберите коробку', true); return; }
    
    const code = val.trim();
    if (!/^\d{10}$/.test(code)) { showAlert('Введите 10 цифр', true); return; }

    const userData = getUserData();
    const matchesMode = it => (currentBoxMode === 'defective' ? !!it.isDefective : !it.isDefective);
    const sameCode = it => [it.code, it.barcode].some(c => c && String(c).replace(/\D/g, '') === code);

    // товары из «Возвратов» + излишки, которые остались в возвратах (ячейки нет, status 'unassigned')
    const returnsPool = r2ToArray(userData.returnsItems).filter(i => !i.confirmed && matchesMode(i));
    const surplusAll = r2ToArray(userData.surplusItems);
    const surplusPool = surplusAll.filter(s => s.status === 'unassigned' && matchesMode(s));

    // излишек ещё на проверке — пока в коробку добавить нельзя
    if (surplusAll.some(s => s.status === 'checking' && sameCode(s))) {
        showAlert('Излишек на проверке. Добавить его в коробку пока нельзя', true);
        return;
    }
    // излишек с таким кодом есть, но в другом режиме (брак / не брак) — подсказываем нужную вкладку
    const wrongMode = surplusAll.find(s => s.status === 'unassigned' && !matchesMode(s) && sameCode(s));
    if (wrongMode && !surplusPool.some(sameCode) && !returnsPool.some(sameCode)) {
        showAlert(currentBoxMode === 'defective'
            ? 'У этого излишка не отмечен брак — добавьте его во вкладке «Для товаров»'
            : 'У этого излишка отмечен брак — добавьте его во вкладке «Для брака»', true);
        return;
    }

    // сначала товар с совпавшим кодом (излишек или обычный), иначе — как раньше: первый подходящий
    const targetItem = surplusPool.find(sameCode) || returnsPool.find(sameCode) || returnsPool[0] || surplusPool[0];

    if (!targetItem) {
        if (currentBoxMode === 'defective') {
            showAlert('Нет товаров для брака', true);
        } else {
            showAlert('Нет доступных товаров для возврата', true);
        }
        return;
    }

    tempItemToAdd = targetItem; 
    playScannerSound();
    
    const searchInput = document.getElementById('return-item-search');
    if(searchInput) searchInput.value = '';

    if (currentBoxMode === 'defective') {
        // Форму о браке уже заполнили на странице «Товары» → сразу «Проверьте и добавьте товар к возврату».
        // Не заполняли → старый путь: предупреждение → форма о браке.
        if (isDefectFormFilled(targetItem)) {
            openDefectiveConfirmModal(targetItem);
        } else {
            openDefectiveWarningModal(targetItem);
        }
    } else {
        openNormalReturnModal(targetItem);
    }
}

// --- NORMAL FLOW ---
function openNormalReturnModal(item) {
    const cardPreview = document.getElementById('normal-return-card-preview');
    if(cardPreview) {
        cardPreview.innerHTML = `
            <div style="background: #f9f9f9; padding: 20px; border-radius: 12px; height: 100%;">
                ${createBoxItemCard(item)}
            </div>
        `;
    }

    const noPkgRadio = document.querySelector('input[name="safe-pkg"][value="Пакет не нужен"]');
    if(noPkgRadio) noPkgRadio.checked = true;
    
    const input = document.getElementById('normal-return-sticker-input');
    if(input) input.value = '';
    
    toggleNormalReturnView(true); // Запуск интегрированного вью
    if(input) setTimeout(() => input.focus(), 100);
}

function confirmNormalReturn() {
    if (!tempItemToAdd) { showAlert('Ошибка: товар не выбран', true); return; }

    const stickerInput = document.getElementById('normal-return-sticker-input');
    const newCode = stickerInput.value.trim();
    
    if (!/^\d{10}$/.test(newCode)) {
        showAlert('Введите корректный стикер', true);
        return;
    }

    const safePkgEl = document.querySelector('input[name="safe-pkg"]:checked');
    const safePkg = safePkgEl ? safePkgEl.value : 'Нет';
    
    finishAddItem(tempItemToAdd, newCode, safePkg);
    toggleNormalReturnView(false); // Скрытие вью
}

// --- DEFECTIVE FLOW ---
function r2Esc(v) {
    return String(v === undefined || v === null ? '' : v).replace(/[&<>"']/g, c => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
}

// Форма о браке заполнена? (defectiveInfo.filled === true; у старых записей — есть причина и комментарий)
function isDefectFormFilled(item) {
    const di = item && item.defectiveInfo;
    if (!di || typeof di !== 'object') return false;
    if (di.filled === true) return true;
    if (di.filled === false) return false;
    return !!(di.reason && di.comment && di.reason !== '—');
}

// Модалка «Проверьте и добавьте товар к возврату»: слева картинка, справа описание, снизу «Добавить»
function openDefectiveConfirmModal(item) {
    const img = document.getElementById('dc-image');
    const info = document.getElementById('dc-info');
    if (!img || !info) { openDefectiveWarningModal(item); return; }

    const sp = isSurplusItem(item);
    const src = item.isAdult ? 'adult.svg' : (item.image || item.img || '');
    img.innerHTML = sp
        ? SURPLUS_IMG_HTML
        : (src
            ? `<img src="${r2Esc(src)}" alt="" style="${item.isAdult ? 'object-fit:contain;' : ''}" onerror="this.style.visibility='hidden'">`
            : '<span style="font-size:3rem;">📦</span>');
    if (item.isDefective) img.insertAdjacentHTML('beforeend', '<div class="defective-ribbon"><span>БРАК</span></div>');

    const di = item.defectiveInfo || {};
    const code = String(item.code || '');
    const codeHtml = code.length > 4
        ? `${r2Esc(code.slice(0, -4))}<b>${r2Esc(code.slice(-4))}</b>`
        : `<b>${r2Esc(code || '—')}</b>`;
    const rows = [];
    rows.push(`<div class="dc-code">${codeHtml}</div>`);
    rows.push(`<div class="dc-name${item.isAdult && !sp ? ' adult-blur-text' : ''}">${r2Esc(sp ? SURPLUS_NAME : (item.name || 'Товар'))}</div>`);
    if (!sp) {   // у излишка размера, цвета и баркода нет
        if (item.size) rows.push(`<div class="dc-row"><span>Размер</span><b>${r2Esc(item.size)}</b></div>`);
        if (item.color) rows.push(`<div class="dc-row"><span>Цвет</span><b>${r2Esc(item.color)}</b></div>`);
        if (item.barcode) rows.push(`<div class="dc-row"><span>Баркод</span><b>${r2Esc(item.barcode)}</b></div>`);
    }
    // Форму заполнил клиент (возврат от клиента) → во всех полях формы пишем «Указано клиентом»
    const byClient = di.filledBy === 'client';
    const CLIENT_TXT = 'Указано клиентом';
    rows.push(`<div class="dc-row"><span>Причина брака</span><b${byClient ? '' : ' class="dc-red"'}>${r2Esc(byClient ? CLIENT_TXT : (di.reason || '—'))}</b></div>`);
    rows.push(`<div class="dc-row"><span>Комментарий</span><b>${r2Esc(byClient ? CLIENT_TXT : (di.comment || '—'))}</b></div>`);
    rows.push(`<div class="dc-row"><span>Фото брака</span><b>${byClient ? CLIENT_TXT : '—'}</b></div>`);
    info.innerHTML = rows.join('');

    toggleModal('defective-confirm-modal', true);
}

// «Добавить» в модалке подтверждения — товар кладётся в выбранную коробку
function confirmDefectiveAdd() {
    if (!tempItemToAdd) { showAlert('Товар не выбран', true); return; }
    toggleModal('defective-confirm-modal', false);
    finishAddItem(tempItemToAdd, tempItemToAdd.code, 'Без пакета');
}

function openDefectiveWarningModal(item) {
    const preview = document.getElementById('defective-warning-preview');
    if(preview) preview.innerHTML = createBoxItemCard(item);
    
    playSingleSound('sound-defect-mark');
    
    toggleModal('defective-warning-modal', true);
}

function openDefectiveFormModal() {
    const select = document.getElementById('defective-reason-select');
    if(select) {
        select.innerHTML = '<option value="">Выберите причину</option>';
        const reasons = [
            "Биологические пятна", "Вещи из разных комплектов", "Дефект ткани", "Дефект швов", 
            "Деформация/Вмятины", "Дыры", "Загрязнения", "Залито", "Запайка", 
            "Испорчено грызунами", "Косметические пятна", "Маркер/ручка", "Недокомплект", 
            "Некачественная фурнитура", "Неполный набор", "Отклонения в размерах", 
            "Отсутствие аксессуара/декора", "Отсутствие русскоязычной маркировки", 
            "Перекос и натяжение", "Подмена", "Порез", "Потёртости/царапины", "Пыль/грязь", 
            "Разнопарка", "Разрежение ткани", "Разрыв строчки в ткани", "Разрыв шва", 
            "Следы разметки", "Упаковка - неотъемлемая часть товара, нарушена", 
            "Химические пятна", "Цвет и структура", "Другое"
        ];
        reasons.forEach(r => {
            const opt = document.createElement('option');
            opt.value = r; opt.textContent = r;
            select.appendChild(opt);
        });
    }
    
    const otherInput = document.getElementById('defective-reason-other-input');
    if(otherInput) {
        otherInput.style.display = 'none';
        otherInput.value = '';
    }
    
    const commentInput = document.getElementById('defective-comment');
    if (commentInput) {
        commentInput.value = '';
    }

    currentDefectPhotos = [];
    renderPhotoGrid();

    toggleModal('defective-form-modal', true);
}

function handlePhotoSelection(e) {
    const files = Array.from(e.target.files);
    if (files.length === 0) return;

    if (currentDefectPhotos.length + files.length > 4) {
        showAlert("Максимум 4 фото", true);
        return;
    }

    files.forEach(file => {
        const reader = new FileReader();
        reader.onload = (ev) => {
            currentDefectPhotos.push(ev.target.result);
            renderPhotoGrid();
        };
        reader.readAsDataURL(file);
    });
    e.target.value = '';
}

function renderPhotoGrid() {
    for (let i = 0; i < 4; i++) {
        const slot = document.getElementById(`p-slot-${i}`);
        if(slot) {
            slot.innerHTML = '';
            if (currentDefectPhotos[i]) {
                const img = document.createElement('img');
                img.src = currentDefectPhotos[i];
                img.onclick = () => openImageViewer(currentDefectPhotos[i]);
                slot.appendChild(img);
                slot.classList.add('filled');
            } else {
                slot.classList.remove('filled');
            }
        }
    }
}

function openImageViewer(src) {
    const img = document.getElementById('full-screen-image');
    if(img) {
        img.src = src;
        toggleModal('image-viewer-modal', true);
    }
}

function submitDefectiveForm() {
    if (!tempItemToAdd) { showAlert('Товар не выбран', true); return; }

    const select = document.getElementById('defective-reason-select');
    let reason = select.value;
    if (!reason) { showAlert("Выберите причину", true); return; }
    
    if (reason === 'Другое') {
        const otherVal = document.getElementById('defective-reason-other-input').value.trim();
        if (!otherVal) { showAlert("Укажите причину", true); return; }
        reason = otherVal;
    }

    if (currentDefectPhotos.length < 4) {
        showAlert("Необходимо 4 фотографии", true);
        return;
    }

    // Проверка обязательного комментария
    const commentVal = document.getElementById('defective-comment').value.trim();
    if (!commentVal) {
        showAlert("Добавьте комментарий к браку (обязательно)", true);
        return;
    }

    // В базу: форма заполнена, причина и комментарий. Сами фото не сохраняем — прочерк.
    const defectInfo = {
        filled: true,
        reason: reason,
        comment: commentVal,
        photos: '—',
        filledAt: new Date().toISOString()
    };

    tempItemToAdd.defectiveInfo = defectInfo;
    finishAddItem(tempItemToAdd, tempItemToAdd.code, 'Без пакета'); 
    toggleModal('defective-form-modal', false);
}

// --- SHARED ADD LOGIC ---
function finishAddItem(item, newCode, safePkg) {
    const userData = getUserData();
    let boxes = userData.returnBoxes || [];

    const boxIdx = boxes.findIndex(b => b.id === selectedBoxId);

    if (boxIdx === -1) { 
        showAlert('Коробка не найдена', true);
        return; 
    }
    
    if (!boxes[boxIdx].items) {
        boxes[boxIdx].items = [];
    }

    if (boxes[boxIdx].items.length >= MAX_ITEMS_IN_BOX) { 
        showAlert('Коробка полная. Закройте коробку!', true);
        return; 
    }

    const sp = isSurplusItem(item);
    const fromSurplusList = sp && item.status === 'unassigned';     // излишек лежит в userData.surplusItems

    const itemToAdd = {
        ...item,
        newCode: newCode,
        safePackage: safePkg,
        confirmed: true,
        placedInBoxId: selectedBoxId
    };
    if (sp) {
        // излишку ничего не присваиваем: в коробке он просто «Товар излишек» (с браком или без)
        itemToAdd.source = 'surplus';
        itemToAdd.name = SURPLUS_NAME;
        itemToAdd.isAdult = false;
        itemToAdd.cell = '';
        ['status', 'outcome', 'checkUntil', 'checkedAt', 'readyAt', 'barcode', 'image', 'img', 'size', 'color',
         'packageContents', 'productLink', 'price', 'isReturnable', 'isPaid', 'isFragile'].forEach(k => delete itemToAdd[k]);
    }

    boxes[boxIdx].items.unshift(itemToAdd);
    userData.returnBoxes = boxes; 

    if (fromSurplusList) {
        // излишек ушёл в коробку — в «Возвратах» его больше нет
        userData.surplusItems = r2ToArray(userData.surplusItems)
            .filter(s => !(String(s.code) === String(item.code) && s.status === 'unassigned'));
    } else {
        const returns = userData.returnsItems || [];
        const originalItemIdx = returns.findIndex(i => i.code === item.code && !i.confirmed);

        if (originalItemIdx > -1) {
            returns[originalItemIdx].confirmed = true;
            if (item.defectiveInfo) {
                returns[originalItemIdx].defectiveInfo = item.defectiveInfo;
                returns[originalItemIdx].isDefective = true;
            }
        } else {
            const fallbackIdx = returns.findIndex(i => i.code === item.code);
            if(fallbackIdx > -1) returns[fallbackIdx].confirmed = true;
        }
        
        userData.returnsItems = returns;
    }

    saveUserData(userData);
    if (typeof updateAllBadges === 'function') updateAllBadges();
    playSuccessSound();
    
    renderBoxDetails(selectedBoxId);
    showAlert('Товар добавлен', false);
    
    tempItemToAdd = null;
}

// Вызов инициализации при загрузке (если не вызывается в другом скрипте)
window.onload = function() {
    initVozvratKorobkiPage();
};