// 指定されたページを1回だけ取得し、技術の判定に必要な手がかりだけを返す。
// HTML本文、Cookieの値、URLのクエリは返さない。調べたサイトはログにも残さない。

const USER_AGENT = 'Mozilla/5.0 (compatible; MarketingTechnologyInspector/1.0)';
const TIMEOUT_MS = 12000;
const MAX_REDIRECTS = 5;
const MAX_REQUEST_BYTES = 4096;
const MAX_HTML_BYTES = 1000000;
const MAX_GTM_BYTES = 3000000;
// 無料枠のCPU時間(10ミリ秒)を大きく超えないよう、長いスクリプトは先頭だけ見る。変数名の検索は重いので短くする
const MAX_CODE_CHARS = 100000;
const MAX_NAME_CHARS = 12000;
// serverは返さない。本番のWorkersで取得すると、どのサイトでも「cloudflare」に書き換わるため
const HEADER_VALUES = ['via', 'x-powered-by', 'x-generator', 'x-served-by', 'powered-by', 'link', 'nel'];

const GTM_ID = /^GTM-[A-Z0-9]{4,12}$/;
const TAG_ID = /\b(?:GTM-[A-Z0-9]{4,12}|G-[A-Z0-9]{10}|GT-[A-Z0-9]{6,12}|AW-\d{6,12}|DC-\d{5,12}|UA-\d{4,12}-\d{1,4})\b/g;
// 要素に付く目印。全要素を正規表現で調べると重いので、判定に使うものだけを文字列で探す
const ELEMENT_MARKERS = {
    '@ng-version': ' ng-version=',
    '@data-wf-site': ' data-wf-site=',
    '@data-reactroot': ' data-reactroot',
    '#__nuxt': 'id="__nuxt"',
    '#___gatsby': 'id="___gatsby"'
};

class InspectError extends Error {
    constructor(code, status = 400) {
        super(code);
        this.code = code;
        this.status = status;
    }
}

export default {
    async fetch(request, env) {
        const cors = {
            'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN,
            'Vary': 'Origin',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff'
        };
        const reply = (body, status = 200) => Response.json(body, { status, headers: cors });

        if (request.headers.get('Origin') !== env.ALLOWED_ORIGIN) return reply({ error: 'forbidden' }, 403);
        if (request.method === 'OPTIONS') {
            return new Response(null, {
                status: 204,
                headers: {
                    ...cors,
                    'Access-Control-Allow-Methods': 'POST',
                    'Access-Control-Allow-Headers': 'Content-Type',
                    'Access-Control-Max-Age': '86400'
                }
            });
        }

        const action = { '/inspector/page': inspectPage, '/inspector/gtm': inspectGtm }[new URL(request.url).pathname];
        if (!action) return reply({ error: 'not_found' }, 404);
        if (request.method !== 'POST') return reply({ error: 'method_not_allowed' }, 405);

        try {
            const { success } = await env.LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') || 'unknown' });
            if (!success) throw new InspectError('rate_limited', 429);
            return reply(await action(await readInput(request)));
        } catch (error) {
            if (error instanceof InspectError) return reply({ error: error.code }, error.status);
            if (error.name === 'TimeoutError' || error.name === 'AbortError') return reply({ error: 'timeout' }, 504);
            // error.messageには取得先のホスト名が入ることがあるので、種類だけ残す
            console.error(JSON.stringify({ event: 'unexpected_error', name: error.name }));
            return reply({ error: 'internal' }, 500);
        }
    }
};

async function readInput(request) {
    const length = Number(request.headers.get('Content-Length'));
    if (!length || length > MAX_REQUEST_BYTES) throw new InspectError('invalid_input');
    try {
        return Object(await request.json());
    } catch {
        throw new InspectError('invalid_input');
    }
}

// ---- ページの取得 ----

async function inspectPage({ url: input }) {
    if (typeof input !== 'string' || !input.trim()) throw new InspectError('invalid_input');
    const text = input.trim();
    const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
    const signal = AbortSignal.timeout(TIMEOUT_MS);

    const target = checkUrl(hasScheme ? text : 'https://' + text);
    let page;
    try {
        page = await fetchPage(target, signal);
    } catch (error) {
        // httpsに対応していない古いサイトのために、省略時だけhttpでも試す
        if (hasScheme || error.code !== 'fetch_failed') throw error;
        target.protocol = 'http:';
        page = await fetchPage(target, signal);
    }

    const { response, url, cookies } = page;
    const headers = {};
    for (const name of HEADER_VALUES) {
        const value = response.headers.get(name);
        if (value) headers[name] = value.slice(0, 300);
    }
    const isHtml = /html/i.test(response.headers.get('Content-Type') || '');
    let body = { text: '', truncated: false };
    if (isHtml) body = await readLimited(response, MAX_HTML_BYTES);
    else await response.body?.cancel();

    return {
        url: url.origin + url.pathname,
        status: response.status,
        isHtml,
        truncated: body.truncated,
        headers,
        headerNames: [...response.headers.keys()].filter(name => !['set-cookie', 'server'].includes(name)),
        cookies: [...cookies].slice(0, 100),
        ...scanHtml(body.text, url)
    };
}

function checkUrl(value, base) {
    let url;
    try {
        url = new URL(value, base);
    } catch {
        throw new InspectError('invalid_input');
    }
    const host = url.hostname.replace(/\.$/, '');
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new InspectError('invalid_input');
    // IPアドレス、社内向けの名前、標準以外のポートは、内部への探索に使われうるので受け付けない
    if (url.port || !/\.[a-z][a-z0-9-]*$/i.test(host) ||
        /\.(?:local|localhost|internal|intranet|lan|home|corp|test|example|invalid|onion|arpa)$/i.test(host)) {
        throw new InspectError('blocked_host');
    }
    url.hash = '';
    return url;
}

async function fetchPage(start, signal) {
    const cookies = new Set();
    let url = start;
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
        let response;
        try {
            response = await fetch(url, {
                redirect: 'manual',   // 転送先も1件ずつcheckUrlで確かめる
                signal,
                headers: { 'User-Agent': USER_AGENT, 'Accept': 'text/html,*/*;q=0.5', 'Accept-Language': 'ja,en;q=0.5' }
            });
        } catch (error) {
            if (signal.aborted) throw error;
            throw new InspectError('fetch_failed', 502);
        }
        // 本番のWorkersでは、名前解決や接続の失敗が例外ではなく520番台と530の応答になる
        if (response.status >= 520 && response.status <= 530) {
            await response.body?.cancel();
            throw new InspectError('fetch_failed', 502);
        }
        for (const cookie of response.headers.getSetCookie()) cookies.add(cookie.split('=')[0].trim().slice(0, 80));

        const location = response.headers.get('Location');
        if (![301, 302, 303, 307, 308].includes(response.status) || !location) return { response, url, cookies };
        await response.body?.cancel();
        url = checkUrl(location, url);
    }
    throw new InspectError('too_many_redirects', 502);
}

async function readLimited(response, limit) {
    if (!response.body) return { text: '', truncated: false };
    const decoder = new TextDecoder();
    const reader = response.body.getReader();
    let text = '';
    let size = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) return { text: text + decoder.decode(), truncated: false };
        size += value.byteLength;
        text += decoder.decode(value, { stream: true });
        if (size >= limit) {
            await reader.cancel();
            return { text, truncated: true };
        }
    }
}

// ---- 手がかりの抽出 ----

function scanHtml(html, pageUrl) {
    const urls = new Set();
    const images = new Set();
    const names = new Set();
    const ids = new Set();
    const metas = [];

    const addUrl = (set, value, limit) => {
        if (!value || set.size >= limit) return;
        const url = cleanUrl(value, pageUrl);
        if (url) set.add(url);
    };
    const addIds = text => {
        for (const id of text.match(TAG_ID) || []) if (ids.size < 60) ids.add(id);
    };

    // コメントを先に読み飛ばし、コメントアウトされたタグを拾わないようにする
    const pattern = /<!--[\s\S]*?-->|<script\b([^>]*)>([\s\S]*?)<\/script\s*>|<(link|iframe|img|form|meta)\b([^>]*)>/gi;
    for (const [, scriptAttrs, code, tagName, tagAttrs] of html.matchAll(pattern)) {
        if (scriptAttrs !== undefined) {
            const attrs = parseAttrs(scriptAttrs);
            for (const key of ['src', 'data-src']) {
                addUrl(urls, attrs[key], 500);
                addIds(attrs[key] || '');
            }
            if (attrs.id) names.add('#' + attrs.id.slice(0, 60));
            if (/json/i.test(attrs.type || '')) continue;
            const head = code.slice(0, MAX_CODE_CHARS);
            for (const url of head.match(/(?:https?:)?\\?\/\\?\/[a-z0-9-]+(?:\.[a-z0-9-]+)+[\w\\/.~%-]*/gi) || []) addUrl(urls, url, 500);
            // 直後に「=」「(」「.」「[」が続くものだけを変数名・関数名とみなす
            for (const [, name, next] of head.slice(0, MAX_NAME_CHARS).matchAll(/([A-Za-z_$][\w$]*)(\s?[=(.\[])?/g)) {
                if (next && name.length > 2 && name.length <= 40 && names.size < 1500) names.add(name);
            }
            addIds(head);
        } else if (tagName) {
            const attrs = parseAttrs(tagAttrs);
            const tag = tagName.toLowerCase();
            if (tag === 'meta') {
                const name = (attrs.name || attrs.property || '').toLowerCase();
                if (name === 'generator') metas.push(['generator', (attrs.content || '').slice(0, 120)]);
                else if (name && metas.length < 80) metas.push([name.slice(0, 60), '']);
            } else if (tag === 'img') {
                addUrl(images, attrs.src, 150);
            } else if (tag === 'form') {
                addUrl(urls, attrs.action, 500);
            } else if (!/canonical|alternate|author|me|next|prev/i.test(tag === 'link' ? attrs.rel || '' : '')) {
                for (const key of ['src', 'data-src', 'href']) addUrl(urls, attrs[key], 500);
                addIds(attrs.src || '');
            }
        }
    }
    for (const [name, text] of Object.entries(ELEMENT_MARKERS)) if (html.includes(text)) names.add(name);
    return { urls: [...new Set([...urls, ...images])], names: [...names], ids: [...ids], metas };
}

function parseAttrs(text) {
    const attrs = {};
    for (const [, name, double, single, bare] of text.matchAll(/([^\s"'=<>\/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
        attrs[name.toLowerCase()] ??= (double ?? single ?? bare).trim();
    }
    return attrs;
}

// 「ホスト名/パス」の形にそろえる。クエリには個人の情報が入りうるので捨てる
function cleanUrl(value, pageUrl) {
    let url = value.replace(/\\/g, '').split(/[?#]/)[0].slice(0, 200);
    if (/^(?:https?:)?\/\//i.test(url)) url = url.replace(/^(?:https?:)?\/\//i, '');
    else if (/^[a-z][a-z0-9+.-]*:/i.test(url) || !url) return '';
    else url = (pageUrl ? pageUrl.hostname : '') + (url.startsWith('/') ? '' : '/') + url;
    const slash = url.indexOf('/');
    return slash < 0 ? url.toLowerCase() : url.slice(0, slash).toLowerCase() + url.slice(slash);
}

// ---- GTMコンテナ ----

async function inspectGtm({ id }) {
    if (typeof id !== 'string' || !GTM_ID.test(id)) throw new InspectError('invalid_input');
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    let response;
    try {
        response = await fetch('https://www.googletagmanager.com/gtm.js?id=' + id, { signal });
    } catch (error) {
        if (signal.aborted) throw error;
        throw new InspectError('fetch_failed', 502);
    }
    if (!response.ok) {
        await response.body?.cancel();
        throw new InspectError('gtm_not_found', 404);
    }
    const { text } = await readLimited(response, MAX_GTM_BYTES);
    return { id, ...scanGtm(text) };
}

function scanGtm(text) {
    // gtm.jsにはGoogle共通の処理も入っている。誤検出を避けるため、このコンテナの設定部分だけを読む
    const start = text.indexOf('"resource":');
    const end = text.indexOf('\n,"runtime":', start);
    let tags;
    try {
        tags = JSON.parse(text.slice(start + '"resource":'.length, end)).tags;
    } catch {
        throw new InspectError('gtm_unreadable', 502);
    }

    const active = (tags || []).filter(tag => tag.function !== '__paused');
    const types = new Set(active.map(tag => tag.function));
    const urls = new Set();
    const names = new Set();
    const ids = new Set();

    for (const tag of active) {
        const strings = [];
        for (const [key, value] of Object.entries(tag)) if (key.startsWith('vtp_')) collectStrings(value, strings);
        const joined = strings.join(' ');
        if (tag.function === '__html') {
            const found = scanHtml(joined);
            found.urls.forEach(url => urls.add(url));
            found.names.forEach(name => names.add(name));
        } else {
            addUrls(joined, urls);
        }
        for (const id of joined.match(TAG_ID) || []) ids.add(id);
    }
    // カスタムテンプレートの読み込み先は、設定ではなくruntime側に1行ずつ書かれている
    for (const type of types) {
        if (!type.startsWith('__cvt_')) continue;
        const from = text.indexOf('[50,"' + type + '",', end);
        if (from >= 0) addUrls(text.slice(from, text.indexOf('\n', from)), urls);
    }
    return {
        tagCount: active.length,
        types: [...types].filter(type => !type.startsWith('__cvt_')),
        urls: [...urls].slice(0, 500),
        names: [...names].slice(0, 1500),
        ids: [...ids].slice(0, 60)
    };
}

function addUrls(text, urls) {
    for (const url of text.match(/https?:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+[\w/.~%-]*/gi) || []) urls.add(cleanUrl(url));
}

function collectStrings(value, out) {
    if (typeof value === 'string') out.push(value);
    else if (Array.isArray(value)) value.forEach(item => collectStrings(item, out));
}
