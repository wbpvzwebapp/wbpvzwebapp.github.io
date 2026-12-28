// Единый экран загрузки и экран «Нет интернета». Подключается первым внутри <body>.
// С атрибутом data-offline-only (вход, регистрация) показывается только «Нет интернета».
(function () {
    'use strict';
    var offlineOnly = !!(document.currentScript && document.currentScript.hasAttribute('data-offline-only'));
    var CACHE = 'wb-pvz-app-v2.0.0'; // то же имя, что в sw.js
    var FILES = ('index.html register.html delivery.html p.html p2.html p3.html r2.html r3.html r4.html returns.html ' +
        'styles.css loader.js p_shared.js script.js speaker.js p.js p2.js p3.js r2.js r3.js r4.js returns.js login.js register.js products.js manifest.json ' +
        'attention.svg accept.svg add-user.svg adult.svg ar.svg az.svg box.svg box_delivery.svg boxp.svg by.svg byn-ico.svg cardboard.svg chat.svg close.svg copy.svg delicate.svg ' +
        'delivered.svg delivery-qr-pvz_resized.svg delivery.svg dots.svg edit.svg error.svg errorred.svg ge.svg grid-cards.svg home.svg home2.svg info.svg iz.svg kg.svg kz.svg ' +
        'like.svg log-out.svg no_return.svg notification_bell.svg ok.svg onboarding.svg open-box.svg option_fixed.svg plus.svg points_menu.svg recycle.svg return.svg returns.svg ' +
        'ru.svg scanner-set.svg scanner.svg search_loupe.svg set.svg star.svg success.svg tj.svg tm.svg tr.svg trash.svg ua.svg uk.svg user.svg uz.svg vertical_dots.svg ' +
        'wallet.svg warning.svg 1.png 23.png arrow_forward_fill.png cardboard_box.png client_qr_image.png gift.png icon.png logotype.png marketplace_box.png scan2.png ' +
        'scan_qr.png scaner.png success_cart.png utilization.png wb_courier.png wb_pvz_logo_with_name.svg').split(' ');

    document.body.insertAdjacentHTML('afterbegin',
        '<style>' +
        '.wbl{position:fixed;inset:0;z-index:2147483647;background:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:20px;box-sizing:border-box;text-align:center;font-family:inherit}' +
        '.wbl[hidden]{display:none}' +
        '.wbl-card{background:#F1F1F4;border-radius:20px;width:min(360px,100%);padding:32px 24px;box-sizing:border-box;display:flex;flex-direction:column;align-items:center}' +
        '.wbl-square{width:88px;height:88px;border-radius:22px;background:#A73AFD;display:flex;align-items:center;justify-content:center}' +
        '.wbl-spin{width:42px;height:42px;box-sizing:border-box;border:5px solid rgba(255,255,255,.35);border-top-color:#fff;border-radius:50%;animation:wblSpin .9s linear infinite}' +
        '@keyframes wblSpin{to{transform:rotate(360deg)}}' +
        '.wbl-title{margin-top:24px;font-size:20px;font-weight:700;color:#111}' +
        '.wbl-sub{margin-top:10px;font-size:15px;color:#666}' +
        '.wbl-icon{width:96px;height:96px;object-fit:contain;margin-bottom:20px}' +
        '.wbl-error{color:#E53935;font-size:20px;font-weight:700;max-width:420px}' +
        '.wbl-btn{margin-top:24px;min-width:200px;height:50px;border:0;border-radius:12px;background:#A73AFD;color:#fff;font:600 16px inherit;font-family:inherit;cursor:pointer;display:flex;align-items:center;justify-content:center}' +
        '.wbl-btn .wbl-spin{width:22px;height:22px;border-width:3px}' +
        '</style>' +
        '<div class="wbl" id="wbl-loading" role="status"><div class="wbl-card">' +
        '<div class="wbl-square"><div class="wbl-spin"></div></div>' +
        '<div class="wbl-title">Подождите немного...</div><div class="wbl-sub">Обновляем данные...</div></div></div>' +
        '<div class="wbl" id="wbl-offline" role="alert" hidden>' +
        '<img class="wbl-icon" src="attention.svg" alt="">' +
        '<div class="wbl-error">Отсутствует подключение к интернету</div>' +
        '<button type="button" class="wbl-btn" id="wbl-retry">Повторить</button></div>');

    var loading = document.getElementById('wbl-loading');
    var offline = document.getElementById('wbl-offline');
    var retry = document.getElementById('wbl-retry');
    var filesDone = false, dataDone = false, pageDone = false, shown = false;
    var started = Date.now(), watchdog = null;

    if (offlineOnly) loading.hidden = true; // фиолетовый спиннер здесь не нужен

    function timedFetch(url, cacheMode, ms) {
        var ctrl = new AbortController();
        var t = setTimeout(function () { ctrl.abort(); }, ms);
        return fetch(url, { cache: cacheMode, signal: ctrl.signal }).finally(function () { clearTimeout(t); });
    }
    // Настоящая проверка сети: navigator.onLine не замечает «Wi-Fi есть, интернета нет»
    function ping() {
        if (navigator.onLine === false) return Promise.reject(new Error('offline'));
        if (location.protocol === 'file:') return Promise.resolve();
        return timedFetch('manifest.json?wbping=' + Date.now(), 'no-store', 10000);
    }
    // Скачиваем свежие версии всех файлов сайта
    async function updateFiles() {
        if (location.protocol === 'file:') return;
        var cache = null;
        try { cache = window.caches ? await caches.open(CACHE) : null; } catch (e) {}
        await Promise.all(FILES.map(async function (url) {
            try {
                var res = await timedFetch(url, 'no-cache', 15000);
                if (res.ok && cache) await cache.put(url, res);
            } catch (e) { /* отдельный файл не блокирует запуск */ }
        }));
    }
    function showOffline() {
        if (document.activeElement) document.activeElement.blur();
        loading.hidden = true;
        offline.hidden = false;
    }
    function check() {
        if (shown || !filesDone || !dataDone || !pageDone || navigator.onLine === false) return;
        shown = true;
        clearTimeout(watchdog);
        setTimeout(function () {
            if (navigator.onLine === false) return showOffline();
            loading.hidden = true;
            offline.hidden = true;
        }, Math.max(0, 500 - (Date.now() - started)));
    }

    // На входе и регистрации wbLoader не создаём, чтобы p_shared.js показывал свою заставку
    if (!offlineOnly) window.wbLoader = {
        dataReady: function () { dataDone = true; check(); },
        fail: showOffline
    };

    retry.addEventListener('click', function () {
        retry.disabled = true;
        retry.innerHTML = '<div class="wbl-spin"></div>';
        ping().then(function () {
            if (!shown) return location.reload();
            offline.hidden = true; // связь пропала во время работы: ничего не теряем
            reset();
        }).catch(function () { setTimeout(reset, 600); });
    });
    function reset() { retry.disabled = false; retry.textContent = 'Повторить'; }

    // Пока открыт экран, сканер и клавиатура не должны нажимать кнопки под ним
    window.addEventListener('keydown', function (e) {
        if (loading.hidden && offline.hidden) return;
        if (e.ctrlKey || e.metaKey || /^F\d+$/.test(e.key)) return;
        e.stopImmediatePropagation();
        if (!(e.target === retry && (e.key === 'Enter' || e.key === ' '))) e.preventDefault();
    }, true);

    window.addEventListener('offline', showOffline);
    if (!offlineOnly) window.addEventListener('load', function () { pageDone = true; check(); });

    if (navigator.onLine === false) showOffline();
    else if (offlineOnly) {
        // shown = страница открылась с интернетом: «Повторить» тогда не перезагружает её
        ping().then(function () { shown = true; }).catch(showOffline);
    } else {
        watchdog = setTimeout(showOffline, 30000);
        ping().then(updateFiles).then(function () { filesDone = true; check(); }).catch(showOffline);
    }
})();
