import { supabase } from './backend.js';

export function campaignUrl(path, campaign) {
    const url = new URL(path, location.href);
    if (campaign) url.searchParams.set('campaign', campaign);
    return url.href;
}

function accessScreen(title, message) {
    const box = document.createElement('section');
    box.setAttribute('aria-label', title);
    box.style.cssText = 'position:fixed;inset:0;z-index:2147483647;overflow:auto;display:grid;place-items:center;background:#2b2620;color:#2b2620;font:16px system-ui';
    const panel = document.createElement('div');
    panel.style.cssText = 'box-sizing:border-box;width:min(100% - 32px,460px);padding:26px;background:#f4eddd;border-radius:12px';
    const heading = document.createElement('h1');
    heading.style.cssText = 'font:700 26px system-ui;color:inherit;text-align:left;margin:0 0 12px';
    heading.textContent = title;
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    status.textContent = message;
    panel.append(heading, status);
    box.append(panel);
    document.body.inert = true;
    document.documentElement.append(box);
    return { box, panel, status };
}

function authInput(type, label, autocomplete) {
    const input = document.createElement('input');
    input.type = type;
    input.required = true;
    input.autocomplete = autocomplete;
    input.placeholder = label;
    input.setAttribute('aria-label', label);
    input.style.cssText = 'box-sizing:border-box;width:100%;padding:10px;margin-bottom:10px';
    return input;
}

function signInScreen() {
    const { panel, status } = accessScreen('Вход в Gempire', 'Войдите с email, указанным в приглашении.');
    const form = document.createElement('form');
    const email = authInput('email', 'Email', 'username');
    const password = authInput('password', 'Пароль', 'current-password');
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.textContent = 'Войти';
    const emailLink = document.createElement('button');
    emailLink.type = 'button';
    emailLink.textContent = 'Получить ссылку по почте';
    form.append(email, password, submit, emailLink);
    panel.append(form);
    form.addEventListener('submit', async event => {
        event.preventDefault();
        submit.disabled = emailLink.disabled = true;
        try {
            const { error } = await supabase.auth.signInWithPassword({
                email: email.value.trim(), password: password.value
            });
            if (!error) location.reload();
            else status.textContent = error.code === 'invalid_credentials'
                ? 'Проверьте email и пароль. За новой ссылкой обратитесь к мастеру.'
                : 'Не удалось войти. Попробуйте ещё раз.';
        } finally {
            submit.disabled = emailLink.disabled = false;
        }
    });
    emailLink.addEventListener('click', async () => {
        if (!email.reportValidity()) return;
        submit.disabled = emailLink.disabled = true;
        try {
            const { error } = await supabase.auth.signInWithOtp({
                email: email.value.trim(),
                options: { shouldCreateUser: false, emailRedirectTo: location.href }
            });
            status.textContent = error
                ? 'Не удалось отправить ссылку. Проверьте адрес или обратитесь к мастеру.'
                : 'Проверьте почту и откройте ссылку для входа.';
        } finally {
            submit.disabled = emailLink.disabled = false;
        }
    });
    email.focus();
}

function passwordScreen(email) {
    const { panel, status } = accessScreen('Задайте пароль', 'Используйте этот пароль для следующего входа.');
    const form = document.createElement('form');
    const username = authInput('email', 'Email', 'username');
    username.value = email || '';
    username.readOnly = true;
    const password = authInput('password', 'Новый пароль', 'new-password');
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.textContent = 'Сохранить пароль';
    form.append(username, password, submit);
    panel.append(form);
    form.addEventListener('submit', async event => {
        event.preventDefault();
        submit.disabled = true;
        try {
            const { error } = await supabase.auth.updateUser({ password: password.value });
            if (!error) location.reload();
            else status.textContent = error.code === 'weak_password'
                ? 'Пароль слишком простой. Выберите более длинный пароль.'
                : 'Не удалось сохранить пароль. Попробуйте ещё раз.';
        } finally {
            submit.disabled = false;
        }
    });
    password.focus();
}

function activateLink(type, tokenHash) {
    history.replaceState(history.state, '', location.pathname + location.search);
    const { box, panel, status } = accessScreen('Вход по одноразовой ссылке', 'Подтвердите вход, чтобы задать пароль.');
    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.textContent = 'Подтвердить вход';
    panel.append(confirm);
    confirm.addEventListener('click', async () => {
        confirm.disabled = true;
        try {
            const { data, error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
            if (error || !data.session) {
                status.textContent = error?.code === 'otp_expired'
                    ? 'Срок действия ссылки истёк или её уже использовали. Попросите мастера выдать новую.'
                    : 'Не удалось открыть ссылку. Попробуйте ещё раз или обратитесь к мастеру.';
                return;
            }
            box.remove();
            passwordScreen(data.session.user.email);
        } finally {
            confirm.disabled = false;
        }
    });
    confirm.focus();
}

function readActivationLink() {
    const link = new URLSearchParams(location.hash.slice(1));
    const invite = link.get('gempire_invite');
    if (invite) return { type: 'invite', tokenHash: invite };
    const recovery = link.get('gempire_recovery');
    return recovery ? { type: 'recovery', tokenHash: recovery } : null;
}

window.addEventListener('hashchange', () => {
    if (readActivationLink()) location.reload();
});

function signOutButton(label = 'Выйти') {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', async () => {
        const { error } = await supabase.auth.signOut({ scope: 'local' });
        if (!error) location.reload();
    });
    return button;
}

function selectCampaign(campaigns, path) {
    const { panel } = accessScreen('Выберите кампанию', 'Откройте кампанию из списка.');
    const list = document.createElement('ul');
    for (const campaign of campaigns) {
        const item = document.createElement('li');
        const link = document.createElement('a');
        link.href = campaignUrl(path, campaign.id);
        link.textContent = campaign.name;
        item.append(link);
        list.append(item);
    }
    panel.append(list, signOutButton());
}

export async function requireGameAccess({ master = false, chooseCampaign = false } = {}) {
    const activation = readActivationLink();
    if (activation) {
        activateLink(activation.type, activation.tokenHash);
        return null;
    }
    const { data: { session }, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !session) {
        signInScreen();
        return null;
    }

    const [role, available] = await Promise.all([
        supabase.from('game_masters').select('user_id').eq('user_id', session.user.id).maybeSingle(),
        supabase.from('campaigns').select('id,name').order('name')
    ]);
    const campaigns = available.data || [];
    if (available.error || role.error) {
        accessScreen('Доступ недоступен', 'Проверьте подключение к базе и обновите страницу.');
        return null;
    }
    if ((master && !role.data) || (!role.data && !campaigns.length)) {
        const { panel } = accessScreen('Доступ закрыт', 'Попросите мастера проверить приглашение и участие в кампании.');
        panel.append(signOutButton('Войти другим аккаунтом'));
        return null;
    }

    const requested = new URLSearchParams(location.search).get('campaign');
    const campaign = campaigns.find(item => item.id === requested)
        || (!requested && campaigns.length === 1 ? campaigns[0] : null);
    if (chooseCampaign && !campaign) {
        if (campaigns.length) selectCampaign(campaigns, location.href);
        else accessScreen('Нет кампаний', 'Создайте кампанию в Supabase.');
        return null;
    }

    supabase.auth.onAuthStateChange((event) => {
        if (event === 'SIGNED_OUT') location.reload();
    });
    return { userId: session.user.id, campaign, campaigns, isMaster: Boolean(role.data) };
}

export function addAccountControls(access, { switchCampaign = false } = {}) {
    const controls = document.createElement('div');
    controls.style.cssText = 'display:flex;gap:8px;align-items:center;justify-content:center;padding:6px';
    if (switchCampaign && access.campaigns.length > 1) {
        const select = document.createElement('select');
        select.setAttribute('aria-label', 'Кампания');
        for (const campaign of access.campaigns) {
            select.add(new Option(campaign.name, campaign.id, false, campaign.id === access.campaign?.id));
        }
        select.addEventListener('change', () => location.assign(campaignUrl(location.href, select.value)));
        controls.append(select);
    }
    controls.append(signOutButton());
    document.body.prepend(controls);
    return controls;
}

export async function showGameLobby(access, sheetPage) {
    const { panel, status } = accessScreen('Ваши кампании', 'Выберите карту или лист.');
    const { data, error } = access.isMaster
        ? { data: [] }
        : await supabase.from('characters').select('id,char_name,campaign_id').order('char_name');
    if (error) status.textContent = 'Не удалось загрузить листы. Обновите страницу.';
    const list = document.createElement('ul');
    function addLink(parent, label, href) {
        const item = document.createElement('li');
        const link = document.createElement('a');
        link.textContent = label;
        link.href = href;
        item.append(link);
        parent.append(item);
    }
    for (const campaign of access.campaigns) {
        addLink(list, campaign.name + (access.isMaster ? ' — мастер-пульт' : ' — карта'),
            campaignUrl(access.isMaster ? 'master.html' : 'map.html', campaign.id));
        addLink(list, campaign.name + ' — игровой стол', campaignUrl('table.html', campaign.id));
        for (const sheet of data || []) {
            if (sheet.campaign_id === campaign.id) {
                addLink(list, sheet.char_name || 'Лист персонажа',
                    campaignUrl(sheetPage + '?id=' + encodeURIComponent(sheet.id), campaign.id));
            }
        }
    }
    panel.append(list, signOutButton());
}

export function showSheetUnavailable() {
    const { panel } = accessScreen('Лист недоступен', 'Проверьте ссылку или обратитесь к мастеру.');
    const link = document.createElement('a');
    link.href = './';
    link.textContent = 'К списку кампаний';
    panel.append(link, document.createTextNode(' · '), signOutButton());
}
