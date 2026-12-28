let allActiveOrders = [];
let currentOrder = null;
let isLostItemsVerificationMode = false;
let isFindingOrder = false;
let isPhoneNotFound = false;
let isIssueProcessing = false; // идёт оплата / выдача: все действия с товарами и пакетами заблокированы
let openMenuCode = null;       // ШК товара, у которого открыто меню «Действия с товаром»
const PHONE_NOT_FOUND_CHANCE = 0.06; // 6% шанс: "Номер не найден"
const PARTIAL_DELIVERY_CHANCE = 0.05; // 5% шанс: клиенту доступна "Частичная выдача"
const UTILIZATION_DAYS = 14; // товар старше 14 дней находится в "Утилизации" (как на вкладке "Удалить из ПО")

// Статусы товара в заказе: selected = Выдать, returned = Отказ, pending = Отложить
const STATUS_ISSUE = 'selected';
const STATUS_REFUSE = 'returned';
const STATUS_PENDING = 'pending';
const STATUS_SOUNDS = {
    selected: 'deliver_product.mp3',
    returned: 'refusal.mp3',
    pending: 'pending_product.mp3'
};

let courierSpeechTimeouts = [];
let isCourierSpeaking = false;
// --- ГЛОБАЛЬНЫЕ БЛОКИРОВКИ ОТ ДВОЙНЫХ СРАБАТЫВАНИЙ ---
let lastSoundPlayTime = 0;
const SOUND_THROTTLE = 500;
// Задержка между звуками 500мс

let lastVerifyTime = 0;
const VERIFY_THROTTLE = 500; // Задержка между сканированиями 500мс

const successSound = document.getElementById('success-sound');
const scannerSound = document.getElementById('scanner-sound');
const errorSound = document.getElementById('error-sound');

function canPlaySound() {
    const now = Date.now();
    if (now - lastSoundPlayTime < SOUND_THROTTLE) return false;
    lastSoundPlayTime = now;
    return true;
}

function playCustomSound(filename, force = false) {
    if (!force && !canPlaySound()) return;
    const audio = new Audio(filename);
    audio.play().catch(e => console.log('Audio play error:', e));
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// Проигрывает звук и ждёт его окончания (с запасным таймаутом, чтобы цепочка звуков не зависла)
function playSoundAndWait(filename, maxWaitMs = 15000) {
    return new Promise(resolve => {
        let done = false;
        const finish = () => { if (!done) { done = true; resolve(); } };
        try {
            const audio = new Audio(filename);
            audio.addEventListener('ended', finish);
            audio.addEventListener('error', finish);
            audio.play().catch(finish);
        } catch (e) { finish(); }
        setTimeout(finish, maxWaitMs);
    });
}

// Звук смены статуса товара: Выдать / Отказ / Отложить
function playStatusSound(status) {
    const file = STATUS_SOUNDS[status];
    if (file) playCustomSound(file, true);
}

function initIndexPage() {
    if (window.innerWidth <= 768) {
        initMobileIssueUI();
    }

    bootIssueScreens();

    setupNavigationWithLoading();
    attachMainEventListeners(); 
}

function bootIssueScreens() {
    loadActiveOrders();
    if (window.innerWidth <= 768) {
        renderMobileActiveOrders();
    } else {
        showMainScreen();
        restoreCompletedOrderIfAny();
    }
}

let mobileStream = null;

function initMobileIssueUI() {
    document.getElementById('m-issue-home').style.display = 'flex';
    document.getElementById('m-manual-search-btn').onclick = () => {
        document.getElementById('m-issue-home').style.display = 'none';
        document.getElementById('m-issue-manual-input').style.display = 'flex';
        document.getElementById('m-manual-step-phone').style.display = 'block';
        document.getElementById('m-manual-step-code').style.display = 'none';
        document.getElementById('m-phone-input-field').value = '';
        document.getElementById('m-phone-input-field').focus();
    };
    document.getElementById('m-manual-back-home').onclick = () => {
        document.getElementById('m-issue-manual-input').style.display = 'none';
        document.getElementById('m-issue-home').style.display = 'flex';
    };
    document.getElementById('m-phone-next-btn').onclick = () => {
        const phone = document.getElementById('m-phone-input-field').value;
        if (phone.length === 4) {
            document.getElementById('m-manual-step-phone').style.display = 'none';
            document.getElementById('m-manual-step-code').style.display = 'block';
            document.getElementById('m-display-phone-header').textContent = `...${phone}`;
            setupDigitInputs();
        } else {
            alert('Некорректный код или номер телефона');
        }
    };

    document.getElementById('m-manual-back-phone').onclick = () => {
         document.getElementById('m-manual-step-code').style.display = 'none';
         document.getElementById('m-manual-step-phone').style.display = 'block';
    };

    document.getElementById('m-code-search-btn').onclick = () => {
         const digits = Array.from(document.querySelectorAll('.m-digit-input')).map(input => input.value).join('');
         const phone = document.getElementById('m-phone-input-field').value;
         
         if (digits.length === 6) { 
             const loader = document.getElementById('m-search-loader');
             loader.style.display = 'flex';
             
             setTimeout(() => {
                 loader.style.display = 'none';
                 const orderId = `${phone}-${digits}`;
                 processAndFindOrder(orderId);
                 showMobileIssueMainView();
             }, 1000);
         } else {
             alert('Введите полный код (6 цифр)');
         }
    };

    document.getElementById('m-scan-qr-btn').onclick = () => {
        startMobileCamera('m-camera-video', 'm-camera-overlay');
    };
    document.getElementById('m-cam-close-btn').onclick = () => {
        stopMobileCamera();
        document.getElementById('m-camera-overlay').style.display = 'none';
    };
    document.getElementById('m-cam-simulate-btn').onclick = () => {
         simulateMobileScanResult();
    };
    document.getElementById('m-verify-trigger-btn').onclick = () => {
        if (!currentOrder) return;
        document.getElementById('m-issue-main-view').style.display = 'none';
        document.getElementById('m-issue-verify-screen').style.display = 'block';
        updateMobileVerifyUI();
        startMobileCamera('m-verify-video', null);
    };

    document.getElementById('m-verify-back-btn').onclick = () => {
        stopMobileCamera();
        document.getElementById('m-issue-verify-screen').style.display = 'none';
        document.getElementById('m-issue-main-view').style.display = 'flex';
    };

    document.getElementById('m-verify-show-list-btn').onclick = () => {
        renderMobileVerifyListModal();
        toggleModal('m-verify-list-modal', true);
    };

    document.getElementById('m-verify-sim-scan').onclick = () => {
        mobileVerifyItemAction();
    };
    document.getElementById('m-iv-speaker-btn').onclick = () => {
        if(currentOrder) speakNumber(currentOrder.cell);
    };
}

function setupDigitInputs() {
    const inputs = document.querySelectorAll('.m-digit-input');
    inputs.forEach((input, index) => {
        input.value = '';
        input.oninput = () => {
            if (input.value.length === 1 && index < inputs.length - 1) {
                inputs[index + 1].focus();
            }
        };
        input.onkeydown = (e) => {
   
             if (e.key === 'Backspace' && input.value === '' && index > 0) {
                inputs[index - 1].focus();
            }
        };
    });
    inputs[0].focus();
}

function renderMobileActiveOrders() {
    const list = document.getElementById('m-active-orders-list');
    const countSpan = document.getElementById('m-active-orders-count');
    if(!list) return;

    list.innerHTML = '';
    countSpan.textContent = allActiveOrders.length;

    allActiveOrders.forEach(order => {
        const card = document.createElement('div');
        card.className = 'm-active-order-card';
        card.onclick = () => {
            switchToOrder(order.identifier);
        };

        const totalItems = order.items.length;
        const displayCell = formatCellDisplay(order.cell);

        let imagesHtml = '';
        const previewItems = order.items.slice(0, 2);
        previewItems.forEach(item => {
            const imgUrl = item.isAdult ? 'adult.svg' : (item.image || 'https://placehold.co/100/png?text=Box');
            imagesHtml += `<div class="m-ord-img-box"><img src="${imgUrl}"></div>`;
        });
        
        if (totalItems > 2) {
            const remain = totalItems - 2;
     
            imagesHtml += `<div class="m-ord-img-box more-count">+${remain}</div>`;
        }

        card.innerHTML = `
            <div class="m-ord-left">
                <div class="m-ord-cell">${displayCell}</div>
                <div class="m-ord-count">${totalItems} шт.</div>
            </div>
      
             <div class="m-ord-right">
                ${imagesHtml}
            </div>
        `;
        list.appendChild(card);
    });
}

function showMobileIssueMainView() {
    if (!currentOrder) return;
    
    document.getElementById('m-issue-home').style.display = 'none';
    document.getElementById('m-issue-manual-input').style.display = 'none';
    document.getElementById('m-camera-overlay').style.display = 'none';
    const view = document.getElementById('m-issue-main-view');
    view.style.display = 'flex';

    document.getElementById('m-iv-cell').innerHTML = formatCellDisplay(currentOrder.cell);
    document.getElementById('m-iv-count').textContent = currentOrder.items.length;
    document.getElementById('m-iv-phone').textContent = currentOrder.name || 'Клиент';
    
    speakNumber(currentOrder.cell);
}

async function startMobileCamera(videoElementId, overlayId) {
    if (overlayId) document.getElementById(overlayId).style.display = 'flex';
    
    const video = document.getElementById(videoElementId);
    if (!video) return;
    try {
        mobileStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        video.srcObject = mobileStream;
    } catch (err) {
        console.warn("Camera access failed:", err);
    }
}

function stopMobileCamera() {
    if (mobileStream) {
        mobileStream.getTracks().forEach(track => track.stop());
        mobileStream = null;
    }
}

function simulateMobileScanResult() {
    stopMobileCamera();
    document.getElementById('m-camera-overlay').innerHTML = '<div style="display:flex; flex-direction:column; align-items:center; justify-content:center; height:100%;"><div class="spinner"></div><p style="color:white; margin-top:20px;">Поиск...</p></div>';
    setTimeout(() => {
        document.getElementById('m-camera-overlay').style.display = 'none';
        document.getElementById('m-camera-overlay').innerHTML = `
            <button class="m-cam-close-btn" id="m-cam-close-btn">&times;</button>
            <div class="m-cam-view">
                 <video id="m-camera-video" autoplay playsinline muted></video>
                 <div class="m-cam-frame"></div>
            
                 <div class="m-cam-text" id="m-cam-status-text">Наведите на QR код</div>
                 <button id="m-cam-simulate-btn" class="secondary-btn" style="position: absolute; bottom: 20px;">Симуляция скана</button>
            </div>`;
        initMobileIssueUI();

        const randomPhone = Math.floor(1000 + Math.random() * 9000);
        const randomCode = Math.floor(100000 + Math.random() * 900000); 
   
        const orderId = `${randomPhone}-${randomCode}`;
    
        processAndFindOrder(orderId);
    }, 3000);
}

function updateMobileVerifyUI() {
    if (!currentOrder) return;
    const remaining = currentOrder.items.filter(i => !i.isVerified).length;
    document.getElementById('m-verify-cells').innerHTML = formatCellDisplay(currentOrder.cell);
    document.getElementById('m-verify-remain-count').textContent = `${remaining} шт`;
    if (remaining === 0) {
        stopMobileCamera();
        alert("Все товары проверены!");
        document.getElementById('m-issue-verify-screen').style.display = 'none';
        document.getElementById('m-issue-main-view').style.display = 'flex';
        currentOrder.isVerified = true;
    }
}

function mobileVerifyItemAction() {
    if (!currentOrder) return;
    const item = currentOrder.items.find(i => !i.isVerified);
    if (item) {
        playCustomSound('successScan.mp3');
        item.isVerified = true;
        updateMobileVerifyUI();
    }
}

function renderMobileVerifyListModal() {
    const container = document.getElementById('m-verify-list-container');
    container.innerHTML = '';
    if(!currentOrder) return;
    const remainingItems = currentOrder.items.filter(i => !i.isVerified);
    
    if (remainingItems.length === 0) {
        container.innerHTML = '<div style="text-align:center; padding:20px;">Все товары найдены</div>';
        return;
    }

    remainingItems.forEach(item => {
        const div = document.createElement('div');
        div.className = 'product-card horizontal-compact';
        const imageContent = item.isAdult ? `<img src="adult.svg" style="width:100%">` : (item.image ? `<img src="${item.image}" style="width:100%; object-fit:contain;">` : '📦');
        const nameClass = item.isAdult ? 'product-name-row adult-blur-text' : 'product-name-row';
        const codeClass = item.isAdult ? 'product-code-row adult-blur-text' : 'product-code-row';

        div.innerHTML = `
     
             <div class="hc-image" style="width:50px; height:50px;">
                <div class="product-image-mid">${imageContent}</div>
            </div>
            <div class="hc-info">
                <div class="${nameClass}">${item.name}</div>
                <div class="${codeClass}">${item.code}</div>
        
            </div>
  
        `;
        container.appendChild(div);
    });
}

function cancelCourierVerification() {
    if (currentOrder) {
        finishOrderSession(currentOrder.identifier);
        showMainScreen();
    }
}

function cancelLostItemsVerification() {
    isLostItemsVerificationMode = false;
    showOrderViewScreen();
}

function createPackageOnlyOrder() {
    const modal = document.getElementById('empty-order-modal');
    const orderId = modal && modal.dataset.orderId ? modal.dataset.orderId : `PKG-${Date.now()}`;
    const identifierInput = document.getElementById('order-identifier-input');
    const identifier = identifierInput && identifierInput.value ? identifierInput.value.trim() : orderId.split('-')[0];
    const name = `+375(••) ••• ${identifier.slice(0, 2)} ${identifier.slice(2, 4)}`;
    currentOrder = {
        cell: "-",
        identifier: orderId,
        name: name,
        type: 'client',
        isVerified: true,
        ageVerified: true,
        items: [],
        packages: { 'майка': 0, 'средний': 0, 'большой': 0 },
        paymentDetails: { method: "Оплата при получении", discount: 0, total: 0 }
 
    };
    allActiveOrders.push(currentOrder);
    saveActiveOrders();
    
    if (window.innerWidth <= 768) {
        renderMobileActiveOrders();
    } else {
        renderActiveOrders();
        switchToOrder(orderId);
    }
}

// === ЛОГИКА ДЛЯ ВЫДАЧИ СЕРТИФИКАТОВ ===
let certStartNumber = 50897;

function openCertModal() {
    toggleModal('certificate-modal', true);
    document.getElementById('cert-step-1').style.display = 'flex';
    document.getElementById('cert-step-2').style.display = 'none';
    document.getElementById('cert-step-3').style.display = 'none';
    document.getElementById('cert-back-btn').style.display = 'inline-flex';
    document.getElementById('cert-client-code').value = '';
}

function closeCertModal() {
    toggleModal('certificate-modal', false);
}

function goToCertStep2() {
    const code = document.getElementById('cert-client-code').value;
    if (code.length !== 6) {
        showAlert('Введите корректный 6-значный код клиента', true);
        return;
    }
    
    document.getElementById('cert-step-1').style.display = 'none';
    document.getElementById('cert-step-2').style.display = 'flex';
    
    renderCertificates();
    updateCertTotal();
}

function renderCertificates() {
    const container = document.getElementById('cert-list-container');
    container.innerHTML = '';
    for (let i = 0; i < 8; i++) {
        const certNum = certStartNumber + i;
        const card = document.createElement('div');
        card.className = 'cert-card-item';
        card.innerHTML = `
            <div class="cert-badge-num">№${certNum}</div>
            <div class="checkbox-wrapper-purple">
                <input type="checkbox" class="cert-checkbox">
            </div>
            <img src="gift.png" alt="Gift">
        `;
        const checkbox = card.querySelector('input');
        card.addEventListener('click', (e) => {
            if(e.target !== checkbox) {
                checkbox.checked = !checkbox.checked;
            }
            if (checkbox.checked) {
                card.classList.add('selected');
            } else {
    
                card.classList.remove('selected');
            }
            updateCertTotal();
        });
        checkbox.addEventListener('change', () => {
            if (checkbox.checked) {
                card.classList.add('selected');
            } else {
                card.classList.remove('selected');
            }
            updateCertTotal();
        });
        container.appendChild(card);
    }
}

function updateCertTotal() {
    const selected = document.querySelectorAll('.cert-checkbox:checked').length;
    document.getElementById('cert-total-selected').textContent = selected;
}

function goToCertStep3() {
    const selectedCount = document.querySelectorAll('.cert-checkbox:checked').length;
    if (selectedCount === 0) {
        showAlert('Выберите хотя бы один сертификат', true);
        return;
    }
    
    document.getElementById('cert-step-2').style.display = 'none';
    document.getElementById('cert-step-3').style.display = 'flex';
    document.getElementById('cert-back-btn').style.display = 'none'; 
    
    certStartNumber += selectedCount;
}

function finishCertProcess() {
    closeCertModal();
}
// ============================================

function attachMainEventListeners() {
    const identifierInput = document.getElementById('order-identifier-input');
    const clientCodeInput = document.getElementById('client-code');
    const findBtn = document.getElementById('find-order-btn');

    if (identifierInput) {
        identifierInput.addEventListener('input', handleIdentifierInput);
    }
    
    if (clientCodeInput) {
        clientCodeInput.addEventListener('input', checkFindButtonVisibility);
        clientCodeInput.addEventListener('keydown', e => { 
            if (e.key === 'Enter') { 
                e.preventDefault(); 
                e.stopImmediatePropagation(); 
                findOrder(); 
            } 
        });
    }

    if (findBtn) {
        findBtn.replaceWith(findBtn.cloneNode(true));
        document.getElementById('find-order-btn').addEventListener('click', findOrder);
    }

    document.getElementById('pre-verify-btn')?.addEventListener('click', preVerifyItemByInput);
    document.getElementById('pre-verification-code')?.addEventListener('keypress', e => { if (e.key === 'Enter') preVerifyItemByInput(); });
    document.getElementById('pre-verification-code')?.addEventListener('input', function(e) {
        this.value = this.value.replace(/[^0-9]/g, '').slice(0, 10);
    });
    document.getElementById('skip-all-verification-btn')?.addEventListener('click', skipAllVerification);
    
    // Делегирование обработчиков
    document.addEventListener('click', (e) => {
        // Копирование ШК / баркода
        const copyBtn = e.target.closest('.pv-copy-btn');
        if (copyBtn) {
            e.stopPropagation();
            copyTextToClipboard(copyBtn.dataset.copy || '', copyBtn);
            return;
        }

        // Клик мимо открытого меню «Действия с товаром» — закрываем его
        if (openMenuCode !== null && !e.target.closest('.dc-menu') && !e.target.closest('.dc-actions-btn') && !e.target.closest('.dc-hide-btn')) {
            closeItemMenus();
        }

        // Подробнее
        const detailsBtn = e.target.closest('.more-details-btn');
        if (detailsBtn) {
            e.stopPropagation();
            if (isIssueProcessing) return;
            const code = detailsBtn.dataset.code;
            if (code && currentOrder) {
                
                const item = currentOrder.items.find(i => String(i.code) === String(code));
                if (item && !item.isAdult) openProductDetailModal(item); // Не открываем модалку для 18+
            }
        }
        
        // Кнопка выдачи
        if (e.target.id === 'issue-btn') handleIssueClick();
 
        // Кнопка снятия с примерки
        if (e.target.id === 'remove-from-fit-btn') markSelectedForReturn();
    });
    document.getElementById('fit-remove-all-btn')?.addEventListener('click', removeWholeOrderFromFitting);
    document.getElementById('fit-remove-cancel-btn')?.addEventListener('click', closeFitRemoveModal);
    document.getElementById('fit-remove-close-btn')?.addEventListener('click', closeFitRemoveModal);
    document.getElementById('fit-remove-modal')?.addEventListener('click', (e) => {
        if (e.target.id === 'fit-remove-modal') closeFitRemoveModal();
    });
    document.querySelectorAll('.bulk-status-btn').forEach(btn => {
        btn.addEventListener('click', () => bulkSetStatus(btn.dataset.bulk));
    });
    
    document.getElementById('cancel-courier-btn')?.addEventListener('click', cancelCourierVerification);
    document.getElementById('back-from-lost-btn')?.addEventListener('click', cancelLostItemsVerification);
    
    const productCardsGrid = document.getElementById('product-cards');
    if (productCardsGrid) {
        productCardsGrid.addEventListener('click', handleProductCardClick);
    }
    
    // Новые обработчики для курьера
    document.getElementById('courier-all-lost-finish-btn')?.addEventListener('click', () => {
        toggleModal('courier-all-lost-modal', false);
        finishOrderSession(currentOrder.identifier);
        showMainScreen();
    });
    document.getElementById('courier-some-lost-continue-btn')?.addEventListener('click', () => {
        toggleModal('courier-lost-alert-modal', false);
        showOrderViewScreen();
    });
    document.getElementById('issue-from-return-btn-main')?.addEventListener('click', showIssueFromReturnScreen);
    document.getElementById('back-to-main-btn')?.addEventListener('click', showMainScreen);
    document.getElementById('issue-return-identifier-input')?.addEventListener('input', handleReturnIdentifierInput);
    document.getElementById('find-return-items-btn')?.addEventListener('click', findReturnCells);
    document.getElementById('issue-return-client-code')?.addEventListener('keypress', e => { if (e.key === 'Enter') findReturnCells(); });
    document.getElementById('cancel-restore-btn')?.addEventListener('click', () => toggleModal('restore-items-selection-modal', false));
    document.getElementById('confirm-restore-btn')?.addEventListener('click', proceedToRestoreItems);

    document.getElementById('next-client-btn')?.addEventListener('click', handleNextClientClick);
    setupAgeVerificationUI();
    document.getElementById('pf-close-btn')?.addEventListener('click', () => toggleModal('payment-fail-modal', false));
    document.getElementById('pf-retry-btn')?.addEventListener('click', () => {
        toggleModal('payment-fail-modal', false);
        processIssue();
    });
    document.getElementById('payment-problem-btn')?.addEventListener('click', openPaymentProblemModal);
    document.getElementById('pp-cancel-btn')?.addEventListener('click', () => toggleModal('payment-problem-modal', false));
    document.getElementById('pp-send-btn')?.addEventListener('click', sendPaymentTicket);
    document.getElementById('issue-item-search-btn')?.addEventListener('click', removeItemFromFittingBySearch);
    document.getElementById('issue-item-search')?.addEventListener('keypress', e => { if (e.key === 'Enter') removeItemFromFittingBySearch(); });

    document.getElementById('courier-continue-btn')?.addEventListener('click', handleCourierContinue);
    document.getElementById('courier-back-btn')?.addEventListener('click', handleCourierBack);
    document.getElementById('courier-audio-toggle-btn')?.addEventListener('click', toggleCourierAudio);
    document.querySelector('#packages-modal .close-modal-btn')?.addEventListener('click', () => togglePackageModal(false));
    document.getElementById('close-package-modal-btn')?.addEventListener('click', () => togglePackageModal(false));
    document.querySelector('#product-details-modal .close-modal-btn')?.addEventListener('click', () => toggleModal('product-details-modal', false));
    document.getElementById('empty-order-back-btn')?.addEventListener('click', () => {
        toggleModal('empty-order-modal', false);
        showMainScreen();
    });
    document.getElementById('empty-order-package-btn')?.addEventListener('click', () => {
        toggleModal('empty-order-modal', false);
        createPackageOnlyOrder();
    });
    document.getElementById('overlay')?.addEventListener('click', () => {
        const helpMenu = document.getElementById('help-menu');
        if (helpMenu && helpMenu.classList.contains('visible')) toggleModal('help-menu', false);
    });
    setupSuccessScreenRatingStars();
    document.getElementById('ss-skip-rating-btn')?.addEventListener('click', handleRatingSubmit);
    document.getElementById('ss-submit-rating-btn')?.addEventListener('click', handleRatingSubmit);

    // События для сертификатов
    document.getElementById('issue-certificate-btn')?.addEventListener('click', openCertModal);
    document.getElementById('cert-back-btn')?.addEventListener('click', closeCertModal);
    document.getElementById('cert-next-step-1')?.addEventListener('click', goToCertStep2);
    document.getElementById('cert-issue-final-btn')?.addEventListener('click', goToCertStep3);
    document.getElementById('cert-finish-btn')?.addEventListener('click', finishCertProcess);
    
    const certCodeInput = document.getElementById('cert-client-code');
    if (certCodeInput) {
        certCodeInput.addEventListener('input', function(e) {
            this.value = this.value.replace(/\D/g, '').slice(0, 6);
        });
        certCodeInput.addEventListener('keypress', e => { if (e.key === 'Enter') goToCertStep2(); });
    }

    setupItemActionsUI();
    document.addEventListener('scan', handleScanEvent);
}

function setupNavigationWithLoading() {
    const navButtons = [
        { id: 'nav-issue-btn', url: null }, 
        { id: 'nav-reception-btn', url: 'p.html' },
        { id: 'nav-returns-btn', url: 'returns.html' }
    ];
    navButtons.forEach(btnInfo => {
        const btn = document.getElementById(btnInfo.id);
        if(!btn) return;
        btn.onclick = (e) => {
            if (btn.classList.contains('active')) return; 
            if (btnInfo.url) window.location.href = btnInfo.url;
        };
    });
}

function playScannerSound() { 
    if (!canPlaySound()) return;
    if (scannerSound) { scannerSound.currentTime = 0; scannerSound.play().catch(e => {});
    } 
}
function playSuccessSound() { 
    if (!canPlaySound()) return;
    if (successSound) { successSound.currentTime = 0; successSound.play().catch(e => {});
    } 
}
function playErrorSound() { 
    if (!canPlaySound()) return;
    if (errorSound) { errorSound.currentTime = 0; errorSound.play().catch(e => {});
    } 
}

function loadActiveOrders() {
    const userData = getUserData() || {};
    allActiveOrders = userData.activeOrders || [];
}
function saveActiveOrders() {
    let userData = getUserData() || {};
    userData.activeOrders = allActiveOrders;
    saveUserData(userData);
}

function formatCellDisplay(cell) {
    if (cell == null) return 'N/A';
    const cellStr = String(cell);
    if (cellStr === '-') return '-';
    if (cellStr.includes(',')) {
        return cellStr.split(',').map(c => c.trim().replace(/^0+(?=\d)/, '')).join(', ');
    }
    return cellStr.replace(/^0+(?=\d)/, '');
}

function handleScanEvent(e) {
    if (isIssueProcessing) return; // во время оплаты сканы игнорируем
    const code = e.detail.code;
    const preVerificationScreen = document.getElementById('pre-verification-screen');
    const orderViewContainer = document.getElementById('order-view-container');

    if (preVerificationScreen && preVerificationScreen.style.display !== 'none') {
        document.getElementById('pre-verification-code').value = code;
        preVerifyItemByInput();
    } else if (orderViewContainer && orderViewContainer.style.display === 'grid') {
        document.getElementById('issue-item-search').value = code;
        removeItemFromFittingBySearch();
    } else {
         const identifierInput = document.getElementById('order-identifier-input');
         const clientCodeGroup = document.getElementById('client-code-group');
         if (clientCodeGroup.style.display === 'none') {
             identifierInput.value = code.slice(0, 4);
             handleIdentifierInput({ target: identifierInput });
             if (isPhoneNotFound) return;
             if (code.length >= 10) { 
                document.getElementById('client-code').value = code.slice(4, 10);
                checkFindButtonVisibility();
                findOrder();
             }
         } else {
             document.getElementById('client-code').value = code.slice(0, 6);
             checkFindButtonVisibility();
             findOrder();
         }
    }
}

function setPhoneNotFoundState(isError) {
    isPhoneNotFound = isError;
    const input = document.getElementById('order-identifier-input');
    const msg = document.getElementById('phone-not-found-msg');
    if (input) input.classList.toggle('input-error', isError);
    if (msg) msg.style.display = isError ? 'block' : 'none';
}

// Если поля не помещаются на экране — прокручиваем вниз к ним
function scrollToInputs(el) {
    if (el) setTimeout(() => el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 50);
}

function handleIdentifierInput(e) {
    const value = e.target.value;
    const clientCodeGroup = document.getElementById('client-code-group');
    const clientCodeInput = document.getElementById('client-code');

    if (value.length === 4) {
        // С шансом 6% номер "не найден"
        const notFound = Math.random() < PHONE_NOT_FOUND_CHANCE;
        setPhoneNotFoundState(notFound);
        if (notFound) {
            clientCodeGroup.style.display = 'none';
            if (clientCodeInput) clientCodeInput.value = '';
        } else {
            clientCodeGroup.style.display = 'block';
            if (clientCodeInput) clientCodeInput.focus();
            scrollToInputs(document.querySelector('.dynamic-inputs-container'));
        }
    } else {
        setPhoneNotFoundState(false);
        clientCodeGroup.style.display = 'none';
    }
    checkFindButtonVisibility();
}

function checkFindButtonVisibility() {
    const phoneVal = document.getElementById('order-identifier-input').value.trim();
    const codeVal = document.getElementById('client-code').value.trim();
    const btn = document.getElementById('find-order-btn');
    if (phoneVal.length === 4 && codeVal.length === 6 && !isPhoneNotFound) {
        btn.style.display = 'inline-flex';
    } else {
        btn.style.display = 'none';
    }
}

function handleReturnIdentifierInput(e) {
    const value = e.target.value;
    const clientCodeGroup = document.getElementById('issue-return-client-code-group');
    clientCodeGroup.style.display = value.length === 4 ?
    'block' : 'none';
    if (value.length === 4) document.getElementById('issue-return-client-code').focus();
}

function findOrderItem(code) {
    if (!currentOrder) return null;
    return currentOrder.items.find(i => String(i.code) === String(code)) || null;
}

function handleProductCardClick(e) {
    // Идёт оплата — все кнопки на карточках заблокированы
    if (isIssueProcessing) { e.stopPropagation(); return; }

    // Плашка статуса на картинке: Выдать / Отменить (/ Отложить)
    const seg = e.target.closest('.status-seg');
    if (seg) {
        e.stopPropagation();
        if (!seg.disabled) changeItemStatus(seg.dataset.code, seg.dataset.status);
        return;
    }
    // Неотказной товар: на телефоне подсказка по тапу на переключатель
    const lockedPanel = e.target.closest('.status-panel.is-locked');
    if (lockedPanel) {
        e.stopPropagation();
        showLockedPanelTooltip(lockedPanel, 2500);
        return;
    }
    // «Действия с товаром» — меню открывается внутри картинки этой карточки
    const actBtn = e.target.closest('.dc-actions-btn');
    if (actBtn) {
        e.stopPropagation();
        toggleItemMenu(actBtn.dataset.code);
        return;
    }
    // Кнопка в меню: Не могу найти / Получилось найти / Брак / Отменить брак / Добавить фото брака
    const menuBtn = e.target.closest('.dc-menu-btn');
    if (menuBtn) {
        e.stopPropagation();
        closeItemMenus();
        requestItemAction(menuBtn.dataset.code, menuBtn.dataset.act);
        return;
    }
    if (e.target.closest('.dc-hide-btn') || e.target.classList.contains('dc-menu')) {
        e.stopPropagation();
        closeItemMenus();
        return;
    }
    // Иконка возвратности: на телефоне подсказка показывается по тапу
    const ico = e.target.closest('.card-return-icon');
    if (ico) {
        e.stopPropagation();
        showReturnIconTooltip(ico, 2500);
        return;
    }
}

function openProductDetailModal(item) {
    const container = document.getElementById('pd-modal-content');
    
    const paidClass = item.isPaid ? 'success-bg' : 'error-bg';
    const paidText = item.isPaid ? 'Оплачено' : 'Не оплачено';
    const paymentBadge = `<span class="pd-badge ${paidClass}">${paidText}</span>`;
    
    const imageContent = item.isAdult ?
    `<img src="adult.svg" style="width:100%">` : (item.image ? `<img src="${item.image}" style="width:100%; object-fit:contain;">` : '📦');

    let receptionDateStr = item.date ?
    new Date(item.date).toLocaleString('ru-RU', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute:'2-digit' }) : "Неизвестно";
    const cellToDisplay = item.cell ?
    item.cell : currentOrder.cell;
    const returnStatusIcon = item.isReturnable ? 'return.svg' : 'no_return.svg';
    const returnStatusText = (item.isReturnable ? 'Возвратный товар' : 'Невозвратный') + (isNonRefusableItem(item) ? ' · Неотказной' : '');
    const returnStatusClass = item.isReturnable ? 'success-text' : 'error-text';

    container.innerHTML = `
        <div class="pd-layout">
            <div class="pd-image-col"><div class="pd-image-wrapper">${imageContent}</div></div>
            <div class="pd-info-col">
                <div class="pd-header-row"><div class="pd-return-status ${returnStatusClass}"><img src="${returnStatusIcon}">${returnStatusText}</div>${paymentBadge}</div>
                <div class="pd-row"><span class="pd-label">Время приемки:</span><span class="pd-value">${receptionDateStr}</span></div>
              
                <div class="pd-row"><span class="pd-label">Ячейка:</span><span class="pd-value">${formatCellDisplay(cellToDisplay)}</span></div>
                <div class="pd-row"><span class="pd-label">ШК:</span><span class="pd-value" style="font-family: 'Roboto Mono', monospace;">${item.code}</span></div>
                <div class="pd-price-row">${(item.price || 0).toFixed(2)} <span class="byn-icon-css"></span></div>
                <div class="pd-desc-block"><div class="pd-label">Описание:</div><div class="pd-desc-text">${item.name ||
                'Товар без описания'}</div></div>
                <a href="https://www.wildberries.by" target="_blank" class="pd-link-btn">Перейти к товару</a>
            </div>
        </div>`;
    toggleModal('product-details-modal', true);
}

function togglePaymentDetails() {
    const content = document.getElementById('payment-details-content');
    const textSpan = document.getElementById('payment-details-text');
    const icon = document.getElementById('payment-details-icon');
    if (!content || !textSpan) return;
    const isHidden = content.style.display === 'none' || content.style.display === '';
    if (isHidden) { 
        content.style.display = 'flex'; 
        textSpan.textContent = "Свернуть";
        if(icon) { icon.classList.remove('fa-chevron-down');
        icon.classList.add('fa-chevron-up'); }
        updatePaymentDetails();
    } else { 
        content.style.display = 'none'; 
        textSpan.textContent = "Подробнее";
        if(icon) { icon.classList.remove('fa-chevron-up');
        icon.classList.add('fa-chevron-down'); }
    }
}

function handleNextClientClick() {
    if(currentOrder) finishOrderSession(currentOrder.identifier);
    document.getElementById('success-screen').style.display = 'none';
    showMainScreen();
}

function findOrder() {
    if (isFindingOrder) return;
    if (isPhoneNotFound) return;

    const identifier = document.getElementById('order-identifier-input').value.trim();
    const clientCode = document.getElementById('client-code').value.trim();
    if (!/^\d{4}$/.test(identifier) || !/^\d{6}$/.test(clientCode)) {
        showAlert('Введите 4 цифры телефона и 6 цифр кода клиента', true);
        return;
    }

    isFindingOrder = true;
    playScannerSound();

    const orderId = `${identifier}-${clientCode}`;

    // Спиннер перед показом проверки заказа: на случайное время от 0.2 до 1 секунды
    runWithFindingSpinner(() => {
        try {
            const existingOrder = allActiveOrders.find(o => o.identifier === orderId);
            if (existingOrder) {
                switchToOrder(orderId);
            } else {
                processAndFindOrder(orderId);
            }
        } finally {
            // Короткая защита от двойного нажатия (Enter + кнопка / двойной скан)
            setTimeout(() => { isFindingOrder = false; }, 300);
        }
    });
}

// Показывает колесо загрузки на случайное время (200–1000 мс), затем вызывает callback
function runWithFindingSpinner(callback) {
    const spinner = document.getElementById('finding-order-spinner');
    if (!spinner) { callback(); return; }
    spinner.style.display = 'flex';
    const delayMs = 200 + Math.floor(Math.random() * 801);
    setTimeout(() => {
        spinner.style.display = 'none';
        callback();
    }, delayMs);
}

function processAndFindOrder(orderId) {
    const userData = getUserData() || {};
    const codesInActiveOrders = new Set(allActiveOrders.flatMap(o => o.items.map(i => i.code)));
    const codesInReturns = new Set((userData.returnsItems || []).map(i => i.code));
    const availableItems = (userData.receptionItems || []).filter(item =>
        !codesInActiveOrders.has(item.code) && !codesInReturns.has(item.code)
    );
    if (availableItems.length < 1) {
        const modal = document.getElementById('empty-order-modal');
        if (modal) {
            modal.dataset.orderId = orderId;
            toggleModal('empty-order-modal', true);
        }
        return;
    }

    // Товары из "Утилизации" вообще не показываем и не выдаём — только предупреждаем плашкой перед проверкой.
    const usableItems = availableItems.filter(item => !isItemInUtilization(item));
    if (usableItems.length < 1) {
        // Все товары клиента в утилизации — обычное окно "Нет активных заказов" с вариантом "Выдать пакет"
        const modal = document.getElementById('empty-order-modal');
        if (modal) {
            modal.dataset.orderId = orderId;
            toggleModal('empty-order-modal', true);
        }
        return;
    }

    let orderItems, cell, name, type;
    const isCourier = Math.random() < 0.20;
    
    const identifierInput = document.getElementById('order-identifier-input');
    const identifier = identifierInput ? identifierInput.value.trim() : orderId.split('-')[0];
    if (isCourier) {
        type = 'courier';
        let random11 = Math.floor(10000000000 + Math.random() * 90000000000).toString();
        name = `Курьер ID: ${random11}`;
        const availableCells = [...new Set(usableItems.map(i => String(i.cell)))];
        if (availableCells.length === 0) { showAlert('Нет доступных ячеек.', true); return;
        }
        
        // 85% - 1 ячейка, 13% - 2 ячейки, 2% - 3 ячейки
        let maxPossibleCells = Math.min(availableCells.length, 3);
        let numCells = 1; 
        let rand = Math.random();
        if (rand > 0.98) numCells = 3;
        else if (rand > 0.85) numCells = 2;
        numCells = Math.min(numCells, maxPossibleCells);
        const selectedCells = availableCells.sort(() => 0.5 - Math.random()).slice(0, numCells);
        orderItems = availableItems.filter(item => selectedCells.includes(String(item.cell)));
        cell = selectedCells.join(', ');
        if(orderItems.length === 0) { showAlert('Ошибка формирования заказа.', true); return; }
    } else {
        type = 'client';
        const clientCode = document.getElementById('client-code') ? document.getElementById('client-code').value.trim() : '000000';
        name = `+375(••) ••• ${identifier.slice(0, 2)} ${identifier.slice(2, 4)}`;
        const randomItem = usableItems[Math.floor(Math.random() * usableItems.length)];
        cell = String(randomItem.cell);
        orderItems = availableItems.filter(item => String(item.cell) === cell);
    }

    // В заказ идут только товары не из утилизации; если часть товаров в утилизации — запоминаем, чтобы показать плашку
    const hasUtilizedItems = orderItems.some(isItemInUtilization);
    orderItems = orderItems.filter(item => !isItemInUtilization(item));

    setupCurrentOrder(cell, orderItems, orderId, name, type, hasUtilizedItems);
    allActiveOrders.push(currentOrder);
    saveActiveOrders();
    if (window.innerWidth <= 768) {
        renderMobileActiveOrders();
    } else {
        renderActiveOrders();
        switchToOrder(orderId);
    }
}

function setupCurrentOrder(cell, items, identifier, name, type, hasUtilizedItems = false) {
    let paymentScenario = Math.random();
    let globalPaymentStatus = 0; 
    
    if (paymentScenario > 0.90 && paymentScenario <= 0.95) {
        globalPaymentStatus = 1; 
    } else if (paymentScenario > 0.95) {
        globalPaymentStatus = 2; 
    }

    const dbMap = getReceptionDbMap();
    let finalItems = items.map(i => {
        const db = dbMap[i.code] || i;
        const isReturnable = db.isReturnable !== undefined ? !!db.isReturnable : true;
        const isRefusal = db.isRefusal === true; // true в БД = неотказной товар (отказаться нельзя)
        const isAdult = db.isAdult !== undefined ? !!db.isAdult : !!i.isAdult;

        let isPaid = false;
        if (type === 'courier') {
            isPaid = true; 
        } else {
            if (globalPaymentStatus === 0) {
                isPaid = false; // Оплата при получении
            } else if (globalPaymentStatus === 1) {
                isPaid = true; // Оплачено
            } else {
                isPaid = Math.random() < 0.5; // Смешанный вариант
            }
        }

        return {
            ...i, isReturnable: isReturnable, isRefusal: isRefusal, isNonRefusable: isRefusal, isAdult: isAdult, isVerified: false,
            status: STATUS_ISSUE,
            isChecked: true, isFromReturn: i.isFromReturn || false, isDefective: i.isDefective || false,
            isPaid: isPaid, isNoBarcode: i.isNoBarcode || false, isLost: false
        };
    });
    const rawTotal = items.reduce((sum, item) => sum + (item.price || 0), 0);
    let method = "Расчет...";
    // С шансом 5% клиенту доступна частичная выдача (только клиент, и только если в заказе больше одного товара)
    const partialDelivery = type === 'client' && finalItems.length > 1 && Math.random() < PARTIAL_DELIVERY_CHANCE;
    currentOrder = {
        cell, identifier, name, type, isVerified: false, ageVerified: false, partialDelivery: partialDelivery, hasUtilizedItems: !!hasUtilizedItems, items: finalItems,
        packages: { 'майка': 0, 'средний': 0, 'большой': 0 },
        paymentDetails: { method: method, discount: 0, total: rawTotal }
    };
}

function proceedWithOrder(orderId) {
    const order = allActiveOrders.find(o => o.identifier === orderId);
    if(!order) return;
    currentOrder = order;
    // Оплата уже проведена — снова показываем «Спасибо за заказ», пока не нажмут «Следующий клиент»
    if (currentOrder.completed) {
        showCompletedOrder(currentOrder);
        return;
    }
    if (currentOrder.isVerified) { 
        showOrderViewScreen();
    } else { 
        showPreVerificationScreen(); 
    }
    renderActiveOrders();
}

function switchToOrder(orderId) {
    const order = allActiveOrders.find(o => o.identifier === orderId);
    if (!order) return;
    // Окно 18+ перед проверкой не показываем — обычная проверка.
    // Проверка возраста происходит после окончания проверки (плашка "Есть товары 18+").
    proceedWithOrder(orderId);
}

function isNonRefusableItem(item) {
    return !!item && (item.isRefusal === true || item.isNonRefusable === true);
}

// Товар в "Утилизации": лежит в ПВЗ дольше 14 дней (та же логика, что на вкладке "Удалить из ПО"). Такие товары не выдаём.
function isItemInUtilization(dbItem) {
    if (!dbItem || !dbItem.date) return false;
    const t = new Date(dbItem.date).getTime();
    if (isNaN(t)) return false;
    return t < Date.now() - UTILIZATION_DAYS * 24 * 60 * 60 * 1000;
}

// Единая точка смены статуса: isChecked всегда совпадает со статусом "Выдать"
function setItemStatus(item, status) {
    item.status = status;
    item.isChecked = status === STATUS_ISSUE;
    // Брак, который отметили в выдаче, возможен только при статусе «Отказ»
    if (status !== STATUS_REFUSE && item.defectByUser) clearUserDefect(item);
    // Отложенный товар не может быть «Надо найти»
    if (status === STATUS_PENDING && item.notFound) item.status = STATUS_REFUSE; // «Надо найти»: только Выдать / Отменить
}

// Снимает отметку о браке, поставленную в выдаче (брак из приёмки не трогаем)
function clearUserDefect(item) {
    item.isDefective = false;
    delete item.defectByUser;
    delete item.defectiveInfo;
    delete item.defectMarkedAt;
}

// Товар участвует в выборе статуса (не утерян и не неотказной)
function isStatusEditable(item) {
    return !!item && !item.isLost && !isNonRefusableItem(item);
}

// Обновляем характеристики товаров заказа из базы (возвратный, отказной, 18+) — ничего не выдумываем.
function syncOrderWithDb(order = currentOrder) {
    if (!order || !order.items) return;
    const map = getReceptionDbMap();
    // Заказы, сохранённые раньше: товары из утилизации в заказе не нужны, остаётся только предупреждение
    if (order.items.some(i => i.isUtilized || i.status === 'utilized')) {
        order.items = order.items.filter(i => !(i.isUtilized || i.status === 'utilized'));
        order.hasUtilizedItems = true;
    }
    order.items.forEach(i => {
        const db = map[i.code];
        if (db) {
            if (db.isReturnable !== undefined) i.isReturnable = !!db.isReturnable;
            i.isRefusal = db.isRefusal === true;
            i.isNonRefusable = i.isRefusal;
            if (db.isAdult !== undefined) i.isAdult = !!db.isAdult;
        }
        // Старые сохранённые заказы: "выдать без галочки" = отказ
        if (i.status === STATUS_ISSUE && i.isChecked === false) i.status = STATUS_REFUSE;
        if (i.isLost) return;
        if (i.isNonRefusable || i.status === STATUS_PENDING) i.notFound = false;
        if (i.defectByUser && i.status !== STATUS_REFUSE) clearUserDefect(i);
        if (i.status === STATUS_PENDING && !order.partialDelivery) {
            i.status = STATUS_ISSUE; i.isChecked = true;
        } else if (i.isNonRefusable) {
            // Неотказной товар нельзя снять с выдачи: он всегда на "Выдать"
            i.status = STATUS_ISSUE; i.isChecked = true;
        } else {
            i.isChecked = i.status === STATUS_ISSUE;
        }
    });
}

// Товары 18+, которые сейчас идут на выдачу
function getAdultItemsForIssue(order = currentOrder) {
    if (!order) return [];
    return order.items.filter(i => i.isAdult && !i.isLost && i.isChecked && !i.notFound && i.status === 'selected');
}

function orderNeedsAgeCheck(order = currentOrder) {
    if (!order || order.type === 'courier' || order.ageVerified) return false;
    return getAdultItemsForIssue(order).length > 0;
}

// Дата в формате ДД.ММ.ГГГГ: сегодня минус 18 лет
function getAdultBirthDateLimit() {
    const now = new Date();
    const year = now.getFullYear() - 18;
    const month = now.getMonth();
    const lastDay = new Date(year, month + 1, 0).getDate();
    const day = Math.min(now.getDate(), lastDay);
    const dd = String(day).padStart(2, '0');
    const mm = String(month + 1).padStart(2, '0');
    return `${dd}.${mm}.${year}`;
}

// Плашка над карточками: warn (светло-оранжевая) | success (светло-зелёная) | declined / blocked (светло-красная)
const AGE_BANNER_VIEW = {
    warn: {
        icon: 'warning.svg', title: 'Есть товары 18+',
        text: 'Проверьте', link: true, tail: ''
    },
    success: {
        icon: 'success.svg', title: 'Есть товары 18+',
        text: 'Возраст подтвержден — товары можно выдать.', link: false, tail: ''
    },
    declined: {
        icon: 'errorred.svg', title: 'Сняли с выдачи товары 18+',
        text: 'Сообщите об этом клиенту. Если он забыл документы, предложите забрать товары позже.', link: false, tail: ''
    },
    blocked: {
        icon: 'errorred.svg', title: 'Не получится выдать заказ: есть неотказные товары 18+',
        text: 'Если возраст не будет подтверждён, снимите заказ с примерки. Клиент сможет прийти за ним позже с документом.', link: false, tail: ''
    }
};

function getAgeBannerState(order = currentOrder) {
    if (!order || order.type === 'courier' || !order.items) return null;
    if (!order.items.some(i => i.isAdult && !i.isLost)) return null;
    const toIssue = getAdultItemsForIssue(order);
    // Зелёную плашку можно закрыть крестиком (order.ageBannerClosed)
    if (order.ageVerified) return (toIssue.length > 0 && !order.ageBannerClosed) ? 'success' : null;
    if (toIssue.length > 0) return order.ageState === 'blocked' ? 'blocked' : 'warn';
    return order.ageState === 'declined' ? 'declined' : null;
}

function updateAgeBanner() {
    const banner = document.getElementById('age-warning-banner');
    if (banner) {
        // Если после отказа галочку 18+ вернули — старый результат больше не актуален
        if (currentOrder && currentOrder.ageState === 'declined' && getAdultItemsForIssue(currentOrder).length > 0) {
            delete currentOrder.ageState;
        }
        const state = getAgeBannerState();
        if (!state) {
            banner.style.display = 'none';
        } else {
            const view = AGE_BANNER_VIEW[state];
            banner.dataset.state = state === 'declined' || state === 'blocked' ? 'error' : state;
            banner.style.display = 'flex';
            const icon = document.getElementById('age-banner-icon');
            const title = document.getElementById('age-banner-title');
            const text = document.getElementById('age-banner-sub-text');
            const link = document.getElementById('age-docs-link');
            const tail = document.getElementById('age-banner-sub-tail');
            if (icon && icon.getAttribute('src') !== view.icon) icon.setAttribute('src', view.icon);
            if (title) title.textContent = view.title;
            if (text) text.textContent = view.text;
            if (link) link.style.display = view.link ? '' : 'none';
            if (tail) tail.textContent = view.tail;
            if (!view.link) hideFloatingTooltip();
        }
        // Крестик — только когда возраст подтверждён
        const closeBtn = document.getElementById('age-banner-close-btn');
        if (closeBtn) closeBtn.style.display = (getAgeBannerState() === 'success') ? 'flex' : 'none';
    }
    applyIssueAgeLock();
}

// ===== ПЛАВАЮЩАЯ ПОДСКАЗКА (рисуется в <body>, поверх всего) =====
let floatingTooltipEl = null;
let floatingTooltipAnchor = null;
let floatingTooltipTimer = null;

const AGE_DOCS_TOOLTIP_HTML =
    '<span class="tt-title">Документы для подтверждения возраста:</span>' +
    '<ul><li>Паспорт</li><li>Водительские права</li><li>Загранпаспорт</li>' +
    '<li>Военный билет или удостоверение военнослужащего</li></ul>';
const AGE_BLOCK_TOOLTIP_HTML =
    '<span class="tt-title">Выдача товаров недоступна.</span>' +
    '<span class="tt-text">Необходимо проверить документы.</span>';
const NOTFOUND_BLOCK_TOOLTIP_HTML =
    '<span class="tt-title">Выдача товаров недоступна.</span>' +
    '<span class="tt-text">Есть товар «Надо найти» на статусе «Выдать». Найдите его или нажмите «Отменить» — тогда он попадёт в возвраты.</span>';

// Товары «Надо найти», которые всё ещё на статусе «Выдать»: выдать их нельзя, а в возвраты они попадут только после «Отменить»
function getNotFoundBlockingItems(order = currentOrder) {
    if (!order) return [];
    return []; // «Надо найти» больше не блокирует оплату: товар уйдёт в возвраты
}

// Почему кнопка «Выдать» заблокирована: 'age' | 'notfound' | null
function getIssueBlockReason(order = currentOrder) {
    if (!order) return null;
    if (orderNeedsAgeCheck(order)) return 'age';
    if (getNotFoundBlockingItems(order).length > 0) return 'notfound';
    return null;
}

function getFloatingTooltip() {
    if (!floatingTooltipEl) {
        floatingTooltipEl = document.createElement('div');
        floatingTooltipEl.id = 'floating-tooltip';
        floatingTooltipEl.setAttribute('role', 'tooltip');
        document.body.appendChild(floatingTooltipEl);
    }
    return floatingTooltipEl;
}

function hideFloatingTooltip() {
    clearTimeout(floatingTooltipTimer);
    floatingTooltipAnchor = null;
    if (floatingTooltipEl) floatingTooltipEl.classList.remove('visible');
}

function showFloatingTooltip(anchor, html, options = {}) {
    if (!anchor) return;
    const placement = options.placement || 'below';
    const align = options.align || 'start';
    const autoHideMs = options.autoHideMs || 0;
    const tip = getFloatingTooltip();

    clearTimeout(floatingTooltipTimer);
    floatingTooltipAnchor = anchor;
    tip.classList.remove('visible', 'tt-below', 'tt-above', 'tt-right');
    tip.innerHTML = html;
    tip.style.left = '0px';
    tip.style.top = '0px';

    const margin = 8, gap = 10;
    const a = anchor.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;

    // Справа от элемента (если не помещается — обычный вариант снизу)
    if (placement === 'right' && a.right + gap + t.width <= vw - margin) {
        tip.style.left = (a.right + gap) + 'px';
        tip.style.top = Math.max(margin, a.top + a.height / 2 - t.height / 2) + 'px';
        tip.classList.add('tt-right');
        requestAnimationFrame(() => tip.classList.add('visible'));
        if (autoHideMs > 0) floatingTooltipTimer = setTimeout(hideFloatingTooltip, autoHideMs);
        return;
    }

    let place = placement === 'right' ? 'below' : placement;
    if (place === 'below' && a.bottom + gap + t.height > vh - margin && a.top - gap - t.height >= margin) place = 'above';
    else if (place === 'above' && a.top - gap - t.height < margin && a.bottom + gap + t.height <= vh - margin) place = 'below';

    let left = (align === 'center') ? (a.left + a.width / 2 - t.width / 2) : a.left;
    left = Math.max(margin, Math.min(left, vw - t.width - margin));
    const top = (place === 'below') ? (a.bottom + gap) : (a.top - gap - t.height);
    const arrowX = Math.max(14, Math.min(a.left + a.width / 2 - left, t.width - 14));

    tip.style.setProperty('--tt-arrow-x', arrowX + 'px');
    tip.style.left = left + 'px';
    tip.style.top = Math.max(margin, top) + 'px';
    tip.classList.add(place === 'below' ? 'tt-below' : 'tt-above');
    requestAnimationFrame(() => tip.classList.add('visible'));

    if (autoHideMs > 0) floatingTooltipTimer = setTimeout(hideFloatingTooltip, autoHideMs);
}

function applyIssueAgeLock() {
    const btn = document.getElementById('issue-btn');
    if (!btn) return;
    const locked = getIssueBlockReason() !== null;
    btn.classList.toggle('age-blocked', locked);
    if (locked) {
        btn.setAttribute('aria-disabled', 'true');
    } else {
        btn.removeAttribute('aria-disabled');
        if (floatingTooltipAnchor === btn) hideFloatingTooltip();
    }
}

function showIssueBlockedTooltip(autoHideMs = 0) {
    const btn = document.getElementById('issue-btn');
    const reason = getIssueBlockReason();
    if (!btn || !reason) return;
    showFloatingTooltip(btn, reason === 'notfound' ? NOTFOUND_BLOCK_TOOLTIP_HTML : AGE_BLOCK_TOOLTIP_HTML,
        { placement: 'above', align: 'center', autoHideMs });
}

function updateAgeModalButtons() {
    const checkbox = document.getElementById('age-confirm-checkbox');
    const yesBtn = document.getElementById('age-verify-yes-btn');
    const noBtn = document.getElementById('age-verify-no-btn');
    if (!checkbox || !yesBtn || !noBtn) return;
    yesBtn.disabled = !checkbox.checked;
    noBtn.disabled = checkbox.checked;
}

function openAgeModal() {
    if (!currentOrder) return;
    hideFloatingTooltip();
    if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur();
    const dateEl = document.getElementById('age-modal-date');
    if (dateEl) dateEl.textContent = getAdultBirthDateLimit();
    const checkbox = document.getElementById('age-confirm-checkbox');
    if (checkbox) checkbox.checked = false;
    updateAgeModalButtons();
    toggleModal('age-verification-modal', true);
}

function closeAgeModal() {
    toggleModal('age-verification-modal', false);
}

// "Да, выдать товары": возраст подтверждён — плашка становится светло-зелёной
function handleAgeConfirmYes() {
    const checkbox = document.getElementById('age-confirm-checkbox');
    if (!currentOrder || !checkbox || !checkbox.checked) return;
    currentOrder.ageVerified = true;
    delete currentOrder.ageState;
    delete currentOrder.ageBannerClosed;
    closeAgeModal();
    saveActiveOrders();
    renderProductCards();
    updateUIData();
}

function handleAgeConfirmNo() {
    if (!currentOrder) return;
    const order = currentOrder;
    syncOrderWithDb(order);
    const adultItems = getAdultItemsForIssue(order);
    const nonRefusable = adultItems.filter(isNonRefusableItem);

    closeAgeModal();

    if (nonRefusable.length > 0) {
        order.ageState = 'blocked';
    } else {
        adultItems.forEach(i => setItemStatus(i, STATUS_REFUSE));
        order.ageState = 'declined';
    }
    saveActiveOrders();
    renderProductCards();
    updateUIData();
}

function setupAgeVerificationUI() {
    const docsLink = document.getElementById('age-docs-link');
    if (docsLink) {
        const showDocs = () => showFloatingTooltip(docsLink, AGE_DOCS_TOOLTIP_HTML, { placement: 'below', align: 'start' });
        docsLink.addEventListener('mouseenter', showDocs);
        docsLink.addEventListener('focus', showDocs);
        docsLink.addEventListener('mouseleave', hideFloatingTooltip);
        docsLink.addEventListener('blur', hideFloatingTooltip);
        docsLink.addEventListener('click', () => { hideFloatingTooltip(); openAgeModal(); });
        docsLink.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openAgeModal(); }
        });
    }

    const issueBtn = document.getElementById('issue-btn');
    if (issueBtn) {
        issueBtn.addEventListener('mouseenter', () => showIssueBlockedTooltip(0));
        issueBtn.addEventListener('focus', () => showIssueBlockedTooltip(0));
        issueBtn.addEventListener('mouseleave', hideFloatingTooltip);
        issueBtn.addEventListener('blur', hideFloatingTooltip);
    }
    window.addEventListener('scroll', hideFloatingTooltip, true);
    window.addEventListener('resize', hideFloatingTooltip);

    // Крестик на зелёной плашке: просто закрывает плашку (возраст остаётся подтверждённым)
    document.getElementById('age-banner-close-btn')?.addEventListener('click', () => {
        if (!currentOrder || !currentOrder.ageVerified) return;
        currentOrder.ageBannerClosed = true;
        saveActiveOrders();
        updateAgeBanner();
    });

    const closeAgeModalByUser = () => closeAgeModal();
    document.getElementById('age-confirm-checkbox')?.addEventListener('change', updateAgeModalButtons);
    document.getElementById('age-verify-yes-btn')?.addEventListener('click', handleAgeConfirmYes);
    document.getElementById('age-verify-no-btn')?.addEventListener('click', handleAgeConfirmNo);
    document.getElementById('age-modal-close-btn')?.addEventListener('click', closeAgeModalByUser);
    document.getElementById('age-verification-modal')?.addEventListener('click', (e) => {
        if (e.target.id === 'age-verification-modal') closeAgeModalByUser();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        const modal = document.getElementById('age-verification-modal');
        if (modal && modal.classList.contains('visible')) closeAgeModalByUser();
    });
}

async function showPreVerificationScreen() {
    if (!currentOrder) return;
    if (currentOrder.isVerified) { showOrderViewScreen(); return;
    }

    isLostItemsVerificationMode = false;

    document.getElementById('initial-screen-wrapper').style.display = 'none';
    document.getElementById('order-view-container').style.display = 'none';
    document.getElementById('issue-from-return-screen').style.display = 'none';
    document.getElementById('success-screen').style.display = 'none';

    renderPreVerificationContent();
    const pvScreen = document.getElementById('pre-verification-screen');
    pvScreen.style.display = 'flex';
    pvScreen.style.flexDirection = 'column';
    if (currentOrder.type === 'courier') {
        pvScreen.classList.remove('pv-client-mode');
    } else {
        pvScreen.classList.add('pv-client-mode');
    }

    document.getElementById('pre-verification-code').focus();

    if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
    }

    try {
        let cellToSpeak = String(currentOrder.cell);
        const parts = cellToSpeak.split(',');

        for (let i = 0; i < parts.length; i++) {
            const rawPart = parts[i].trim();
            await speakNumber(rawPart);
            if (i < parts.length - 1) {
                 await delay(400);
            }
        }
        await playSoundPromise('goods.mp3');
        const count = currentOrder.items.length;
        await speakNumber(count);

        const hasUnpaid = currentOrder.items.some(i => !i.isPaid);
        if (hasUnpaid) {
             await delay(300);
             await playSoundPromise('payment_on_delivery.mp3');
        }

    } catch (err) {
        console.error("Audio sequence error:", err);
    }
}

function skipAllVerification() {
    if (!currentOrder) return;
    if (isLostItemsVerificationMode) {
        currentOrder.items.forEach(item => {
            if (item.isLost) {
                item.isLost = false;
                item.wasLost = true;
                item.isVerified = true;
           
             }
        });
        isLostItemsVerificationMode = false;
        showAlert("Все утерянные товары найдены!", false);
        saveActiveOrders();
        showOrderViewScreen();
        return;
    }
    
    currentOrder.items.forEach(item => {
        if (!item.isVerified) item.isVerified = true;
    });
    checkAllVerified();
}

function startLostItemsVerification() {
    if (isIssueProcessing) return;
    if (!currentOrder) return;
    isLostItemsVerificationMode = true;
    document.getElementById('order-view-container').style.display = 'none';
    const pvScreen = document.getElementById('pre-verification-screen');
    pvScreen.style.display = 'flex';
    pvScreen.style.flexDirection = 'column';
    renderPreVerificationContent(); 
}

function renderPreVerificationContent(justScannedCode = null) {
    if (!currentOrder) return;
    let itemsToProcess = currentOrder.items;
    const isCourier = currentOrder.type === 'courier';

    const clientLeftHeader = document.getElementById('pv-client-left-header');
    const courierHeaderBlock = document.getElementById('pv-grey-header-block');
    const courierTitle = document.getElementById('pv-courier-title');
    const cellLabel = document.getElementById('pv-cell-label');
    const courierMainStats = document.getElementById('pv-main-stats-courier');

    const courierStatsGrid = document.getElementById('pv-courier-stats');
    const cancelCourierBtn = document.getElementById('cancel-courier-btn');
    const backFromLostBtn = document.getElementById('back-from-lost-btn');

    const videoContainer = document.getElementById('pv-video-container');
    const clientSuccessMsg = document.getElementById('pv-client-success-msg');

    const unpaidWarning = document.getElementById('pv-unpaid-warning');
    const utilBanner = document.getElementById('pv-utilization-banner');
    const skipBtn = document.getElementById('skip-all-verification-btn');
    const pvBottomControls = document.getElementById('pv-bottom-controls-wrapper');

    let verifiedItems, unverifiedItems;
    let totalCount = itemsToProcess.length;
    let verifiedCountTotal = 0;
    if (isLostItemsVerificationMode) {
        const currentlyLost = itemsToProcess.filter(i => i.isLost).length;
        const found = itemsToProcess.filter(i => i.wasLost).length;
        totalCount = currentlyLost + found;
        verifiedCountTotal = found;

        unverifiedItems = itemsToProcess.filter(i => i.isLost);
        verifiedItems = itemsToProcess.filter(i => !i.isLost && i.wasLost);
    } else {
        verifiedItems = itemsToProcess.filter(i => i.isVerified);
        unverifiedItems = itemsToProcess.filter(i => !i.isVerified);
        verifiedCountTotal = itemsToProcess.filter(i => i.isVerified && !i.isLost).length;
    }

    const hasUnpaid = itemsToProcess.some(i => !i.isPaid);

    // Светло-синяя плашка: часть товаров в "Утилизации" — их сейчас нельзя выдать
    if (utilBanner) {
        utilBanner.style.display = (currentOrder.hasUtilizedItems && !isLostItemsVerificationMode) ? 'block' : 'none';
    }

    if(courierHeaderBlock) courierHeaderBlock.style.display = 'block';
    if (isCourier || isLostItemsVerificationMode) {
        if(clientLeftHeader) clientLeftHeader.style.display = 'none';
        
        if(courierTitle) courierTitle.style.display = 'block';
        if(cellLabel) cellLabel.style.display = 'none';

        if(unpaidWarning) unpaidWarning.style.display = 'none';

        if (cancelCourierBtn) cancelCourierBtn.style.display = (!isLostItemsVerificationMode && isCourier) ? 'flex' : 'none';
        if (backFromLostBtn) backFromLostBtn.style.display = isLostItemsVerificationMode ? 'flex' : 'none';
        if (skipBtn) skipBtn.style.display = (!isLostItemsVerificationMode && isCourier) ? 'none' : 'inline-flex';
        if (pvBottomControls) pvBottomControls.style.display = (!isLostItemsVerificationMode && isCourier) ? 'none' : 'flex';
        if (isLostItemsVerificationMode) {
            courierTitle.textContent = `Отсканируйте утерянные товары из ячейки: ${verifiedCountTotal} из ${totalCount}`;
            if(courierStatsGrid) courierStatsGrid.style.display = 'none';
            if(courierMainStats) {
                courierMainStats.style.display = 'none';
            }
        } else {
            courierTitle.textContent = `Отсканируйте товары из ячейки:`;
            if(courierMainStats) courierMainStats.style.display = 'none';
            if(courierStatsGrid) {
                courierStatsGrid.style.display = 'grid';
                document.getElementById('pv-courier-verified-val').textContent = `${verifiedCountTotal} из ${totalCount}`;
                document.getElementById('pv-courier-notfound-val').textContent = currentOrder.items.filter(i => i.isLost).length;
                document.getElementById('pv-courier-damaged-val').textContent = currentOrder.items.filter(i => i.isNoBarcode && i.isVerified).length;
            }
        }

        let hasScanned;
        if (isLostItemsVerificationMode) {
            hasScanned = itemsToProcess.some(i => i.wasLost);
        } else {
            hasScanned = itemsToProcess.some(i => i.isVerified);
        }

        if (hasScanned) {
            if (videoContainer) videoContainer.style.display = 'none';
            if (clientSuccessMsg) clientSuccessMsg.style.display = 'block';
        } else {
            if (videoContainer) videoContainer.style.display = 'flex';
            if (clientSuccessMsg) clientSuccessMsg.style.display = 'none';
        }

    } else { 
        if(clientLeftHeader) clientLeftHeader.style.display = 'block';
        if(courierTitle) courierTitle.style.display = 'none';
        if(cellLabel) cellLabel.style.display = 'block';
        if(courierMainStats) courierMainStats.style.display = 'none';
        if(courierStatsGrid) courierStatsGrid.style.display = 'none';

        if(cancelCourierBtn) cancelCourierBtn.style.display = 'none';
        if(backFromLostBtn) backFromLostBtn.style.display = 'none';

        if (skipBtn) skipBtn.style.display = 'inline-flex';
        if (pvBottomControls) pvBottomControls.style.display = 'flex';

        document.getElementById('pv-verified-count-client').textContent = verifiedCountTotal;
        document.getElementById('pv-total-count-client').textContent = totalCount;
        if (verifiedCountTotal === 0) {
            if(videoContainer) videoContainer.style.display = 'flex';
            if(clientSuccessMsg) clientSuccessMsg.style.display = 'none';
        } else {
            if(videoContainer) videoContainer.style.display = 'none';
            if(clientSuccessMsg) clientSuccessMsg.style.display = 'block';
        }

        if (hasUnpaid) {
            if(unpaidWarning) unpaidWarning.style.display = 'block';
        } else {
            if(unpaidWarning) unpaidWarning.style.display = 'none';
        }
    }

    document.getElementById('pv-cell-display').innerHTML = formatCellDisplay(currentOrder.cell);
    
    const dbMap = getReceptionDbMap();

    const verifiedContainer = document.getElementById('pv-verified-items-list');
    verifiedContainer.style.display = 'flex';
    verifiedContainer.innerHTML = verifiedItems.slice().reverse().map(item => buildPvItemCardHtml(item, {
        state: 'verified',
        extraClass: item.isLost ? ' lost-ultra-red' : '',
        dbItem: dbMap[item.code]
    })).join('');

    const unverifiedContainer = document.getElementById('pv-unverified-items-list');
    unverifiedContainer.innerHTML = unverifiedItems.map(item => {
        let buttonsHtml = '';
        if (isLostItemsVerificationMode) {
            buttonsHtml += `<button class="skip-one-btn" data-action="skip-lost" data-code="${item.code}">Не сканировать</button>`;
        } else {
            if (isCourier && item.isNoBarcode) buttonsHtml += `<button class="skip-one-btn" data-action="skip" data-code="${item.code}">Без ШК</button>`;
            if (isCourier) buttonsHtml += `<button class="skip-one-btn" data-action="notfound" data-code="${item.code}">Не найден</button>`;
            if (!isCourier) buttonsHtml += `<button class="skip-one-btn" data-action="skip" data-code="${item.code}">Не сканировать</button>`;
        }
        return buildPvItemCardHtml(item, {
            state: 'unverified',
            buttonsHtml: buttonsHtml,
            dbItem: dbMap[item.code]
        });
    }).join('');

    unverifiedContainer.querySelectorAll('.skip-one-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const code = e.target.dataset.code; const action = e.target.dataset.action;
            const item = currentOrder.items.find(i => i.code === code);
            if (!item) return;
            if (action === 'skip') item.isVerified = true;
            else if (action === 
            'notfound') { item.isVerified = true; item.isLost = true; } 
            else if (action === 'skip-lost') { item.isLost = false; item.wasLost = true; }
            updatePVState(code);
        });
    });
}

function escapeHtml(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Данные из базы приемки (userData.receptionItems), ключ — ШК товара
function getReceptionDbMap() {
    const userData = getUserData() || {};
    const map = {};
    (userData.receptionItems || []).forEach(i => { map[i.code] = i; });
    return map;
}

function fallbackCopyText(text, onDone) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try { document.execCommand('copy'); onDone(); } catch (err) { console.error('Copy error:', err); }
    document.body.removeChild(ta);
}

function copyTextToClipboard(text, iconEl) {
    if (!text) return;
    const onDone = () => {
        if (!iconEl) return;
        iconEl.classList.add('copied');
        setTimeout(() => iconEl.classList.remove('copied'), 700);
    };
    if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(text).then(onDone).catch(() => fallbackCopyText(text, onDone));
    } else {
        fallbackCopyText(text, onDone);
    }
}

// Карточка товара на экране проверки (левая и правая часть)
function buildPvItemCardHtml(item, options = {}) {
    const { state = 'unverified', extraClass = '', buttonsHtml = '', dbItem = {} } = options;
    const db = dbItem || {};

    const imageContent = item.isAdult
        ? `<img src="adult.svg" style="width:100%;">`
        : (item.image ? `<img src="${item.image}">` : '📦');
    const noBarcodeBadge = (state === 'unverified' && item.isNoBarcode) ? '<div class="no-barcode-badge-pv">Без ШК</div>' : '';
    const moreBtn = !item.isAdult ? `<img src="plus.svg" class="more-details-btn" data-code="${item.code}" title="Подробнее">` : '';
    const blur = item.isAdult ? ' adult-blur-text' : '';

    const code = String(item.code || '');
    const codeGrey = escapeHtml(code.slice(0, 6));
    const codeBlack = escapeHtml(code.slice(6));

    const name = escapeHtml(item.name || 'Товар');
    const size = escapeHtml(item.size || db.size || '—');
    const color = escapeHtml(item.color || db.color || '—');
    const pkg = escapeHtml(item.packageContents || db.packageContents || '—');
    const barcode = String(item.barcode || db.barcode || '');

    const barcodeHtml = barcode
        ? `<span class="pv-barcode-num">${escapeHtml(barcode)}</span><img src="copy.svg" class="pv-copy-btn" data-copy="${escapeHtml(barcode)}" title="Копировать баркод">`
        : `<span class="pv-barcode-num">—</span>`;

    return `
    <div class="pv-item-card ${state}${extraClass}">
        <div class="pv-item-image">
            ${noBarcodeBadge}${imageContent}
            ${moreBtn}
        </div>
        <div class="pv-item-details">
            <div class="pv-code-line">
                <span class="pv-code-digits"><span class="pv-code-grey">${codeGrey}</span><span class="pv-code-black">${codeBlack}</span></span>
                <img src="copy.svg" class="pv-copy-btn" data-copy="${escapeHtml(code)}" title="Копировать ШК">
            </div>
            <div class="pv-name-line${blur}" title="${name}">${name}</div>
            <div class="pv-meta-row${blur}">
                <span>Размер: <b>${size}</b></span>
                <span>Цвет: <b>${color}</b></span>
            </div>
            <div class="pv-package-line${blur}">Комплектация: <b>${pkg}</b></div>
            <div class="pv-barcode-line">Баркод: ${barcodeHtml}</div>
            ${buttonsHtml ? `<div class="pv-card-actions">${buttonsHtml}</div>` : ''}
        </div>
    </div>`;
}

function updatePVState(lastCode = null) { saveActiveOrders(); renderPreVerificationContent(lastCode); checkAllVerified(); }

function preVerifyItemByInput() {
    const now = Date.now();
    if (now - lastVerifyTime < VERIFY_THROTTLE) return; 
    lastVerifyTime = now;

    if (!currentOrder) return;
    const input = document.getElementById('pre-verification-code');
    const code = input.value.trim();
    if (!code) return; 

    // ИЗМЕНЕНО: Проверяем ровно 10 цифр
    if (code.length !== 10) {
        playCustomSound('failScan.mp3');
        showAlert('Штрихкод должен содержать ровно 10 цифр!', true);
        return;
    }

    let itemToVerify = isLostItemsVerificationMode ?
        currentOrder.items.find(item => item.isLost && item.code === code) : 
        currentOrder.items.find(item => !item.isVerified && item.code === code);
    if (!itemToVerify) {
        itemToVerify = isLostItemsVerificationMode ?
            currentOrder.items.find(item => item.isLost) : 
            currentOrder.items.find(item => !item.isVerified);
    }

    if (itemToVerify) { 
        if (isLostItemsVerificationMode) { 
            itemToVerify.isLost = false;
            itemToVerify.wasLost = true; 
        } else {
            itemToVerify.isVerified = true;
        }

        playCustomSound('successScan.mp3'); 
        input.value = ''; 
        input.focus(); 
        
        const video = document.getElementById('pv-video-container');
        const successMsg = document.getElementById('pv-client-success-msg');
        if (video) video.style.display = 'none';
        if (successMsg) successMsg.style.display = 'block';
        
        updatePVState(code);
    } else { 
        playCustomSound('failScan.mp3'); 
        showAlert('Все товары уже проверены!', true);
    }
}

function checkAllVerified() {
    if (!currentOrder) return;
    if (isLostItemsVerificationMode) {
        if (currentOrder.items.filter(i => i.isLost).length === 0) {
            isLostItemsVerificationMode = false;
            showAlert("Все утерянные товары найдены!", false); showOrderViewScreen();
        } return;
    }
    if (currentOrder.items.every(item => item.isVerified)) {
        currentOrder.isVerified = true;
        saveActiveOrders();
        const lostCount = currentOrder.items.filter(i => i.isLost).length;
        if (currentOrder.type === 'courier' && lostCount > 0) {
            if (lostCount === currentOrder.items.length) {
                // Утеряны ВСЕ товары
                toggleModal('courier-all-lost-modal', true);
            } else {
                // Утеряна только часть товаров
                document.getElementById('courier-some-lost-title').textContent = `Товары не найдены: ${lostCount}`;
                renderCourierLostItemsList();
                toggleModal('courier-lost-alert-modal', true);
            }
            playCustomSound('please.mp3', true);
        } else {
            playOrderReadySounds(currentOrder);
            setTimeout(() => showOrderViewScreen(), 500);
        }
    }
}

// После проверки: please.mp3, а если клиенту доступна частичная выдача — следом partial_delivery.mp3
async function playOrderReadySounds(order) {
    try {
        await playSoundAndWait('please.mp3');
        if (order && order.partialDelivery) await playSoundAndWait('partial_delivery.mp3');
    } catch (err) {
        console.error('Audio sequence error:', err);
    }
}

function renderCourierLostItemsList() {
    const list = document.getElementById('courier-lost-items-list');
    list.innerHTML = '';
    const lostItems = currentOrder.items.filter(i => i.isLost);
    
    lostItems.forEach(item => {
        const codeStr = String(item.code);
        const part1 = codeStr.length >= 5 ? codeStr.slice(0, 5) : codeStr;
        const part2 = codeStr.length > 5 ? codeStr.slice(5) : '';
        const randomBarcode = Math.floor(1000000000 + Math.random() * 9000000000).toString(); 
        
        const imageContent = item.isAdult ? 'adult.svg' : (item.image || 'https://placehold.co/100/png?text=Box');
     
         
        const div = document.createElement('div');
        div.className = 'lost-item-card-new';
        div.innerHTML = `
            <img src="${imageContent}" class="lost-item-img-new">
            <div class="lost-item-info-new">
                <div class="lost-item-name">${item.name || 'Товар'}</div>
              
                <div class="lost-item-cell">Ячейка: ${formatCellDisplay(item.cell || 
                currentOrder.cell)}</div>
                <div class="lost-item-code">ШК: <span class="gray-part">${part1}</span> <span class="black-part">${part2}</span></div>
                <div class="lost-item-attr">Размер: One Size, Цвет: Не указан</div>
                <div class="lost-item-barcode">Баркод: ${randomBarcode}</div>
                <button 
class="lost-item-btn-new" data-code="${item.code}">ШК поврежден</button>
            </div>
        
        `;
        list.appendChild(div);
    });

    list.querySelectorAll('.lost-item-btn-new').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const code = e.target.dataset.code;
            const item = currentOrder.items.find(i => String(i.code) === String(code));
            if (item) {
                item.isLost = false;
                item.wasLost = 
 
               true;
                item.isVerified = true;
                item.isNoBarcode = true;
                saveActiveOrders();
                
                const 
newLostCount = currentOrder.items.filter(i => i.isLost).length;
           
                 if (newLostCount === 0) {
                    toggleModal('courier-lost-alert-modal', false);
                    showOrderViewScreen();
                } else {
     
               document.getElementById('courier-some-lost-title').textContent = `Товары не найдены: ${newLostCount}`;
       
                     renderCourierLostItemsList();
                }
            }
        });
    });
}

function showOrderViewScreen() {
    syncOrderWithDb(currentOrder);
    document.getElementById('pre-verification-screen').style.display = 'none';
    document.getElementById('initial-screen-wrapper').style.display = 'none';
    document.getElementById('issue-from-return-screen').style.display = 'none';
    document.getElementById('success-screen').style.display = 'none';
    document.getElementById('order-view-container').style.display = 'grid'; 
    
    const isPackageOnly = currentOrder.items.length === 0;

    if (isPackageOnly) {
        document.getElementById('order-products-right-panel').style.display = 'none';
        if(document.getElementById('remove-from-fit-btn')) document.getElementById('remove-from-fit-btn').style.display = 'none';
        document.getElementById('order-view-container').style.gridTemplateColumns = '1fr';
        document.getElementById('order-info-left-panel').style.maxWidth = '500px';
        document.getElementById('order-info-left-panel').style.margin = '0 auto';
    } else {
        document.getElementById('order-products-right-panel').style.display = 'flex';
        if(document.getElementById('remove-from-fit-btn')) document.getElementById('remove-from-fit-btn').style.display = 'block';
        document.getElementById('order-view-container').style.gridTemplateColumns = '240px 1fr';
        document.getElementById('order-info-left-panel').style.maxWidth = 'none';
        document.getElementById('order-info-left-panel').style.margin = '0';
    }

    renderProductCards(); 
    updateUIData();
}

const STATUS_LABELS = { selected: 'Выдать', returned: 'Отменить', pending: 'Отложить' };

function getOrderStatusList() {
    return (currentOrder && currentOrder.partialDelivery)
        ? [STATUS_ISSUE, STATUS_REFUSE, STATUS_PENDING]
        : [STATUS_ISSUE, STATUS_REFUSE];
}

function getCardClass(item) {
    let cls = 'product-card vertical';
    if (item.status === STATUS_REFUSE) cls += ' returned-item';
    else if (item.status === STATUS_PENDING) cls += ' pending-item';
    if (item.notFound) cls += ' notfound-item';
    if (openMenuCode !== null && String(item.code) === openMenuCode) cls += ' menu-open';
    return cls;
}

function buildStatusPanelHtml(item) {
    const statuses = getOrderStatusList().filter(x => !(item.notFound && x === STATUS_PENDING));
    const locked = isNonRefusableItem(item);
    const idx = Math.max(0, statuses.indexOf(item.status));
    const segs = statuses.map(st =>
        `<button type="button" class="status-seg${st === item.status ? ' active' : ''}" data-status="${st}" data-code="${item.code}"${locked ? ' disabled' : ''}>${STATUS_LABELS[st]}</button>`
    ).join('');
    return `<div class="status-panel${locked ? ' is-locked' : ''}" data-state="${item.status}" style="--seg-count:${statuses.length}; --seg-index:${idx};"><span class="status-thumb"></span>${segs}</div>`;
}

function buildStatusBadgeHtml(item) {
    if (item.status === STATUS_REFUSE) return `<div class="return-status-badge">Отказ</div>`;
    if (item.status === STATUS_PENDING) return `<div class="return-status-badge pending-badge">Отложен</div>`;
    return '';
}

function buildRibbonHtml(item) {
    if (item.isDefective) return `<div class="rc-defect-ribbon"><span>${'БРАК '.repeat(40)}</span></div>`;
    if (item.notFound) return `<div class="rc-defect-ribbon rc-notfound-ribbon"><span>${'НАДО НАЙТИ · '.repeat(20)}</span></div>`;
    return '';
}

// Форма о браке заполнена? (так же, как в «Возвратах»)
function isDefectFormFilled(item) {
    const di = item && item.defectiveInfo;
    if (!di || typeof di !== 'object') return false;
    if (di.filled === true) return true;
    if (di.filled === false) return false;
    return !!(di.reason && di.comment && di.reason !== '—');
}

function getItemActions(item) {
    if (!item || item.isLost) return [];
    if (isNonRefusableItem(item)) return [];          // неотказной товар: действий нет
    if (item.status === STATUS_PENDING) return [];    // отложенный товар: действий нет
    const acts = [];
    if (item.notFound) acts.push({ act: 'found', label: 'Получилось найти', cls: 'dc-green' });
    else acts.push({ act: 'notfound', label: 'Не могу найти', cls: 'dc-red' });

    if (item.status === STATUS_REFUSE) {
        if (item.isDefective) {
            acts.push({ act: 'unbrak', label: 'Отменить брак', cls: '' });
            acts.push({ act: 'brakform', label: isDefectFormFilled(item) ? 'Изменить форму' : 'Добавить фото брака', cls: '' });
        } else if (!item.notFound) {
            acts.push({ act: 'brak', label: 'Брак', cls: 'dc-red' });
        }
    }
    return acts;
}

function buildActionsHtml(item) {
    const acts = getItemActions(item);
    if (acts.length === 0) return '';
    const open = openMenuCode !== null && openMenuCode === String(item.code);
    const btns = acts.map(a =>
        `<button type="button" class="dc-menu-btn ${a.cls}" data-act="${a.act}" data-code="${item.code}">${a.label}</button>`
    ).join('');
    return `
        <button type="button" class="dc-actions-btn" data-code="${item.code}">
            <img src="vertical_dots.svg" alt="" draggable="false">
            <span>Действия с товаром</span>
        </button>
        <div class="dc-menu${open ? ' open' : ''}" data-code="${item.code}">${btns}</div>
        <button type="button" class="dc-hide-btn"><img src="close.svg" alt="" draggable="false"><span>Скрыть</span></button>`;
}

function findCardElement(code) {
    const container = document.getElementById('product-cards');
    if (!container) return null;
    return Array.from(container.children).find(c => c.dataset.code === String(code)) || null;
}

// Обновляет карточку на месте (без пересборки), чтобы бегунок плавно «скакал» между статусами
function updateCardDom(code) {
    if (!currentOrder) return;
    const item = currentOrder.items.find(i => String(i.code) === String(code));
    const card = findCardElement(code);
    if (!item || !card) return;

    card.className = getCardClass(item);

    const wrap = card.querySelector('.status-panel-wrap');
    const panel = wrap ? wrap.querySelector('.status-panel') : null;
    const statuses = getOrderStatusList().filter(x => !(item.notFound && x === STATUS_PENDING));
    if (panel && panel.querySelector('.status-thumb') && panel.querySelectorAll('.status-seg').length === statuses.length) {
        panel.dataset.state = item.status;
        panel.style.setProperty('--seg-index', Math.max(0, statuses.indexOf(item.status)));
        panel.querySelectorAll('.status-seg').forEach(b => b.classList.toggle('active', b.dataset.status === item.status));
    } else if (wrap) {
        wrap.innerHTML = buildStatusPanelHtml(item);
    }

    const badgeSlot = card.querySelector('.v-badge-slot');
    if (badgeSlot) badgeSlot.innerHTML = buildStatusBadgeHtml(item);
    const ribbonSlot = card.querySelector('.v-ribbon-slot');
    if (ribbonSlot) ribbonSlot.innerHTML = buildRibbonHtml(item);
    const actionsSlot = card.querySelector('.v-actions-slot');
    if (actionsSlot) actionsSlot.innerHTML = buildActionsHtml(item);
}

// ----- меню «Действия с товаром» -----
function closeItemMenus() {
    if (openMenuCode === null) return;
    openMenuCode = null;
    document.querySelectorAll('#product-cards .dc-menu.open').forEach(m => m.classList.remove('open'));
    document.querySelectorAll('#product-cards .product-card.menu-open').forEach(c => c.classList.remove('menu-open'));
}

function toggleItemMenu(code) {
    if (isIssueProcessing) return;
    const card = findCardElement(code);
    if (!card) return;
    const menu = card.querySelector('.dc-menu');
    if (!menu) return;
    const wasOpen = menu.classList.contains('open');
    closeItemMenus();                                    // одновременно открыто только одно меню
    if (!wasOpen) {
        menu.classList.add('open');
        card.classList.add('menu-open');
        openMenuCode = String(code);
    }
}

// ----- подтверждение действия -----
const ITEM_ACTION_CONFIRM = {
    notfound: { title: 'Не можете найти товар?', ok: 'Да, не могу найти', okClass: 'age-btn-solid-red' },
    found:    { title: 'Получилось найти товар?', text: 'Отметка «Надо найти» будет снята.', ok: 'Получилось найти', okClass: 'age-btn-green' },
    brak:     { title: 'Отметить товар как брак?', text: 'На картинке появится лента «Брак». Фото и причину можно добавить кнопкой «Добавить фото брака».', ok: 'Да, это брак', okClass: 'age-btn-solid-red' },
    unbrak:   { title: 'Отменить отметку о браке?', text: 'Лента «Брак» исчезнет, заполненная форма о браке будет удалена.', ok: 'Отменить брак', okClass: 'age-btn-solid-red' }
};
let pendingItemAction = null;

function requestItemAction(code, act) {
    if (isIssueProcessing || !currentOrder) return;
    const item = findOrderItem(code);
    if (!item) return;
    if (act === 'brakform') { openItemDefectModal(item); return; }
    const cfg = ITEM_ACTION_CONFIRM[act];
    if (!cfg) return;

    let text = cfg.text || '';
    if (act === 'notfound') {
        text = item.status === STATUS_REFUSE
            ? 'Товар получит отметку «Надо найти». Если его не найдут до оплаты, он попадёт в возвраты.'
            : 'Товар получит отметку «Надо найти». Если его не найдут до оплаты, он не будет выдан и попадёт в возвраты.';
        if (item.isDefective && item.defectByUser) text += ' Отметка о браке будет снята.';
    }

    pendingItemAction = { code: String(item.code), act };
    const titleEl = document.getElementById('item-confirm-title');
    const textEl = document.getElementById('item-confirm-text');
    const okBtn = document.getElementById('item-confirm-ok-btn');
    if (titleEl) titleEl.textContent = cfg.title;
    if (textEl) textEl.textContent = text;
    if (okBtn) { okBtn.textContent = cfg.ok; okBtn.className = 'age-btn ' + cfg.okClass; }
    toggleModal('item-confirm-modal', true);
}

function cancelItemAction() {
    pendingItemAction = null;
    toggleModal('item-confirm-modal', false);
}

function confirmItemAction() {
    const p = pendingItemAction;
    pendingItemAction = null;
    toggleModal('item-confirm-modal', false);
    if (!p || isIssueProcessing) return;
    const item = findOrderItem(p.code);
    if (item) applyItemAction(item, p.act);
}

function applyItemAction(item, act) {
    if (act === 'notfound') {
        if (isNonRefusableItem(item) || item.status === STATUS_PENDING) return;
        item.notFound = true;
        if (item.defectByUser) clearUserDefect(item);   // потерянный товар не может быть бракованным
    } else if (act === 'found') {
        item.notFound = false;
    } else if (act === 'brak') {
        if (item.status !== STATUS_REFUSE || item.notFound) return;   // брак — только у отменённого товара
        item.isDefective = true;
        item.defectByUser = true;
        item.defectMarkedAt = new Date().toISOString();
        item.defectiveInfo = { filled: false, reason: '—', comment: '—', photos: '—' };
    } else if (act === 'unbrak') {
        clearUserDefect(item);
    } else {
        return;
    }
    saveActiveOrders();
    updateCardDom(item.code);
    updateUIData();
}

// ----- подсказка на иконке возвратности (серая плашка) -----
function getReturnIconTooltipText(item) {
    return item.isReturnable ? 'Возвратный товар' : 'Возврат из дома только по заявке';
}

function showReturnIconTooltip(icon, autoHideMs = 0) {
    if (!icon) return;
    const item = findOrderItem(icon.dataset.code);
    if (!item || isNonRefusableItem(item)) return;   // у неотказного товара на иконке подсказки нет
    showFloatingTooltip(icon, '<span class="tt-text">' + getReturnIconTooltipText(item) + '</span>',
        { placement: 'right', autoHideMs });
}

// Плашка под переключателем «Выдать / Отказ» у неотказного товара
function showLockedPanelTooltip(panel, autoHideMs = 0) {
    showFloatingTooltip(panel, '<span class="tt-text">Неотказной товар</span>',
        { placement: 'below', align: 'center', autoHideMs });
}

// ----- форма о браке (как в «Возвратах») -----
const DEFECT_MAX_PHOTOS = 4;
const DEFECT_CLOUD_NAME = 'gj7aiofx';          // Cloudinary — те же данные, что в register.js и returns.js
const DEFECT_UPLOAD_PRESET = 'wb_pvz_photos';
const DEFECT_REASONS = [
    'Биологические пятна', 'Вещи из разных комплектов', 'Дефект ткани', 'Дефект швов',
    'Деформация/Вмятины', 'Дыры', 'Загрязнения', 'Залито', 'Запайка',
    'Испорчено грызунами', 'Косметические пятна', 'Маркер/ручка', 'Недокомплект',
    'Некачественная фурнитура', 'Неполный набор', 'Отклонения в размерах',
    'Отсутствие аксессуара/декора', 'Отсутствие русскоязычной маркировки',
    'Перекос и натяжение', 'Подмена', 'Порез', 'Потёртости/царапины', 'Пыль/грязь',
    'Разнопарка', 'Разрежение ткани', 'Разрыв строчки в ткани', 'Разрыв шва',
    'Следы разметки', 'Упаковка - неотъемлемая часть товара, нарушена',
    'Химические пятна', 'Цвет и структура', 'Другое'
];
const itemDefect = { item: null, photos: [], saving: false };   // photos: [{file?, url?, previewUrl}]

function defectPhotoUrls(item) {
    const p = item && item.defectiveInfo && item.defectiveInfo.photos;
    return (Array.isArray(p) ? p : []).filter(x => typeof x === 'string' && /^(https?:|blob:|data:)/.test(x));
}

function releaseDefectPhotos() {
    itemDefect.photos.forEach(p => { if (p && p.file && p.previewUrl) { try { URL.revokeObjectURL(p.previewUrl); } catch (e) { /* не критично */ } } });
    itemDefect.photos = [];
}

function openItemDefectModal(item) {
    itemDefect.item = item;
    itemDefect.saving = false;
    releaseDefectPhotos();

    const select = document.getElementById('rt-defect-reason');
    const other = document.getElementById('rt-defect-reason-other');
    const comment = document.getElementById('rt-defect-comment');
    const title = document.getElementById('rt-defect-title');
    const filled = isDefectFormFilled(item);
    if (select) {
        select.innerHTML = '<option value="">Выберите причину</option>' +
            DEFECT_REASONS.map(r => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join('');
    }
    if (other) { other.style.display = 'none'; other.value = ''; }
    if (comment) comment.value = '';
    if (title) title.textContent = filled ? 'Изменить форму о браке' : 'Заполните форму о браке';

    // если форма уже заполнялась — подставляем причину, комментарий и сохранённые фото
    const di = item.defectiveInfo;
    if (filled && di && select) {
        if (di.reason && DEFECT_REASONS.includes(di.reason)) {
            select.value = di.reason;
        } else if (di.reason) {
            select.value = 'Другое';
            if (other) { other.style.display = 'block'; other.value = di.reason; }
        }
        if (comment && di.comment) comment.value = di.comment;
        defectPhotoUrls(item).slice(0, DEFECT_MAX_PHOTOS).forEach(u => itemDefect.photos.push({ url: u, previewUrl: u }));
    }

    renderDefectPhotoGrid();
    toggleModal('rt-defect-modal', true);
}

function onDefectPhotoSelect(e) {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    if (files.some(f => !/^image\/(png|jpe?g)$/i.test(f.type))) { showAlert('Допустимы только png/jpg/jpeg', true); return; }
    if (itemDefect.photos.length + files.length > DEFECT_MAX_PHOTOS) { showAlert('Максимум ' + DEFECT_MAX_PHOTOS + ' фото', true); return; }
    files.forEach(file => itemDefect.photos.push({ file: file, previewUrl: URL.createObjectURL(file) }));
    renderDefectPhotoGrid();
}

function removeDefectPhoto(index) {
    const p = itemDefect.photos[index];
    if (!p) return;
    if (p.file && p.previewUrl) { try { URL.revokeObjectURL(p.previewUrl); } catch (e) { /* не критично */ } }
    itemDefect.photos.splice(index, 1);
    renderDefectPhotoGrid();
}

function renderDefectPhotoGrid() {
    for (let i = 0; i < DEFECT_MAX_PHOTOS; i++) {
        const slot = document.getElementById('rt-p-slot-' + i);
        if (!slot) continue;
        slot.innerHTML = '';
        const photo = itemDefect.photos[i];
        if (photo) {
            const img = document.createElement('img');
            img.src = photo.previewUrl;
            img.alt = '';
            img.onclick = () => {
                const full = document.getElementById('rt-full-image');
                if (full) { full.src = photo.previewUrl; toggleModal('rt-image-viewer', true); }
            };
            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'rt-photo-del';
            del.innerHTML = '<i class="fas fa-times"></i>';
            del.onclick = ev => { ev.stopPropagation(); removeDefectPhoto(i); };
            slot.appendChild(img);
            slot.appendChild(del);
            slot.classList.add('filled');
        } else {
            slot.classList.remove('filled');
        }
    }
    const addBtn = document.getElementById('rt-add-photo-btn');
    if (addBtn) addBtn.style.visibility = itemDefect.photos.length >= DEFECT_MAX_PHOTOS ? 'hidden' : 'visible';
}

// Загрузка фото в Cloudinary (как в returns.js): в базу уходят ссылки. Если хоть одно фото не загрузилось — форма не сохраняется.
async function uploadDefectPhotos(list) {
    return Promise.all(list.map(entry => {
        if (entry.url) return Promise.resolve(entry.url);
        const formData = new FormData();
        formData.append('file', entry.file);
        formData.append('upload_preset', DEFECT_UPLOAD_PRESET);
        const ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), 30000) : null;
        return fetch(`https://api.cloudinary.com/v1_1/${DEFECT_CLOUD_NAME}/image/upload`, {
            method: 'POST', body: formData, signal: ctrl ? ctrl.signal : undefined
        })
        .then(res => res.json())
        .then(data => {
            if (timer) clearTimeout(timer);
            if (data && data.secure_url) return data.secure_url;
            console.error('Cloudinary Error:', data && data.error);
            throw new Error('Ошибка сервиса изображений');
        })
        .catch(e => { if (timer) clearTimeout(timer); throw e; });
    }));
}

async function saveItemDefectForm() {
    const item = itemDefect.item;
    if (!item) { showAlert('Товар не выбран', true); return; }
    if (itemDefect.saving) return;

    let reason = document.getElementById('rt-defect-reason').value;
    if (!reason) { showAlert('Выберите причину', true); return; }
    if (reason === 'Другое') {
        const otherVal = document.getElementById('rt-defect-reason-other').value.trim();
        if (!otherVal) { showAlert('Укажите причину', true); return; }
        reason = otherVal;
    }
    if (itemDefect.photos.length < DEFECT_MAX_PHOTOS) { showAlert('Необходимо ' + DEFECT_MAX_PHOTOS + ' фотографии', true); return; }
    const commentVal = document.getElementById('rt-defect-comment').value.trim();
    if (!commentVal) { showAlert('Добавьте комментарий к браку (обязательно)', true); return; }

    const btn = document.getElementById('rt-defect-save-btn');
    itemDefect.saving = true;
    if (btn) { btn.classList.add('loading-spinner-inside'); btn.disabled = true; }
    try {
        let photoUrls;
        try {
            photoUrls = await uploadDefectPhotos(itemDefect.photos);
        } catch (uploadErr) {
            console.error(uploadErr);
            showAlert('Не удалось загрузить фото — сервис изображений недоступен. Форма о браке не сохранена, попробуйте ещё раз', true);
            return;
        }
        item.isDefective = true;
        item.defectByUser = true;
        item.notFound = false;
        item.defectiveInfo = { filled: true, reason: reason, comment: commentVal, photos: photoUrls, filledAt: new Date().toISOString() };
        saveActiveOrders();
        toggleModal('rt-defect-modal', false);
        playSuccessSound();
        itemDefect.item = null;
        releaseDefectPhotos();
        updateCardDom(item.code);
        updateUIData();
    } catch (e) {
        console.error(e);
        showAlert('Не удалось сохранить форму. Попробуйте ещё раз', true);
    } finally {
        itemDefect.saving = false;
        if (btn) { btn.classList.remove('loading-spinner-inside'); btn.disabled = false; }
    }
}

// Все слушатели «Действий с товаром»: подтверждение, форма брака, подсказка на иконке
function setupItemActionsUI() {
    document.getElementById('item-confirm-ok-btn')?.addEventListener('click', confirmItemAction);
    document.getElementById('item-confirm-cancel-btn')?.addEventListener('click', cancelItemAction);
    document.getElementById('item-confirm-close-btn')?.addEventListener('click', cancelItemAction);
    document.getElementById('item-confirm-modal')?.addEventListener('click', (e) => {
        if (e.target.id === 'item-confirm-modal') cancelItemAction();
    });

    document.getElementById('rt-defect-save-btn')?.addEventListener('click', saveItemDefectForm);
    document.getElementById('rt-add-photo-btn')?.addEventListener('click', () => { document.getElementById('rt-photo-input')?.click(); });
    document.getElementById('rt-photo-input')?.addEventListener('change', onDefectPhotoSelect);
    document.getElementById('rt-defect-reason')?.addEventListener('change', (e) => {
        const other = document.getElementById('rt-defect-reason-other');
        if (other) other.style.display = e.target.value === 'Другое' ? 'block' : 'none';
    });

    const grid = document.getElementById('product-cards');
    if (grid) {
        grid.addEventListener('mouseover', (e) => {
            const ico = e.target.closest('.card-return-icon');
            if (ico) showReturnIconTooltip(ico);
            const panel = e.target.closest('.status-panel.is-locked');
            if (panel) showLockedPanelTooltip(panel);
        });
        grid.addEventListener('mouseout', (e) => {
            const el = e.target.closest('.card-return-icon, .status-panel.is-locked');
            if (!el) return;
            if (e.relatedTarget && el.contains(e.relatedTarget)) return;
            hideFloatingTooltip();
        });
    }
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        closeItemMenus();
        const m = document.getElementById('item-confirm-modal');
        if (m && m.classList.contains('visible')) cancelItemAction();
    });
}

function renderProductCards() {
    if (!currentOrder) return;
    syncOrderWithDb(currentOrder); // возвратный / неотказной / 18+ / утилизация — всегда из базы
    const container = document.getElementById('product-cards');
    if (!container) return;
    container.innerHTML = '';
    openMenuCode = null;
    const isCourier = currentOrder.type === 'courier';
    
    currentOrder.items.forEach(item => {
        if (item.isLost) return;
        
        const imageContent = item.isAdult ? `<img src="adult.svg" style="width:100%; height:100%;">` : (item.image ? `<img src="${item.image}" style="width:100%; height:100%; object-fit:contain;">` : '<span style="font-size:3rem">📦</span>');
        
        let paymentBadge = '';
        if (!isCourier) {
            paymentBadge = item.isPaid ? `<span class="payment-badge paid">Оплачено</span>` : `<span class="payment-badge unpaid">Не оплачено</span>`;
        }

        let codeStr = String(item.code);
        let codeDisplay = codeStr;
       
        if (codeStr.length >= 4) {
            codeDisplay = codeStr.slice(0, -4) + '<b>' + codeStr.slice(-4) + '</b>';
        }
        
        const codeDisplayFinal = item.isAdult ? `<span class="adult-blur-text">${codeDisplay}</span>` : codeDisplay;
        const nameClass = item.isAdult ? 'v-name-row adult-blur-text' : 'v-name-row';
        const returnIconSrc = item.isReturnable ? 'return.svg' : 'no_return.svg';

        const card = document.createElement('div'); 
        card.className = getCardClass(item);
        card.dataset.code = item.code; 
        
        card.innerHTML = `
            <div class="vertical-img-container">
                 ${imageContent}
                 <div class="v-ribbon-slot">${buildRibbonHtml(item)}</div>
                 <div class="status-panel-wrap">${buildStatusPanelHtml(item)}</div>
                 ${!item.isAdult ? `<img src="plus.svg" class="more-details-btn" data-code="${item.code}" title="Подробнее">` : ''}
                 <div class="v-overlay-top-left">
                     <img src="${returnIconSrc}" class="card-return-icon" data-code="${item.code}" alt="">
                 </div>
                 <div class="v-overlay-top-right">
                    ${paymentBadge}
                    <div class="v-badge-slot">${buildStatusBadgeHtml(item)}</div>
                 </div>
                 <div class="v-actions-slot">${buildActionsHtml(item)}</div>
            </div>
            <div class="vertical-info">
                 <div class="v-code-row">${codeDisplayFinal}</div>
                 <div class="${nameClass}">${item.name || 'Товар'}</div>
                 <div class="v-price-row">
                    <img src="wallet.svg" class="wallet-icon-small">
                    ${(item.price || 0).toFixed(2)} <span class="byn-icon-css"></span>
                 </div>
            </div>
        `;
        container.appendChild(card);
    });
}

function updateRecommendedPackages() {
    const container = document.getElementById('recommended-pkg-container');
    if (!container || !currentOrder) return;
    
    // Показывать рекомендацию ТОЛЬКО для курьера и если есть товары
    if (currentOrder.type !== 'courier' || currentOrder.items.length === 0) {
        container.style.display = 'none';
        return;
    }

    const itemsCount = currentOrder.items.filter(i => i.status === 'selected' && !i.isLost).length;
    if (itemsCount === 0) {
        container.style.display = 'none';
        return;
    }

    // Расчет количества
    let pkgCount = 1;
    if (itemsCount >= 1 && itemsCount <= 3) {
        pkgCount = 1;
    } else if (itemsCount >= 4 && itemsCount <= 5) {
        pkgCount = 2;
    } else if (itemsCount >= 6 && itemsCount <= 8) {
        pkgCount = 3;
    } else {
        pkgCount = Math.ceil(itemsCount / 3);
    }

    // Рандомизация типа пакета в зависимости от кол-ва товаров
    let pkgType = 'Пакет-майка';
    const rand = Math.random();
    
    if (itemsCount <= 3) {
        pkgType = rand > 0.8 ?
'Пакет средний' : 'Пакет-майка';
    } else if (itemsCount <= 6) {
        if (rand > 0.7) pkgType = 'Пакет большой';
        else if (rand > 0.3) pkgType = 'Пакет средний';
        else pkgType = 'Пакет-майка';
    } else {
        pkgType = rand > 0.6 ?
'Пакет большой' : 'Пакет средний';
    }

    const recText = `${pkgType} — ${pkgCount} шт.`;
    container.innerHTML = `
        <div class="recommended-pkg-banner">
            <i class="fas fa-info-circle" style="font-size: 1.4rem;"></i>
            <div>
                <div style="font-weight: bold; margin-bottom: 2px;">Рекомендуемое количество пакетов для выдачи:</div>
                <div style="font-size: 1.1rem; color: #000; font-weight: bold;">${recText}</div>
            </div>
   
         </div>
    `;
    container.style.display = 'block';
}

function updateUIData() {
    if (!currentOrder) return;
    updatePaymentProblemUI();
    const itemsToShow = currentOrder.items.filter(i => !i.isLost);
    const checkedItems = itemsToShow.filter(i => i.isChecked && !i.notFound && i.status === 'selected');
    const totalPackages = Object.values(currentOrder.packages || {}).reduce((sum, count) => sum + count, 0);
    const checkedUnpaidItems = itemsToShow.filter(i => !i.isPaid && i.isChecked && !i.notFound && i.status === 'selected');
    const totalSum = checkedUnpaidItems.reduce((sum, item) => sum + (item.price || 0), 0);
    let finalSum = totalSum - (currentOrder.paymentDetails.discount || 0);
    if (finalSum < 0 || checkedUnpaidItems.length === 0) finalSum = 0; 

    updateRecommendedPackages();
    updateAgeBanner();

    const scrollArea = document.getElementById('order-info-scroll-area');
    if (scrollArea) {
        let isPaymentDetailsOpen = false;
        const oldContent = document.getElementById('payment-details-content');
        if (oldContent && oldContent.style.display === 'flex') {
            isPaymentDetailsOpen = true;
        }

        let html = '';
        if (currentOrder.type === 'courier') {
            const courierIdMatch = currentOrder.name.match(/ID: (\d+)/);
            const courierId = courierIdMatch ? courierIdMatch[1] : '12345678901';
            
            html += `
                <div class="courier-layout">
                    <div class="ol-label-black">ID курьера</div>
                    <div class="ol-val-bold">${courierId}</div>

                    <div class="order-gray-block text-right">
        
                        <div class="ol-label-small">Ячейка</div>
                        <div class="cell-medium">${formatCellDisplay(currentOrder.cell)}</div>
                    </div>

                    <div class="ol-label-black">Товаров</div>
         
                
                    <div class="ol-val-bold" style="font-size: 1.6rem;">${checkedItems.length} из ${itemsToShow.length}</div>
            `;
            const lostCount = currentOrder.items.filter(i => i.isLost).length;
            if (lostCount > 0) {
                html += `<div id="lost-items-trigger" class="lost-trigger-left">Просканировать утерянные (${lostCount})</div>`;
            }
            html += `</div>`;
        } else {
            const identifier = currentOrder.identifier.split('-')[0] || '0000';
            const last4 = identifier.slice(-4).padStart(4, '0');

            const selectedItems = itemsToShow.filter(i => i.status === 'selected');
            const allPaid = selectedItems.every(i => i.isPaid);
            const nonePaid = selectedItems.every(i => !i.isPaid);
            let methodText = "";
            if (allPaid) methodText = "Сразу";
            else if (nonePaid) methodText = "Оплата при получении";
            else methodText = "Сразу, При получении";
            html += `
                <div class="client-layout">
                    <div class="ol-label-black">Клиент</div>
                    <div class="ol-phone">
                        <span style="color: var(--text-secondary-color)">+375 (••) ••• </span><span style="color: #000; letter-spacing: -1px;">${last4.slice(0,2)} ${last4.slice(2)}</span>
     
                    </div>

                    <div class="order-gray-block text-right">
                        <div class="ol-label-small">Ячейка</div>
                        <div class="cell-large-thin">${formatCellDisplay(currentOrder.cell)}</div>
        
                     </div>

                    <div class="ol-label-black">Товаров</div>
                    <div class="ol-val-bold" style="font-size: 1.6rem;">${checkedItems.length} из ${itemsToShow.length}</div>
                    
    
                    <hr class="full-hr">

  
                    <div class="package-block">
                        <button id="add-package-btn" class="dashed-add-btn"><i class="fas fa-plus"></i></button>
                        <div class="package-info-right">
       
                             
                            <div class="ol-label-black">Пакетов</div>
                            <div class="ol-val-bold" style="font-size: 1.6rem;">${totalPackages}</div>
                   
                     </div>
                    </div>

                    <hr class="full-hr">

   
                     <div class="payment-block">
                        <div class="ol-label-gray">К оплате</div>
   
                        <div class="payment-total">
                            <img src="wallet.svg" alt="wallet" 
                            class="wallet-icon-purple">
                   
                         <span class="price-val-purple">${finalSum.toFixed(2)} <span class="byn-icon-css"></span></span>
                        </div>

                        <div id="payment-details-toggle-btn" class="details-toggle-right">
                   
                   
                      <span id="payment-details-text">${isPaymentDetailsOpen ?
                         'Свернуть' : 'Подробнее'}</span>
                            <i id="payment-details-icon" class="fas fa-chevron-${isPaymentDetailsOpen ? 'up' : 'down'}"></i>
                        </div>

                        <div class="payment-details-content" id="payment-details-content" style="display: ${isPaymentDetailsOpen ? 
'flex' : 'none'};">
       
                             <div class="payment-detail-row">
                                <span>Тип оплаты</span>
                            
    <span id="payment-details-method">${methodText}</span>
            
                             </div>
                            <hr style="border: 0; border-top: 1px solid var(--border-color); margin: 5px 0;">
                 
                            <div class="payment-detail-row">
                  
                                <span>Сумма</span>
                                <span id="payment-details-total">${totalSum.toFixed(2)} <span class="byn-icon-css"></span></span>
   
                            </div>
                       
                             <div class="payment-detail-row">
                      
                                <span>Скидка</span>
                                <span id="payment-details-discount">${(currentOrder.paymentDetails.discount||0).toFixed(2)} <span class="byn-icon-css"></span></span>
                           
                            
 </div>
                            <hr style="border: 0;
border-top: 1px solid var(--border-color); margin: 5px 0;">
                            <div class="payment-detail-row" style="font-weight: bold;">
                                <span>Итого</span>
                               

                                 <span id="payment-details-final">${finalSum.toFixed(2)} <span class="byn-icon-css"></span></span>
                            </div>
                        </div>
            
                    </div>
            `;
            
            const lostCount = currentOrder.items.filter(i => i.isLost).length;
            if (lostCount > 0) {
                html += `<div id="lost-items-trigger" class="lost-trigger-right">Просканировать утерянные (${lostCount})</div>`;
            }
 
            
            html += `</div>`;
       
         }

        scrollArea.innerHTML = html;

        // Перепривязка событий для динамических элементов
        const pkgBtn = document.getElementById('add-package-btn');
        if (pkgBtn) pkgBtn.addEventListener('click', () => togglePackageModal(true));
        const toggleBtn = document.getElementById('payment-details-toggle-btn');
        if (toggleBtn) toggleBtn.addEventListener('click', togglePaymentDetails);

        const lostTrigger = document.getElementById('lost-items-trigger');
        if (lostTrigger) lostTrigger.addEventListener('click', startLostItemsVerification);
}

    const issueBtn = document.getElementById('issue-btn');
    if (issueBtn) {
        // Все товары на статусе «Отказ» — кнопка целиком красная, текст белый: «Провести отказ»
        const countedItems = currentOrder.items.filter(i => !i.isLost);
        const allRefused = countedItems.length > 0 && countedItems.every(i => i.status === STATUS_REFUSE || i.notFound);
        issueBtn.classList.toggle('refuse-all', allRefused);
        if (allRefused) {
            issueBtn.textContent = "Провести отказ";
            const hasLostRefuse = currentOrder.type === 'courier' && currentOrder.items.some(i => i.isLost);
            issueBtn.disabled = hasLostRefuse;
            issueBtn.style.opacity = hasLostRefuse ? '0.5' : '1';
            issueBtn.style.cursor = hasLostRefuse ? 'not-allowed' : 'pointer';
        } else if (currentOrder.type === 'courier') {
            issueBtn.textContent = "Выдать";
            const hasLost = currentOrder.items.some(i => i.isLost);
            if (hasLost) {
                issueBtn.disabled = true;
                issueBtn.style.opacity = '0.5';
                issueBtn.style.cursor = 'not-allowed';
            } else {
                issueBtn.disabled = false;
                issueBtn.style.opacity = '1';
                issueBtn.style.cursor = 'pointer';
            }
        } else {
            const hasUnpaidSelected = checkedItems.some(i => !i.isPaid);
            if (currentOrder.items.length === 0) {
                issueBtn.textContent = "Выдать";
            } else {
                issueBtn.textContent = hasUnpaidSelected ?
"Оплатить и выдать" : "Выдать";
            }
            issueBtn.disabled = false;
            issueBtn.style.opacity = '1';
            issueBtn.style.cursor = 'pointer';
        }
    }

    applyIssueAgeLock();

    const removeBtn = document.getElementById('remove-from-fit-btn');
    if (removeBtn) {
        removeBtn.disabled = checkedItems.length === 0;
    }

    updateBulkButtons();
    updatePartialDeliveryUI();
}

function updatePaymentDetails() {
    if (!currentOrder || currentOrder.type === 'courier') return;
    const itemsToShow = currentOrder.items.filter(i => !i.isLost);
    const selectedItems = itemsToShow.filter(i => i.status === 'selected');
    const checkedUnpaidItems = selectedItems.filter(i => !i.isPaid && i.isChecked && !i.notFound);
    const totalSum = checkedUnpaidItems.reduce((sum, item) => sum + (item.price || 0), 0);
    const discount = checkedUnpaidItems.length > 0 ?
    (currentOrder.paymentDetails.discount || 0) : 0;
    let final = totalSum - discount;
    if(final < 0) final = 0;
    const allPaid = selectedItems.every(i => i.isPaid);
    const nonePaid = selectedItems.every(i => !i.isPaid);
    let methodText = "";
    if (allPaid) {
        methodText = "Сразу";
    } else if (nonePaid) {
        methodText = "Оплата при получении";
    } else {
        methodText = "Сразу, При получении";
    }

    const elMethod = document.getElementById('payment-details-method');
    const elTotal = document.getElementById('payment-details-total');
    const elDiscount = document.getElementById('payment-details-discount');
    const elFinal = document.getElementById('payment-details-final');
    if(elMethod) elMethod.textContent = methodText;
    if(elTotal) elTotal.innerHTML = `${totalSum.toFixed(2)} <span class="byn-icon-css"></span>`;
    if(elDiscount) elDiscount.innerHTML = `${discount.toFixed(2)} <span class="byn-icon-css"></span>`;
    if(elFinal) elFinal.innerHTML = `${final.toFixed(2)} <span class="byn-icon-css"></span>`;
}

// Смена статуса одного товара по нажатию на панель в карточке
function changeItemStatus(code, newStatus) {
    if (!currentOrder || isIssueProcessing) return;
    const item = currentOrder.items.find(i => String(i.code) === String(code));
    if (!isStatusEditable(item)) return;
    if (newStatus === STATUS_PENDING && !currentOrder.partialDelivery) return;
    if (!STATUS_SOUNDS[newStatus] || item.status === newStatus) return;

    setItemStatus(item, newStatus);
    playStatusSound(newStatus);
    saveActiveOrders();
    updateCardDom(item.code);
    updateUIData();
}

// Кнопки "Выдать все" / "Отменить все" (/ "Отложить все" при частичной выдаче).
// Неотказные товары и товары из утилизации в этом не участвуют.
function bulkSetStatus(status) {
    if (!currentOrder || isIssueProcessing) return;
    if (status === STATUS_PENDING && !currentOrder.partialDelivery) return;
    if (!STATUS_SOUNDS[status]) return;
    const targets = currentOrder.items.filter(isStatusEditable);
    if (targets.length === 0) return;

    let changed = false;
    targets.forEach(i => {
        if (i.status !== status) { setItemStatus(i, status); changed = true; }
    });
    if (!changed) return;

    playStatusSound(status);
    saveActiveOrders();
    targets.forEach(i => updateCardDom(i.code));
    updateUIData();
}

// Подсвечиваем (светло-фиолетовым) кнопку, если у ВСЕХ товаров один и тот же статус. Если статусы разные — ничего не подсвечено.
function updateBulkButtons() {
    const wrap = document.getElementById('bulk-status-buttons');
    if (!wrap) return;
    const targets = currentOrder ? currentOrder.items.filter(isStatusEditable) : [];
    const pendingBtn = document.getElementById('bulk-pending-btn');
    if (pendingBtn) pendingBtn.style.display = (currentOrder && currentOrder.partialDelivery) ? '' : 'none';

    let uniform = null;
    if (targets.length > 0 && targets.every(i => i.status === targets[0].status)) uniform = targets[0].status;

    wrap.querySelectorAll('.bulk-status-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.bulk === uniform);
        btn.disabled = targets.length === 0;
    });
}

// Плашка "Частичная выдача" над полем ввода + подпись поля ввода
function updatePartialDeliveryUI() {
    const banner = document.getElementById('partial-delivery-banner');
    const isPartial = !!(currentOrder && currentOrder.partialDelivery && currentOrder.items.length > 0);
    if (banner) banner.style.display = isPartial ? 'flex' : 'none';
    const input = document.getElementById('issue-item-search');
    if (input) input.placeholder = isPartial ? 'Отсканируйте товар для смены статуса' : 'Отсканируйте товар для отказа';
}

// "Снять с примерки" — это НЕ отказ. Товар просто остаётся в базе и ещё полежит.
function markSelectedForReturn() {
    if (!currentOrder || currentOrder.items.length === 0 || isIssueProcessing) return;
    toggleModal('fit-remove-modal', true);
}

function closeFitRemoveModal() {
    toggleModal('fit-remove-modal', false);
}

// Снять с примерки весь заказ: все товары остаются в базе (receptionItems)
function removeWholeOrderFromFitting() {
    if (!currentOrder) return;
    const order = currentOrder;
    closeFitRemoveModal();
    finishOrderSession(order.identifier);
    showMainScreen();
    playCustomSound('take_to_cell.mp3', true);   // замените файл на свой звук
}

// Следующий статус при сканировании: Выдать -> Отказ -> Отложить (только при частичной выдаче) -> Выдать
function getNextScanStatus(item) {
    if (item.status === STATUS_ISSUE) return STATUS_REFUSE;
    if (item.status === STATUS_REFUSE) return (currentOrder && currentOrder.partialDelivery && !item.notFound) ? STATUS_PENDING : STATUS_ISSUE;
    if (item.status === STATUS_PENDING) return STATUS_ISSUE;
    return null;
}

function removeItemFromFittingBySearch() {
    if (!currentOrder || isIssueProcessing) return;
    const input = document.getElementById('issue-item-search');
    const code = input.value.trim();
    if (code.length !== 10) return; // 10 цифр
    const items = currentOrder.items;

    // 1) товар с таким ШК есть в заказе; 2) этот ШК уже сканировали раньше — берём тот же товар;
    // 3) иначе первый товар "Выдать", от которого можно отказаться
    let item = items.find(i => String(i.code) === code && !i.isLost);
    let isNewBinding = false;
    if (!item && currentOrder.scanBindings && currentOrder.scanBindings[code]) {
        item = items.find(i => String(i.code) === String(currentOrder.scanBindings[code]) && !i.isLost);
    }
    if (!item) {
        item = items.find(i => i.status === STATUS_ISSUE && isStatusEditable(i));
        isNewBinding = !!item;
    }

    if (!item) {
        showAlert('В заказе нет доступных товаров для смены статуса.', true);
        playErrorSound();
    } else if (isNonRefusableItem(item)) {
        showAlert('Это неотказной товар. Отказ невозможен.', true);
        playErrorSound();
    } else {
        const nextStatus = getNextScanStatus(item);
        if (isNewBinding) {
            currentOrder.scanBindings = currentOrder.scanBindings || {};
            currentOrder.scanBindings[code] = item.code;
        }
        setItemStatus(item, nextStatus);
        playStatusSound(nextStatus);

        // Первый скан (в отказ): товар поднимается в начало списка
        if (nextStatus === STATUS_REFUSE) {
            const idx = items.indexOf(item);
            if (idx > 0) { items.splice(idx, 1); items.unshift(item); }
        }
        saveActiveOrders();
        renderProductCards();
        updateUIData();
    }
    input.value = '';
    input.focus();
}

function togglePackageModal(show) {
    const modal = document.getElementById('packages-modal');
    if (!modal) return;
    if (show && isIssueProcessing) return; // во время оплаты пакеты менять нельзя
    if (show) { renderPackageModal(); toggleModal('packages-modal', true); } 
    else toggleModal('packages-modal', false);
}

function renderPackageModal() {
    const container = document.getElementById('package-modal-body');
    if (!currentOrder || !currentOrder.packages) return;
    const packages = [
        { key: 'майка', name: 'Пакет-майка', price: '0.00', img: '1.png' },
        { key: 'средний', name: 'Пакет средний', price: '0.00', img: '23.png' },
        { key: 'большой', name: 'Пакет большой', price: '0.00', img: '23.png', isLarge: true }
    ];
    container.innerHTML = `<div class="package-list-container"></div>`;
    const listDiv = container.querySelector('.package-list-container');

    packages.forEach(pkg => {
        const count = currentOrder.packages[pkg.key] || 0;
        const row = document.createElement('div');
        row.className = 'package-list-item';
        const imgClass = pkg.isLarge ? 'pkg-img-wrapper large' : 'pkg-img-wrapper';
        
        row.innerHTML = `
            <div class="${imgClass}">
         
                <img src="${pkg.img}" alt="${pkg.name}">
            </div>
            <div class="pkg-name">
                <div style="font-weight:500;">${pkg.name}</div>
                <div style="font-size:0.9rem; color:grey;">${pkg.price} <span class="byn-icon-css"></span></div>
            </div>
        
            <div class="pkg-controls">
    
                <button class="pkg-btn minus" data-key="${pkg.key}">-</button>
                <div class="pkg-count" style="font-weight:bold; width:20px; text-align:center;">${count}</div>
                <button class="pkg-btn plus" data-key="${pkg.key}">+</button>
            </div>
        `;
        listDiv.appendChild(row);
    });

    listDiv.querySelectorAll('.pkg-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const key = e.target.dataset.key;
            const isPlus = e.target.classList.contains('plus');
            let currentVal = currentOrder.packages[key] || 0;
            if (isPlus) currentVal++; else if (currentVal > 0) currentVal--;
            currentOrder.packages[key] = currentVal;
     
             saveActiveOrders(); updateUIData(); renderPackageModal();
        });
    });
}

function handleIssueClick() {
    const btn = document.getElementById('issue-btn');
    if (isIssueProcessing || btn.classList.contains('loading-spinner-inside') || !currentOrder) return;
    if (getIssueBlockReason()) {
        // Выдача заблокирована (нет подтверждения возраста / есть «Надо найти» на статусе «Выдать»).
        // На тач-экранах показываем подсказку по тапу
        showIssueBlockedTooltip(2500);
        return;
    }
    if (currentOrder.type === 'courier') {
        const courierCode = Math.floor(100000 + Math.random() * 900000).toString();
        document.querySelector('.courier-code-display').textContent = courierCode;
        document.getElementById('courier-modal-title').textContent = 'Сообщите код курьеру';
        
        document.getElementById('courier-modal-body').style.display = 'block';
        document.getElementById('courier-modal-loader').style.display = 'none';
        
        updateCourierAudioButtonUI(false);
        
        toggleModal('courier-code-modal', true);
        playSoundPromise('tell_code_to_courier.mp3');
        return;
    }
    processIssue();
}

function toggleCourierAudio() {
    const codeText = document.querySelector('.courier-code-display').textContent;
    if (isCourierSpeaking) {
        stopCourierAudio();
    } else {
        speakCourierCode(codeText);
    }
}

function updateCourierAudioButtonUI(isSpeaking) {
    const btn = document.getElementById('courier-audio-toggle-btn');
    if (!btn) return;
    if (isSpeaking) {
        btn.innerHTML = '<i class="fas fa-stop"></i> Стоп';
        btn.classList.add('red-outline-btn');
    } else {
        btn.innerHTML = '<i class="fas fa-play"></i> Озвучить';
        btn.classList.remove('red-outline-btn');
    }
}

function speakCourierCode(code) {
    if (!('speechSynthesis' in window)) return;
    stopCourierAudio(); 
    isCourierSpeaking = true;
    updateCourierAudioButtonUI(true);

    const digits = code.split('');
    let delay = 0;

    digits.forEach((digit, index) => {
        const id = setTimeout(() => {
            if (!isCourierSpeaking) return; 
            const utterance = new SpeechSynthesisUtterance(digit);
            utterance.lang = 'ru-RU';
            utterance.rate = 1.0; 
            window.speechSynthesis.speak(utterance);
        
            
            if (index === digits.length - 1) {
                 const resetId = setTimeout(() => {
                     isCourierSpeaking = false;
                     updateCourierAudioButtonUI(false);
    
         
                     courierSpeechTimeouts = [];
                 }, 1200); 
                 courierSpeechTimeouts.push(resetId);
            }
        }, delay);
        courierSpeechTimeouts.push(id);
    
        delay += 1000; 
    });
}

function stopCourierAudio() {
    courierSpeechTimeouts.forEach(id => clearTimeout(id));
    courierSpeechTimeouts = [];
    window.speechSynthesis.cancel();
    isCourierSpeaking = false;
    updateCourierAudioButtonUI(false);
}

function handleCourierBack() {
    stopCourierAudio();
    toggleModal('courier-code-modal', false);
}

function handleCourierContinue() {
    stopCourierAudio();
    document.getElementById('courier-modal-title').textContent = 'Обработка данных';
    document.getElementById('courier-modal-body').style.display = 'none';
    document.getElementById('courier-modal-loader').style.display = 'flex';
    
    setTimeout(() => {
        toggleModal('courier-code-modal', false);
        processIssue(true); 
    }, 3000);
}

// Блокировка (или разблокировка) всех действий с товарами и пакетами на время оплаты.
// Модальных окон нет — только крутится спиннер на кнопке, остальное заблокировано.
function setOrderLocked(locked) {
    isIssueProcessing = locked;
    const view = document.getElementById('order-view-container');
    if (view) view.classList.toggle('order-locked', locked);
    if (locked) {
        closeItemMenus();
        hideFloatingTooltip();
        if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur();
    }
    const search = document.getElementById('issue-item-search');
    if (search) search.readOnly = locked;
}

function processIssue(isCourier = false) {
    const btn = document.getElementById('issue-btn');
    if (!btn || isIssueProcessing) return;
    setOrderLocked(true);
    btn.classList.add('loading-spinner-inside');
    setTimeout(() => {
        btn.classList.remove('loading-spinner-inside');
        try {
            const amount = isCourier ? 0 : getUnpaidAmount();
            if (amount > 0 && isPaymentFailing()) {
                handlePaymentFail(amount);
                return;
            }
            finalizeIssue();
        } finally {
            setOrderLocked(false);
        }
    }, 1500);
}

// ----- неудачная оплата и тикет «Проблема с оплатой» -----
const PAYMENT_FAIL_CHANCE = 0.15;   // разовый сбой: повтор может пройти
const UNPAYABLE_CHANCE = 0.02;      // заказ, который не оплачивается вообще

function isPaymentFailing() {
    // решаем один раз на заказ и запоминаем
    if (currentOrder.unpayable === undefined) {
        currentOrder.unpayable = Math.random() < UNPAYABLE_CHANCE;
        saveActiveOrders();
    }
    return currentOrder.unpayable || Math.random() < PAYMENT_FAIL_CHANCE;
}

// Полная сумма всех неоплаченных товаров, которые сейчас выдаются
function getUnpaidAmount() {
    if (!currentOrder) return 0;
    return currentOrder.items
        .filter(i => i.status === STATUS_ISSUE && !i.notFound && !i.isLost && !i.isPaid)
        .reduce((sum, i) => sum + (i.price || 0), 0);
}

function handlePaymentFail(amount) {
    currentOrder.paymentFailed = true;
    delete currentOrder.paymentTicketSent;
    saveActiveOrders();
    updatePaymentProblemUI();
    const sum = document.getElementById('pf-amount');
    if (sum) sum.innerHTML = `${amount.toFixed(2)} <span class="byn-icon-css"></span>`;
    playCustomSound('failScan.mp3', true);
    toggleModal('payment-fail-modal', true);
}

// Кнопка под «Выдать» появляется после неудачной оплаты
function updatePaymentProblemUI() {
    const btn = document.getElementById('payment-problem-btn');
    if (!btn) return;
    const show = !!(currentOrder && currentOrder.type !== 'courier' && currentOrder.paymentFailed);
    btn.style.display = show ? 'block' : 'none';
    if (!show) return;
    btn.disabled = !!currentOrder.paymentTicketSent;
    btn.textContent = currentOrder.paymentTicketSent ? 'Тикет отправлен' : 'Проблема с оплатой';
}

function openPaymentProblemModal() {
    if (!currentOrder || isIssueProcessing) return;
    const text = document.getElementById('pp-text');
    text.value = '';
    text.classList.remove('pp-invalid');
    toggleModal('payment-problem-modal', true);
}

function sendPaymentTicket() {
    if (!currentOrder) return;
    const field = document.getElementById('pp-text');
    const text = field.value.trim();
    if (!text) {
        field.classList.add('pp-invalid');
        showAlert('Опишите, в чем проблема', true);
        field.focus();
        return;
    }
    const userData = getUserData() || {};
    userData.paymentTickets = userData.paymentTickets || [];
    userData.paymentTickets.unshift({
        orderId: currentOrder.identifier,
        cell: currentOrder.cell,
        amount: getUnpaidAmount(),
        text: text,
        date: new Date().toISOString()
    });
    currentOrder.paymentTicketSent = true;
    userData.activeOrders = allActiveOrders;
    saveUserData(userData);
    toggleModal('payment-problem-modal', false);
    updatePaymentProblemUI();
}

function finalizeIssue() {
    if (!currentOrder) return;
    if (currentOrder.completed) { showCompletedOrder(currentOrder); return; } // уже проведено — второй раз не проводим
    let userData = getUserData() || {};
    const issuedItems = currentOrder.items.filter(i => i.status === STATUS_ISSUE && !i.notFound && !i.isLost);
    const returnedItems = currentOrder.items.filter(i => (i.status === STATUS_REFUSE || i.notFound) && !i.isLost);
    // Отложенные товары остаются в ПВЗ (клиент заберёт позже), товары из утилизации не трогаем
    const pendingItems = currentOrder.items.filter(i => i.status === STATUS_PENDING && !i.isLost);
    const issuedCodes = new Set(issuedItems.map(i => i.code));

    if (issuedItems.length > 0) {
        userData.receptionItems = (userData.receptionItems || []).filter(item => !issuedCodes.has(item.code));
        if (!userData.issuedHistory) userData.issuedHistory = [];
        const historyEntry = {
            id: currentOrder.identifier,
            date: new Date().toISOString(),
            cell: currentOrder.cell,
            items: issuedItems
        };
        userData.issuedHistory.unshift(historyEntry);
    }
    
    // Отменённые товары (в т.ч. «Надо найти» и брак) уходят в возвраты. Форма о браке (если заполнена) уходит вместе с товаром.
    if (returnedItems.length > 0) {
        if (!userData.returnsItems) userData.returnsItems = [];
        returnedItems.forEach(retItem => {
            if (!userData.returnsItems.some(existing => existing.code === retItem.code)) {
                userData.returnsItems.unshift({ ...retItem, acceptedAt: retItem.acceptedAt || retItem.date, confirmed: false, date: new Date().toISOString() });
            }
        });
    }

    // Запоминаем, что оплата проведена: экран «Спасибо за заказ» сохраняется, пока не нажмут «Следующий клиент»
    currentOrder.completed = {
        at: new Date().toISOString(),
        issued: issuedItems.length,
        returned: returnedItems.length,
        pending: pendingItems.length
    };
    userData.activeOrders = allActiveOrders;
    saveUserData(userData);
    showSuccessScreen(issuedItems, returnedItems, pendingItems);
}

// Показать сохранённый экран «Спасибо за заказ» для уже проведённого заказа (без звука)
function showCompletedOrder(order) {
    if (!order) return;
    currentOrder = order;
    const items = order.items || [];
    const issued = items.filter(i => i.status === STATUS_ISSUE && !i.notFound && !i.isLost);
    const returned = items.filter(i => (i.status === STATUS_REFUSE || i.notFound) && !i.isLost);
    const pending = items.filter(i => i.status === STATUS_PENDING && !i.isLost);
    showSuccessScreen(issued, returned, pending, true);
    renderActiveOrders();
}

function restoreCompletedOrderIfAny() {
    const done = allActiveOrders.find(o => o && o.completed);
    if (!done) return false;
    showCompletedOrder(done);
    return true;
}

function showMainScreen() {
    currentOrder = null;
    isLostItemsVerificationMode = false;
    document.getElementById('order-view-container').style.display = 'none';
    document.getElementById('pre-verification-screen').style.display = 'none';
    document.getElementById('issue-from-return-screen').style.display = 'none';
    document.getElementById('success-screen').style.display = 'none';
    
    document.getElementById('initial-screen-wrapper').style.display = 'flex';
    if (window.innerWidth <= 768) {
        initMobileIssueUI();
    }

    const orderInput = document.getElementById('order-identifier-input');
    if (orderInput) {
        orderInput.value = '';
        orderInput.focus();
    }
    
    document.getElementById('client-code').value = '';
    document.getElementById('client-code-group').style.display = 'none';
    setPhoneNotFoundState(false);
    checkFindButtonVisibility();
    renderActiveOrders();
}

function showIssueFromReturnScreen() {
    document.getElementById('initial-screen-wrapper').style.display = 'none';
    document.getElementById('order-view-container').style.display = 'none';
    document.getElementById('pre-verification-screen').style.display = 'none';
    document.getElementById('success-screen').style.display = 'none';
    document.getElementById('issue-from-return-screen').style.display = 'block';
    
    document.getElementById('issue-return-identifier-input').value = '';
    document.getElementById('issue-return-client-code').value = '';
    document.getElementById('issue-return-client-code-group').style.display = 'none';
    document.getElementById('restore-cells-list').innerHTML = '<div class="empty-state-text">Введите данные слева и нажмите "Найти", чтобы увидеть доступные ячейки.</div>';
    document.getElementById('issue-return-identifier-input').focus();
}

function showSuccessScreen(issuedItems, returnedItems, pendingItems = [], silent = false) {
    if (!currentOrder) return;
    document.getElementById('order-view-container').style.display = 'none';
    ['pre-verification-screen', 'initial-screen-wrapper', 'issue-from-return-screen'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = 'none';
    });
    if (currentOrder.type === 'courier') {
        document.getElementById('ss-client-name').textContent = currentOrder.name; 
        if (!silent) playCustomSound('order_delivered_rate_courier.mp3');
    } else {
        const lastFourDigits = currentOrder.identifier.split('-')[0];
        const clientName = `+375(••) ••• ${lastFourDigits.slice(0, 2)} ${lastFourDigits.slice(2, 4)}`;
        document.getElementById('ss-client-name').textContent = clientName;
        if (!silent) playCustomSound('Thanks.mp3');
    }
    
    document.getElementById('ss-cell-number').innerHTML = formatCellDisplay(currentOrder.cell);
    document.getElementById('ss-issued-count').textContent = issuedItems.length;
    document.getElementById('ss-returned-count').textContent = returnedItems.length;
    const pendingItemEl = document.getElementById('ss-pending-item');
    const summaryBox = document.querySelector('.success-summary-box');
    if (pendingItemEl) {
        pendingItemEl.style.display = pendingItems.length > 0 ? '' : 'none';
        document.getElementById('ss-pending-count').textContent = pendingItems.length;
    }
    if (summaryBox) summaryBox.classList.toggle('has-pending', pendingItems.length > 0);
    document.getElementById('success-screen-title').textContent = "Выдача товаров завершена";
    
    const ratingBlock = document.getElementById('ss-rating-block');
    const nextClientBtn = document.getElementById('next-client-btn');
    const infoBox = document.getElementById('success-screen-info-box');
    if (currentOrder.type === 'courier') {
        ratingBlock.style.display = 'block'; nextClientBtn.style.display = 'none';
        infoBox.style.display = 'none'; 
        currentSuccessScreenRating = 0; updateSuccessScreenStars(0); document.getElementById('ss-courier-feedback-text').value = '';
    } else {
        ratingBlock.style.display = 'none'; nextClientBtn.style.display = 'block'; infoBox.style.display = returnedItems.length > 0 ? 'flex' : 'none';
    }
    document.getElementById('success-screen').classList.toggle('courier-finish', currentOrder.type === 'courier');
    document.getElementById('success-screen').style.display = 'flex';
}

let foundReturnGroups = []; 
let returnIdentifierCached = '';
function findReturnCells() {
    const identifier = document.getElementById('issue-return-identifier-input').value.trim();
    const clientCode = document.getElementById('issue-return-client-code').value.trim();
    if (!/^\d{4}$/.test(identifier) || !/^\d{6}$/.test(clientCode)) { showAlert('Введите 4 цифры телефона и 6 цифр кода клиента', true); return;
    }

    let userData = getUserData() || {};
    let allReturns = userData.returnsItems || [];
    const items = allReturns.filter(i => !i.confirmed);
    
    if (items.length === 0) { document.getElementById('restore-cells-list').innerHTML = '<div class="empty-state-text">Нет товаров для возврата.</div>'; return;
    }

    returnIdentifierCached = identifier;
    const groups = {};
    items.forEach(item => {
        const cellKey = item.cell;
        if (!groups[cellKey]) groups[cellKey] = { cell: cellKey, items: [], type: 'client', id: identifier };
        groups[cellKey].items.push(item);
    });
    foundReturnGroups = Object.values(groups);
    renderRestoreCellsList(foundReturnGroups, identifier);
}

function renderRestoreCellsList(groups, inputId) {
    const list = document.getElementById('restore-cells-list');
    list.innerHTML = '';
    if (groups.length > 1) {
        const allCard = document.createElement('div'); allCard.className = 'restore-cell-card';
        allCard.innerHTML = `<div class="restore-header">Клиент: ...${inputId}</div><div class="restore-cell-info">ВСЕ ЯЧЕЙКИ (${groups.length})</div><div style="font-size: 0.9rem; color: gray;">Всего товаров: ${groups.reduce((sum, g) => sum + g.items.length, 0)}</div>`;
        allCard.onclick = () => openRestoreItemsModal(groups.flatMap(g => g.items));
        list.appendChild(allCard);
    }
    groups.forEach(group => {
        const div = document.createElement('div'); div.className = 'restore-cell-card';
        const isCourier = Math.random() > 0.8; 
        const title = isCourier ? `Курьер: ID ${Math.floor(Math.random()*10000)}` : `Клиент: ...${inputId}`;
        div.innerHTML = `<div class="restore-header">${title}</div><div class="restore-cell-info">Ячейка: ${group.cell}</div><div style="font-size: 0.9rem; color: gray;">Товаров: ${group.items.length}</div>`;
        div.onclick = () => openRestoreItemsModal(group.items);
        list.appendChild(div);
  
    });
}

function openRestoreItemsModal(items) {
    const list = document.getElementById('restore-items-list');
    list.innerHTML = '';
    items.forEach((item, index) => {
        const div = document.createElement('div'); div.className = 'product-card horizontal-compact'; div.style.border = '1px solid var(--border-color)';
        const imageContent = item.isAdult ? `<img src="adult.svg" style="width:100%">` : (item.image ? `<img src="${item.image}" style="width:100%; object-fit:contain;">` : '📦');
        const nameClass = item.isAdult ? 'product-name-row adult-blur-text' : 'product-name-row';
        const codeClass = item.isAdult ? 'product-code-row adult-blur-text' : 'product-code-row';

        div.innerHTML = `<div class="hc-left"><div class="checkbox-wrapper-purple"><input type="checkbox" id="restore-check-${index}" class="restore-checkbox" checked></div></div><div class="hc-image"><div class="product-image-mid">${imageContent}</div></div><div class="hc-info"><div class="${codeClass}">${item.code}</div><div 
        class="${nameClass}">${item.name || 'Товар'}</div></div>`;
        div.querySelector('input').itemData = item;
        list.appendChild(div);
    });
    toggleModal('restore-items-selection-modal', true);
}

function proceedToRestoreItems() {
    const list = document.getElementById('restore-items-list');
    const checkboxes = list.querySelectorAll('.restore-checkbox');
    const itemsToRestore = [];
    checkboxes.forEach(cb => { if(cb.checked) itemsToRestore.push(cb.itemData); });
    if (itemsToRestore.length === 0) { showAlert('Выберите хотя бы один товар.', true); return;
    }
    toggleModal('restore-items-selection-modal', false);
    let userData = getUserData() || {};
    const codesToRestore = new Set(itemsToRestore.map(i => i.code));
    userData.returnsItems = (userData.returnsItems || []).filter(i => !codesToRestore.has(i.code));
    saveUserData(userData);

    const enteredPhone = document.getElementById('issue-return-identifier-input').value;
    const finalName = `+375 29 1${enteredPhone}`;
    const uniqueCells = [...new Set(itemsToRestore.map(i => i.cell))].join(', ');
    const newOrder = {
        cell: uniqueCells, identifier: `RESTORE-${Date.now()}`, name: finalName, type: 'client', 
        isVerified: true, ageVerified: true, isFromReturn: true,
        items: itemsToRestore.map(item => ({ ...item, status: 'selected', isChecked: true })),
        packages: { 'майка': 0, 'средний': 0, 'большой': 0 },
        paymentDetails: { method: "Оплата при получении", discount: 0, total: 0 } 
    };
    allActiveOrders.unshift(newOrder); saveActiveOrders(); switchToOrder(newOrder.identifier);
}

function renderActiveOrders() {
    const sidebar = document.getElementById('sidebar-orders');
    sidebar.innerHTML = '';
    const addUserBtn = document.createElement('div');
    addUserBtn.className = `add-user-btn ${!currentOrder ? 'highlighted' : ''}`;
    addUserBtn.innerHTML = '<img src="add-user.svg" alt="Новый клиент">';
    addUserBtn.onclick = () => { currentOrder = null; showMainScreen(); };
    sidebar.appendChild(addUserBtn);
    allActiveOrders.forEach(order => {
        const orderEl = document.createElement('div');
        orderEl.className = `active-order ${currentOrder && order.identifier === currentOrder.identifier ? 'highlighted' : ''}`;
        const fromReturnIcon = order.isFromReturn ? '<i class="fas fa-undo from-return-icon"></i>' : '';
        const countSup = `<sup>${order.items.length}</sup>`;
        let displayCell = order.cell;
        if (order.type === 'courier' && typeof displayCell === 'string' && displayCell.includes(',')) displayCell = displayCell.split(',')[0].trim(); 
      
        orderEl.innerHTML = `<div class="order-info-wrapper">${fromReturnIcon}<span class="order-cell">${formatCellDisplay(displayCell)}${countSup}</span></div>`;
        orderEl.onclick = () => switchToOrder(order.identifier);
        sidebar.appendChild(orderEl);
    });
    const badge = document.getElementById('order-count-badge');
    if (badge) { badge.textContent = allActiveOrders.length; badge.style.display = allActiveOrders.length > 0 ? 'flex' : 'none';
    }
}

function finishOrderSession(orderId) { allActiveOrders = allActiveOrders.filter(o => o.identifier !== orderId); saveActiveOrders(); renderActiveOrders(); }

let currentSuccessScreenRating = 0;
function setupSuccessScreenRatingStars() {
    const starsContainer = document.getElementById('ss-courier-stars-container');
    if (!starsContainer) return;
    const stars = starsContainer.querySelectorAll('.star');
    stars.forEach(star => { star.addEventListener('click', () => { currentSuccessScreenRating = parseInt(star.dataset.value); updateSuccessScreenStars(currentSuccessScreenRating); }); });
}
function updateSuccessScreenStars(rating) {
    // «Отправить» доступна только после выбора хотя бы одной звезды
    const submitBtn = document.getElementById('ss-submit-rating-btn');
    if (submitBtn) submitBtn.disabled = !(rating >= 1);
    const starsContainer = document.getElementById('ss-courier-stars-container');
    if (!starsContainer) return;
    starsContainer.querySelectorAll('.star').forEach(s => { const i = s.querySelector('i'); if (parseInt(s.dataset.value) <= rating) { s.classList.add('selected'); i.classList.remove('far'); i.classList.add('fas'); } else { s.classList.remove('selected'); i.classList.remove('fas'); i.classList.add('far'); } });
}
function handleRatingSubmit() { handleNextClientClick(); }

// ВНИМАНИЕ: Исправлена функция toggleModal - теперь оверлей не затрагивается при открытии help-menu
function toggleModal(modalId, show) {
    const modal = document.getElementById(modalId);
    if (!modal) return;
    
    if (show) {
        if (modalId === 'help-menu') { 
            // Только показываем само меню, оверлей не трогаем!
            modal.classList.add('visible');
        } else {
            modal.style.display = 'flex';
            setTimeout(() => modal.classList.add('visible'), 10);
        }
    } else {
        if (modalId === 'help-menu') {
            modal.classList.remove('visible');
        } else {
            modal.classList.remove('visible');
            setTimeout(() => { modal.style.display = 'none'; }, 300);
            
            if (modalId === 'search-modal') {
                const searchInput = document.getElementById('search-item-code');
                const searchResult = document.getElementById('search-result-container');
                if (searchInput) searchInput.value = '';
                if (searchResult) searchResult.innerHTML = '';
            }
        }
    }
}
// Все обычные подсказки (title) показываем такой же чёрной плашкой
document.addEventListener('mouseover', (e) => {
    const el = e.target.closest('[title], [data-tip]');
    if (!el) return;
    if (el.title) {
        el.dataset.tip = el.title;
        if (!el.hasAttribute('aria-label')) el.setAttribute('aria-label', el.title);
        el.removeAttribute('title');   // чтобы не всплывала системная подсказка
    }
    if (!el.dataset.tip || !window.matchMedia('(hover: hover)').matches) return;
    showFloatingTooltip(el, '<span class="tt-text">' + escapeHtml(el.dataset.tip) + '</span>',
        { placement: 'below', align: 'center' });
});
document.addEventListener('mouseout', (e) => {
    const el = e.target.closest('[data-tip]');
    if (el && !(e.relatedTarget && el.contains(e.relatedTarget))) hideFloatingTooltip();
});
document.addEventListener('click', (e) => {
    if (e.target.closest('[data-tip]')) hideFloatingTooltip();
}, true);

// ================= МОБИЛЬНАЯ ВЫДАЧА: статусы, отказ, пакеты, выдать =================
(function mobileIssue() {
    const isPhone = () => window.innerWidth <= 768;
    const $ = id => document.getElementById(id);
    const PACKS = [['майка', 'Пакет-майка'], ['средний', 'Пакет средний'], ['большой', 'Пакет большой']];

    function render() {
        const view = $('m-issue-main-view');
        const o = currentOrder;
        if (!view || !o || o.completed) return;
        let box = $('mo-body');
        if (!box) {
            box = document.createElement('div');
            box.id = 'mo-body';
            box.style.cssText = 'display:flex;flex-direction:column;gap:10px';
            box.addEventListener('click', onClick);
            view.appendChild(box);
        }
        view.querySelector('.m-issue-view-action-block').style.display = 'none';
        $('m-iv-count').textContent = o.items.length;

        const items = o.items.map(i => {
            const locked = isIssueProcessing || !isStatusEditable(i);
            const btn = (status, text, cls = '') =>
                `<button data-code="${escapeHtml(i.code)}" data-status="${status}" class="${i.status === status ? 'on ' + cls : ''}" ${locked ? 'disabled' : ''}>${text}</button>`;
            const img = i.isAdult ? 'adult.svg' : (i.image || 'https://placehold.co/100/png?text=Box');
            return `<div class="mo-card">
                <div class="mo-item"><img src="${escapeHtml(img)}" alt="">
                    <div><b>${i.isAdult ? 'Товар 18+' : escapeHtml(i.name)}</b>
                    <small>${escapeHtml(i.code)}</small>
                    <small>${i.isPaid ? 'Оплачен' : (i.price || 0).toFixed(2) + ' BYN'}${isNonRefusableItem(i) ? ', отказаться нельзя' : ''}</small></div>
                </div>
                <div class="mo-seg">${btn(STATUS_ISSUE, 'Выдать')}${btn(STATUS_REFUSE, 'Отказ', 'no')}${o.partialDelivery ? btn(STATUS_PENDING, 'Отложить') : ''}</div>
            </div>`;
        }).join('');

        const packs = PACKS.map(([key, name]) => `<div class="mo-pkg"><span>${name}</span>
            <button data-pack="${key}" data-step="-1" aria-label="Убрать">−</button>
            <b>${o.packages[key] || 0}</b>
            <button data-pack="${key}" data-step="1" aria-label="Добавить">+</button></div>`).join('');

        const allRefused = o.items.length > 0 && o.items.every(i => i.status === STATUS_REFUSE);
        let act = 'issue';
        let label = allRefused ? 'Провести отказ' : (o.items.length ? 'Выдать' : 'Выдать пакеты');
        if (!allRefused && getUnpaidAmount() > 0) label = `Оплатить и выдать, ${getUnpaidAmount().toFixed(2)} BYN`;
        if (o.items.length && !o.isVerified) { act = 'verify'; label = 'Проверить товары'; }
        else if (orderNeedsAgeCheck(o)) { act = 'age'; label = 'Подтвердить возраст 18+'; }

        box.innerHTML = `
            ${o.items.length ? `<div class="mo-bar"><button data-all="${STATUS_ISSUE}">Выдать все</button><button data-all="${STATUS_REFUSE}">Отменить все</button></div>` : ''}
            ${items}
            <div class="mo-card">${packs}</div>
            <div class="mo-bar"><button data-act="home">К списку клиентов</button></div>
            <button class="primary-btn mo-main ${allRefused ? 'no' : ''}" data-act="${act}" ${isIssueProcessing ? 'disabled' : ''}>${isIssueProcessing ? 'Проводим…' : label}</button>`;
    }

    function onClick(e) {
        const b = e.target.closest('button');
        if (!b || !currentOrder || isIssueProcessing) return;
        const d = b.dataset;
        if (d.status) changeItemStatus(d.code, d.status);
        else if (d.all) bulkSetStatus(d.all);
        else if (d.pack) {
            currentOrder.packages[d.pack] = Math.max(0, (currentOrder.packages[d.pack] || 0) + Number(d.step));
            saveActiveOrders();
        }
        else if (d.act === 'home') return home();
        else if (d.act === 'verify') return $('m-verify-trigger-btn').click();
        else if (d.act === 'age') return openAgeModal();
        else if (d.act === 'issue') {
            handleIssueClick();
            // перерисовываем после оплаты (в том числе неудачной)
            setTimeout(render, 1700);
        }
        render();
    }

    function home() {
        ['m-issue-main-view', 'm-issue-manual-input', 'm-issue-verify-screen'].forEach(id => $(id).style.display = 'none');
        if ($('m-success')) $('m-success').remove();
        $('m-issue-home').style.display = 'flex';
        renderMobileActiveOrders();
    }

    function success() {
        const o = currentOrder;
        home();
        $('m-issue-home').style.display = 'none';
        const c = o.completed || {};
        const s = document.createElement('div');
        s.id = 'm-success';
        s.innerHTML = `<h2>${c.issued || !c.returned ? 'Заказ выдан' : 'Отказ проведён'}</h2>
            <p>Выдано: ${c.issued || 0}. Отказ: ${c.returned || 0}. Отложено: ${c.pending || 0}.</p>
            <button class="primary-btn" style="width:100%">Следующий клиент</button>`;
        s.querySelector('button').onclick = () => { s.remove(); handleNextClientClick(); home(); };
        document.querySelector('.mobile-issue-ui').appendChild(s);
    }

    const wrap = (original, after) => function (...args) {
        const result = original.apply(this, args);
        if (isPhone()) after();
        return result;
    };
    updateUIData = wrap(updateUIData, render);
    showMobileIssueMainView = wrap(showMobileIssueMainView, render);
    updateMobileVerifyUI = wrap(updateMobileVerifyUI, () => { if (currentOrder && currentOrder.isVerified) render(); });
    showSuccessScreen = wrap(showSuccessScreen, success);
    createPackageOnlyOrder = wrap(createPackageOnlyOrder, () => showMobileIssueMainView());

    // на телефоне нажатие на клиента открывает мобильный экран
    const desktopSwitch = switchToOrder;
    switchToOrder = function (orderId) {
        if (!isPhone()) return desktopSwitch(orderId);
        const order = allActiveOrders.find(o => o.identifier === orderId);
        if (!order) return;
        currentOrder = order;
        if (order.completed) success();
        else showMobileIssueMainView();
    };

    // имя клиента берётся из поля ПК — заполняем его при поиске с телефона
    const find = processAndFindOrder;
    processAndFindOrder = function (orderId) {
        if (isPhone()) {
            const [phone, code] = orderId.split('-');
            $('order-identifier-input').value = phone;
            $('client-code').value = code;
            currentOrder = null;
        }
        return find(orderId);
    };
})();
