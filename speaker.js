const CLOUD_AUDIO_URL = 'https://stupendous-parfait-932d7e.netlify.app/';

function playSoundPromise(fileName) {
    return new Promise((resolve) => {
        // Локальные файлы лежат рядом с delivery.html
        const audio = new Audio(fileName);
        audio.onended = resolve;
        audio.onerror = () => {
            console.warn(`Local audio not found: ${fileName}`);
            resolve(); // Не ломаем цепочку, если файла нет
        };
        // catch нужен, если браузер блокирует автоплей
        audio.play().catch(e => {
            console.warn("Autoplay blocked or error:", e);
            resolve();
        });
    });
}

function playSound(fileName) {
    const audio = new Audio(fileName);
    audio.play().catch(e => console.warn(e));
}

function speakNumber(num) {
    return new Promise((resolve) => {
        const cleanNum = parseInt(num, 10);
        if (isNaN(cleanNum)) {
            console.warn("speakNumber: Not a number", num);
            resolve();
            return;
        }

        const url = `${CLOUD_AUDIO_URL}${cleanNum}.mp3`;
        const audio = new Audio(url);
        
        audio.crossOrigin = "anonymous";

        audio.onended = resolve;
        
        audio.onerror = (e) => {
            console.warn(`Cloud audio failed for ${cleanNum} (URL: ${url})`, e);
            resolve(); 
        };

        audio.play().catch(e => {
            console.error("Play error:", e);
            resolve();
        });
    });
}

function speakCellNumber(cell) {
    speakNumber(cell);
}