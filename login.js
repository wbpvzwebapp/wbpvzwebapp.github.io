// Глобальные переменные для состояний многошаговой авторизации
window.currentLoginId = null;
window.currentOwnerUid = null;
window.targetEmail = null;
window.currentPhoneParsed = null;   // разобранная запись phoneIndex/{номер}
window.candidateAccounts = [];      // аккаунты, к которым относится номер: [{uid, password, email}]
window.loginFlowBusy = false;       // идёт ручной вход — автопереход по смене сессии не нужен

document.addEventListener('DOMContentLoaded', () => {
    const isLoginPage = !!document.getElementById('next-phone-btn');
    const isRegisterPage = !!document.getElementById('register-btn');

    if (isLoginPage) {
        initCountrySelector('login-phone-wrapper');

        // Обработчики шагов авторизации
        document.getElementById('next-phone-btn').addEventListener('click', handlePhoneNext);
        document.getElementById('login-id').addEventListener('keypress', (e) => {
            if (e.key === 'Enter') handlePhoneNext();
        });

        document.getElementById('login-submit-btn').addEventListener('click', handlePasswordSubmit);
        document.getElementById('login-password').addEventListener('keypress', (e) => {
            if (e.key === 'Enter') handlePasswordSubmit();
        });

        document.getElementById('back-to-phone-btn').addEventListener('click', () => {
            document.getElementById('step-password').style.display = 'none';
            document.getElementById('step-phone').style.display = 'block';
            document.getElementById('error-message-password').style.display = 'none';
            document.getElementById('login-password').value = '';
        });

        document.getElementById('forgot-password-link').addEventListener('click', async () => {
            if (window.targetEmail) {
                try {
                    await firebase.auth().sendPasswordResetEmail(window.targetEmail);
                    alert('Ссылка для сброса пароля отправлена на email аккаунта.');
                } catch(e) {
                    alert('Ошибка отправки: ' + e.message);
                }
            } else {
                alert('Не удалось найти email привязанный к аккаунту.');
            }
        });

        initPinScreen();

        document.getElementById('pvz-not-found-btn')?.addEventListener('click', () => {
             alert("Извините за временное неудобство! Возможно мы не активировали ваш ПВЗ в системе Wildberries, если ПВЗ не появится в течении 15 минут, сообщите об этом нам на сайте pvz.wb.ru в разделе помощник!");
        });

        // Авто-авторизация (старая сессия)
        firebase.auth().onAuthStateChanged(async user => {
            if (user && window.location.pathname.includes('index.html') && !window.loginFlowBusy) {
                checkSavedSessionsAndRedirect(user.uid);
            }
        });
        
        const empPhoneSession = localStorage.getItem('employeePhone') || sessionStorage.getItem('employeePhone');
        if (!firebase.auth().currentUser && empPhoneSession) {
             checkSavedSessionsAndRedirect(null);
        }

    } else if (isRegisterPage) {
        initCountrySelector('reg-phone-wrapper');
        initCountrySelector('owner-phone-wrapper');
        setupRegisterLogic();
    }
});

// Ждём, пока Firebase восстановит сессию (первое событие = итоговое состояние: пользователь или null)
function waitForAuthUser(timeoutMs = 5000) {
    return new Promise(resolve => {
        const current = firebase.auth().currentUser;
        if (current) { resolve(current); return; }
        let done = false;
        const finish = (u) => {
            if (done) return;
            done = true;
            unsub();
            resolve(u || null);
        };
        const unsub = firebase.auth().onAuthStateChanged(u => finish(u));
        setTimeout(() => finish(firebase.auth().currentUser), timeoutMs);
    });
}

// Показывает стартовую форму с текстом ошибки
function showLoginFatal(msg) {
    document.getElementById('pin-screen').style.display = 'none';
    document.getElementById('pvz-selection-screen').style.display = 'none';
    document.getElementById('manager-selection-screen').style.display = 'none';
    document.getElementById('main-auth-form').style.display = '';
    document.getElementById('step-password').style.display = 'none';
    document.getElementById('step-phone').style.display = 'block';
    const errorEl = document.getElementById('error-message-phone');
    errorEl.textContent = msg;
    errorEl.style.display = 'block';
}

// Все ПВЗ, которыми владеет аккаунт (pvz/{id}.ownerId === uid)
async function loadOwnedPvz(uid) {
    const db = firebase.database();
    let list = [];

    const snap = await db.ref('pvz').orderByChild('ownerId').equalTo(uid).once('value');
    snap.forEach(child => {
        const v = child.val();
        if (v && typeof v === 'object') list.push(Object.assign({ id: child.key }, v));
    });

    // Старая структура users/{uid}/pvzInfo
    if (list.length === 0) {
        const oldSnap = await db.ref('users/' + uid + '/pvzInfo').once('value');
        if (oldSnap.exists()) list = pvzRawToList(oldSnap.val()).map(p => Object.assign({}, p, { __legacy: true }));
    }
    return list;
}

function pvzRawToList(raw) {
    if (!raw || typeof raw !== 'object') return [];
    if (Array.isArray(raw)) return raw.filter(Boolean);
    if (raw.id || raw.pvzId) return [raw];
    return Object.values(raw).filter(p => p && typeof p === 'object');
}

// Список ПВЗ, где числится номер: [{pvzId, address, role, ownerUid}]
// Номер может быть в нескольких ПВЗ, в том числе у РАЗНЫХ аккаунтов и с РАЗНЫМИ ролями.
async function buildPvzLinks(parsed, authUid, phone) {
    const db = firebase.database();
    const raw = parsed.links.slice();

    // Старые аккаунты: номер собственника без записей по ПВЗ — достраиваем из pvz.ownerId
    if (parsed.legacyUid && parsed.legacyUid === authUid && parsed.legacyRole === 'owner') {
        try {
            const owned = await loadOwnedPvz(authUid);
            owned.forEach(p => {
                const id = String(p.id || p.pvzId);
                if (raw.some(l => l.pvzId === id)) return;
                raw.push({ pvzId: id, address: p.address || '', role: 'owner', ownerUid: authUid, trusted: !!p.__legacy });
                if (!p.__legacy && phone) window.upsertPhoneIndex(phone, authUid, id, p.address || '', 'owner').catch(() => {});
            });
        } catch (e) { console.warn('Не удалось достроить список ПВЗ:', e); }
    }

    // Сверяем с настоящими карточками ПВЗ (адрес и владелец берём оттуда)
    const checked = await Promise.all(raw.map(async l => {
        if (l.trusted) return l;
        try {
            const s = await db.ref('pvz/' + l.pvzId).once('value');
            if (!s.exists()) return null;
            const v = s.val() || {};
            return { pvzId: l.pvzId, address: v.address || l.address || '', role: l.role, ownerUid: v.ownerId || l.ownerUid };
        } catch (e) { console.warn(e); return null; }
    }));
    return checked.filter(Boolean);
}

// Список ПВЗ для уже открытой сессии (без повторного ввода пароля)
async function showPvzListForSession(uid) {
    const phone = localStorage.getItem('employeePhone') || sessionStorage.getItem('employeePhone');
    let links;
    if (phone) {
        window.currentLoginId = phone;
        const snap = await firebase.database().ref('phoneIndex/' + phone).once('value');
        const parsed = window.parsePhoneLinks(snap.exists() ? snap.val() : null);
        window.currentPhoneParsed = parsed;
        links = await buildPvzLinks(parsed, uid, phone);
    } else {
        const owned = await loadOwnedPvz(uid);
        links = owned.map(p => ({ pvzId: String(p.id || p.pvzId), address: p.address || '', role: 'owner', ownerUid: uid, trusted: !!p.__legacy }));
    }
    showPvzSelectionScreen(links);
}

async function checkSavedSessionsAndRedirect(ownerUid) {
    const hasPvz = localStorage.getItem('savedPvzId');
    const savedOwner = localStorage.getItem('savedOwnerUid') || ownerUid;
    const hasManager = sessionStorage.getItem('currentManager');

    if (hasPvz && hasManager) {
        window.location.href = 'delivery.html';
    } else if (hasPvz && savedOwner && !hasManager) {
        // Быстрый переход к списку сотрудников, если ПВЗ уже выбран
        document.getElementById('main-auth-form').style.display = 'none';
        loadEmployeesForFastLogin(savedOwner, hasPvz);
    } else if (ownerUid) {
        document.getElementById('main-auth-form').style.display = 'none';
        try {
            await showPvzListForSession(ownerUid);
        } catch (e) {
            console.error(e);
            showLoginFatal('Не удалось загрузить список ПВЗ: ' + friendlyDbError(e));
        }
    }
}

function initCountrySelector(wrapperId) {
    const wrapper = document.getElementById(wrapperId);
    if (!wrapper) return;

    const selector = wrapper.querySelector('.custom-country-selector');
    const selectedFlag = wrapper.querySelector('.flag-img');
    const list = wrapper.querySelector('.country-dropdown-list');
    const prefixSpan = wrapper.querySelector('.phone-prefix');
    const phoneInput = wrapper.querySelector('.phone-input');

    phoneInput.dataset.countryCode = '7';
    phoneInput.maxLength = 10;

    selector.addEventListener('click', (e) => {
        list.classList.toggle('show');
        e.stopPropagation();
    });

    document.addEventListener('click', () => {
        list.classList.remove('show');
    });

    list.querySelectorAll('li').forEach(item => {
        item.addEventListener('click', (e) => {
            e.stopPropagation();
            const code = item.getAttribute('data-code');
            const prefix = item.getAttribute('data-prefix');
            const length = item.getAttribute('data-length');
            const imgSrc = item.getAttribute('data-img');

            phoneInput.dataset.countryCode = code;
            selectedFlag.src = imgSrc;
            prefixSpan.textContent = prefix;
            if(length) phoneInput.maxLength = length;
            phoneInput.value = '';
            phoneInput.focus();

            list.classList.remove('show');
        });
    });
}

// ШАГ 1: Поиск номера в БД
async function handlePhoneNext() {
    const phoneInputEl = document.getElementById('login-id');
    const countryCode = phoneInputEl.dataset.countryCode || '7';
    const cleanPhoneInput = phoneInputEl.value.trim().replace(/\D/g, '');
    const loginId = countryCode + cleanPhoneInput;

    const errorEl = document.getElementById('error-message-phone');
    const nextBtn = document.getElementById('next-phone-btn');

    if (!cleanPhoneInput) {
        errorEl.textContent = 'Пожалуйста, введите номер телефона.';
        errorEl.style.display = 'block';
        return;
    }

    nextBtn.disabled = true;
    nextBtn.innerHTML = `<div class="button-spinner"></div>`;
    errorEl.style.display = 'none';

    try {
        const db = firebase.database();
        const phoneSnapshot = await db.ref('phoneIndex/' + loginId).once('value');
        if (!phoneSnapshot.exists()) {
            throw new Error("Номер не найден в базе данных.");
        }

        window.currentLoginId = loginId;
        const parsed = window.parsePhoneLinks(phoneSnapshot.val());
        window.currentPhoneParsed = parsed;

        // Аккаунты, к которым относится номер (у номера могут быть ПВЗ нескольких аккаунтов)
        const uids = new Set();
        parsed.links.forEach(l => { if (l.ownerUid) uids.add(l.ownerUid); });
        if (parsed.legacyUid) uids.add(parsed.legacyUid);
        if (uids.size === 0) {
            throw new Error("Запись номера повреждена. Обратитесь в поддержку.");
        }

        const accounts = [];
        for (const uid of uids) {
            const userSnap = await db.ref('users/' + uid).once('value');
            const u = userSnap.val();
            if (u && u.password) accounts.push({ uid: uid, password: u.password, email: window.pickAccountEmail(u) });
        }
        if (accounts.length === 0) {
            throw new Error("Пароль не найден для данного пользователя. Обратитесь в поддержку.");
        }

        // Сначала аккаунты, где номер — собственник
        const ownerSet = new Set(window.phoneOwnerUids(parsed));
        accounts.sort((a, b) => (ownerSet.has(b.uid) ? 1 : 0) - (ownerSet.has(a.uid) ? 1 : 0));

        window.candidateAccounts = accounts;
        window.targetEmail = accounts[0].email;

        document.getElementById('step-phone').style.display = 'none';
        document.getElementById('step-password').style.display = 'block';
        document.getElementById('login-password').focus();

    } catch (error) {
        errorEl.textContent = error.message;
        errorEl.style.display = 'block';
    } finally {
        nextBtn.disabled = false;
        nextBtn.innerHTML = `<span>Далее</span>`;
    }
}

// ШАГ 2: Проверка пароля
async function handlePasswordSubmit() {
    const passwordInput = document.getElementById('login-password').value;
    const errorEl = document.getElementById('error-message-password');
    const submitBtn = document.getElementById('login-submit-btn');
    const rememberMe = document.getElementById('remember-me').checked;

    if (!passwordInput) {
        errorEl.textContent = 'Пожалуйста, введите пароль.';
        errorEl.style.display = 'block';
        return;
    }

    errorEl.style.display = 'none';
    submitBtn.disabled = true;
    submitBtn.innerHTML = `<div class="button-spinner"></div>`;
    window.loginFlowBusy = true;

    try {
        const auth = firebase.auth();
        // Сначала пробуем аккаунты, у которых пароль в базе совпал, потом остальные
        const ordered = window.candidateAccounts.slice()
            .sort((a, b) => (b.password === passwordInput ? 1 : 0) - (a.password === passwordInput ? 1 : 0));
        const anyDbMatch = ordered.some(a => a.password === passwordInput);

        let account = null;
        for (const acc of ordered) {
            if (!acc.email) continue;
            try {
                const cred = await auth.signInWithEmailAndPassword(acc.email, passwordInput);
                if (cred.user.uid === acc.uid) { account = acc; break; }
            } catch (authError) {
                console.warn("Авторизация Firebase не удалась:", authError);
            }
        }

        if (!account) {
            if (anyDbMatch) throw new Error('Не удалось войти в аккаунт. Проверьте пароль или обратитесь в поддержку.');
            throw { code: 'auth/wrong-password' };
        }

        if (account.password !== passwordInput) {
            // Пароль меняли через «Забыли пароль?» — синхронизируем копию в базе
            try {
                await firebase.database().ref('users/' + account.uid + '/password').set(passwordInput);
            } catch (syncError) {
                console.warn('Не удалось обновить пароль в базе:', syncError);
            }
        }

        if (rememberMe) {
            localStorage.setItem('employeePhone', window.currentLoginId);
        } else {
            sessionStorage.setItem('employeePhone', window.currentLoginId);
        }

        window.currentOwnerUid = account.uid;
        const links = await buildPvzLinks(window.currentPhoneParsed, account.uid, window.currentLoginId);
        showPvzSelectionScreen(links);

    } catch (error) {
        window.loginFlowBusy = false;
        if (error.code === 'auth/wrong-password') {
            errorEl.textContent = 'Неверный пароль.';
        } else {
            errorEl.textContent = (window.friendlyDbError ? friendlyDbError(error) : error.message) || 'Ошибка авторизации.';
        }
        errorEl.style.display = 'block';
    } finally {
        submitBtn.disabled = false;
        submitBtn.innerHTML = `<span>Войти</span>`;
    }
}

// ШАГ 3: Отображение пунктов выдачи (все ПВЗ номера, у каждого своя роль)
function showPvzSelectionScreen(links) {
    document.getElementById('pin-screen').style.display = 'none';
    document.getElementById('main-auth-form').style.display = 'none';
    document.getElementById('manager-selection-screen').style.display = 'none';

    const listContainer = document.getElementById('pvz-list-container');
    listContainer.innerHTML = '';

    const pvzList = Array.isArray(links) ? links : [];
    pvzList.sort((a, b) => (a.role === 'owner' ? 0 : 1) - (b.role === 'owner' ? 0 : 1));

    if (pvzList.length > 0) {
        pvzList.forEach(pvz => {
            const btn = document.createElement('div');
            btn.className = 'pvz-select-item';
            const roleText = pvz.role === 'owner' ? 'Вы — собственник' : 'Вы — менеджер';
            btn.innerHTML = `<div><strong>ID: ${escapeHtml(pvz.pvzId)}</strong><span style="color: var(--text-secondary-color); font-size: 0.9rem; display:block; margin-top:2px;">${escapeHtml(pvz.address || 'Адрес не указан')}</span><span style="color: var(--text-secondary-color); font-size: 0.8rem; display:block; margin-top:2px;">${roleText}</span></div><i class="fas fa-chevron-right" style="color: var(--gray-medium);"></i>`;
            btn.addEventListener('click', () => selectPvzAndProceed(pvz));
            listContainer.appendChild(btn);
        });
    } else {
        listContainer.innerHTML = '<p style="text-align:center; padding: 20px;">ПВЗ не найдены.</p>';
    }

    document.getElementById('pvz-selection-screen').style.display = 'block';
}

// Если ПВЗ принадлежит другому аккаунту — просим пароль от него (чтобы база пустила к данным этого ПВЗ)
function promptAccountPassword(ownerUid) {
    return new Promise(async resolve => {
        let email = null;
        try {
            const s = await firebase.database().ref('users/' + ownerUid).once('value');
            email = window.pickAccountEmail(s.val());
        } catch (e) { console.warn(e); }
        if (!email) {
            alert('Не удалось найти аккаунт этого ПВЗ. Обратитесь в поддержку.');
            resolve(false);
            return;
        }

        const overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;z-index:10000;padding:16px;';
        overlay.innerHTML = `
            <div style="background:var(--white, #fff);color:var(--text-primary-color, #111);border-radius:16px;padding:24px;max-width:380px;width:100%;box-sizing:border-box;">
                <h3 style="margin:0 0 8px 0;">Пароль аккаунта этого ПВЗ</h3>
                <p style="margin:0 0 14px 0;font-size:0.92rem;line-height:1.35;">Этот ПВЗ относится к другому аккаунту (${escapeHtml(window.maskAccountEmail(email))}). Введите пароль от него.</p>
                <input type="password" id="acc-switch-pass" placeholder="Пароль" style="width:100%;padding:12px;border-radius:8px;border:1px solid var(--border-color, #ccc);font-size:1rem;box-sizing:border-box;">
                <div id="acc-switch-err" class="auth-error" style="display:none;margin-top:10px;"></div>
                <button id="acc-switch-ok" class="primary-btn rounded-btn full-width-btn" style="margin-top:14px;">Войти</button>
                <button id="acc-switch-cancel" class="auth-text-link" style="width:100%;text-align:center;margin-top:10px;background:none;border:none;cursor:pointer;">Отмена</button>
            </div>`;
        document.body.appendChild(overlay);

        const input = overlay.querySelector('#acc-switch-pass');
        const errEl = overlay.querySelector('#acc-switch-err');
        const okBtn = overlay.querySelector('#acc-switch-ok');
        input.focus();

        const close = (result) => { overlay.remove(); resolve(result); };
        const submit = async () => {
            if (!input.value) { errEl.textContent = 'Введите пароль.'; errEl.style.display = 'block'; return; }
            okBtn.disabled = true;
            try {
                const cred = await firebase.auth().signInWithEmailAndPassword(email, input.value);
                if (cred.user.uid !== ownerUid) throw new Error('uid mismatch');
                close(true);
            } catch (e) {
                errEl.textContent = 'Неверный пароль.';
                errEl.style.display = 'block';
                okBtn.disabled = false;
            }
        };
        okBtn.addEventListener('click', submit);
        input.addEventListener('keypress', e => { if (e.key === 'Enter') submit(); });
        overlay.querySelector('#acc-switch-cancel').addEventListener('click', () => close(false));
    });
}

// ШАГ 4: Выбор ПВЗ и переход к списку сотрудников
async function selectPvzAndProceed(link) {
    const pvzId = link.pvzId;
    const ownerUid = link.ownerUid || window.currentOwnerUid;

    if (!pvzId || !ownerUid) {
        alert("Системная ошибка: Не удалось определить ПВЗ или его владельца.");
        return;
    }

    window.loginFlowBusy = true;
    const user = firebase.auth().currentUser;
    if (!user || user.uid !== ownerUid) {
        const ok = await promptAccountPassword(ownerUid);
        if (!ok) return;
    }

    localStorage.setItem('savedPvzId', pvzId);
    localStorage.setItem('savedOwnerUid', ownerUid);
    document.getElementById('pvz-selection-screen').style.display = 'none';
    loadEmployeesForFastLogin(ownerUid, pvzId);
}

// Загрузка списка сотрудников выбранного ПВЗ (employees/{pvzId})
let employeesLoading = false;
async function loadEmployeesForFastLogin(ownerUid, pvzId) {
    if (employeesLoading) return;
    employeesLoading = true;
    try {
        const user = await waitForAuthUser();
        if (!user) {
            showLoginFatal('Сессия истекла. Войдите заново.');
            return;
        }
        if (user.uid !== ownerUid) {
            // Сессия открыта под другим аккаунтом — выбираем ПВЗ заново
            localStorage.removeItem('savedPvzId');
            await showPvzListForSession(user.uid);
            return;
        }

        let employees = await window.fetchPvzEmployees(pvzId, ownerUid);
        // Если карточки собственника нет — создаём её из данных регистрации
        employees = await window.ensureOwnerCard(pvzId, ownerUid, employees);

        const list = document.querySelector('.manager-list');
        list.innerHTML = '';

        if (employees.length === 0) {
            list.innerHTML = '<p style="text-align:center; padding: 20px;">Сотрудники не найдены.</p>';
        }

        employees.sort((a, b) => {
            if (a.role === 'owner' && b.role !== 'owner') return -1;
            if (b.role === 'owner' && a.role !== 'owner') return 1;
            return String(a.lastName || '').localeCompare(String(b.lastName || ''), 'ru');
        });

        employees.forEach(emp => {
            const item = document.createElement('div');
            item.className = 'manager-item';
            item.innerHTML = `<strong>${escapeHtml(emp.lastName)} ${escapeHtml(emp.firstName)}</strong><span>${emp.role === 'owner' ? 'Собственник ПВЗ' : 'Менеджер'}</span>`;
            item.addEventListener('click', () => {
                handleEmployeeClick(emp);
            });
            list.appendChild(item);
        });

        document.getElementById('pvz-selection-screen').style.display = 'none';
        document.getElementById('pin-screen').style.display = 'none';
        document.getElementById('manager-selection-screen').style.display = 'block';
    } catch (e) {
        console.error('Ошибка загрузки сотрудников:', e);
        showLoginFatal('Не удалось загрузить сотрудников: ' + friendlyDbError(e));
    } finally {
        employeesLoading = false;
    }
}

// ШАГ 5: Выбор сотрудника → экран ПИН-кода
async function handleEmployeeClick(emp) {
    if (pinState.loading || pinState.busy) return;
    const pvzId = localStorage.getItem('savedPvzId');
    if (!pvzId || !emp || !emp.id) {
        notifyLoginError('Не удалось определить ПВЗ или сотрудника. Войдите заново.');
        return;
    }

    pinState.loading = true;
    try {
        // ПИН хранится у конкретного сотрудника в конкретном ПВЗ: employees/{pvzId}/{empId}/pinHash
        // (один и тот же человек в разных ПВЗ — это разные карточки, а значит и разные ПИН-коды)
        const snap = await firebase.database().ref(pinPath(pvzId, emp.id)).once('value');
        const hash = snap.exists() ? String(snap.val()) : null;
        openPinScreen(emp, pvzId, hash);
    } catch (e) {
        console.error('Не удалось прочитать ПИН-код:', e);
        notifyLoginError('Не удалось проверить ПИН-код: ' + friendlyDbError(e));
    } finally {
        pinState.loading = false;
    }
}

// Вход в систему под выбранным сотрудником (после успешного ПИН-кода)
function finishEmployeeLogin(emp) {
    sessionStorage.setItem('currentManager', `${emp.firstName} ${emp.lastName}`);
    sessionStorage.setItem('currentManagerId', emp.id);
    sessionStorage.setItem('currentManagerRole', emp.role);
    sessionStorage.setItem('showServerLoading', 'true');

    window.location.href = 'delivery.html';
}

function notifyLoginError(msg) {
    if (typeof window.showAlert === 'function') window.showAlert(msg, true);
    else alert(msg);
}

// =====================================================================
//  ПИН-КОД СОТРУДНИКА (5 цифр)
//  • хранится в базе: employees/{pvzId}/{empId}/pinHash  (SHA-256 с «солью» pvzId:empId)
//  • нет ПИН-кода → «Установить ПИН-код»: ввели 5 цифр → сохранился → вход
//  • есть ПИН-код → «Введите ПИН-код»: ввели 5 цифр → проверка сразу, без Enter
//  • неверный → failScan.mp3 + поля трясутся
//  • сбросить ПИН может собственник в окне «Сотрудники» (иконка с ключом)
// =====================================================================
const PIN_LENGTH = 5;
const pinState = { emp: null, pvzId: null, hash: null, mode: 'verify', busy: false, loading: false, lastValue: '' };

function pinPath(pvzId, empId) {
    return 'employees/' + pvzId + '/' + empId + '/pinHash';
}

// Запасной SHA-256 (если crypto.subtle недоступен, например на http://)
function sha256Js(ascii) {
    function rightRotate(value, amount) { return (value >>> amount) | (value << (32 - amount)); }
    const maxWord = Math.pow(2, 32);
    let result = '';
    const words = [];
    const asciiBitLength = ascii.length * 8;
    let hash = [], k = [];
    let primeCounter = 0;
    const isComposite = {};
    for (let candidate = 2; primeCounter < 64; candidate++) {
        if (!isComposite[candidate]) {
            for (let i = 0; i < 313; i += candidate) isComposite[i] = candidate;
            hash[primeCounter] = (Math.pow(candidate, 0.5) * maxWord) | 0;
            k[primeCounter++] = (Math.pow(candidate, 1 / 3) * maxWord) | 0;
        }
    }
    ascii += '\x80';
    while (ascii.length % 64 - 56) ascii += '\x00';
    for (let i = 0; i < ascii.length; i++) {
        const j = ascii.charCodeAt(i);
        words[i >> 2] |= j << ((3 - i) % 4) * 8;
    }
    words[words.length] = ((asciiBitLength / maxWord) | 0);
    words[words.length] = (asciiBitLength);
    for (let j = 0; j < words.length;) {
        const w = words.slice(j, j += 16);
        const oldHash = hash;
        hash = hash.slice(0, 8);
        for (let i = 0; i < 64; i++) {
            const w15 = w[i - 15], w2 = w[i - 2];
            const a = hash[0], e = hash[4];
            const temp1 = hash[7]
                + (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25))
                + ((e & hash[5]) ^ ((~e) & hash[6]))
                + k[i]
                + (w[i] = (i < 16) ? w[i] : (
                    w[i - 16]
                    + (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3))
                    + w[i - 7]
                    + (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))
                ) | 0);
            const temp2 = (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22))
                + ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
            hash = [(temp1 + temp2) | 0].concat(hash);
            hash[4] = (hash[4] + temp1) | 0;
        }
        for (let i = 0; i < 8; i++) hash[i] = (hash[i] + oldHash[i]) | 0;
    }
    for (let i = 0; i < 8; i++) {
        for (let j = 3; j + 1; j--) {
            const b = (hash[i] >> (j * 8)) & 255;
            result += ((b < 16) ? 0 : '') + b.toString(16);
        }
    }
    return result;
}

async function hashPin(pin, pvzId, empId) {
    const data = pvzId + ':' + empId + ':' + pin;   // только ASCII
    if (window.crypto && window.crypto.subtle && window.TextEncoder) {
        try {
            const buf = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
            return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
        } catch (e) { /* падаем на запасной вариант */ }
    }
    return sha256Js(data);
}

// Пятилучевая чёрная звёздочка
const PIN_STAR_SVG = '<svg class="pin-star" viewBox="0 0 24 24" aria-hidden="true">'
    + '<line x1="12" y1="12" x2="12" y2="2"/>'
    + '<line x1="12" y1="12" x2="21.51" y2="8.91"/>'
    + '<line x1="12" y1="12" x2="17.88" y2="20.09"/>'
    + '<line x1="12" y1="12" x2="6.12" y2="20.09"/>'
    + '<line x1="12" y1="12" x2="2.49" y2="8.91"/>'
    + '</svg>';

function initPinScreen() {
    const input = document.getElementById('pin-input');
    if (!input) return;

    input.addEventListener('input', () => {
        if (pinState.busy) { input.value = pinState.lastValue; return; }
        const digits = input.value.replace(/\D/g, '').slice(0, PIN_LENGTH);
        input.value = digits;
        pinState.lastValue = digits;
        document.getElementById('error-message-pin').style.display = 'none';
        renderPin();
        if (digits.length === PIN_LENGTH) submitPin();   // проверка сразу, Enter не нужен
    });

    document.getElementById('pin-back-btn').addEventListener('click', () => {
        if (pinState.busy) return;
        resetPinState();
        document.getElementById('pin-screen').style.display = 'none';
        document.getElementById('manager-selection-screen').style.display = 'block';
    });
}

function resetPinState() {
    pinState.emp = null;
    pinState.pvzId = null;
    pinState.hash = null;
    pinState.busy = false;
    pinState.lastValue = '';
    const input = document.getElementById('pin-input');
    if (input) input.value = '';
    renderPin();
}

function openPinScreen(emp, pvzId, hash) {
    pinState.emp = emp;
    pinState.pvzId = pvzId;
    pinState.hash = hash;
    pinState.busy = false;
    pinState.lastValue = '';

    const input = document.getElementById('pin-input');
    input.value = '';
    document.getElementById('error-message-pin').style.display = 'none';
    document.getElementById('pin-employee-name').textContent =
        `${emp.lastName || ''} ${emp.firstName || ''}`.trim();

    applyPinMode(hash ? 'verify' : 'set');

    // сбрасываем рендер полей
    document.querySelectorAll('#pin-boxes .pin-box').forEach(b => { b.innerHTML = ''; b.dataset.filled = ''; });
    renderPin();

    document.getElementById('manager-selection-screen').style.display = 'none';
    document.getElementById('pin-screen').style.display = 'block';
    setTimeout(() => input.focus(), 50);
}

function applyPinMode(mode) {
    pinState.mode = mode;
    document.getElementById('pin-title').textContent = mode === 'set' ? 'Установить ПИН-код' : 'Введите ПИН-код';
    document.getElementById('pin-hint').textContent = mode === 'set'
        ? 'Придумайте 5 цифр. Он сохранится для вас в этом ПВЗ, при входе вводите его каждый раз.'
        : 'Забыли ПИН-код? Собственник ПВЗ может сбросить его в разделе «Сотрудники».';
}

// Рисуем 5 полей: заполненное — чёрная звёздочка, выезжающая снизу вверх; активное — подсвечено
function renderPin() {
    const input = document.getElementById('pin-input');
    const value = input ? input.value : '';
    document.querySelectorAll('#pin-boxes .pin-box').forEach((box, i) => {
        const filled = i < value.length;
        const wasFilled = box.dataset.filled === '1';
        if (filled && !wasFilled) box.innerHTML = PIN_STAR_SVG;   // анимация запускается только для нового символа
        if (!filled && wasFilled) box.innerHTML = '';
        box.dataset.filled = filled ? '1' : '';
        box.classList.toggle('filled', filled);
        box.classList.toggle('active', !pinState.busy && i === Math.min(value.length, PIN_LENGTH - 1) && value.length < PIN_LENGTH);
    });
}

async function submitPin() {
    if (pinState.busy || !pinState.emp) return;
    const input = document.getElementById('pin-input');
    const pin = input.value;
    if (pin.length !== PIN_LENGTH) return;

    pinState.busy = true;
    renderPin();
    const emp = pinState.emp;
    const pvzId = pinState.pvzId;

    try {
        const hash = await hashPin(pin, pvzId, emp.id);

        if (pinState.mode === 'set') {
            // Записываем, только если ПИН ещё никто не успел задать (защита от гонки с другим устройством)
            const res = await firebase.database().ref(pinPath(pvzId, emp.id))
                .transaction(cur => (cur === null || cur === undefined) ? hash : undefined);

            if (res.committed || res.snapshot.val() === hash) {
                pinSuccess(emp);
            } else {
                // ПИН уже задан с другого устройства — переходим на обычную проверку
                pinState.hash = String(res.snapshot.val());
                applyPinMode('verify');
                pinFail();
            }
            return;
        }

        if (hash === pinState.hash) {
            pinSuccess(emp);
        } else {
            pinFail();
        }
    } catch (e) {
        console.error('Ошибка работы с ПИН-кодом:', e);
        const errEl = document.getElementById('error-message-pin');
        errEl.textContent = 'Не удалось сохранить/проверить ПИН-код: ' + friendlyDbError(e);
        errEl.style.display = 'block';
        pinClear();
    }
}

function pinSuccess(emp) {
    setTimeout(() => finishEmployeeLogin(emp), 220);   // даём дорисоваться последней звёздочке
}

// Неверный ПИН: звук failScan.mp3 + все поля трясутся
function pinFail() {
    if (typeof window.playErrorSound === 'function') window.playErrorSound();
    else { try { new Audio('failScan.mp3').play().catch(() => {}); } catch (e) {} }

    const boxes = document.getElementById('pin-boxes');
    boxes.classList.remove('shake');
    void boxes.offsetWidth;               // перезапуск анимации
    boxes.classList.add('shake');

    setTimeout(() => {
        boxes.classList.remove('shake');
        pinClear();
    }, 450);
}

function pinClear() {
    const input = document.getElementById('pin-input');
    input.value = '';
    pinState.lastValue = '';
    pinState.busy = false;
    renderPin();
    input.focus();
}
