const FORMATTING = new Set([
    'B', 'STRONG', 'I', 'EM', 'U', 'S', 'H3', 'P', 'DIV', 'BR',
    'UL', 'OL', 'LI', 'BLOCKQUOTE', 'SUP', 'SUB'
]);
const DROP_CONTENT = new Set(['SCRIPT', 'STYLE', 'TEMPLATE']);

export function escapeCardText(value) {
    return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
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
            const link = document.createElement('span');
            link.className = 'card-link';
            link.textContent = match[1];
            if (clickable) {
                link.dataset.title = match[1];
                link.setAttribute('onclick', 'openCardModal(this.dataset.title)');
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
