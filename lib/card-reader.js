import { findSheetCard, formatCardHtml } from './card-html.js';

export function createCardReader(db, sheetId) {
    const dialog = document.createElement('dialog');
    dialog.className = 'card-reader';
    dialog.setAttribute('aria-labelledby', 'reader-title');
    dialog.innerHTML = `
        <header><div class="reader-nav"><button type="button" class="reader-back" hidden>← Назад</button><span class="reader-label"></span></div><button type="button" class="reader-close" autofocus>Закрыть</button></header>
        <section class="reader-page" tabindex="0" aria-labelledby="reader-title">
            <div class="reader-heading"><h2 id="reader-title"></h2><span class="reader-tag"></span></div>
            <div class="reader-text"></div>
            <p class="reader-tags"></p>
        </section>`;
    document.body.append(dialog);
    const get = selector => dialog.querySelector(selector);
    const page = get('.reader-page'), text = get('.reader-text'), back = get('.reader-back');
    let generation = 0, history = [];
    function render(entry) {
        const card = entry.card;
        get('#reader-title').textContent = card?.card_title || entry.title || 'Карточка';
        get('.reader-label').textContent = card ? card.card_label || 'Навык' : '';
        for (const [selector, value] of [['.reader-tag', card?.card_tag], ['.reader-tags', card?.card_footer_tags]]) {
            const el = get(selector);
            el.hidden = !value;
            el.textContent = value || '';
        }
        page.dataset.theme = card?.theme?.trim() || '';
        if (card) {
            text.innerHTML = formatCardHtml(card.card_description);
            for (const span of text.querySelectorAll('.card-link')) {
                const link = document.createElement('button');
                link.type = 'button';
                link.className = 'reader-link';
                link.textContent = span.textContent;
                link.onclick = () => open(link.textContent);
                span.replaceWith(link);
            }
        } else {
            text.textContent = entry.message;
        }
        back.hidden = history.length < 2;
        page.scrollTop = entry.scroll;
    }
    async function open(source) {
        if (!dialog.open) {
            history = [];
            dialog.showModal();
        } else if (history.length) {
            history.at(-1).scroll = page.scrollTop;
        }
        const id = ++generation;
        const entry = typeof source === 'string'
            ? { title: source, scroll: 0, message: 'Загрузка…' }
            : { card: source, scroll: 0 };
        history.push(entry);
        render(entry);
        if (entry.card) return;
        try {
            entry.card = await findSheetCard(db, sheetId, entry.title);
            entry.message = 'Карточка с таким названием недоступна в этом листе.';
        } catch {
            entry.message = 'Не удалось загрузить карточку. Проверьте соединение.';
        }
        if (dialog.open && id === generation) render(entry);
    }
    back.onclick = () => {
        generation++;
        history.pop();
        render(history.at(-1));
        page.focus({ preventScroll: true });
    };
    get('.reader-close').onclick = () => dialog.close();
    dialog.addEventListener('click', event => {
        if (event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
    });
    return open;
}
