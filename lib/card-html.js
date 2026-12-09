const FORMATTING = new Set([
    'B', 'STRONG', 'I', 'EM', 'U', 'S', 'H3', 'P', 'DIV', 'BR',
    'UL', 'OL', 'LI', 'BLOCKQUOTE', 'SUP', 'SUB'
]);
const DROP_CONTENT = new Set(['SCRIPT', 'STYLE', 'TEMPLATE']);

export function escapeCardText(value) {
    return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export async function findSheetCard(db, sheetId, title, isMaster) {
    title = title.trim();
    const pattern = title.replace(/[\\%_]/g, '\\$&');
    const { data: issued, error } = await db.from('cards').select('*')
        .ilike('card_title', pattern).eq('owner_id', sheetId).order('id').limit(1);
    if (error) throw error;
    if (issued?.length) return issued[0];

    const { data: references, error: refError } = await db.rpc('character_reference_cards', {
        p_character: sheetId,
        p_title: title
    });
    if (refError) throw refError;
    if (references?.length || !isMaster) return references?.[0];
    const { data: library, error: libraryError } = await db.from('cards').select('*')
        .eq('owner_id', 'pool').ilike('card_title', pattern).order('id').limit(1);
    if (libraryError) throw libraryError;
    return library?.[0];
}

export async function showSpellReferences(container, db, sheetId, openCard) {
    const { data } = await db.rpc('character_reference_cards', { p_character: sheetId })
        .select('card_title').ilike('card_label', 'заклинание').order('card_title');
    if (!data?.length) return;

    const links = data.map(({ card_title }) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'card-link';
        button.textContent = card_title;
        button.addEventListener('click', () => openCard(card_title));
        return button;
    });
    container.append(...links);
    container.hidden = false;
}

export function formatCardHtml(value, { clickable = false, rich = true } = {}) {
    const input = document.createElement('template');
    const output = document.createElement('div');
    if (rich) {
        input.innerHTML = String(value ?? '').replace(/<(?![a-zA-Z/!])/g, '&lt;');
    } else {
        input.content.append(document.createTextNode(String(value ?? '')));
    }

    function appendText(text, target) {
        let start = 0;
        for (const match of text.matchAll(/\[\[(.*?)\]\]/g)) {
            target.append(text.slice(start, match.index));
            const link = document.createElement(clickable ? 'button' : 'span');
            link.className = 'card-link';
            link.textContent = match[1];
            if (clickable) {
                link.dataset.title = match[1];
                link.type = 'button';
            }
            target.append(link);
            start = match.index + match[0].length;
        }
        target.append(text.slice(start));
    }

    function appendChildren(source, target) {
        for (const child of source.childNodes) {
            if (child.nodeType === Node.TEXT_NODE) {
                appendText(child.data, target);
            } else if (child.namespaceURI === 'http://www.w3.org/1999/xhtml' && !DROP_CONTENT.has(child.tagName)) {
                if (!FORMATTING.has(child.tagName)) {
                    appendChildren(child, target);
                    continue;
                }
                const element = document.createElement(child.localName);
                appendChildren(child, element);
                target.append(element);
            }
        }
    }

    appendChildren(input.content, output);
    return output.innerHTML;
}
