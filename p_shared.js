// Режим слабого ПК применяется сразу при загрузке страницы
try { if (localStorage.getItem('wbLowPerf') === '1') document.documentElement.classList.add('low-perf'); } catch (e) {}

// Ненайденный товар нашёлся: убираем из возвратов, чтобы его снова можно было выдать
window.wbTakeBackNotFound = function (userData, code) {
    const list = Object.values(userData.returnsItems || []);
    const found = list.find(i => i && i.notFound && !i.confirmed && String(i.code) === String(code));
    if (!found) return null;
    userData.returnsItems = list.filter(i => i !== found);
    const rec = userData.receptionItems = Object.values(userData.receptionItems || []);
    let item = rec.find(r => r && String(r.code) === String(code));
    if (!item) { item = Object.assign({}, found, { date: found.acceptedAt || found.date }); rec.push(item); }
    ['notFound', 'status', 'isChecked', 'isVerified', 'isLost', 'isPaid', 'confirmed'].forEach(k => delete item[k]);
    return item;
};

const WB_DOWNLOAD_BASE_URL = 'https://stupendous-parfait-932d7e.netlify.app/';

const WB_CELL_VOICE_FROM = 1;
const WB_CELL_VOICE_TO = 999;

const WB_VOICE_SPEED = 1.4;
const WB_VOICE_SPEED_MAX = 1.5;

const WB_MIN_WINDOW_WIDTH = 1280;
const WB_MIN_WINDOW_HEIGHT = 720;

const WB_NO_SPEED_RE = /(^|\/)(failScan|successScan)\.mp3(\?|#|$)/i;

const WB_ASSETS_VERSION = '3';
const WB_ASSETS_FLAG_KEY = 'wb_assets_ready_v' + WB_ASSETS_VERSION;
const WB_ASSETS_COUNT_KEY = 'wb_assets_count_v' + WB_ASSETS_VERSION;
const WB_ASSETS_PROMPT_TS_KEY = 'wb_assets_prompt_ts';
const WB_DB_NAME = 'wb-pvz-voice';
const WB_DB_STORE = 'files';

try { localStorage.removeItem('wb_assets_ready_v1'); localStorage.removeItem('wb_assets_ready_v2'); } catch (e) {}

(function wbHotkeyCtrlD() {
    const isCtrlD = (e) => {
        if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return false;
        const k = String(e.key || '');
        return e.code === 'KeyD' || e.keyCode === 68 || k === 'd' || k === 'D' || k === 'в' || k === 'В';
    };
    window.addEventListener('keydown', (e) => {
        if (!isCtrlD(e)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.repeat) return;
        const path = window.location.pathname;
        const onIndex = path.endsWith('/') || path.includes('delivery.html');
        if (!onIndex) window.location.href = 'delivery.html';
    }, true);
})();

function wbBaseName(path) {
    const clean = String(path || '').split('#')[0].split('?')[0];
    return clean.substring(clean.lastIndexOf('/') + 1);
}

function wbSleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function wbOpenDb() {
    return new Promise((resolve, reject) => {
        if (!window.indexedDB) return reject(new Error('IndexedDB недоступен в этом браузере'));
        const req = indexedDB.open(WB_DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(WB_DB_STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('Не удалось открыть IndexedDB'));
    });
}

function wbDbPut(db, name, blob) {
    return new Promise((resolve, reject) => {
        const tx = db.transaction(WB_DB_STORE, 'readwrite');
        tx.objectStore(WB_DB_STORE).put(blob, name);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Запись отменена'));
    });
}

function wbDbHas(db, name) {
    return new Promise((resolve) => {
        try {
            const req = db.transaction(WB_DB_STORE).objectStore(WB_DB_STORE).count(name);
            req.onsuccess = () => resolve(req.result > 0);
            req.onerror = () => resolve(false);
        } catch (e) { resolve(false); }
    });
}

function wbDbLoadAll(db) {
    return new Promise((resolve, reject) => {
        const tx = db.transaction(WB_DB_STORE);
        const store = tx.objectStore(WB_DB_STORE);
        const keysReq = store.getAllKeys();
        const valsReq = store.getAll();
        tx.oncomplete = () => {
            const map = new Map();
            keysReq.result.forEach((k, i) => map.set(k, valsReq.result[i]));
            resolve(map);
        };
        tx.onerror = () => reject(tx.error);
    });
}

window.wbAssetsReady = function() {
    return localStorage.getItem(WB_ASSETS_FLAG_KEY) === 'true';
};

// Загруженные файлы в памяти страницы: имя -> Blob, и готовые blob:-ссылки
let wbVoiceBlobs = new Map();
const wbVoiceUrls = new Map();
let wbVoiceLoading = null;

window.wbDownloadState = {
    status: window.wbAssetsReady() ? 'done' : 'ask',
    done: 0, total: 0, failed: 0, message: ''
};

function wbRefreshDownloadUi() {
    if (typeof window.renderNotificationsList === 'function') window.renderNotificationsList();
    if (typeof window.updateBellIcon === 'function') window.updateBellIcon();
    if (typeof window.wbRenderSettingsDownload === 'function') window.wbRenderSettingsDownload();
}

function wbLoadVoiceFromDb() {
    wbVoiceLoading = wbOpenDb()
        .then(wbDbLoadAll)
        .then(map => {
            wbVoiceBlobs = map;
            // Проверка при каждом заходе: все ли файлы на месте?
            const need = parseInt(localStorage.getItem(WB_ASSETS_COUNT_KEY) || '0', 10);
            if (map.size === 0 || (need > 0 && map.size < need)) {
                // Флаг есть, а файлов в браузере нет или не хватает (очистили данные сайта) — просим загрузить заново
                localStorage.removeItem(WB_ASSETS_FLAG_KEY);
                window.wbDownloadState.status = 'ask';
                wbRefreshDownloadUi();
            }
        })
        .catch(e => console.warn('Не удалось прочитать озвучку из хранилища:', e))
        .then(() => { wbVoiceLoading = null; });
}

if (window.wbAssetsReady()) wbLoadVoiceFromDb();

if (!localStorage.getItem('voiceSpeedDefault14')) {
    localStorage.setItem('voiceSpeedCells', String(WB_VOICE_SPEED));
    localStorage.setItem('voiceSpeedPhrases', String(WB_VOICE_SPEED));
    localStorage.setItem('voiceSpeedDefault14', '1');
}

const WB_MP3_RE = /\.mp3(\?|#|$)/i;

function wbGetVoiceRate(src) {
    if (WB_NO_SPEED_RE.test(src)) return 1;
    const s = window.appVoiceSettings || {};
    const isCell = /(^|\/)\d+\.mp3(\?|#|$)/i.test(src);
    const v = parseFloat(isCell ? s.cellsSpeed : s.phrasesSpeed);
    return (v > 0) ? Math.min(Math.max(v, 0.5), WB_VOICE_SPEED_MAX) : WB_VOICE_SPEED;
}

function wbFileNameFromSrc(src) {
    try {
        const u = new URL(src, document.baseURI);
        const cloud = new URL(WB_DOWNLOAD_BASE_URL);
        if (u.origin !== cloud.origin && u.origin !== location.origin && location.protocol !== 'file:') return '';
        const p = decodeURIComponent(u.pathname);
        return p.substring(p.lastIndexOf('/') + 1);
    } catch (e) { return ''; }
}

function wbOriginalSrc(el) {
    const attr = el.getAttribute('src') || '';
    if (attr.indexOf('blob:') === 0) return el.__wbOrig || '';
    if (attr) return attr;
    const cur = el.currentSrc || '';
    return cur.indexOf('blob:') === 0 ? (el.__wbOrig || '') : cur;
}

function wbPrepareMedia(el) {
    try {
        const orig = wbOriginalSrc(el);
        if (!WB_MP3_RE.test(orig)) return;

        // 1) Если файл загружен — играем его из хранилища (мгновенно, без сети)
        const name = wbFileNameFromSrc(orig);
        const blob = (name && window.wbAssetsReady()) ? wbVoiceBlobs.get(name) : null;
        if (blob) {
            let url = wbVoiceUrls.get(name);
            if (!url) { url = URL.createObjectURL(blob); wbVoiceUrls.set(name, url); }
            if ((el.getAttribute('src') || '') !== url) { el.__wbOrig = orig; el.src = url; }
        }

        // 2) Скорость (failScan.mp3 и successScan.mp3 не трогаем)
        if (WB_NO_SPEED_RE.test(orig)) return;
        const rate = wbGetVoiceRate(orig);
        el.defaultPlaybackRate = rate;
        el.playbackRate = rate;
        el.preservesPitch = true;
        el.mozPreservesPitch = true;
        el.webkitPreservesPitch = true;
    } catch (e) { console.warn('wbPrepareMedia:', e); }
}

(function patchMedia() {
    const proto = window.HTMLMediaElement && HTMLMediaElement.prototype;
    if (!proto || proto.__wbPatched) return;
    proto.__wbPatched = true;

    // play(): перед запуском подменяем источник и ставим скорость
    const origPlay = proto.play;
    proto.play = function() {
        const self = this, args = arguments;
        const run = () => {
            wbPrepareMedia(self);
            // браузер сбрасывает скорость при загрузке файла — ставим её ещё раз, когда файл готов
            ['loadedmetadata', 'canplay', 'playing'].forEach(ev =>
                self.addEventListener(ev, () => wbPrepareMedia(self), { once: true }));
            return origPlay.apply(self, args);
        };
        // Если файлы ещё читаются из хранилища (первые доли секунды после открытия страницы) — ждём
        return wbVoiceLoading ? wbVoiceLoading.then(run) : run();
    };

    const desc = Object.getOwnPropertyDescriptor(proto, 'playbackRate');
    if (desc && desc.set && desc.configurable) {
        Object.defineProperty(proto, 'playbackRate', {
            configurable: true,
            enumerable: desc.enumerable,
            get: desc.get,
            set: function(v) {
                try {
                    const src = this.__wbOrig || this.getAttribute('src') || '';
                    if (WB_MP3_RE.test(src) && !WB_NO_SPEED_RE.test(src)) v = wbGetVoiceRate(src);
                } catch (e) {}
                desc.set.call(this, v);
            }
        });
    }

    ['loadstart', 'loadedmetadata', 'canplay', 'playing'].forEach(evName => {
        document.addEventListener(evName, e => {
            if (e.target && e.target.tagName === 'AUDIO') wbPrepareMedia(e.target);
        }, true);
    });

    // Если что-то сбросило скорость — возвращаем нужную
    document.addEventListener('ratechange', e => {
        const el = e.target;
        if (!el || el.tagName !== 'AUDIO') return;
        const orig = wbOriginalSrc(el);
        if (!WB_MP3_RE.test(orig) || WB_NO_SPEED_RE.test(orig)) return;
        const want = wbGetVoiceRate(orig);
        if (Math.abs(el.playbackRate - want) > 0.001) el.playbackRate = want;
    }, true);
})();

async function wbRegisterServiceWorker() {
    if (location.protocol === 'file:') {
        console.info('Приложение открыто как файл (file://): Service Worker здесь не поддерживается и не нужен.');
        return;
    }
    if (!('serviceWorker' in navigator)) {
        console.info('Service Worker недоступен (нужен HTTPS или localhost). Озвучка работает и без него.');
        return;
    }
    const tried = new Set();
    let lastErr = null;
    for (const path of ['sw.js', '/sw.js']) {
        const abs = new URL(path, document.baseURI).href;
        if (tried.has(abs)) continue;
        tried.add(abs);
        try {
            const reg = await navigator.serviceWorker.register(path);
            console.info('Service Worker зарегистрирован:', reg.scope);
            return;
        } catch (e) { lastErr = e; }
    }
    console.warn('Service Worker не зарегистрирован (не критично, озвучка работает без него). Причина:',
        lastErr && (lastErr.message || lastErr), '| Проверяйте, что файл sw.js открывается по адресу',
        Array.from(tried).join(' или '), 'и отдаётся как JavaScript.');
}
window.addEventListener('load', wbRegisterServiceWorker);

function wbIsInstalledApp() {
    return window.matchMedia('(display-mode: standalone)').matches ||
           window.matchMedia('(display-mode: window-controls-overlay)').matches ||
           window.matchMedia('(display-mode: minimal-ui)').matches ||
           window.navigator.standalone === true;
}

function wbIsTouchPhone() {
    return window.matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 700;
}

let wbResizeTimer = null;
function wbEnforceMinWindowSize() {
    if (!wbIsInstalledApp() || wbIsTouchPhone()) return;
    const needW = window.outerWidth < WB_MIN_WINDOW_WIDTH;
    const needH = window.outerHeight < WB_MIN_WINDOW_HEIGHT;
    if (!needW && !needH) return;
    try {
        window.resizeTo(
            Math.max(window.outerWidth, WB_MIN_WINDOW_WIDTH),
            Math.max(window.outerHeight, WB_MIN_WINDOW_HEIGHT)
        );
    } catch (e) { /* браузер не разрешил */ }
}

(function initMinWindowSize() {
    if (!wbIsInstalledApp() || wbIsTouchPhone()) return;
    const st = document.createElement('style');
    st.textContent = `html { min-width: ${WB_MIN_WINDOW_WIDTH}px; min-height: ${WB_MIN_WINDOW_HEIGHT}px; }`;
    (document.head || document.documentElement).appendChild(st);

    wbEnforceMinWindowSize();
    window.addEventListener('load', wbEnforceMinWindowSize);
    window.addEventListener('focus', wbEnforceMinWindowSize);
    window.addEventListener('resize', () => {
        clearTimeout(wbResizeTimer);
        wbResizeTimer = setTimeout(wbEnforceMinWindowSize, 150);
    });
})();

// Список файлов для скачивания: ТОЛЬКО озвучка ячеек (цифры) с сервера
function wbCollectDownloadList() {
    const list = [];
    for (let i = WB_CELL_VOICE_FROM; i <= WB_CELL_VOICE_TO; i++) {
        list.push({ name: i + '.mp3', url: new URL(i + '.mp3', WB_DOWNLOAD_BASE_URL).href });
    }
    return list;
}

// force = true — «Обновить»: перекачать вообще всё заново
window.wbStartAssetsDownload = async function(force) {
    const st = window.wbDownloadState;
    if (st.status === 'loading') return;
    force = (force === true);
    const wasReady = window.wbAssetsReady();

    st.status = 'loading'; st.done = 0; st.failed = 0; st.total = 0; st.message = ''; st.preparing = true;
    wbRefreshDownloadUi();

    let db;
    try {
        db = await wbOpenDb();
    } catch (e) {
        // Браузер не даёт хранить файлы — не мешаем работе: озвучка будет играть из сети, но скорость применяем
        console.warn('Хранилище браузера недоступно (' + (e.message || e) + '). Файлы будут играть из сети, скорость применена.');
        localStorage.setItem(WB_ASSETS_FLAG_KEY, 'true');
        localStorage.removeItem(WB_ASSETS_PROMPT_TS_KEY);
        st.preparing = false; st.status = 'done';
        wbRefreshDownloadUi();
        return;
    }

    const files = wbCollectDownloadList();
    st.total = files.length; st.preparing = false;
    wbRefreshDownloadUi();

    let saved = 0, missing = 0, index = 0, netErrors = 0, aborted = false, lastUi = 0;
    const tick = () => {
        const now = Date.now();
        if (now - lastUi > 100 || st.done >= st.total) { lastUi = now; wbRefreshDownloadUi(); }
    };

    const worker = async () => {
        while (index < files.length && !aborted) {
            const item = files[index++];
            const name = item.name;
            try {
                if (!force && await wbDbHas(db, name)) { saved++; st.done++; tick(); continue; }
                let finished = false, lastErr = '';
                for (let attempt = 1; attempt <= 2 && !finished; attempt++) {
                    try {
                        const res = await fetch(item.url, { cache: force ? 'reload' : 'no-cache' });
                        if (res.ok) {
                            const ct = (res.headers.get('content-type') || '').toLowerCase();
                            // Сервер вернул html вместо mp3 (страница-заглушка) — такого файла нет
                            if (ct.indexOf('text/html') !== -1) { missing++; finished = true; break; }
                            const blob = await res.blob();
                            if (!blob.size) { missing++; finished = true; break; }
                            const type = ct.indexOf('audio/') === 0 ? ct.split(';')[0] : 'audio/mpeg';
                            await wbDbPut(db, name, new Blob([blob], { type }));
                            saved++; finished = true;
                        } else if (res.status >= 500 || res.status === 429 || res.status === 408) {
                            lastErr = name + ': HTTP ' + res.status;
                            await wbSleep(300 * attempt);
                        } else {
                            missing++; finished = true; 
                        }
                    } catch (e) {
                        lastErr = name + ': ' + (e.message || e);
                        netErrors++;
                        await wbSleep(300 * attempt);
                    }
                }
                if (!finished) { st.failed++; if (!aborted) st.message = lastErr; }
                if (saved === 0 && netErrors >= 8) {
                    aborted = true;
                    st.message = 'Нет доступа к серверу озвучки (' + WB_DOWNLOAD_BASE_URL + '). Проверьте интернет соединение';
                }
            } catch (e) {
                st.failed++; st.message = name + ': ' + (e.message || e);
            }
            st.done++;
            tick();
        }
    };
    await Promise.all(Array.from({ length: 8 }, () => worker()));
    st.done = st.total;

    console.info(`Загрузка файлов: сохранено ${saved}, не найдено на сервере ${missing}, ошибок ${st.failed}`);

    if (st.failed === 0 && saved > 0) {
        try {
            wbVoiceBlobs = await wbDbLoadAll(db);
            // новые файлы — новые ссылки (старые отпускаем чуть позже, чтобы не оборвать играющий звук)
            const oldUrls = Array.from(wbVoiceUrls.values());
            wbVoiceUrls.clear();
            setTimeout(() => oldUrls.forEach(u => { try { URL.revokeObjectURL(u); } catch (e) {} }), 15000);
        } catch (e) { console.warn(e); }
        localStorage.setItem(WB_ASSETS_FLAG_KEY, 'true');
        localStorage.setItem(WB_ASSETS_COUNT_KEY, String(wbVoiceBlobs.size));
        localStorage.removeItem(WB_ASSETS_PROMPT_TS_KEY);
        st.status = 'done';
        wbRefreshDownloadUi();
        if (typeof window.addGlobalNotification === 'function') {
            window.addGlobalNotification(force ? 'Озвучка обновлена' : 'Озвучка загружена',
                'Загружено файлов: ' + wbVoiceBlobs.size + '. ');
        }
        return;
    }

    if (force && wasReady) {
        // Обновление не удалось, но прежние файлы на месте — продолжаем работать с ними
        st.status = 'done';
        st.message = 'Не удалось обновить озвучку' + (st.message ? ': ' + st.message : '') + '. Используются ранее загруженные файлы.';
    } else {
        st.status = 'error';
        if (st.failed === 0 && saved === 0) {
            st.message = 'Не удалось обновить озвучку. Повторите попытку.';
        }
    }
    wbRefreshDownloadUi();
};

function wbEscapeHtml(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

// Время, когда программа впервые обнаружила, что озвучка не загружена (для даты в уведомлении)
function wbPromptTimestamp() {
    let ts = localStorage.getItem(WB_ASSETS_PROMPT_TS_KEY);
    if (!ts) { ts = new Date().toISOString(); localStorage.setItem(WB_ASSETS_PROMPT_TS_KEY, ts); }
    return ts;
}

// Дата уведомления: ДД.ММ.ГГГГ в ЧЧ:ММ (московское время, как и везде в программе)
window.wbFormatNotifDate = function(iso) {
    const t = new Date(iso).getTime();
    if (isNaN(t)) return '';
    return window.formatEpochToMSK(t).replace(' ', ' в ');
};

// Карточка-напоминание в «Уведомлениях»: озвучка не загружена
function wbBuildDownloadCard() {
    const st = window.wbDownloadState;
    if (st.status === 'done') return null;
    const div = document.createElement('div');
    div.className = 'custom-notif-card has-date';
    let text = '', btn = '';
    if (st.status === 'loading') {
        const pct = st.total ? Math.round(st.done / st.total * 100) : 0;
        text = st.total ? `Загрузка озвучки... ${pct}% (${st.done} из ${st.total})` : 'Загрузка озвучки... подготовка';
        btn = `<div style="margin-top:10px; height:8px; background:#e5e5e5; border-radius:4px; overflow:hidden;"><div style="height:100%; width:${pct}%; background:var(--primary); transition:width .2s;"></div></div>`;
    } else if (st.status === 'error') {
        text = 'Не удалось загрузить озвучку ячеек.' + (st.message ? '<br><small>' + wbEscapeHtml(st.message) + '</small>' : '');
        btn = '<button class="primary-btn" id="wb-assets-open-settings-btn" style="margin-top:10px; width:100%;">Открыть настройки</button>';
    } else {
        text = 'Для корректной работы ПО необходимо загрузить озвучку. Для этого нажмите на кнопку ниже.';
        btn = '<button class="primary-btn" id="wb-assets-open-settings-btn" style="margin-top:10px; width:100%;">Открыть настройки</button>';
    }
    div.innerHTML = `
        <img src="warning.svg" class="custom-notif-icon" alt="Warning">
        <div class="custom-notif-body">
            <div class="custom-notif-title">Загрузка озвучки</div>
            <div class="custom-notif-text">${text}</div>
            ${btn}
        </div>
        <div class="custom-notif-date">${wbEscapeHtml(window.wbFormatNotifDate(wbPromptTimestamp()))}</div>
    `;
    const open = div.querySelector('#wb-assets-open-settings-btn');
    if (open) open.addEventListener('click', () => {
        if (typeof toggleModal === 'function') {
            toggleModal('notifications-modal', false);
            toggleModal('settings-modal', true);
        }
    });
    return div;
}

// Блок «Загрузка озвучки» внутри окна «Настройки»
window.wbRenderSettingsDownload = function() {
    const box = document.getElementById('voice-download-box');
    if (!box) return;
    const st = window.wbDownloadState;
    const ready = window.wbAssetsReady();

    if (st.status === 'loading') {
        const pct = st.total ? Math.min(100, Math.round(st.done / st.total * 100)) : 0;
        if (box.dataset.mode !== 'loading') {
            box.dataset.mode = 'loading';
            box.innerHTML = `
                <div class="wb-win-ring">
                    <svg viewBox="0 0 80 80" aria-hidden="true">
                        <circle class="wb-ring-track" cx="40" cy="40" r="34"></circle>
                        <circle class="wb-ring-arc" cx="40" cy="40" r="34"></circle>
                    </svg>
                    <div class="wb-win-pct" id="wb-dl-pct">0%</div>
                </div>
                <div class="wb-dl-text">
                    <div class="wb-dl-title">Загрузка озвучки...</div>
                    <div class="wb-dl-sub" id="wb-dl-count"></div>
                </div>`;
        }
        const pctEl = document.getElementById('wb-dl-pct');
        const cntEl = document.getElementById('wb-dl-count');
        if (pctEl) pctEl.textContent = pct + '%';
        if (cntEl) cntEl.textContent = st.total ? `Обработано файлов: ${st.done} из ${st.total}` : 'Подготовка...';
        return;
    }

    box.dataset.mode = ready ? 'done' : 'ask';
    const count = parseInt(localStorage.getItem(WB_ASSETS_COUNT_KEY) || '0', 10);
    const err = st.message ? `<div class="wb-dl-error">${wbEscapeHtml(st.message)}</div>` : '';
    if (ready) {
        box.innerHTML = `
            <div class="wb-dl-text">
                <div class="wb-dl-title"><img src="success.svg" alt="" class="wb-dl-ok"> Озвучка ячеек загружена</div>
                <div class="wb-dl-sub">${count ? 'Файлов в памяти приложения: ' + count + '. ' : ''}Цифры играют мгновенно, без интернета.</div>
                ${err}
            </div>
            <button class="primary-btn wb-dl-btn" id="wb-dl-btn" data-force="1">Обновить</button>`;
    } else {
        const msg = st.status === 'error' && st.message
            ? ''
            : '<div class="wb-dl-sub">Загрузка необязательна, но для корректной работы лучше загрузить и периодически проверять обновление</div>';
        box.innerHTML = `
            <div class="wb-dl-text">
                <div class="wb-dl-title">Озвучка не загружена</div>
                ${msg}${err}
            </div>
            <button class="primary-btn wb-dl-btn" id="wb-dl-btn" data-force="0">Загрузить</button>`;
    }
};

// Один раз за сессию сами открываем уведомления, чтобы пользователь увидел вопрос «Загрузить?»
function wbPromptDownloadOnce() {
    if (window.wbDownloadState.status !== 'ask') return;
    if (sessionStorage.getItem('wbPromptShown') === '1') return;
    sessionStorage.setItem('wbPromptShown', '1');
    setTimeout(() => {
        if (window.wbDownloadState.status === 'ask' && typeof toggleModal === 'function') {
            toggleModal('notifications-modal', true);
        }
    }, 800);
}

const firebaseConfig = {
  apiKey: "AIzaSyDoo1pOT8-36p9hxkbQ1eXN86T00l8PnhM",
  authDomain: "wb-pvz-93bff.firebaseapp.com",
  databaseURL: "https://wb-pvz-93bff-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "wb-pvz-93bff",
  storageBucket: "wb-pvz-93bff.firebasestorage.app",
  messagingSenderId: "871114565078",
  appId: "1:871114565078:web:10fa66d1a3bd8cd0c7b077",
  measurementId: "G-C77XFHBBCT"
};

if (!firebase.apps.length) {
    firebase.initializeApp(firebaseConfig);
}
const auth = firebase.auth();
const database = firebase.database();

let localUserCache = null;
const wbClampSpeed = (v) => { v = parseFloat(v); return (v >= 1) ? String(Math.min(v, WB_VOICE_SPEED_MAX)) : String(WB_VOICE_SPEED); };
window.appVoiceSettings = {
    cellsSpeed: wbClampSpeed(localStorage.getItem('voiceSpeedCells')),
    phrasesSpeed: wbClampSpeed(localStorage.getItem('voiceSpeedPhrases')),
    endIssueVoice: localStorage.getItem('voiceEndIssue') || '1'
};

const SPLASH_DURATION = 5000;
const splashStartTime = Date.now();
let isSplashDone = sessionStorage.getItem('splashShown') === 'true';

window.getMSKDate = function() {
    const now = new Date();
    const utc = now.getTime() + (now.getTimezoneOffset() * 60000);
    return new Date(utc + (3600 * 1000 * 3));
}

window.formatEpochToMSK = function(epochMs) {
    const d = new Date(epochMs);
    const utc = d.getTime() + (d.getTimezoneOffset() * 60000);
    const mskDate = new Date(utc + (3600 * 1000 * 3));
    const dd = String(mskDate.getDate()).padStart(2, '0');
    const mm = String(mskDate.getMonth() + 1).padStart(2, '0');
    const yyyy = mskDate.getFullYear();
    const hh = String(mskDate.getHours()).padStart(2, '0');
    const min = String(mskDate.getMinutes()).padStart(2, '0');
    return `${dd}.${mm}.${yyyy} ${hh}:${min}`;
}

window.copyToClipboard = function(text) {
    navigator.clipboard.writeText(text).then(() => {
        showAlert('Скопировано!', false);
    }).catch(err => {
        console.error('Ошибка копирования', err);
    });
};

function waitForSplash(callback) {
    // На страницах с loader.js отдельной заставки нет — не ждём
    if (window.wbLoader) { callback(); return; }

    if (isSplashDone) {
        const splashScreen = document.getElementById('splash-screen');
        if (splashScreen) {
            splashScreen.style.display = 'none';
            splashScreen.classList.add('hidden');
        }
        callback();
        return;
    }
    const elapsed = Date.now() - splashStartTime;
    const remaining = SPLASH_DURATION - elapsed;
    
    if (remaining > 0) {
        setTimeout(() => { finishSplash(callback); }, remaining);
    } else {
        finishSplash(callback);
    }
}

function finishSplash(callback) {
    sessionStorage.setItem('splashShown', 'true');
    isSplashDone = true;
    const splashScreen = document.getElementById('splash-screen');
    if (splashScreen) {
        splashScreen.classList.add('hidden');
        setTimeout(() => {
            splashScreen.style.display = 'none';
            callback();
        }, 500);
    } else {
        callback();
    }
}

// ПВЗ после новой регистрации лежит в pvz/{pvzId}, а не в users/{uid}/pvzInfo
let localPvzInfo = null;

function currentPvzId() { return String(localStorage.getItem('savedPvzId') || ''); }

// ДАННЫЕ КАЖДОГО ПВЗ ХРАНЯТСЯ ОТДЕЛЬНО: pvzData/{pvzId}
// (раньше всё лежало в users/{uid}/data — поэтому у всех ПВЗ одного аккаунта данные были общими)
async function loadPvzData(uid, profile) {
    const pvzId = currentPvzId();
    if (!pvzId) return {};
    const cacheKey = 'pvzDataCache_' + pvzId;

    const ref = database.ref('pvzData/' + pvzId);
    let data = null;
    try {
        // ВСЕГДА берём свежие данные с сервера (кэш вкладки больше не подменяет их — иначе
        // после обновления страницы изменения с другого устройства не были бы видны)
        const snap = await ref.once('value');
        data = snap.exists() ? snap.val() : null;
    } catch (e) {
        console.warn('Не удалось получить данные с сервера:', e);
        throw e; // без свежих данных страницу не открываем
    }

    // Разовый перенос старых общих данных аккаунта — только в ПВЗ, с которого аккаунт был создан
    if (data === null && profile && String(profile.pvzId) === pvzId) {
        try {
            const legacy = await database.ref('users/' + uid + '/data').once('value');
            if (legacy.exists()) {
                data = legacy.val();
                await ref.set(data);
            }
        } catch (e) { console.warn('Перенос старых данных не удался:', e); }
    }
    if (data === null || typeof data !== 'object') data = {};
    try { sessionStorage.setItem(cacheKey, JSON.stringify(data)); } catch (e) {}
    wbLastSynced = wbSnapshotKeys(data);
    return data;
}

async function loadPvzInfo() {
    const pvzId = localStorage.getItem('savedPvzId');
    if (!pvzId) return;
    const cacheKey = 'pvzCache_' + pvzId;
    try {
        const cached = sessionStorage.getItem(cacheKey);
        if (cached) localPvzInfo = JSON.parse(cached); // запасная копия, ниже берём свежую
        const snap = await database.ref('pvz/' + pvzId).once('value');
        if (snap.exists()) {
            localPvzInfo = snap.val();
            sessionStorage.setItem(cacheKey, JSON.stringify(localPvzInfo));
        }
    } catch (e) { console.error('Ошибка загрузки данных ПВЗ:', e); }
}

function getActivePvz() {
    const currentPvzId = String(localStorage.getItem('savedPvzId') || '');
    let found = null;
    if (localPvzInfo) {
        found = localPvzInfo;
    } else {
        // запасной вариант: старая структура users/{uid}/pvzInfo
        const info = localUserCache ? localUserCache.pvzInfo : null;
        if (info) {
            const idOf = p => String((p && (p.pvzId || p.id)) || '');
            if (Array.isArray(info)) {
                found = info.find(p => idOf(p) === currentPvzId) || info[0];
            } else if (info.pvzId || info.id) {
                found = info;
            } else {
                const arr = Object.values(info).filter(p => p && typeof p === 'object');
                found = arr.find(p => idOf(p) === currentPvzId) || arr[0];
            }
        }
    }
    found = found || {};
    return Object.assign({}, found, { pvzId: found.pvzId || found.id || currentPvzId || undefined });
}

auth.onAuthStateChanged(async user => {
    const isAuthPage = window.location.pathname.includes('index.html') || window.location.pathname.includes('register.html');
    
    if (user) {
        const hasPvz = localStorage.getItem('savedPvzId');
        const hasManager = sessionStorage.getItem('currentManager');
        
        if (!hasPvz || !hasManager) {
            waitForSplash(() => {
                if (!isAuthPage) window.location.href = 'index.html';
            });
        } else {
            if (isAuthPage) {
                window.location.href = 'delivery.html';
            } else {
                try {
                    // 1) Карточка ПВЗ — проверяем, что этот аккаунт имеет право работать с выбранным ПВЗ
                    await loadPvzInfo();
                    if (localPvzInfo && localPvzInfo.ownerId && localPvzInfo.ownerId !== user.uid) {
                        localStorage.removeItem('savedPvzId');
                        sessionStorage.removeItem('currentManager');
                        sessionStorage.removeItem('currentManagerId');
                        sessionStorage.removeItem('currentManagerRole');
                        window.location.href = 'index.html';
                        return;
                    }

                    // 2) Профиль аккаунта (почта, телефон) — общий для всех ПВЗ аккаунта, БЕЗ данных ПВЗ
                    const snapshot = await database.ref('users/' + user.uid).once('value');
                    if (!snapshot.exists()) { auth.signOut(); return; }
                    const profile = snapshot.val();
                    delete profile.data;
                    sessionStorage.setItem('userCache_' + user.uid, JSON.stringify(profile));
                    localUserCache = profile;

                    // 3) Данные ИМЕННО ЭТОГО ПВЗ
                    localUserCache.data = await loadPvzData(user.uid, profile);
                    cleanupOldHistory(user.uid);
                } catch(e) {
                    console.error("Ошибка синхронизации:", e);
                    if (window.wbLoader) { window.wbLoader.fail(); return; }
                }

                waitForSplash(() => {
                    try { runAppLogic(); }
                    finally { if (window.wbLoader) window.wbLoader.dataReady(); }
                });
            }
        }
    } else {
        waitForSplash(() => {
            if (!isAuthPage) window.location.href = 'index.html';
        });
    }
});

let wbLastSynced = {};          // раздел -> нормализованная строка того, что уже лежит на сервере
let wbRealtimeRef = null;
let wbConnected = false;
let wbSyncRunning = false;

// Приводим данные к виду, в котором их хранит Firebase (пустые массивы/объекты и null исчезают,
// массивы и объекты с числовыми ключами сравниваются одинаково) — чтобы не считать «изменением» то, чем оно не является
function wbNorm(v) {
    if (v === null || v === undefined) return undefined;
    if (Array.isArray(v)) {
        const o = {};
        v.forEach((x, i) => { const n = wbNorm(x); if (n !== undefined) o[i] = n; });
        return Object.keys(o).length ? o : undefined;
    }
    if (typeof v === 'object') {
        const o = {};
        Object.keys(v).forEach(k => { const n = wbNorm(v[k]); if (n !== undefined) o[k] = n; });
        return Object.keys(o).length ? o : undefined;
    }
    if (typeof v === 'number' && !isFinite(v)) return undefined;
    return v;
}
function wbStableStringify(v) {
    if (v === undefined) return 'u';
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + wbStableStringify(v[k])).join(',') + '}';
}
function wbStable(v) { return wbStableStringify(wbNorm(v)); }
function wbSnapshotKeys(data) {
    const m = {};
    Object.keys(data || {}).forEach(k => { const n = wbNorm(data[k]); if (n !== undefined) m[k] = wbStableStringify(n); });
    return m;
}
function wbCleanCopy(data) {
    // JSON-копия: убирает undefined/функции, которые Firebase не принимает
    try { return JSON.parse(JSON.stringify(data || {})); } catch (e) { return {}; }
}

async function syncDataToFirebase(uid, userObject) {
    const pvzId = currentPvzId();
    if (!uid || !userObject || !pvzId) return;
    const prevSynced = wbLastSynced;
    try {
        const data = wbCleanCopy(userObject.data);
        const newSnap = wbSnapshotKeys(data);

        // Что именно изменилось относительно сервера
        const updates = {};
        let hasChanges = false;
        Object.keys(newSnap).forEach(k => {
            if (newSnap[k] !== prevSynced[k]) { updates[k] = data[k]; hasChanges = true; }
        });
        Object.keys(prevSynced).forEach(k => {
            if (!(k in newSnap)) { updates[k] = null; hasChanges = true; }
        });

        try { sessionStorage.setItem('pvzDataCache_' + pvzId, JSON.stringify(data)); } catch (e) {}
        updateAllBadges();
        if (!hasChanges) return;

        wbLastSynced = newSnap;
        try {
            await database.ref('pvzData/' + pvzId).update(updates);
        } catch (err) {
            wbLastSynced = prevSynced;      // не получилось — при следующем сохранении отправим снова
            throw err;
        }
    } catch (error) {
        console.error("Ошибка при сохранении данных:", error);
        showAlert("Не удалось сохранить данные на сервер", true);
    }
}

// Подключение к серверу (индикатор Firebase)
function wbWatchConnection() {
    try {
        database.ref('.info/connected').on('value', s => { wbConnected = s.val() === true; });
    } catch (e) {}
}
function wbWaitConnected(ms) {
    return new Promise(resolve => {
        if (wbConnected) return resolve(true);
        const started = Date.now();
        const t = setInterval(() => {
            if (wbConnected) { clearInterval(t); resolve(true); }
            else if (Date.now() - started >= ms) { clearInterval(t); resolve(false); }
        }, 150);
    });
}
function wbWithTimeout(promise, ms, message) {
    return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(message || 'Превышено время ожидания')), ms);
        Promise.resolve(promise).then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
    });
}

// Перерисовка всего, что зависит от данных, после изменений с другого устройства
function wbNotifyDataUpdated() {
    try { updateAllBadges(); } catch (e) {}
    try { renderNotificationsList(); } catch (e) {}
    try { updateBellIcon(); } catch (e) {}
    ['renderDeliveries', 'renderReceptionHistory'].forEach(fn => {
        try { if (typeof window[fn] === 'function') window[fn](); } catch (e) { console.warn(fn, e); }
    });
    // Любая страница может подписаться: document.addEventListener('wb-data-updated', () => { ...перерисовать... })
    try { document.dispatchEvent(new CustomEvent('wb-data-updated')); } catch (e) {}
}

function wbStartRealtime() {
    const pvzId = currentPvzId();
    if (!pvzId || wbRealtimeRef) return;
    wbWatchConnection();
    wbRealtimeRef = database.ref('pvzData/' + pvzId);
    wbRealtimeRef.on('value', snap => {
        if (!localUserCache) return;
        let remote = snap.exists() ? snap.val() : {};
        if (remote === null || typeof remote !== 'object') remote = {};
        wbLastSynced = wbSnapshotKeys(remote);                       // именно это сейчас лежит на сервере
        if (wbStable(remote) === wbStable(localUserCache.data || {})) return;   // своё же эхо — ничего не делаем
        localUserCache.data = remote;
        try { sessionStorage.setItem('pvzDataCache_' + pvzId, JSON.stringify(remote)); } catch (e) {}
        wbNotifyDataUpdated();
    }, err => console.error('Ошибка живой синхронизации:', err));
}

// ----- Полноэкранное окно «Пожалуйста, подождите…» -----
function wbSyncOverlayEl() {
    let el = document.getElementById('wb-sync-overlay');
    if (!el) {
        el = document.createElement('div');
        el.id = 'wb-sync-overlay';
        el.innerHTML = `
            <div class="wb-sync-box">
                <div class="wb-sync-icon" id="wb-sync-icon"></div>
                <div class="wb-sync-title" id="wb-sync-title"></div>
                <div class="wb-sync-text" id="wb-sync-text"></div>
                <div class="wb-sync-actions" id="wb-sync-actions"></div>
            </div>`;
        document.body.appendChild(el);
    }
    return el;
}
function wbSyncSetState(state, message) {
    const el = wbSyncOverlayEl();
    const icon = document.getElementById('wb-sync-icon');
    const title = document.getElementById('wb-sync-title');
    const text = document.getElementById('wb-sync-text');
    const actions = document.getElementById('wb-sync-actions');
    actions.innerHTML = '';
    el.classList.add('visible');
    el.dataset.state = state;
    if (state === 'loading') {
        icon.innerHTML = '<div class="wb-sync-spinner"></div>';
        title.textContent = 'Пожалуйста, подождите...';
        text.textContent = 'Выполняется синхронизация данных...';
    } else if (state === 'success') {
        icon.innerHTML = '<img src="success.svg" alt="Успешно" class="wb-sync-result-icon">';
        title.textContent = 'Готово';
        text.textContent = 'Данные синхронизированы и отправлены на сервер';
    } else {
        icon.innerHTML = '<img src="error.svg" alt="Ошибка" class="wb-sync-result-icon">';
        title.textContent = 'Ошибка синхронизации';
        text.textContent = message || 'Не удалось синхронизировать данные';
        const retry = document.createElement('button');
        retry.className = 'primary-btn';
        retry.textContent = 'Повторить';
        retry.onclick = () => window.wbRunFullSync();
        const close = document.createElement('button');
        close.className = 'secondary-btn';
        close.textContent = 'Закрыть';
        close.onclick = wbSyncHideOverlay;
        actions.appendChild(retry);
        actions.appendChild(close);
    }
}
function wbSyncHideOverlay() {
    const el = document.getElementById('wb-sync-overlay');
    if (el) el.classList.remove('visible');
}

// Принудительная полная синхронизация: ВСЕ данные ПВЗ отправляются на сервер и подтверждаются им
window.wbRunFullSync = async function () {
    if (wbSyncRunning) return;
    wbSyncRunning = true;
    wbSyncSetState('loading');
    const minShow = wbSleep(1000);      // чтобы окно не мигало, если всё прошло мгновенно
    try {
        const uid = auth.currentUser ? auth.currentUser.uid : null;
        const pvzId = currentPvzId();
        if (!uid || !pvzId || !localUserCache) throw new Error('Данные ещё не загружены. Подождите и повторите.');
        if (navigator.onLine === false) throw new Error('Нет подключения к интернету.');

        const connected = await wbWaitConnected(8000);
        if (!connected) throw new Error('Нет связи с сервером. Проверьте интернет и повторите.');

        const data = wbCleanCopy(localUserCache.data);
        // set() завершается только после подтверждения сервером — значит, данные на сервере на 100%
        await wbWithTimeout(database.ref('pvzData/' + pvzId).set(data), 20000, 'Сервер не ответил вовремя. Повторите попытку.');

        wbLastSynced = wbSnapshotKeys(data);
        try { sessionStorage.setItem('pvzDataCache_' + pvzId, JSON.stringify(data)); } catch (e) {}
        wbNotifyDataUpdated();

        await minShow;
        wbSyncSetState('success');
        setTimeout(() => {
            const el = document.getElementById('wb-sync-overlay');
            if (el && el.dataset.state === 'success') wbSyncHideOverlay();
        }, 1600);
    } catch (err) {
        console.error('Ошибка синхронизации:', err);
        await minShow;
        let msg = (err && err.message) ? err.message : 'Не удалось синхронизировать данные';
        if ((err && err.code === 'PERMISSION_DENIED') || /permission[_ ]denied/i.test(msg)) {
            msg = 'Нет прав на запись данных этого ПВЗ.';
        }
        wbSyncSetState('error', msg);
        try { playErrorSound(); } catch (e) {}
    } finally {
        wbSyncRunning = false;
    }
};

// Кнопка синхронизации на телефоне: пункт в меню «Еще» (добавляется на любой странице, где это меню есть)
function wbInjectMobileSyncItem() {
    const menu = document.getElementById('mobile-more-menu-content');
    if (!menu || document.getElementById('mobile-sync-btn')) return;
    const item = document.createElement('div');
    item.className = 'mm-item mm-sync';
    item.id = 'mobile-sync-btn';
    item.innerHTML = '<img src="recycle.svg" alt="" class="mm-sync-icon"><span>Синхронизация</span>';
    item.addEventListener('click', () => {
        menu.classList.remove('visible');
        window.wbRunFullSync();
    });
    menu.insertBefore(item, menu.firstChild);
}

function cleanupOldHistory(uid) {
    if (!localUserCache || !localUserCache.data || !localUserCache.data.issuedHistory) return;
    const history = localUserCache.data.issuedHistory;
    const now = Date.now();
    const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
    const cleanHistory = history.filter(entry => {
        const entryDate = new Date(entry.date).getTime();
        return (now - entryDate) < fourteenDaysMs;
    });
    if (cleanHistory.length !== history.length) {
        localUserCache.data.issuedHistory = cleanHistory;
        syncDataToFirebase(uid, localUserCache);
    }
}

window.getUserData = function() {
    if (!localUserCache) return {};
    if (typeof localUserCache.data === 'undefined') localUserCache.data = {};
    return localUserCache.data;
}

window.saveUserData = function(dataObject) {
    const uid = auth.currentUser ? auth.currentUser.uid : null;
    if (!uid || !localUserCache) return;
    localUserCache.data = dataObject;
    syncDataToFirebase(uid, localUserCache);
}

window.generateDeliveriesForToday = function() {
    const userData = getUserData();
    const mskNow = getMSKDate();
    const todayStr = mskNow.toISOString().split('T')[0];

    // Поставки хранятся за всё время: список только пополняется, старые дни не удаляются
    if (!userData.deliveries || !Array.isArray(userData.deliveries.list)) {
        userData.deliveries = { date: null, list: [] };
    }
    const store = userData.deliveries;

    // Старым записям (без поля day) проставляем день, когда они были созданы
    let changed = false;
    store.list.forEach(del => {
        if (!del.day) { del.day = store.date || todayStr; changed = true; }
    });

    if (store.date !== todayStr) {
        const deliveries = [];

        const makeEpochFromMSK = (h, m, addDays = 0) => {
            const d = getMSKDate();
            if (addDays > 0) d.setDate(d.getDate() + addDays);
            d.setUTCHours(h - 3, m, 0, 0); 
            return d.getTime();
        };

        const getRandomBetween = (startMs, endMs) => {
            return startMs + Math.floor(Math.random() * (endMs - startMs));
        };

        let arrNight = getRandomBetween(makeEpochFromMSK(0, 0), makeEpochFromMSK(4, 0));
        deliveries.push({ id: 'night', day: todayStr, actArrive: arrNight, deadline: makeEpochFromMSK(10, 0), type: 'night', notified: false });

        if (Math.random() < 0.10) {
            let arrMorning = getRandomBetween(makeEpochFromMSK(9, 30), makeEpochFromMSK(10, 0));
            deliveries.push({ id: 'morning', day: todayStr, actArrive: arrMorning, deadline: arrMorning + 3600000, type: 'morning', notified: false });
        }

        let arrDay1 = getRandomBetween(makeEpochFromMSK(13, 0), makeEpochFromMSK(14, 0));
        deliveries.push({ id: 'day1', day: todayStr, actArrive: arrDay1, deadline: arrDay1 + 3600000, type: 'day1', notified: false });

        let arrDay2 = getRandomBetween(makeEpochFromMSK(16, 0), makeEpochFromMSK(18, 0));
        deliveries.push({ id: 'day2', day: todayStr, actArrive: arrDay2, deadline: arrDay2 + 3600000, type: 'day2', notified: false });

        if (Math.random() < 0.05) {
            let arrLate = getRandomBetween(makeEpochFromMSK(20, 0), makeEpochFromMSK(22, 0));
            deliveries.push({ id: 'late', day: todayStr, actArrive: arrLate, deadline: makeEpochFromMSK(10, 0, 1), type: 'late', notified: false });
        }

        // Добавляем новый день к уже сохранённым, а не заменяем их
        store.list = store.list.concat(deliveries);
        store.date = todayStr;
        changed = true;
    }

    if (changed) saveUserData(userData);
    return store.list;
}

window.checkDeliveries = function() {
    const userData = getUserData();
    if (!userData.deliveries) return;
    const nowMs = Date.now();
    let changed = false;

    userData.deliveries.list.forEach(del => {
        if (nowMs >= del.actArrive && !del.notified) {
            del.notified = true;
            changed = true;
            window.addGlobalNotification('Поставки', 'Прибыла поставка! Не забудьте принять в течении указанного времени в разделе Приемка');
        }
    });
    if (changed) {
        saveUserData(userData);
        if (typeof window.renderDeliveries === 'function') window.renderDeliveries();
    }
}

window.renderDeliveries = function() {
    const listContainer = document.getElementById('delivery-time-list');
    if(!listContainer) return;
    const userData = getUserData();
    const deliveries = userData.deliveries ? userData.deliveries.list : [];
    const nowMs = Date.now();
    listContainer.innerHTML = '';
    
    const visibleDeliveries = deliveries.filter(del => nowMs >= del.actArrive);

    if(visibleDeliveries.length === 0) {
         listContainer.innerHTML = '<p style="text-align:center; color:var(--text-secondary-color);">Нет активных поставок</p>';
         return;
    }

    // Все поставки за всё время: свежие сверху
    visibleDeliveries.sort((a,b) => b.actArrive - a.actArrive).forEach(del => {
        const isExpired = nowMs > del.deadline;

        let statusClass = 'active';
        if(isExpired) statusClass = 'expired';

        const iconColorClass = statusClass === 'active' ? 'active' : 'expired';
        
        let arriveStr = `${formatEpochToMSK(del.actArrive)}`;
        let deadlineStr = `${formatEpochToMSK(del.deadline)}`;

        listContainer.innerHTML += `
            <div class="delivery-item">
                <div class="delivery-icon-box ${iconColorClass}">
                    <i class="far fa-clock"></i>
                </div>
                <div class="delivery-info">
                    <div class="delivery-info-line">Принять до: ${deadlineStr}</div>
                    <div class="delivery-info-line" style="color:var(--text-secondary-color);">Время прибытия: ${arriveStr}</div>
                </div>
            </div>
        `;
    });
}

window.addGlobalNotification = function(title, text, silentSound) {
    const userData = getUserData();
    if (!userData.notifications) userData.notifications = [];
    const newNotif = {
        id: Date.now().toString() + Math.random().toString(36).substr(2, 5),
        title: title,
        text: text,
        timestamp: new Date().toISOString()
    };
    userData.notifications.push(newNotif);
    saveUserData(userData);
    
    renderNotificationsList();
    updateBellIcon();

    if (!silentSound) {
        let notifSound = document.getElementById('global-notif-sound');
        if (!notifSound) {
            notifSound = document.createElement('audio');
            notifSound.id = 'global-notif-sound';
            notifSound.src = 'notification_sound.mp3';
            notifSound.preload = 'auto';
            document.body.appendChild(notifSound);
        }
        notifSound.currentTime = 0;
        notifSound.play().catch(e => console.log('Audio error:', e));
    }

    showAlert(`${title}: ${text}`, false);
};
window.removeNotification = function(id) {
    const userData = getUserData();
    if (!userData.notifications) return;
    userData.notifications = userData.notifications.filter(n => n.id !== id);
    saveUserData(userData);
    
    renderNotificationsList();
    updateBellIcon();
};
window.clearAllNotifications = function() {
    const userData = getUserData();
    userData.notifications = [];
    saveUserData(userData);
    
    renderNotificationsList();
    updateBellIcon();
};
window.updateBellIcon = function() {
    const icon = document.getElementById('header-bell-icon');
    if (!icon) return;
    
    const userData = getUserData();
    const hasUnread = (userData.notifications && userData.notifications.length > 0) || window.wbDownloadState.status !== 'done';
    
    if (hasUnread) {
        icon.src = 'option_fixed.svg';
        icon.style.filter = 'none';
    } else {
        icon.src = 'notification_bell.svg';
        icon.style.filter = '';
    }
};

window.renderNotificationsList = function() {
    const notifList = document.getElementById('notifications-list');
    if (!notifList) return;
    const userData = getUserData();
    const notifications = userData.notifications || [];
    
    notifList.innerHTML = '';

    // Карточка «Загрузка элементов ПО» (не хранится в Firebase, исчезает после загрузки)
    const downloadCard = wbBuildDownloadCard();
    if (downloadCard) notifList.appendChild(downloadCard);

    if (notifications.length === 0) {
        if (downloadCard) return;
        notifList.innerHTML = '<div class="empty-message" style="text-align: center; color: var(--text-secondary-color); padding: 20px 0;"> Нет новых уведомлений</div>';
        return;
    }
    
    notifications.sort((a,b) => new Date(b.timestamp) - new Date(a.timestamp)).forEach(n => {
        const div = document.createElement('div');
        div.className = 'custom-notif-card has-date';
        div.innerHTML = `
            <img src="warning.svg" class="custom-notif-icon" alt="Warning">
            <div class="custom-notif-body">
                <div class="custom-notif-title">${n.title}</div>
                <div class="custom-notif-text">${n.text}</div>
            </div>
            <button class="custom-notif-close" onclick="removeNotification('${n.id}')">&times;</button>
            <div class="custom-notif-date">${window.wbFormatNotifDate(n.timestamp)}</div>
        `;
        notifList.appendChild(div);
    });
};

const SURPLUS_CHANCE_CELL = 0.87;           // шанс, что после проверки излишку назначится ячейка
const SURPLUS_CHANCE_NONE = 0.12;           // шанс, что ячейки не будет (остаётся в «Возвратах»); остаток (1%) — товар исчезает
const SURPLUS_CHECK_MIN_MS = 1 * 60 * 1000;
const SURPLUS_CHECK_MAX_MS = 30 * 60 * 1000;

window.surplusRollOutcome = function() {
    const r = Math.random();
    if (r < SURPLUS_CHANCE_CELL) return 'cell';
    if (r < SURPLUS_CHANCE_CELL + SURPLUS_CHANCE_NONE) return 'none';
    return 'lost';
};

window.surplusRollCheckMs = function() {
    return SURPLUS_CHECK_MIN_MS + Math.floor(Math.random() * (SURPLUS_CHECK_MAX_MS - SURPLUS_CHECK_MIN_MS + 1));
};

const NAV_PLUS_ONE_MS = 2400;

window.showNavPlusOne = function() {
    // --- десктоп: серая плашка-счётчик ---
    const badge = document.getElementById('returns-nav-badge');
    if (badge && badge.offsetWidth > 0) {
        if (badge._plusOneTimer) { clearTimeout(badge._plusOneTimer); badge._plusOneTimer = null; }
        badge.querySelectorAll('.nav-plus-one').forEach(old => old.remove());
        badge.classList.remove('has-plus-one');
        void badge.offsetWidth;                       // перезапуск анимации, если «+1» приходят подряд

        const el = document.createElement('span');
        el.className = 'nav-plus-one';
        el.textContent = '+1';
        badge.appendChild(el);
        // сколько места надо освободить справа от числа внутри плашки
        badge.style.setProperty('--p1w', (el.offsetWidth + 3) + 'px');
        badge.classList.add('has-plus-one');

        badge._plusOneTimer = setTimeout(() => {
            badge._plusOneTimer = null;
            badge.classList.remove('has-plus-one');
            badge.style.removeProperty('--p1w');
            if (el.parentNode) el.parentNode.removeChild(el);
        }, NAV_PLUS_ONE_MS + 100);
    }

    // --- телефон: пункт «Вернуть» в нижней навигации ---
    document.querySelectorAll('.mobile-bottom-nav .mb-nav-item').forEach(item => {
        const isReturns = (item.getAttribute('onclick') || '').indexOf('returns.html') !== -1 || item.id === 'mb-nav-returns';
        if (!isReturns || item.offsetWidth === 0) return;
        item.querySelectorAll('.nav-plus-one-m').forEach(old => old.remove());
        const el = document.createElement('span');
        el.className = 'nav-plus-one-m';
        el.textContent = '+1';
        item.appendChild(el);
        setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, NAV_PLUS_ONE_MS + 100);
    });
};

// Ячейки активных заказов (клиент на ПВЗ) — излишку такую ячейку не назначаем
function surplusBusyCells(userData) {
    const busy = new Set();
    (Array.isArray(userData && userData.activeOrders) ? userData.activeOrders : []).forEach(o => {
        String(o && o.cell != null ? o.cell : '').split(',').map(c => c.trim()).filter(c => /^\d+$/.test(c))
            .forEach(c => busy.add(parseInt(c, 10)));
    });
    return busy;
}

// Ячейка для излишка назначается в момент окончания проверки
function surplusPickCell(userData) {
    const changes = (userData && userData.cellChanges) || {};
    const busy = surplusBusyCells(userData);
    let cell;
    for (let i = 0; i < 60; i++) {
        cell = String(Math.floor(Math.random() * 900) + 1).padStart(3, '0');
        if (!changes[cell] && !busy.has(parseInt(cell, 10))) break;
    }
    return cell;
}

function surplusRandomBoxCode() {
    return 'TRBX' + String(Math.floor(Math.random() * 10000000000)).padStart(10, '0');
}

// Излишек с назначенной ячейкой становится обычным товаром в ячейке (без сканирования в «Приёмке»)
function surplusPlaceInCell(userData, s, now) {
    if (!Array.isArray(userData.receptionItems)) userData.receptionItems = [];
    // защита от дубля: товар с таким кодом уже лежит в ячейке
    if (userData.receptionItems.some(i => i && String(i.code) === String(s.code))) return;
    userData.receptionItems.push({
        code: s.code,
        barcode: s.barcode || Math.floor(1000000000 + Math.random() * 9000000000).toString(),
        cell: s.cell || surplusPickCell(userData),
        name: s.name || 'Товар',
        image: s.image || '',
        price: s.price !== undefined ? s.price : 0,
        date: new Date(now).toISOString(),
        isDefective: false,
        isAdult: !!s.isAdult,
        isNoBarcode: false,
        isFragile: !!s.isFragile,
        size: s.size || '',
        color: s.color || '',
        packageContents: s.packageContents || '',
        isReturnable: s.isReturnable !== undefined ? s.isReturnable : true,
        isRefusal: s.isRefusal === true,
        productLink: s.productLink || '',
        boxCode: s.boxCode || surplusRandomBoxCode(),
        fromSurplus: true        // попал в ячейку сам после проверки (ещё в «Принять снова»): good_already_accepted.mp3 на нём не играет
    });
}

// Переводит созревшие излишки дальше. Вызывается при старте и каждые 5 секунд на любой странице.
window.processSurplusChecks = function() {
    const userData = getUserData();
    const list = Array.isArray(userData.surplusItems) ? userData.surplusItems : [];
    if (!list.length) return;
    const now = Date.now();
    const keep = [];
    let changed = false;

    list.forEach(s => {
        if (!s) return;

        // Уже проверенный излишек с ячейкой: убеждаемся, что он лежит в ячейках (на случай старых данных)
        if (s.status === 'ready') {
            const before = (userData.receptionItems || []).length;
            surplusPlaceInCell(userData, s, now);
            if ((userData.receptionItems || []).length !== before) changed = true;
            keep.push(s);
            return;
        }

        // Ещё проверяется (у каждого излишка своё время: 1–30 минут) или уже обработан
        if (s.status !== 'checking' || now < Number(s.checkUntil || 0)) { keep.push(s); return; }

        changed = true;
        if (s.outcome === 'cell' || s.outcome === 'accept') {
            // Выпала ячейка: товар появляется в ячейке и в разделе «Принять снова»
            s.cell = surplusPickCell(userData);
            s.status = 'ready';
            s.readyAt = now;
            surplusPlaceInCell(userData, s, now);
            keep.push(s);
        } else if (s.outcome === 'lost') {
            // Выпал шанс исчезнуть — товар просто пропадает
        } else {
            // Ячейки нет — остаётся в «Возвратах» без плашки «на проверке»: ячейка «-», «Товар - излишек», тот же ШК
            s.status = 'unassigned';
            s.cell = '';
            s.checkedAt = now;
            keep.push(s);
        }
    });

    if (changed) {
        userData.surplusItems = keep;
        saveUserData(userData);
        updateAllBadges();
        if (typeof window.onSurplusChanged === 'function') window.onSurplusChanged();
    }
};

let isAppLogicRun = false;

function runAppLogic() {
    if (isAppLogicRun) return;
    isAppLogicRun = true;

    renderDesktopHeader();
    populateSharedElements();
    attachSharedEventListeners();
    wbInjectMobileSyncItem();
    wbStartRealtime();          // изменения с других устройств приходят мгновенно
    updateAllBadges();
    
    generateDeliveriesForToday();
    setInterval(checkDeliveries, 10000);
    processSurplusChecks();
    setInterval(processSurplusChecks, 5000); 
    renderNotificationsList();
    updateBellIcon();
    
    initFirebaseScannerBridge();
    wbWatchTicketReplies();
    wbPromptDownloadOnce();
    
    const path = window.location.pathname;
    if ((path.endsWith('/') || path.includes('delivery.html')) && typeof initIndexPage === 'function') initIndexPage();
    else if (path.includes('p.html') && typeof initPriemkaTovaryPage === 'function') initPriemkaTovaryPage();
    else if (path.includes('returns.html') && typeof initVozvratTovaryPage === 'function') initVozvratTovaryPage();
    else if (path.includes('r2.html') && typeof initVozvratKorobkiPage === 'function') initVozvratKorobkiPage();
    else if (path.includes('r3.html') && typeof initVozvratKartonPage === 'function') initVozvratKartonPage();
    else if (path.includes('r4.html') && typeof initVozvratUtilPage === 'function') initVozvratUtilPage();
    else if (path.includes('fines.html') && typeof initFinesPage === 'function') initFinesPage();
    else if (path.includes('rating.html') && typeof initRatingPage === 'function') initRatingPage();
    else if (path.includes('box_stats.html') && typeof initBoxStatsPage === 'function') initBoxStatsPage();
    else if (path.includes('p2.html') && typeof initPriemkaSmenaYacheykiPage === 'function') initPriemkaSmenaYacheykiPage();
    else if (path.includes('p3.html') && typeof initPriemkaPovtornayaPage === 'function') initPriemkaPovtornayaPage();
}

function renderDesktopHeader() {
    const headerContainer = document.getElementById('desktop-header-container');
    if (!headerContainer) return;

    const currentPath = window.location.pathname;
    const isIndex = currentPath.endsWith('/') || currentPath.includes('delivery.html');
    const isP = currentPath.includes('p.html') || currentPath.includes('p2.html') || currentPath.includes('p3.html');
    const isReturns = currentPath.includes('returns.html') || currentPath.includes('r2.html') || currentPath.includes('r3.html') || currentPath.includes('r4.html');
    const isMore = currentPath.includes('more.html');
    headerContainer.innerHTML = `
        <div class="header-left-controls">
            <div class="toolbar-btn" id="burger-menu" aria-label="Меню"><img src="points_menu.svg" alt="Меню" class="header-icon"></div>
            <div class="toolbar-btn" id="show-qr-btn" aria-label="QR-код ПВЗ"><img src="delivery-qr-pvz_resized.svg" alt="QR ПВЗ" class="header-icon"></div>
            <div class="toolbar-btn" id="search-redirect-btn" aria-label="Информация о товаре"><img src="search_loupe.svg" alt="Информация о товаре" class="header-icon"></div>
        </div>
        <nav class="main-nav">
            <div class="nav-center">
                <button class="nav-btn ${isIndex ? 'active' : ''}" onclick="location.href='delivery.html'">
                    <div class="nav-icon-wrapper">
                        <img src="delivery.svg" alt="Выдача" class="nav-icon">
                        <div class="nav-badge" id="order-count-badge" style="display: none;">0</div>
                    </div>
                    <span class="nav-text">Выдача</span>
                </button>
                <button class="nav-btn ${isP ? 'active' : ''}" onclick="location.href='p.html'">
                    <div class="nav-icon-wrapper">
                        <img src="accept.svg" alt="Приёмка" class="nav-icon">
                    </div>
                    <span class="nav-text">Приёмка</span>
                </button>
                <button class="nav-btn ${isReturns ? 'active' : ''}" onclick="location.href='returns.html'">
                    <div class="nav-icon-wrapper">
                        <img src="returns.svg" alt="Возврат" class="nav-icon">
                        <div class="nav-badge" id="returns-nav-badge" style="display: none;">0</div>
                    </div>
                    <span class="nav-text">Возврат</span>
                </button>
                <button class="nav-btn ${isMore ? 'active' : ''}" onclick="location.href='more.html'">
                    <div class="nav-icon-wrapper">
                        <img src="grid-cards.svg" alt="Еще" class="nav-icon">
                    </div>
                    <span class="nav-text">Еще</span>
                </button>
            </div>
        </nav>
        <div class="header-right-controls">
            <div class="toolbar-btn" id="sync-btn" aria-label="Синхронизация данных"><img src="recycle.svg" alt="Синхронизация" class="header-icon" id="header-sync-icon"></div>
            <div class="toolbar-btn" id="notifications-btn" aria-label="Уведомления"><img src="option_fixed.svg" alt="Уведомления" class="header-icon" id="header-bell-icon"></div>
            <div class="toolbar-btn" id="chat-bot-btn" aria-label="Чат-бот помощник"><img src="chat.svg" alt="Чат-бот помощник" class="header-icon"></div>
        </div>
    `;
}

const onboardingItemsList = [
    { id: 'ob-issue', title: 'Выдача', text: 'Отсканируйте QR-код клиента или введите 4 цифры телефона и 6 цифр кода. Выберите товары для выдачи и нажмите "Выдать" или "Оплатить и выдать".' },
    { id: 'ob-reception', title: 'Приемка', text: 'Отсканируйте ШК товара. Программа сама назначит ячейку или вы можете положить в предложенную. Озвучка подскажет номер.' },
    { id: 'ob-rec-no-bc', title: 'Приемка без ШК', text: 'Если на товаре нет ШК или он поврежден, нажмите кнопку "Принять без ШК" (или через меню "Проблемы с QR"), введите код с упаковки или переместите товар в "Возвраты", выбрав соответствующую причину.' },
    { id: 'ob-cell-change', title: 'Смена ячейки', text: 'Перейдите во вкладку "Смена ячейки", отсканируйте товар, выберите новую ячейку (из предложенных или введите вручную) и подтвердите перенос сканированием товаров из ячейки.' },
    { id: 'ob-returns', title: 'Возврат', text: 'Отказные товары попадают во вкладку "Возвраты -> Товары". Отсканируйте стикер возвратной коробки (вкладка Коробки), затем ШК товара, чтобы добавить его в коробку.' },
    { id: 'ob-ret-home', title: 'Возврат из дома', text: 'В разделе Возвраты нажмите "Возврат от клиента". Отсканируйте QR-код из приложения клиента, отсканируйте товар, проверьте статус (одобрено) и добавьте товар в коробку.' },
    { id: 'ob-ret-home-no-bc', title: 'Возврат из дома и товар без шк', text: 'Если при возврате от клиента ШК не читается, в модальном окне нажмите "На товаре нет ШК", выберите товар из истории клиента вручную и добавьте в возвратную коробку.' },
    { id: 'ob-util', title: 'Утилизация', text: 'Перейдите во вкладку "Утиль". Отказные товары, хранящиеся в ПВЗ более 14 дней, появляются здесь. Нажмите "Утилизировать все" для удаления их из базы и подготовки к вывозу.' },
    { id: 'ob-defect', title: 'Отметка о браке', text: 'При приемке нажмите "Принять с браком". Либо в карточке товара на выдаче/возврате нажмите кнопку "Брак". При оформлении возврата бракованного товара потребуется заполнить форму с 4 фото и указанием причины.' },
    { id: 'ob-info', title: 'Информация о товаре', text: 'Нажмите на иконку Поиска (лупа) в верхней панели или в боковом меню. Отсканируйте ШК товара, чтобы узнать его текущий статус, ячейку и историю операций в ПВЗ.' },
    { id: 'ob-repack', title: 'Переупаковка', text: 'При обработке возврата выберите подходящий сейф-пакет (маленький, средний, большой или без пакета), отсканируйте новый стикер ПВЗ и привяжите его к товару в программе.' },
    { id: 'ob-cardboard', title: 'Возврат картона', text: 'Перейдите во вкладку "Возвраты -> Картон", отсканируйте ШК новой пустой коробки, укажите количество сложенного в неё картона (до 16 единиц) и закройте коробку.' }
];

function initSharedCountrySelector(wrapperId) {
    const wrapper = document.getElementById(wrapperId);
    if (!wrapper) return;
    
    const selector = wrapper.querySelector('.custom-country-selector');
    const selectedFlag = wrapper.querySelector('.flag-img');
    const list = wrapper.querySelector('.country-dropdown-list');
    const prefixSpan = wrapper.querySelector('.phone-prefix');
    const phoneInput = wrapper.querySelector('.phone-input');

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

function populateSharedElements() {
    const currentPvzId = localStorage.getItem('savedPvzId');
    const currentRole = sessionStorage.getItem('currentManagerRole') || 'employee';
    const activePvz = getActivePvz();

    const userPvzId = activePvz.pvzId || '?';
    const userAddress = activePvz.address || '?';
    const userAddressJs = String(userAddress).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;');
    const userEmployeeId = sessionStorage.getItem('currentManagerId') || activePvz.employeeId || '?';
    const currentManager = sessionStorage.getItem('currentManager') || 'Сотрудник';
    const userEmail = activePvz.email || (localUserCache && localUserCache.email ? localUserCache.email : 'N/A');
    const userPhone = activePvz.phone || (localUserCache && localUserCache.phone ? localUserCache.phone : 'N/A');

    document.querySelectorAll('.sidebar-version').forEach(div => {
        if(div) div.innerHTML = `ID ${userPvzId}<br>V1.12.2`;
    });
    
    document.querySelectorAll('.sidebar-logo').forEach(logo => {
        if (!logo.querySelector('.sidebar-divider')) {
            const divider = document.createElement('hr');
            divider.className = 'sidebar-divider';
            logo.appendChild(divider);
        }
    });

    const helpMenu = document.getElementById('help-menu');
    if (helpMenu) {
        helpMenu.innerHTML = `
        <div class="help-menu-content">
            <div class="help-header" style="justify-content: flex-end; margin-bottom: 10px;">
                <button class="icon-btn" id="close-help-btn" style="color: var(--gray-dark); font-size: 1.8rem; background: transparent; border: none; cursor: pointer;">&times;</button>
            </div>
            <div class="pvz-info" style="background: transparent; padding: 0; border: none;">
                <div class="menu-info-row">
                    <div class="menu-info-text"><strong>ID ПВЗ:</strong> <span id="menu-pvz-id">${userPvzId}</span></div>
                    <button class="menu-copy-btn" onclick="copyToClipboard('ID ПВЗ: ${userPvzId}')" title="Копировать"><img src="copy.svg" alt="Copy"></button>
                </div>
                <div class="menu-info-row">
                    <div class="menu-info-text" title="${userAddress}"><strong>Адрес:</strong> <span id="menu-pvz-address">${userAddress}</span></div>
                    <button class="menu-copy-btn" onclick="copyToClipboard('${userAddressJs}')" title="Копировать"><img src="copy.svg" alt="Copy"></button>
                </div>
                <div class="menu-info-row">
                    <div class="menu-info-text"><strong>ID сотрудника:</strong> <span id="menu-emp-id">${userEmployeeId}</span></div>
                    <button class="menu-copy-btn" onclick="copyToClipboard('${userEmployeeId}')" title="Копировать"><img src="copy.svg" alt="Copy"></button>
                </div>
            </div>
            <hr class="menu-divider" style="margin: 15px 0;">
            <button class="menu-button" onclick="location.href='search.html'">
                <img src="search_loupe.svg" class="menu-icon-svg" alt="" style="width: 20px; height: 20px; filter: grayscale(100%); opacity: 0.7; margin-right: 10px;"> Информация о товаре
            </button>
            <hr class="menu-divider" style="margin: 15px 0;">
            <div class="onboarding-accordion">
                <button class="menu-button onboarding-header" style="margin-top: 0;">
                    <img src="onboarding.svg" class="menu-icon-svg" alt="" style="width: 20px; height: 20px; margin-right: 10px;">
                    <span style="flex-grow: 1; text-align: left; font-weight: 600;">Как работать с программой</span>
                    <i class="fas fa-chevron-down onboarding-chevron" style="transition: transform 0.2s;"></i>
                </button>
                <div class="onboarding-content" style="display: none; flex-direction: column; gap: 5px; padding: 10px 5px 0 5px;">
                    ${onboardingItemsList.map(item => `
                        <div class="onboarding-item" data-id="${item.id}">
                            <img src="success.svg" alt="+" style="width: 18px; height: 18px; flex-shrink: 0;">
                            <span style="font-size: 0.95rem; color: var(--text-primary-color);">${item.title}</span>
                        </div>
                    `).join('')}
                </div>
            </div>
            <button class="menu-button" id="settings-menu-btn">
                <img src="set.svg" class="menu-icon-svg" alt="" style="width: 20px; height: 20px; margin-right: 10px;"> Настройки
            </button>
            <button class="menu-button" onclick="location.href='register_rools.html'">
                <img src="scanner.svg" class="menu-icon-svg" alt="" style="width: 20px; height: 20px; margin-right: 10px;"> Регистрация рулонов с наклейками
            </button>
            <button class="menu-button" id="leave-feedback-btn-menu">
                <img src="star.svg" class="menu-icon-svg" alt="" style="width: 20px; height: 20px; margin-right: 10px;"> Оставить отзыв
            </button>
            <hr class="menu-divider" style="margin: 15px 0;">
            <div class="onboarding-accordion custom-accordion">
                <button class="menu-button custom-accordion-header" style="margin-top: 0;">
                    <img src="like.svg" class="menu-icon-svg" alt="" style="width: 20px; height: 20px; margin-right: 10px;">
                    <span style="flex-grow: 1; text-align: left; font-weight: 600;">Полезные ссылки</span>
                    <i class="fas fa-chevron-down custom-accordion-chevron" style="transition: transform 0.2s;"></i>
                </button>
                <div class="custom-accordion-content" style="display: none; flex-direction: column; gap: 5px; padding: 10px 5px 0 5px;">
                    <div class="onboarding-item" onclick="window.open('https://pvz.wb.ru/', '_blank')">
                        <img src="home2.svg" alt="" style="width: 18px; height: 18px; flex-shrink: 0; filter: grayscale(100%); opacity: 0.6; margin-right: 10px;">
                        <span style="font-size: 0.95rem; color: var(--text-primary-color);">Промо-сайт WB ПВЗ</span>
                    </div>
                    <div class="onboarding-item" onclick="window.open('https://t.me/s/wbpvzlearning', '_blank')">
                        <img src="info.svg" alt="" style="width: 18px; height: 18px; flex-shrink: 0; margin-right: 10px;">
                        <span style="font-size: 0.95rem; color: var(--text-primary-color);">Новостной канал</span>
                    </div>
                </div>
            </div>
            <hr class="menu-divider" style="margin: 15px 0;">
            <div class="onboarding-accordion custom-accordion">
                <button class="menu-button custom-accordion-header" style="margin-top: 0;">
                    <img src="dots.svg" class="menu-icon-svg" alt="" style="width: 20px; height: 20px; margin-right: 10px;">
                    <span style="flex-grow: 1; text-align: left; font-weight: 600;">Дополнительный функционал</span>
                    <i class="fas fa-chevron-down custom-accordion-chevron" style="transition: transform 0.2s;"></i>
                </button>
                <div class="custom-accordion-content" style="display: none; flex-direction: column; gap: 5px; padding: 10px 5px 0 5px;">
                    ${currentRole === 'owner' ? `
                    <div class="onboarding-item" id="manage-employees-btn">
                        <img src="user.svg" alt="" style="width: 18px; height: 18px; flex-shrink: 0; margin-right: 10px;">
                        <span style="font-size: 0.95rem; color: var(--text-primary-color);">Управление сотрудниками</span>
                    </div>` : ''}
                    <div class="onboarding-item" id="scanner-settings-btn">
                        <img src="scanner-set.svg" alt="" style="width: 18px; height: 18px; flex-shrink: 0; margin-right: 10px;">
                        <span style="font-size: 0.95rem; color: var(--text-primary-color);">Работа со сканером</span>
                    </div>
                </div>
            </div>
            <hr class="menu-divider" style="margin: 15px 0;">
            <button class="menu-button" id="exit-btn" style="color: var(--error);">
                <img src="log-out.svg" class="menu-icon-svg" alt="" style="width: 20px; height: 20px; margin-right: 10px;"> Выйти
            </button>
        </div>`;
    }

    if (currentRole === 'owner' && !document.getElementById('employee-management-modal')) {
        const empModal = document.createElement('div');
        empModal.id = 'employee-management-modal';
        empModal.className = 'fullscreen-modal';
        empModal.innerHTML = `
        <div class="modal-content" style="max-width: 600px;">
            <button class="close-modal-btn">&times;</button>
            <h2>Управление сотрудниками</h2>
            <button class="primary-btn full-width-btn" id="add-employee-trigger" style="margin-bottom: 15px;"><i class="fas fa-user-plus"></i> Добавить сотрудника</button>
            <div id="employee-list-container" class="employee-list"></div>
        </div>`;
        document.body.appendChild(empModal);

        const empFormModal = document.createElement('div');
        empFormModal.id = 'employee-form-modal';
        empFormModal.className = 'fullscreen-modal';
        empFormModal.innerHTML = `
        <div class="modal-content" style="max-width: 500px; text-align: left;">
            <button class="close-modal-btn">&times;</button>
            <h2 id="emp-form-title" style="margin-bottom: 20px;">Добавить сотрудника</h2>
            <input type="hidden" id="emp-edit-id">
            <div class="input-group"><div class="phone-input-wrapper"><input type="text" id="emp-last-name" placeholder="Фамилия" required></div></div>
            <div class="input-group"><div class="phone-input-wrapper"><input type="text" id="emp-first-name" placeholder="Имя" required></div></div>
            <div class="input-group"><div class="phone-input-wrapper"><input type="text" id="emp-patronymic" placeholder="Отчество"></div></div>
            <div class="input-group"><label>Дата рождения</label><div class="phone-input-wrapper"><input type="date" id="emp-dob" required></div></div>
            <hr style="margin: 20px 0; border: none; border-top: 1px solid var(--border-color);">
            <h3 style="margin-bottom: 15px;">Контактные данные</h3>
            
            <div class="input-group">
                <div class="custom-phone-group" id="emp-phone-wrapper">
                    <div class="custom-country-selector">
                        <div class="selected-country">
                            <img class="flag-img" src="ru.svg" alt="flag">
                            <i class="fas fa-chevron-down"></i>
                        </div>
                        <ul class="country-dropdown-list">
                            <li data-code="7" data-prefix="+7" data-length="10" data-img="ru.svg"><img src="ru.svg" alt="ru"> <span>+7</span></li>
                            <li data-code="375" data-prefix="+375" data-length="9" data-img="by.svg"><img src="by.svg" alt="by"> <span>+375</span></li>
                            <li data-code="7" data-prefix="+7" data-length="10" data-img="kz.svg"><img src="kz.svg" alt="kz"> <span>+7</span></li>
                            <li data-code="374" data-prefix="+374" data-length="8" data-img="ar.svg"><img src="ar.svg" alt="ar"> <span>+374</span></li>
                            <li data-code="996" data-prefix="+996" data-length="9" data-img="kg.svg"><img src="kg.svg" alt="kg"> <span>+996</span></li>
                            <li data-code="998" data-prefix="+998" data-length="9" data-img="uz.svg"><img src="uz.svg" alt="uz"> <span>+998</span></li>
                            <li data-code="995" data-prefix="+995" data-length="9" data-img="ge.svg"><img src="ge.svg" alt="ge"> <span>+995</span></li>
                            <li data-code="992" data-prefix="+992" data-length="9" data-img="tj.svg"><img src="tj.svg" alt="tj"> <span>+992</span></li>
                            <li data-code="993" data-prefix="+993" data-length="8" data-img="tm.svg"><img src="tm.svg" alt="tm"> <span>+993</span></li>
                            <li data-code="994" data-prefix="+994" data-length="9" data-img="az.svg"><img src="az.svg" alt="az"> <span>+994</span></li>
                            <li data-code="90" data-prefix="+90" data-length="10" data-img="tr.svg"><img src="tr.svg" alt="tr"> <span>+90</span></li>
                            <li data-code="972" data-prefix="+972" data-length="9" data-img="iz.svg"><img src="iz.svg" alt="iz"> <span>+972</span></li>
                            <li data-code="380" data-prefix="+380" data-length="9" data-img="ua.svg"><img src="ua.svg" alt="ua"> <span>+380</span></li>
                            <li data-code="44" data-prefix="+44" data-length="10" data-img="uk.svg"><img src="uk.svg" alt="uk"> <span>+44</span></li>
                        </ul>
                    </div>
                    
                    <div class="phone-input-wrapper">
                        <span class="phone-prefix">+7</span>
                        <input type="tel" class="phone-input" id="emp-phone" required inputmode="numeric" placeholder="Телефон" data-country-code="7" maxlength="10">
                    </div>
                </div>
            </div>

            <!-- E-MAIL СДЕЛАН ОБЯЗАТЕЛЬНЫМ (required) -->
            <div class="input-group">
                <div class="phone-input-wrapper">
                    <input type="email" id="emp-email" placeholder="E-mail" required>
                </div>
            </div>

            <div class="input-group">
                <label>Кем является:</label>
                <div class="custom-form-select" id="emp-role-wrapper">
                    <span class="selected-val" id="emp-role-selected-text">Менеджер</span>
                    <i class="fas fa-chevron-down"></i>
                    <ul class="custom-select-dropdown" id="emp-role-dropdown">
                        <li data-value="employee">Менеджер</li>
                        <li data-value="owner">Собственник ПВЗ</li>
                    </ul>
                </div>
                <input type="hidden" id="emp-role" value="employee">
            </div>
            <button class="primary-btn full-width-btn" id="save-employee-btn" style="margin-top: 10px;">Сохранить</button>
        </div>`;
        document.body.appendChild(empFormModal);
        
        setupCustomRoleSelector();
        initSharedCountrySelector('emp-phone-wrapper');
    }

    if (!document.getElementById('logout-choice-modal')) {
        const logoutModal = document.createElement('div');
        logoutModal.id = 'logout-choice-modal';
        logoutModal.className = 'fullscreen-modal';
        logoutModal.innerHTML = `
        <div class="modal-content">
            <button class="close-modal-btn">&times;</button>
            <h2>Выход</h2>
            <p>Выберите вариант выхода из системы:</p>
            <div class="modal-buttons-container">
                <button class="primary-btn" id="change-employee-btn">Сменить сотрудника</button>
                <button class="primary-btn" id="change-pvz-btn">Сменить ПВЗ</button>
                <button class="secondary-btn" id="full-logout-btn" style="color: var(--error); border-color: var(--error);">Выйти полностью</button>
            </div>
        </div>`;
        document.body.appendChild(logoutModal);
    }

    if (!document.getElementById('confirm-delete-modal')) {
        const delModal = document.createElement('div');
        delModal.id = 'confirm-delete-modal';
        delModal.className = 'fullscreen-modal';
        delModal.innerHTML = `
        <div class="modal-content">
            <h2>Удаление сотрудника</h2>
            <p>Вы уверены, что хотите удалить этого сотрудника?</p>
            <div class="modal-buttons-container">
                <button class="secondary-btn" id="cancel-delete-btn">Отмена</button>
                <button class="primary-btn" id="confirm-delete-action-btn" style="background: var(--error);">Да, удалить</button>
            </div>
        </div>`;
        document.body.appendChild(delModal);
    }

    if (!document.getElementById('notifications-modal')) {
        const notifModal = document.createElement('div');
        notifModal.id = 'notifications-modal';
        notifModal.className = 'fullscreen-modal';
        notifModal.innerHTML = `
            <div class="modal-content notifications-modal-content" style="text-align: left;">
                <button class="close-modal-btn">&times;</button>
                <h2 style="margin-bottom: 20px;">Уведомления</h2>
                <div id="notifications-list"></div>
                <button id="clear-notifications-btn" class="secondary-btn full-width-btn" style="margin-top: 15px; flex-shrink: 0;" onclick="clearAllNotifications()">Стереть все</button>
            </div>
        `;
        document.body.appendChild(notifModal);
    }

    if (!document.getElementById('chat-bot-panel')) {
        const chatPanel = document.createElement('div');
        chatPanel.id = 'chat-bot-panel';
        chatPanel.className = 'chat-bot-panel';
        chatPanel.innerHTML = `
            <div class="chat-header">
                <h2>Чат-бот помощник</h2>
                <button class="close-chat-btn" id="close-chat-btn">&times;</button>
            </div>
            <div class="chat-messages" id="chat-messages-container">
                <div class="chat-message bot">Привет! Я твой виртуальный помощник. Выбери нужную тему ниже.</div>
            </div>
            <div class="chat-options">
                <button class="chat-option-btn" data-question="Как принимать товар">Как принимать товар</button>
                <button class="chat-option-btn" data-question="Как выдать заказ">Как выдать заказ</button>
                <button class="chat-option-btn" data-question="Как оформить возврат">Как оформить возврат</button>
                <button class="chat-option-btn" id="ticket-open-btn">Заполнить тикет</button>
            </div>
        `;
        document.body.appendChild(chatPanel);
    }

    if (!document.getElementById('onboarding-detail-modal')) {
        const obModal = document.createElement('div');
        obModal.id = 'onboarding-detail-modal';
        obModal.className = 'fullscreen-modal';
        obModal.style.zIndex = '10005';
        obModal.innerHTML = `
            <div class="modal-content" style="max-width: 500px; text-align: left;">
                <button class="close-modal-btn">&times;</button>
                <h2 id="ob-modal-title" style="margin-bottom: 15px; color: var(--primary);"></h2>
                <p id="ob-modal-text" style="font-size: 1.05rem; line-height: 1.5; color: var(--text-primary-color);"></p>
                <button class="primary-btn full-width-btn close-ob-btn" style="margin-top: 20px;">Понятно</button>
            </div>
        `;
        document.body.appendChild(obModal);
    }

    if (!document.getElementById('settings-modal')) {
        const setModal = document.createElement('div');
        setModal.id = 'settings-modal';
        setModal.className = 'fullscreen-modal';
        setModal.style.zIndex = '10005';
        setModal.innerHTML = `
        <div class="modal-content settings-modal-content">
            <button class="close-modal-btn">&times;</button>
            <h2 class="settings-title">Настройки</h2>
            <div class="settings-scroll-area">
                <div class="settings-horizontal-block lp-row">
                    <span class="lp-label">Высокий режим производительности</span>
                    <img src="info.svg" alt="Подсказка" class="lp-info" tabindex="0">
                    <span class="lp-tip">Включите этот параметр только если вы используете слабый ПК, чтобы наша программа не тормозила. Отключатся анимации, тени и размытия. Применяется сразу и только на этом компьютере.</span>
                    <label class="lp-switch"><input type="checkbox" id="low-perf-toggle" aria-label="Высокий режим производительности"><span></span></label>
                </div>
                <div class="settings-horizontal-block">
                    <h3>Скорость воспроизведения озвучки</h3>
                    <div class="sliders-container">
                        <div class="slider-box">
                            <label>Ячейки <small>(только цифры)</small></label>
                            <input type="range" id="cells-speed-slider" min="1" max="1.5" step="0.1" value="${window.appVoiceSettings.cellsSpeed}">
                            <div class="slider-scale"><em>1.0x</em><em>1.25x</em><em>1.5x</em></div>
                            <span id="cells-speed-val">${Number(window.appVoiceSettings.cellsSpeed).toFixed(1)}x</span>
                        </div>
                        <div class="slider-box">
                            <label>Фразы <small>(все остальные звуки, кроме звуков сканера)</small></label>
                            <input type="range" id="phrases-speed-slider" min="1" max="1.5" step="0.1" value="${window.appVoiceSettings.phrasesSpeed}">
                            <div class="slider-scale"><em>1.0x</em><em>1.25x</em><em>1.5x</em></div>
                            <span id="phrases-speed-val">${Number(window.appVoiceSettings.phrasesSpeed).toFixed(1)}x</span>
                        </div>
                    </div>
                </div>
                <div class="settings-horizontal-block">
                    <h3>Загрузка озвучки ячеек</h3>
                    <div class="voice-download-box" id="voice-download-box"></div>
                </div>
                <h3 class="settings-subtitle">Кастомная озвучка</h3>
                <table class="custom-voice-table">
                    <thead>
                        <tr><th>Вид озвучки</th><th>Вариант</th></tr>
                    </thead>
                    <tbody>
                        <tr>
                            <td>Окончание выдачи</td>
                            <td>
                                <div class="voice-select-wrapper">
                                    <select id="voice-end-issue-select" class="custom-form-select">
                                        <option value="1" ${window.appVoiceSettings.endIssueVoice === '1' ? 'selected' : ''}>Вариант 1</option>
                                        <option value="2" ${window.appVoiceSettings.endIssueVoice === '2' ? 'selected' : ''}>Вариант 2</option>
                                        <option value="3" ${window.appVoiceSettings.endIssueVoice === '3' ? 'selected' : ''}>Вариант 3</option>
                                    </select>
                                    <button class="play-voice-btn" data-sound="end-issue" title="Прослушать"><i class="fas fa-play"></i></button>
                                </div>
                            </td>
                        </tr>
                    </tbody>
                </table>
            </div>
            <div class="modal-buttons-container" style="flex-direction: row; gap: 15px; margin-top: 20px;">
                <button class="secondary-btn" id="reset-settings-btn" style="flex: 1; padding: 12px 10px;">Восстановить по умолчанию</button>
                <button class="primary-btn" id="save-settings-btn" style="flex: 1;">Сохранить</button>
            </div>
        </div>`;
        document.body.appendChild(setModal);
    }

    const qrModal = document.getElementById('qr-code-modal');
    if(qrModal) {
        qrModal.innerHTML = `<div class="modal-content"><button class="close-modal-btn">&times;</button><h2>QR-код пункта выдачи</h2><img src="https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=PVZ_ID_${userPvzId}" alt="QR Code"><p>ID ПВЗ: ${userPvzId}</p></div>`;
    }

    const accountModal = document.getElementById('account-modal');
     if (accountModal) {
        accountModal.innerHTML = `<div class="modal-content" style="text-align: left;"><button class="close-modal-btn">&times;</button><h2><i class="fas fa-user-circle"></i> Данные аккаунта</h2><div class="pvz-info" style="padding: 0; background: none; border: none;"><p><strong>ID ПВЗ:</strong> ${userPvzId}</p><p><strong>Адрес:</strong> ${userAddress}</p><p><strong>ID Сотрудника:</strong> ${userEmployeeId}</p><p><strong>Текущий Менеджер:</strong> ${currentManager}</p><p><strong>Логин (Телефон):</strong> ${userPhone}</p><p><strong>Email:</strong> ${userEmail}</p></div></div>`;
    }
    
    let feedbackModal = document.getElementById('feedback-modal');
    if (!feedbackModal) {
        feedbackModal = document.createElement('div');
        feedbackModal.id = 'feedback-modal';
        feedbackModal.className = 'fullscreen-modal';
        document.body.appendChild(feedbackModal);
    }
    feedbackModal.innerHTML = `<div class="modal-content"><button class="close-modal-btn">&times;</button><h2>Оцените программу</h2><p>Пожалуйста, оставьте вашу оценку. Это поможет нам стать лучше.</p><div class="feedback-stars" id="feedback-stars-container"><span class="star" data-value="1"><i class="far fa-star"></i></span><span class="star" data-value="2"><i class="far fa-star"></i></span><span class="star" data-value="3"><i class="far fa-star"></i></span><span class="star" data-value="4"><i class="far fa-star"></i></span><span class="star" data-value="5"><i class="far fa-star"></i></span></div><textarea id="feedback-text" placeholder="Напишите ваш комментарий (необязательно)" style="width: 100%; min-height: 80px; margin-top: 10px; resize: vertical; padding: 10px; border-radius: var(--radius-sm); border: 1px solid var(--border-color);"></textarea><button id="send-feedback-btn" class="primary-btn" style="margin-top: 20px;" disabled>Отправить</button></div>`;
}

function setupCustomRoleSelector() {
    const wrapper = document.getElementById('emp-role-wrapper');
    const dropdown = document.getElementById('emp-role-dropdown');
    const selectedText = document.getElementById('emp-role-selected-text');
    const hiddenInput = document.getElementById('emp-role');
    if(!wrapper) return;
    wrapper.addEventListener('click', (e) => {
        dropdown.classList.toggle('show');
        e.stopPropagation();
    });
    document.addEventListener('click', () => { dropdown.classList.remove('show'); });
    dropdown.querySelectorAll('li').forEach(item => {
        item.addEventListener('click', (e) => {
            e.stopPropagation();
            const value = item.getAttribute('data-value');
            const text = item.textContent;
            selectedText.textContent = text;
            hiddenInput.value = value;
            dropdown.classList.remove('show');
        });
    });
}

function updateCustomRoleSelectorDisplay(value) {
    const selectedText = document.getElementById('emp-role-selected-text');
    const hiddenInput = document.getElementById('emp-role');
    if(!selectedText) return;
    hiddenInput.value = value;
    selectedText.textContent = value === 'owner' ? 'Собственник ПВЗ' : 'Менеджер';
}

function attachSharedEventListeners() {
    document.getElementById('burger-menu')?.addEventListener('click', () => toggleModal('help-menu', true));
    document.getElementById('close-help-btn')?.addEventListener('click', () => toggleModal('help-menu', false));
    document.getElementById('show-qr-btn')?.addEventListener('click', () => toggleModal('qr-code-modal', true));
    document.getElementById('search-redirect-btn')?.addEventListener('click', () => { window.location.href = 'search.html'; });
    document.getElementById('notifications-btn')?.addEventListener('click', () => {
        toggleModal('notifications-modal', true);
    });
    document.getElementById('sync-btn')?.addEventListener('click', () => window.wbRunFullSync());
    document.getElementById('m-sync-fab')?.addEventListener('click', () => window.wbRunFullSync());
    document.getElementById('chat-bot-btn')?.addEventListener('click', () => {
        document.getElementById('chat-bot-panel').classList.add('visible');
    });
    document.getElementById('close-chat-btn')?.addEventListener('click', () => {
        document.getElementById('chat-bot-panel').classList.remove('visible');
    });
    document.querySelectorAll('.chat-option-btn[data-question]').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const question = e.target.getAttribute('data-question');
            const chatContainer = document.getElementById('chat-messages-container');
            const userMsg = document.createElement('div');
            userMsg.className = 'chat-message user';
            userMsg.textContent = question;
            chatContainer.appendChild(userMsg);
            
            setTimeout(() => {
                const botMsg = document.createElement('div');
                botMsg.className = 'chat-message bot';
                if (question === 'Как принимать товар') {
                    botMsg.innerHTML = 'Перейдите в раздел <b>Приёмка</b>, сканируйте ШК товара. Программа озвучит ячейку.';
                } else if (question === 'Как выдать заказ') {
                    botMsg.innerHTML = 'В разделе <b>Выдача</b> отсканируйте QR клиента или введите код. Затем отсканируйте товары к выдаче, выдайте или отмените необходимые товары.';
                } else if (question === 'Как оформить возврат') {
                    botMsg.innerHTML = 'Перейдите в раздел <b>Возврат -> Товары</b>, найдите товар, затем в разделе Коробки. Отсканируйте товар, переупакуйте, наклейте и отсканируйте новый стикер';
                } else {
                    botMsg.innerHTML = 'Уточните ваш вопрос у собственника ПВЗ';
                }
                chatContainer.appendChild(botMsg);
                chatContainer.scrollTop = chatContainer.scrollHeight;
            }, 500);
            chatContainer.scrollTop = chatContainer.scrollHeight;
        });
    });

    const obHeader = document.querySelector('.onboarding-header');
    const obContent = document.querySelector('.onboarding-content');
    const obChevron = document.querySelector('.onboarding-chevron');
    if (obHeader && obContent && obChevron) {
        obHeader.addEventListener('click', (e) => {
            e.stopPropagation();
            const isHidden = obContent.style.display === 'none';
            obContent.style.display = isHidden ? 'flex' : 'none';
            obChevron.style.transform = isHidden ? 'rotate(180deg)' : 'rotate(0deg)';
        });
    }

    document.querySelectorAll('.onboarding-item').forEach(item => {
        item.addEventListener('click', (e) => {
            e.stopPropagation();
            const titleElement = item.querySelector('span');
            if(!titleElement) return;
            const title = titleElement.textContent;
            const obData = onboardingItemsList.find(i => i.title === title);
            
            if (obData) {
                document.getElementById('ob-modal-title').textContent = obData.title;
                document.getElementById('ob-modal-text').innerHTML = obData.text; 
                toggleModal('onboarding-detail-modal', true);
            }
        });
    });
    document.querySelectorAll('.custom-accordion-header').forEach(header => {
        header.addEventListener('click', (e) => {
            e.stopPropagation();
            const content = header.nextElementSibling;
            const chevron = header.querySelector('.custom-accordion-chevron');
            if(content && chevron) {
                const isHidden = content.style.display === 'none';
                content.style.display = isHidden ? 'flex' : 'none';
                chevron.style.transform = isHidden ? 'rotate(180deg)' : 'rotate(0deg)';
            }
        });
    });
    const obModal = document.getElementById('onboarding-detail-modal');
    if (obModal) {
        obModal.querySelector('.close-modal-btn')?.addEventListener('click', () => toggleModal('onboarding-detail-modal', false));
        obModal.querySelector('.close-ob-btn')?.addEventListener('click', () => toggleModal('onboarding-detail-modal', false));
    }

    document.getElementById('settings-menu-btn')?.addEventListener('click', () => {
        toggleModal('help-menu', false);
        toggleModal('settings-modal', true);
        if (typeof window.wbRenderSettingsDownload === 'function') window.wbRenderSettingsDownload();
    });
    document.getElementById('leave-feedback-btn-menu')?.addEventListener('click', () => {
        toggleModal('help-menu', false);
        toggleModal('feedback-modal', true);
    });
    const lowPerf = document.getElementById('low-perf-toggle');
    if (lowPerf) {
        lowPerf.checked = localStorage.getItem('wbLowPerf') === '1';
        lowPerf.onchange = () => {
            localStorage.setItem('wbLowPerf', lowPerf.checked ? '1' : '0');
            document.documentElement.classList.toggle('low-perf', lowPerf.checked);
        };
    }
    const cellsSlider = document.getElementById('cells-speed-slider');
    const phrasesSlider = document.getElementById('phrases-speed-slider');
    const cellsVal = document.getElementById('cells-speed-val');
    const phrasesVal = document.getElementById('phrases-speed-val');
    const endIssueSelect = document.getElementById('voice-end-issue-select');
    const fmtSpeed = (v) => parseFloat(v).toFixed(1) + 'x';
    const paintSlider = (el) => { if (el) el.style.setProperty('--fill', ((el.value - el.min) / (el.max - el.min) * 100) + '%'); };
    paintSlider(cellsSlider); paintSlider(phrasesSlider);

    // Ползунки действуют сразу (на всех страницах и для всех следующих озвучек), нажимать «Сохранить» не обязательно
    const applyVoiceSpeedLive = () => {
        localStorage.setItem('voiceSpeedCells', cellsSlider.value);
        localStorage.setItem('voiceSpeedPhrases', phrasesSlider.value);
        window.appVoiceSettings = Object.assign({}, window.appVoiceSettings, {
            cellsSpeed: cellsSlider.value,
            phrasesSpeed: phrasesSlider.value
        });
    };
    if (cellsSlider && cellsVal) {
        cellsSlider.addEventListener('input', () => { cellsVal.textContent = fmtSpeed(cellsSlider.value); paintSlider(cellsSlider); applyVoiceSpeedLive(); });
    }
    if (phrasesSlider && phrasesVal) {
        phrasesSlider.addEventListener('input', () => { phrasesVal.textContent = fmtSpeed(phrasesSlider.value); paintSlider(phrasesSlider); applyVoiceSpeedLive(); });
    }

    // Кнопка «Загрузить» / «Обновить» в блоке «Загрузка озвучки»
    document.getElementById('voice-download-box')?.addEventListener('click', (e) => {
        const btn = e.target.closest('#wb-dl-btn');
        if (!btn) return;
        window.wbStartAssetsDownload(btn.dataset.force === '1');
    });
    if (typeof window.wbRenderSettingsDownload === 'function') window.wbRenderSettingsDownload();

    document.querySelectorAll('.play-voice-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const soundType = e.currentTarget.dataset.sound;
            console.log(`Играем звук: ${soundType}, вариант: ${endIssueSelect.value}, скорость: ${phrasesSlider.value}`);
            showAlert(`Воспроизведение звука (Вариант ${endIssueSelect.value})...`, false);
        });
    });
    document.getElementById('save-settings-btn')?.addEventListener('click', () => {
        const cSpeed = cellsSlider.value;
        const pSpeed = phrasesSlider.value;
        const eVoice = endIssueSelect.value;
        
        localStorage.setItem('voiceSpeedCells', cSpeed);
        localStorage.setItem('voiceSpeedPhrases', pSpeed);
        localStorage.setItem('voiceEndIssue', eVoice);
        
        window.appVoiceSettings = { cellsSpeed: cSpeed, phrasesSpeed: pSpeed, endIssueVoice: eVoice };
        showAlert('Настройки озвучки сохранены!', false);
        toggleModal('settings-modal', false);
    });
    document.getElementById('reset-settings-btn')?.addEventListener('click', () => {
        const defSpeed = String(WB_VOICE_SPEED);
        cellsSlider.value = defSpeed; cellsVal.textContent = WB_VOICE_SPEED.toFixed(1) + 'x'; paintSlider(cellsSlider);
        phrasesSlider.value = defSpeed; phrasesVal.textContent = WB_VOICE_SPEED.toFixed(1) + 'x'; paintSlider(phrasesSlider);
        endIssueSelect.value = '1';
        
        localStorage.setItem('voiceSpeedCells', defSpeed);
        localStorage.setItem('voiceSpeedPhrases', defSpeed);
        localStorage.setItem('voiceEndIssue', '1');
        
        window.appVoiceSettings = { cellsSpeed: defSpeed, phrasesSpeed: defSpeed, endIssueVoice: '1' };
        showAlert('Настройки сброшены!', false);
    });
    document.getElementById('exit-btn')?.addEventListener('click', () => {
        const rememberMe = localStorage.getItem('rememberMe') === 'true';
        if (rememberMe) {
            toggleModal('help-menu', false);
            toggleModal('logout-choice-modal', true);
        } else {
            performFullLogout();
        }
    });
    document.getElementById('change-employee-btn')?.addEventListener('click', () => {
        sessionStorage.removeItem('currentManager');
        sessionStorage.removeItem('currentManagerId');
        sessionStorage.removeItem('currentManagerRole');
        window.location.href = 'index.html';
    });
    document.getElementById('change-pvz-btn')?.addEventListener('click', () => {
        localStorage.removeItem('savedPvzId');
        window.location.href = 'index.html';
    });
    document.getElementById('full-logout-btn')?.addEventListener('click', performFullLogout);
    
    document.getElementById('scanner-settings-btn')?.addEventListener('click', () => {
        toggleModal('help-menu', false);
        window.openScannerSetupModal();
    });
    document.getElementById('account-details-btn')?.addEventListener('click', () => { toggleModal('help-menu', false); toggleModal('account-modal', true); });
    document.getElementById('manage-employees-btn')?.addEventListener('click', () => {
        toggleModal('help-menu', false);
        toggleModal('employee-management-modal', true);
        loadEmployeesToModal();
    });
    document.getElementById('add-employee-trigger')?.addEventListener('click', () => {
        document.getElementById('emp-form-title').textContent = "Добавить сотрудника";
        document.getElementById('emp-edit-id').value = '';
        ['emp-last-name', 'emp-first-name', 'emp-patronymic', 'emp-dob', 'emp-phone', 'emp-email'].forEach(id => document.getElementById(id).value = '');
        updateCustomRoleSelectorDisplay('employee');
        toggleModal('employee-management-modal', false);
        toggleModal('employee-form-modal', true);
    });
    
    // --- ПРИВЯЗЫВАЕМ НОВУЮ ФУНКЦИЮ СОХРАНЕНИЯ СОТРУДНИКА ---
    document.getElementById('save-employee-btn')?.addEventListener('click', saveEmployeeData);

    document.querySelectorAll('.accordion-header').forEach(button => {
        button.addEventListener('click', (e) => {
            const currentItem = button.closest('.accordion-item');
            document.querySelectorAll('.accordion-item.open').forEach(openItem => {
                if (openItem !== currentItem) {
                    openItem.classList.remove('open');
                    openItem.querySelector('.accordion-content').style.maxHeight = '0';
                }
            });
            if (currentItem) {
                currentItem.classList.toggle('open');
                const content = currentItem.querySelector('.accordion-content');
                if (content) content.style.maxHeight = currentItem.classList.contains('open') ? content.scrollHeight + 'px' : '0';
            }
        });
    });
    document.querySelectorAll('[data-help-topic]').forEach(button => button.addEventListener('click', showHelpModal));
    document.querySelectorAll('.fullscreen-modal').forEach(modal => { modal.querySelector('.close-modal-btn')?.addEventListener('click', () => toggleModal(modal.id, false)); });
    
    document.getElementById('education-portal-btn')?.addEventListener('click', () => { window.open('https://pvz-learning.wb.ru/', '_blank'); });
    document.getElementById('main-page-link-btn')?.addEventListener('click', () => { window.open('https://pvz.wb.ru/', '_blank'); });
    document.getElementById('leave-feedback-btn')?.addEventListener('click', () => { toggleModal('help-menu', false); toggleModal('feedback-modal', true); });
    
    const starsContainer = document.getElementById('feedback-stars-container');
    const sendFeedbackBtn = document.getElementById('send-feedback-btn');
    let currentRating = 0;

    function updateStars(rating) {
        if (!starsContainer) return;
        starsContainer.querySelectorAll('.star').forEach(s => {
            const i = s.querySelector('i');
            if (parseInt(s.dataset.value) <= rating) { s.classList.add('selected'); i.classList.remove('far'); i.classList.add('fas'); } 
            else { s.classList.remove('selected'); i.classList.remove('fas'); i.classList.add('far'); }
        });
    }

    if (starsContainer) {
        const stars = starsContainer.querySelectorAll('.star');
        stars.forEach(star => { star.addEventListener('click', () => { currentRating = parseInt(star.dataset.value); if (sendFeedbackBtn) sendFeedbackBtn.disabled = false; updateStars(currentRating); }); });
    }

    if (sendFeedbackBtn) {
        sendFeedbackBtn.addEventListener('click', () => {
            const feedbackText = document.getElementById('feedback-text').value;
            toggleModal('feedback-modal', false);
            showAlert('Спасибо за ваш отзыв!', false);
            currentRating = 0; updateStars(0);
            if(document.getElementById('feedback-text')) document.getElementById('feedback-text').value = '';
            sendFeedbackBtn.disabled = true;
        });
    }
}

function performFullLogout() {
    try { if (wbRealtimeRef) { wbRealtimeRef.off(); wbRealtimeRef = null; } } catch (e) {}
    // чистим кэши всех ПВЗ и аккаунтов этой вкладки
    Object.keys(sessionStorage).forEach(k => {
        if (k.indexOf('userCache_') === 0 || k.indexOf('pvzCache_') === 0 || k.indexOf('pvzDataCache_') === 0) sessionStorage.removeItem(k);
    });
    localStorage.removeItem('savedPvzId');
    sessionStorage.removeItem('currentManager');
    sessionStorage.removeItem('currentManagerId');
    sessionStorage.removeItem('currentManagerRole');
    localStorage.removeItem('rememberMe');
    auth.signOut();
}

function escapeHtml(str) {
    return String(str == null ? '' : str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
window.escapeHtml = escapeHtml;

function friendlyDbError(e) {
    const msg = (e && e.message) ? e.message : String(e);
    if ((e && e.code === 'PERMISSION_DENIED') || /permission[_ ]denied/i.test(msg)) {
        return 'Нет прав на это действие. Сотрудников может менять только собственник этого ПВЗ.';
    }
    return msg;
}
window.friendlyDbError = friendlyDbError;

function generateEmployeeId(existingIds) {
    let id;
    do {
        id = String(Math.floor(100000000 + Math.random() * 900000000));
    } while (existingIds && existingIds.indexOf(id) !== -1);
    return id;
}
window.generateEmployeeId = generateEmployeeId;

function normalizeEmployees(val) {
    if (!val || typeof val !== 'object') return [];
    return Object.keys(val)
        .filter(k => val[k] && typeof val[k] === 'object')
        .map(k => Object.assign({}, val[k], { id: String(k) }));
}

// Загружает сотрудников ПВЗ. Если в новой ветке пусто, а в старой есть данные — переносит их.
window.fetchPvzEmployees = async function (pvzId, ownerUid) {
    pvzId = String(pvzId);
    let newPathDenied = false;

    try {
        const snap = await database.ref(`employees/${pvzId}`).once('value');
        if (snap.exists()) return normalizeEmployees(snap.val());
    } catch (e) {
        newPathDenied = true;
        console.warn('Чтение employees/ не удалось:', e);
    }

    // Старая структура users/{uid}/employees/{pvzId}
    let list = [];
    if (ownerUid) {
        const legacySnap = await database.ref(`users/${ownerUid}/employees/${pvzId}`).once('value');
        if (legacySnap.exists()) {
            list = normalizeEmployees(legacySnap.val());
            if (!newPathDenied) {
                try {
                    const updates = {};
                    list.forEach(emp => { updates[emp.id] = emp; });
                    await database.ref(`employees/${pvzId}`).update(updates);
                    await database.ref(`users/${ownerUid}/employees/${pvzId}`).remove();
                } catch (e) {
                    console.warn('Перенос сотрудников в новую структуру не удался:', e);
                }
            }
        }
    }
    return list;
};

// Если у ПВЗ нет карточки собственника — создаёт её из данных регистрации.
window.ensureOwnerCard = async function (pvzId, ownerUid, employees) {
    if (employees.some(e => e.role === 'owner')) return employees;
    const user = auth.currentUser;
    if (!user || user.uid !== ownerUid) return employees;

    let profile = {};
    try {
        const s = await database.ref(`users/${ownerUid}`).once('value');
        profile = s.val() || {};
    } catch (e) { /* не критично */ }

    const card = {
        id: generateEmployeeId(employees.map(e => e.id)),
        lastName: profile.surname || 'Собственник',
        firstName: profile.name || 'ПВЗ',
        patronymic: profile.patronymic || '',
        dob: profile.dob || '',
        phone: profile.phone || '',
        email: profile.email || '',
        role: 'owner'
    };
    try {
        await database.ref(`employees/${pvzId}/${card.id}`).set(card);
    } catch (e) {
        console.warn('Не удалось сохранить карточку собственника:', e);
    }
    return employees.concat([card]);
};

// Редактировать сотрудников может только собственник, и только того ПВЗ, в котором идёт работа.
async function assertOwnerAccess(pvzId) {
    if (sessionStorage.getItem('currentManagerRole') !== 'owner') {
        throw new Error('Редактировать сотрудников может только собственник ПВЗ.');
    }
    const user = auth.currentUser;
    if (!user) throw new Error('Сессия истекла. Войдите заново.');
    const snap = await database.ref(`pvz/${pvzId}/ownerId`).once('value');
    if (!snap.exists()) throw new Error('ПВЗ не найден в базе данных.');
    if (snap.val() !== user.uid) throw new Error('Вы не являетесь собственником этого ПВЗ.');
    return user.uid;
}

window.parsePhoneLinks = function (val) {
    const out = { links: [], legacyUid: null, legacyRole: null };
    if (!val) return out;
    if (typeof val === 'string') { out.legacyUid = val; out.legacyRole = 'owner'; return out; }
    out.legacyUid = val.uid || null;
    out.legacyRole = val.role || null;
    const pvzs = (val.pvzs && typeof val.pvzs === 'object') ? val.pvzs : {};
    Object.keys(pvzs).forEach(k => {
        const p = pvzs[k];
        if (!p || typeof p !== 'object') return;
        out.links.push({
            pvzId: String(p.pvzId != null ? p.pvzId : k),
            address: p.address || '',
            role: p.role === 'owner' ? 'owner' : 'employee',
            ownerUid: p.ownerUid || out.legacyUid || null
        });
    });
    return out;
};

// uid аккаунтов, в которых этот номер — собственник
window.phoneOwnerUids = function (parsed) {
    const set = new Set();
    parsed.links.forEach(l => { if (l.role === 'owner' && l.ownerUid) set.add(l.ownerUid); });
    if (parsed.legacyUid && parsed.legacyRole === 'owner') set.add(parsed.legacyUid);
    return Array.from(set);
};

window.pickAccountEmail = function (u) {
    if (!u) return null;
    return u.email || (u.profile && u.profile.email) || (u.pvzInfo && u.pvzInfo.email) || null;
};

window.maskAccountEmail = function (email) {
    const parts = String(email).split('@');
    if (parts.length !== 2) return email;
    return (parts[0].length <= 2 ? parts[0].charAt(0) : parts[0].slice(0, 2)) + '***@' + parts[1];
};

// Привязать номер к ПВЗ. Пишется ТОЛЬКО эта связь — остальные ПВЗ этого номера не затрагиваются.
async function upsertPhoneIndex(phone, ownerUid, pvzId, address, role) {
    const pvzIdValue = isNaN(Number(pvzId)) ? pvzId : Number(pvzId);
    await database.ref(`phoneIndex/${phone}/pvzs/${pvzId}`).set({
        pvzId: pvzIdValue,
        address: address || '',
        role: role === 'owner' ? 'owner' : 'employee',
        ownerUid: ownerUid
    });
}
window.upsertPhoneIndex = upsertPhoneIndex;

// Убрать номер из ЭТОГО ПВЗ (в остальных ПВЗ он остаётся)
async function removePhoneLink(phone, ownerUid, pvzId) {
    if (!phone) return;
    const ref = database.ref(`phoneIndex/${phone}`);
    await database.ref(`phoneIndex/${phone}/pvzs/${pvzId}`).remove();
    // Остатки старого формата: если ПВЗ больше нет и это была запись менеджера — удаляем её целиком
    try {
        const snap = await ref.once('value');
        const cur = snap.val();
        if (cur && typeof cur === 'object' && !cur.pvzs && cur.uid === ownerUid && cur.role !== 'owner') await ref.remove();
    } catch (e) { /* не критично */ }
}
window.removePhoneLink = removePhoneLink;

async function loadEmployeesToModal() {
    const container = document.getElementById('employee-list-container');
    if (!container) return;

    const pvzId = localStorage.getItem('savedPvzId');
    if (!pvzId) {
        container.innerHTML = '<p>ПВЗ не выбран. Перезайдите в систему.</p>';
        return;
    }

    container.innerHTML = '<div class="spinner" style="margin:20px auto;"></div>';
    try {
        const ownerUid = await assertOwnerAccess(pvzId);
        let emps = await window.fetchPvzEmployees(pvzId, ownerUid);
        emps = await window.ensureOwnerCard(pvzId, ownerUid, emps);

        container.innerHTML = '';
        if (!emps.length) {
            container.innerHTML = '<p>Сотрудники не найдены.</p>';
            return;
        }

        emps.sort((a, b) => {
            if (a.role === 'owner' && b.role !== 'owner') return -1;
            if (b.role === 'owner' && a.role !== 'owner') return 1;
            return String(a.lastName || '').localeCompare(String(b.lastName || ''), 'ru');
        });

        emps.forEach(emp => {
            const div = document.createElement('div');
            div.className = 'employee-item';
            const isOwnerCard = emp.role === 'owner';
            div.innerHTML = `
                <div class="emp-info">
                    <strong>${escapeHtml(emp.lastName)} ${escapeHtml(emp.firstName)} ${escapeHtml(emp.patronymic || '')}</strong>
                    <span>${isOwnerCard ? 'Собственник' : 'Менеджер'} | ${escapeHtml(emp.phone || '')}</span>
                </div>
                <div class="emp-actions">
                    ${emp.pinHash ? '<button class="icon-btn-small reset-pin-emp" title="Сбросить ПИН-код"><i class="fas fa-key"></i></button>' : ''}
                    <button class="icon-btn-small edit-emp" title="Редактировать"><i class="fas fa-edit"></i></button>
                    ${isOwnerCard ? '' : '<button class="icon-btn-small del-emp" style="color:var(--error);" title="Удалить"><i class="fas fa-trash-alt"></i></button>'}
                </div>
            `;
            div.querySelector('.edit-emp').onclick = () => editEmployee(emp);
            const pinBtn = div.querySelector('.reset-pin-emp');
            if (pinBtn) pinBtn.onclick = () => resetEmployeePin(emp);
            const delBtn = div.querySelector('.del-emp');
            if (delBtn) delBtn.onclick = () => showDeleteConfirmation(emp.id);
            container.appendChild(div);
        });
    } catch (e) {
        console.error('Ошибка загрузки сотрудников:', e);
        container.innerHTML = `<p style="color:var(--error);">Ошибка загрузки: ${escapeHtml(friendlyDbError(e))}</p>`;
    }
}

// Сброс ПИН-кода сотрудника (только собственник этого ПВЗ). Сотрудник задаст новый ПИН при следующем входе.
async function resetEmployeePin(emp) {
    const pvzId = localStorage.getItem('savedPvzId');
    const fullName = `${emp.lastName || ''} ${emp.firstName || ''}`.trim();
    if (!window.confirm(`Сбросить ПИН-код сотрудника ${fullName}? При следующем входе он задаст новый.`)) return;
    try {
        await assertOwnerAccess(pvzId);
        await database.ref(`employees/${pvzId}/${emp.id}/pinHash`).remove();
        showAlert('ПИН-код сброшен', false);
        loadEmployeesToModal();
    } catch (e) {
        console.error('Ошибка сброса ПИН-кода:', e);
        showAlert('Ошибка сброса ПИН-кода: ' + friendlyDbError(e), true);
    }
}

function editEmployee(emp) {
    document.getElementById('emp-form-title').textContent = "Редактировать сотрудника";
    document.getElementById('emp-edit-id').value = emp.id;
    document.getElementById('emp-last-name').value = emp.lastName || '';
    document.getElementById('emp-first-name').value = emp.firstName || '';
    document.getElementById('emp-patronymic').value = emp.patronymic || '';
    document.getElementById('emp-dob').value = emp.dob || '';
    document.getElementById('emp-email').value = emp.email || '';
    
    // --- Логика автоподбора телефона под кастомный селектор стран ---
    const phoneInput = document.getElementById('emp-phone');
    const selectedFlag = document.querySelector('#emp-phone-wrapper .flag-img');
    const prefixSpan = document.querySelector('#emp-phone-wrapper .phone-prefix');
    const listItems = document.querySelectorAll('#emp-phone-wrapper .country-dropdown-list li');
    
    let matched = false;
    if(emp.phone) {
        const sortedItems = Array.from(listItems).sort((a,b) => b.getAttribute('data-code').length - a.getAttribute('data-code').length);
        for(let item of sortedItems) {
            const code = item.getAttribute('data-code');
            if(emp.phone.startsWith(code)) {
                phoneInput.dataset.countryCode = code;
                if(selectedFlag) selectedFlag.src = item.getAttribute('data-img');
                if(prefixSpan) prefixSpan.textContent = item.getAttribute('data-prefix');
                if(item.getAttribute('data-length')) phoneInput.maxLength = item.getAttribute('data-length');
                phoneInput.value = emp.phone.substring(code.length);
                matched = true;
                break;
            }
        }
    }
    if(!matched) {
        phoneInput.dataset.countryCode = '7';
        if(selectedFlag) selectedFlag.src = 'ru.svg';
        if(prefixSpan) prefixSpan.textContent = '+7';
        phoneInput.maxLength = 10;
        phoneInput.value = emp.phone || '';
    }

    updateCustomRoleSelectorDisplay(emp.role || 'employee');
    toggleModal('employee-management-modal', false);
    toggleModal('employee-form-modal', true);
}

async function saveEmployeeData() {
    const pvzId = localStorage.getItem('savedPvzId');
    if (!pvzId) {
        showAlert('Критическая ошибка: ID ПВЗ не определен. Перезайдите в систему.', true);
        return;
    }

    const idField = document.getElementById('emp-edit-id').value;

    const phoneInputEl = document.getElementById('emp-phone');
    const countryCode = phoneInputEl.dataset.countryCode || '7';
    const phoneClean = phoneInputEl.value.replace(/\D/g, '');
    const fullPhone = countryCode + phoneClean;

    const form = {
        lastName: document.getElementById('emp-last-name').value.trim(),
        firstName: document.getElementById('emp-first-name').value.trim(),
        patronymic: document.getElementById('emp-patronymic').value.trim(),
        dob: document.getElementById('emp-dob').value,
        email: document.getElementById('emp-email').value.trim(),
        role: document.getElementById('emp-role').value === 'owner' ? 'owner' : 'employee'
    };

    if (!form.lastName || !form.firstName || !phoneClean) {
        showAlert('Заполните обязательные поля (Фамилия, Имя, Телефон)', true);
        return;
    }
    if (form.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) {
        showAlert('Введите корректный e-mail', true);
        return;
    }

    const saveBtn = document.getElementById('save-employee-btn');
    if (saveBtn) saveBtn.disabled = true;

    try {
        // Только собственник и только своего активного ПВЗ
        const ownerUid = await assertOwnerAccess(pvzId);

        const employees = await window.fetchPvzEmployees(pvzId, ownerUid);
        const oldEmp = idField ? employees.find(e => e.id === String(idField)) : null;
        if (idField && !oldEmp) {
            showAlert('Сотрудник не найден. Закройте окно и откройте список заново.', true);
            return;
        }

        const empData = Object.assign({}, oldEmp || {}, form, {
            id: oldEmp ? oldEmp.id : generateEmployeeId(employees.map(e => e.id)),
            phone: fullPhone
        });

        // 1. У ПВЗ может быть только один собственник
        if (empData.role === 'owner' && employees.some(e => e.role === 'owner' && e.id !== empData.id)) {
            showAlert('У этого ПВЗ уже есть собственник! У каждого ПВЗ может быть только один собственник.', true);
            return;
        }

        // 2. Нельзя понизить собственника до менеджера
        if (oldEmp && oldEmp.role === 'owner' && empData.role !== 'owner') {
            showAlert('Нельзя изменить роль собственника ПВЗ на менеджера.', true);
            return;
        }

        // 3. Номер не должен повторяться внутри ПВЗ
        if (employees.some(e => e.phone === fullPhone && e.id !== empData.id)) {
            showAlert('Сотрудник с таким номером телефона уже есть в этом ПВЗ.', true);
            return;
        }

        // 4. Номер МОЖЕТ повторяться в других ПВЗ: человек может быть менеджером в одном ПВЗ,
        //    собственником в другом и числиться в нескольких ПВЗ сразу.
        //    Связь «номер ↔ ПВЗ» хранится отдельно для каждого ПВЗ (phoneIndex/{номер}/pvzs/{pvzId}).
        const address = getActivePvz().address || '';

        await upsertPhoneIndex(fullPhone, ownerUid, pvzId, address, empData.role);
        if (oldEmp && oldEmp.phone && oldEmp.phone !== fullPhone) {
            await removePhoneLink(oldEmp.phone, ownerUid, pvzId);
        }

        // Телефон для входа в аккаунт меняется только если менялся номер самого собственника
        if (empData.role === 'owner') {
            const loginPhone = (localUserCache && localUserCache.phone) || '';
            const ownerPhoneChanged = oldEmp && oldEmp.phone && oldEmp.phone === loginPhone && oldEmp.phone !== fullPhone;
            if (!loginPhone || ownerPhoneChanged) {
                await database.ref(`users/${ownerUid}/phone`).set(fullPhone);
                if (localUserCache) {
                    localUserCache.phone = fullPhone;
                    sessionStorage.setItem('userCache_' + ownerUid, JSON.stringify(localUserCache));
                }
            }
        }

        // Карточка сотрудника
        await database.ref(`employees/${pvzId}/${empData.id}`).set(empData);

        showAlert('Сотрудник сохранен', false);
        toggleModal('employee-form-modal', false);
        toggleModal('employee-management-modal', true);
        loadEmployeesToModal();
    } catch (e) {
        console.error('Ошибка сохранения сотрудника:', e);
        showAlert('Ошибка сохранения: ' + friendlyDbError(e), true);
    } finally {
        if (saveBtn) saveBtn.disabled = false;
    }
}

function showDeleteConfirmation(empId) {
    toggleModal('confirm-delete-modal', true);
    const btnConfirm = document.getElementById('confirm-delete-action-btn');
    const btnCancel = document.getElementById('cancel-delete-btn');
    
    const newConfirm = btnConfirm.cloneNode(true);
    btnConfirm.parentNode.replaceChild(newConfirm, btnConfirm);
    const newCancel = btnCancel.cloneNode(true);
    btnCancel.parentNode.replaceChild(newCancel, btnCancel);
    
    newCancel.addEventListener('click', () => { toggleModal('confirm-delete-modal', false); });
    newConfirm.addEventListener('click', () => { 
        toggleModal('confirm-delete-modal', false); 
        executeDeleteEmployee(empId); 
    });
}

async function executeDeleteEmployee(empId) {
    const pvzId = localStorage.getItem('savedPvzId');
    try {
        const ownerUid = await assertOwnerAccess(pvzId);
        const employees = await window.fetchPvzEmployees(pvzId, ownerUid);
        const emp = employees.find(e => e.id === String(empId));
        if (!emp) {
            showAlert('Сотрудник не найден.', true);
            loadEmployeesToModal();
            return;
        }
        if (emp.role === 'owner') {
            showAlert('Нельзя удалить собственника ПВЗ.', true);
            return;
        }

        await database.ref(`employees/${pvzId}/${emp.id}`).remove();
        try {
            await removePhoneLink(emp.phone, ownerUid, pvzId);
        } catch (e) {
            console.warn('Не удалось очистить индекс телефона:', e);
        }

        showAlert('Сотрудник удален', false);
        loadEmployeesToModal();
    } catch (e) {
        console.error('Ошибка удаления сотрудника:', e);
        showAlert('Ошибка удаления: ' + friendlyDbError(e), true);
    }
}

function toggleModal(modalId, show) {
    const modal = document.getElementById(modalId);
    if (!modal) return;
    if (show) {
        if (modalId === 'help-menu') {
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

// === ОБЩИЙ ЗВУК ОШИБКИ (failScan.mp3) — играет при каждой красной ошибке ===
function playErrorSound() {
    try {
        const el = document.getElementById('error-sound');
        if (el) {
            el.currentTime = 0;
            const p = el.play();
            if (p && p.catch) p.catch(() => {});
            return;
        }
        // На страницах, где нет <audio id="error-sound">, играем напрямую
        const a = new Audio('failScan.mp3');
        a.play().catch(() => {});
    } catch (e) { /* звук не критичен */ }
}
window.playErrorSound = playErrorSound;

function showAlert(message, isError = false, silent = false) {
    if (!isError) return;

    const existingAlert = document.querySelector('.alert-message');
    if (existingAlert) existingAlert.remove();

    const alert = document.createElement('div'); 
    alert.className = 'alert-message'; 
    
    alert.innerHTML = `
        <img src="error.svg" alt="Ошибка" class="alert-icon">
        <span class="alert-text">${message}</span>
    `;

    if (!silent) playErrorSound();
    
    document.body.appendChild(alert);
    
    setTimeout(() => { 
        if (document.body.contains(alert)) document.body.removeChild(alert); 
    }, 5000);
}

function showHelpModal(event) {
    const topic = event.currentTarget.dataset.helpTopic;
    const helpContent = {
        'issue': { title: 'Выдача', text: '1. Отсканируйте QR-код клиента или введите 4 цифры его телефона и 5 цифр кода из приложения.<br>2. Программа покажет ячейку и состав заказа.<br>3. Пройдите быструю проверку товаров (можно пропустить).<br>4. Выберите товары для выдачи. Вы можете снять выбор со-всех товаров, если клиент от всего отказывается.<br>5. Нажмите "Выдать".'},
        'reception': { title: 'Приёмка', text: '1. Перейдите в раздел Приёмка -> Товары.<br>2. Сканируйте ШК товаров. Система автоматически присвоит ячейку и озвучит её номер.<br>3. История последних принятых товаров отображается внизу экрана.'},
        'returns': { title: 'Возвраты', text: '1. Перейдите в Возврат -> Товары.<br>2. Здесь находятся все товары, от которых отказались клиенты.<br>3. Перейдите в раздел Коробки, выберите коробку и добавляйте туда товары для возврата.'},
    };
    const content = helpContent[topic];
    if (!content) return;
    let modal = document.getElementById('help-content-modal');
    if (!modal) {
        modal = document.createElement('div');
        modal.id = 'help-content-modal'; modal.className = 'fullscreen-modal';
        document.body.appendChild(modal);
    }
    modal.innerHTML = `<div class="modal-content" style="text-align: left;"><button class="close-modal-btn">&times;</button><h2>${content.title}</h2><p class="help-text" style="font-size: 1rem; line-height: 1.6;">${content.text}</p></div>`;
    modal.querySelector('.close-modal-btn').onclick = () => toggleModal('help-content-modal', false);
    toggleModal('help-content-modal', true);
}

function updateAllBadges() {
    const userData = getUserData();
    const activeOrders = userData.activeOrders || [];
    updateBadge('order-count-badge', activeOrders.length);
    const unprocessedReturns = (userData.returnsItems || []).filter(item => !item.confirmed);
    const allItems = userData.receptionItems || [];
    const fourteenDaysAgo = Date.now() - (14 * 24 * 60 * 60 * 1000);
    const itemsToDispose = allItems.filter(item => new Date(item.date).getTime() < fourteenDaysAgo);
    const surplusCheckingCount = (Array.isArray(userData.surplusItems) ? userData.surplusItems : []).filter(s => s && (s.status === 'checking' || s.status === 'unassigned')).length;
    const unprocessedReturnsCount = unprocessedReturns.length + surplusCheckingCount;
    const itemsToDisposeCount = itemsToDispose.length;
    const totalReturnCount = unprocessedReturnsCount + itemsToDisposeCount;
    if (totalReturnCount > 0) { 
        const badgeText = `${unprocessedReturnsCount}/${itemsToDisposeCount}`;
        updateBadge('returns-nav-badge', badgeText);
    } else { 
        updateBadge('returns-nav-badge', 0);
    }
    updateBadge('returns-sidebar-badge', unprocessedReturnsCount);
    updateBadge('disposal-sidebar-badge', itemsToDisposeCount);
}

function updateBadge(badgeId, content) {
    const badge = document.getElementById(badgeId);
    if (badge) {
        const hasContent = (typeof content === 'number' && content > 0) || (typeof content === 'string' && content.length > 0 && content !== '0');
        if (hasContent) { 
            // меняем только текст самой плашки — вложенное «+1» (анимация) не трогаем
            const txt = String(content);
            const own = Array.from(badge.childNodes).filter(n => n.nodeType === 3);
            if (own.length) { if (own[0].nodeValue !== txt) own[0].nodeValue = txt; own.slice(1).forEach(n => n.remove()); }
            else badge.insertBefore(document.createTextNode(txt), badge.firstChild);
            badge.style.display = 'flex'; 
        } else { 
            badge.style.display = 'none';
        }
    }
}


// --- ИНТЕГРАЦИЯ МОБИЛЬНОГО СКАНЕРА ЧЕРЕЗ FIREBASE ---
let activeScannerSession = localStorage.getItem('wb_scanner_session');
let scanListenerRef = null;

window.initFirebaseScannerBridge = function() {
    const statusIcon = document.getElementById('connection-status');
    if (!activeScannerSession) {
        if (statusIcon) statusIcon.classList.remove('connected');
        return;
    }

    if (statusIcon) statusIcon.classList.add('connected');
    
    if (scanListenerRef) {
        database.ref('scans/' + activeScannerSession).off('child_added', scanListenerRef);
    }

    scanListenerRef = database.ref('scans/' + activeScannerSession).on('child_added', async (snapshot) => {
        const data = snapshot.val();
        if (data && data.code) {
            
            if (typeof showAlert === 'function') {
                showAlert('Отсканировано: ' + data.code, false);
            }

            snapshot.ref.remove().catch(e => console.error("Не удалось удалить скан", e));

            const scannedCode = String(data.code);

            // Код длиннее, чем разрешено в поле (maxlength) — не печатаем обрезанный огрызок и не жмём Enter.
            // Страница сама получит событие 'scan' с полным кодом и покажет ошибку.
            const focusEl = document.activeElement;
            const focusMax = focusEl && focusEl.getAttribute ? parseInt(focusEl.getAttribute('maxlength'), 10) : NaN;
            if (!isNaN(focusMax) && scannedCode.length > focusMax) {
                document.dispatchEvent(new CustomEvent('scan', { detail: { code: scannedCode } }));
                return;
            }

            const createKeyEv = (type, key, code, keyCode) => {
                const ev = new KeyboardEvent(type, { key: key, code: code, bubbles: true, cancelable: true });
                Object.defineProperty(ev, 'keyCode', { get: () => keyCode });
                Object.defineProperty(ev, 'which', { get: () => keyCode });
                return ev;
            };

            for (let i = 0; i < scannedCode.length; i++) {
                const char = scannedCode[i];
                const charCode = char.charCodeAt(0);
                const activeElement = document.activeElement || document.body;

                activeElement.dispatchEvent(createKeyEv('keydown', char, 'Key' + char.toUpperCase(), charCode));
                activeElement.dispatchEvent(createKeyEv('keypress', char, 'Key' + char.toUpperCase(), charCode));

                if ((activeElement.tagName === 'INPUT' || activeElement.tagName === 'TEXTAREA') && !activeElement.readOnly && !activeElement.disabled) {
                    const maxLength = activeElement.getAttribute('maxlength');
                    if (!maxLength || activeElement.value.length < parseInt(maxLength, 10)) {
                        activeElement.value += char;
                        activeElement.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                }

                activeElement.dispatchEvent(createKeyEv('keyup', char, 'Key' + char.toUpperCase(), charCode));
                await new Promise(resolve => setTimeout(resolve, 15));
            }

            const finalElement = document.activeElement || document.body;
            
            const enterDown = createKeyEv('keydown', 'Enter', 'Enter', 13);
            finalElement.dispatchEvent(enterDown);
            
            finalElement.dispatchEvent(createKeyEv('keypress', 'Enter', 'Enter', 13));
            if (finalElement.tagName === 'INPUT' || finalElement.tagName === 'TEXTAREA') {
                finalElement.dispatchEvent(new Event('change', { bubbles: true }));
                if (finalElement.form && !enterDown.defaultPrevented) {
                    const submitEv = new Event('submit', { bubbles: true, cancelable: true });
                    finalElement.form.dispatchEvent(submitEv);
                }
            }
            
            finalElement.dispatchEvent(createKeyEv('keyup', 'Enter', 'Enter', 13));
            document.dispatchEvent(new CustomEvent('scan', { detail: { code: scannedCode } }));
        }
    });
};

window.openScannerSetupModal = function() {
    if (!activeScannerSession) {
        activeScannerSession = Math.floor(100000 + Math.random() * 900000).toString();
        localStorage.setItem('wb_scanner_session', activeScannerSession);
    }
    
    const baseUrl = window.location.origin + window.location.pathname.substring(0, window.location.pathname.lastIndexOf('/'));
    const scannerUrl = `${baseUrl}/mobile_scanner.html?session=${activeScannerSession}`;
    
    const qrCodeUrl = `https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=${encodeURIComponent(scannerUrl)}`;
    const modal = document.getElementById('scanner-setup-modal');
    if (modal) {
        modal.innerHTML = `
            <div class="modal-content" style="text-align: center;">
                <button class="close-modal-btn">&times;</button>
                <h2 style="margin-bottom: 15px;"><i class="fas fa-mobile-alt"></i> Подключение телефона</h2>
                <p style="color: var(--text-secondary-color); margin-bottom: 20px;">
                    Отсканируйте этот QR-код стандартной камерой вашего телефона.
                </p>
                <img src="${qrCodeUrl}" alt="QR Code" style="width: 250px; height: 250px; border-radius: 8px; box-shadow: var(--shadow-sm); margin-bottom: 20px;">
                
                <div class="info-box-blue" style="text-align: left; margin-bottom: 20px;">
                    <i class="fas fa-info-circle"></i>
                    <div>Соединение сохраняется при переходе между страницами. Телефон будет отправлять данные прямо в программу в активное поле ввода.</div>
                </div>
                
                <button class="secondary-btn full-width-btn" id="disconnect-scanner-btn" style="color: var(--error); border-color: var(--error);">
                    <i class="fas fa-unlink"></i> Отключить текущий телефон
                </button>
            </div>
        `;
        modal.querySelector('.close-modal-btn').addEventListener('click', () => {
            modal.classList.remove('visible');
            setTimeout(() => { modal.style.display = 'none'; }, 300);
        });
        document.getElementById('disconnect-scanner-btn').addEventListener('click', () => {
            if (scanListenerRef) {
                database.ref('scans/' + activeScannerSession).off('child_added', scanListenerRef);
            }
            database.ref('scans/' + activeScannerSession).remove(); 
            localStorage.removeItem('wb_scanner_session');
            activeScannerSession = null;
            document.getElementById('connection-status')?.classList.remove('connected');
            
            modal.classList.remove('visible');
            setTimeout(() => { modal.style.display = 'none'; }, 300);
            showAlert('Сканер отключен', false);
        });
        modal.style.display = 'flex';
        setTimeout(() => modal.classList.add('visible'), 10);
        initFirebaseScannerBridge();
    }
};


// ===== Тикеты в администрацию =====
function wbOpenTicketModal() {
    if (document.getElementById('ticket-modal')) return;
    const box = document.createElement('div');
    box.id = 'ticket-modal';
    box.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;padding:16px;';
    const field = 'width:100%;padding:12px;margin:6px 0 14px;border:1.5px solid var(--primary);border-radius:12px;font-size:1rem;';
    box.innerHTML = `
        <form style="background:#fff;border-radius:16px;padding:22px;width:100%;max-width:440px;max-height:100%;overflow:auto;">
            <div style="display:flex;justify-content:space-between;"><h2>Тикет</h2>
                <button type="button" data-close style="border:0;background:none;font-size:1.6rem;cursor:pointer;">&times;</button></div>
            <label>Введите причину<input name="reason" required maxlength="200" style="${field}"></label>
            <label>Текст тикета<textarea name="text" required maxlength="3000" rows="5" placeholder="Что вам требуется от администрации?" style="${field}resize:vertical;"></textarea></label>
            <p data-status style="margin-bottom:10px;"></p>
            <button type="submit" class="primary-btn full-width-btn">Отправить</button>
        </form>`;
    document.body.appendChild(box);
    const form = box.querySelector('form');
    const status = box.querySelector('[data-status]');
    box.querySelector('[data-close]').onclick = () => box.remove();
    form.onsubmit = async (e) => {
        e.preventDefault();
        const user = firebase.auth().currentUser;
        const reason = form.elements.reason.value.trim();
        const text = form.elements.text.value.trim();
        if (!reason || !text) { status.textContent = 'Заполните оба поля.'; return; }
        if (!user) { status.textContent = 'Войдите в аккаунт заново.'; return; }
        if (!navigator.onLine) { status.textContent = 'Нет подключения к интернету.'; return; }
        const btn = form.querySelector('[type="submit"]');
        btn.disabled = true;
        try {
            await firebase.database().ref('tickets/' + user.uid).push({
                pvzId: String(localStorage.getItem('savedPvzId') || ''),
                email: user.email, reason: reason, text: text,
                createdAt: firebase.database.ServerValue.TIMESTAMP
            });
            form.reset();
            status.textContent = 'Тикет отправлен. Ответ придёт в уведомления.';
        } catch (err) {
            console.error(err);
            status.textContent = 'Не удалось отправить тикет. Попробуйте ещё раз.';
        }
        btn.disabled = false;
    };
}

document.addEventListener('click', (e) => {
    if (e.target.closest('#ticket-open-btn')) wbOpenTicketModal();
});

let wbTicketsWatched = false;
function wbWatchTicketReplies() {
    const user = firebase.auth().currentUser;
    if (wbTicketsWatched || !user) return;
    wbTicketsWatched = true;
    firebase.database().ref('tickets/' + user.uid).on('value', (snap) => {
        Object.values(snap.val() || {}).forEach(ticket => {
            Object.entries(ticket.replies || {}).forEach(([id, reply]) => {
                const data = getUserData();
                const seen = data.seenTicketReplies || [];
                if (seen.includes(id)) return;
                data.seenTicketReplies = seen.concat(id);
                saveUserData(data);
                window.addGlobalNotification('Ответ на тикет: ' + wbEscapeHtml(ticket.reason), wbEscapeHtml(reply.text));
            });
        });
    }, (err) => console.warn('Тикеты:', err));
}

// === Иконки нижней навигации — те же, что на ПК ===
(function wbMobileNavIcons() {
    const ICONS = { 'Принять': 'accept.svg', 'Выдать': 'delivery.svg', 'Вернуть': 'returns.svg', 'Еще': 'grid-cards.svg', 'Ещё': 'grid-cards.svg' };
    function apply() {
        document.querySelectorAll('.mobile-bottom-nav .mb-nav-item').forEach(item => {
            const label = item.querySelector('span:not([class])');
            const icon = item.querySelector('i');
            const src = label && ICONS[label.textContent.trim()];
            if (!icon || !src) return;
            icon.className = 'mb-svg';
            icon.innerHTML = `<img src="${src}" alt="">`;
        });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply);
    else apply();
})();
