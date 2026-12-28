/**
 * DesiSerials Provider Plugin (Nuvio-compatible)
 * Ported from CloudStream extension DesiSerialsProvider.
 *
 * Flow: desi-serials.to search -> show/episode list -> episode page -> Desi-family wrapper -> nested HLS/MP4 resolver.
 */

var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
var MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
var TMDB_PROXY_URL = 'https://db.wecollege.net/3';

function sleep(ms) { return new Promise(function(r) { setTimeout(r, ms); }); }

function safeFetch(url, options, timeoutMs) {
    timeoutMs = timeoutMs || 7000;
    var timer;
    return Promise.race([
        fetch(url, options || {}),
        new Promise(function(_, reject) { timer = setTimeout(function() { reject(new Error('timeout')); }, timeoutMs); })
    ]).then(function(r) { clearTimeout(timer); return r; }, function(e) { clearTimeout(timer); throw e; });
}

async function request(url, opts, timeoutMs) {
    opts = opts || {};
    var headers = Object.assign({ 'User-Agent': UA }, opts.headers || {});
    try {
        return await safeFetch(url, Object.assign({}, opts, { headers: headers }), timeoutMs || 8000);
    } catch (_) { return null; }
}

async function getText(url, headers, timeoutMs) {
    try {
        var res = await safeFetch(url, { headers: Object.assign({ 'User-Agent': UA }, headers || {}) }, Math.min(Number(timeoutMs) || 8000, 8000));
        if (!res) return '';
        var txt = await res.text();
        return txt || '';
    } catch (_) { return ''; }
}

async function getJson(url, headers, timeoutMs) {
    var txt = await getText(url, headers, timeoutMs);
    if (!txt) return null;
    try { return JSON.parse(txt); } catch (_) { return null; }
}

function b64Decode(s) {
    try {
        s = String(s || '').replace(/[\r\n\s]/g, '').replace(/-/g, '+').replace(/_/g, '/');
        while (s.length % 4) s += '=';
        var bin = atob(s);
        try { return decodeURIComponent(escape(bin)); } catch (_) { return bin; }
    } catch (_) { return ''; }
}

function rot13(s) {
    return String(s || '').replace(/[a-zA-Z]/g, function(c) {
        var b = c <= 'Z' ? 65 : 97;
        return String.fromCharCode((c.charCodeAt(0) - b + 13) % 26 + b);
    });
}

function decodeEntities(s) {
    return String(s || '').replace(/&amp;/g, '&').replace(/&#0?39;/g, "'").replace(/&#039;/g, "'").replace(/&quot;/g, '"').replace(/&#34;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&#x2F;/g, '/').replace(/&#47;/g, '/');
}

function normalize(t) { return String(t || '').toLowerCase().replace(/[^a-z0-9\u0980-\u09ff]+/g, ' ').trim(); }
function stripTitle(t) { return String(t || '').replace(/\((19|20)\d{2}\)/g, '').replace(/\[[^\]]*\]/g, '').replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim(); }
function yearOf(t) { var m = String(t || '').match(/\b(19|20)\d{2}\b/); return m ? m[0] : ''; }
function baseOf(u) { try { var x = new URL(u); return x.protocol + '//' + x.host; } catch (_) { return ''; } }
function absUrl(u, base) { try { return new URL(String(u || '').trim(), base || '').href; } catch (_) { return String(u || '').trim(); } }

async function resolveMetadata(tmdbId, mediaType, extraArgs) {
    var callArgs = (typeof globalThis !== 'undefined' && globalThis.__CALL_ARGS__) || {};
    extraArgs = Object.assign({}, callArgs, extraArgs || {});
    var title = extraArgs.title || extraArgs.name || '';
    var year = extraArgs.year || (extraArgs.releaseDate ? String(extraArgs.releaseDate).substring(0, 4) : '');
    var origTitle = extraArgs.originalTitle || extraArgs.original_title || extraArgs.original_name || '';
    var origLang = extraArgs.originalLanguage || extraArgs.original_language || '';
    var imdbId = extraArgs.imdbId || extraArgs.imdb_id || extraArgs.imdbID || '';
    if ((!title || !year || !origLang) && tmdbId) {
        try {
            var type = mediaType === 'movie' ? 'movie' : 'tv';
            var data = await getJson(TMDB_PROXY_URL + '/' + type + '/' + tmdbId + '?language=en-US&append_to_response=external_ids', { 'User-Agent': UA }, 4500);
            if (data) {
                title = title || data.title || data.name || '';
                origTitle = origTitle || data.original_title || data.original_name || '';
                year = year || String(data.release_date || data.first_air_date || '').substring(0, 4);
                origLang = origLang || data.original_language || '';
                imdbId = imdbId || (data.external_ids && data.external_ids.imdb_id) || data.imdb_id || '';
            }
        } catch (_) {}
    }
    return { title: title || ('Media ' + tmdbId), origTitle: origTitle, year: year ? String(year) : '', origLang: origLang, imdbId: imdbId };
}

function scoreItem(item, meta, isMovie) {
    var it = normalize(item.title);
    var tt = normalize(stripTitle(meta.title));
    var ot = normalize(stripTitle(meta.origTitle || ''));
    var score = 0;
    if (it && tt && it === tt) score += 100;
    else if (it && tt && (it.indexOf(tt) >= 0 || tt.indexOf(it) >= 0)) score += 55;
    if (ot && it && (it.indexOf(ot) >= 0 || ot.indexOf(it) >= 0)) score += 35;
    if (tt) {
        var tw = tt.split(' ').filter(function(w) { return w.length > 1; });
        var hits = 0;
        tw.forEach(function(w) { if (it.indexOf(w) >= 0) hits++; });
        if (tw.length) score += Math.round(35 * hits / tw.length);
    }
    var iy = yearOf(item.title) || String(item.year || '');
    if (meta.year && iy) score += iy === String(meta.year) ? 30 : (Math.abs(parseInt(iy, 10) - parseInt(meta.year, 10)) <= 1 ? 10 : -15);
    var isSeries = /web\s*series|season|s\d{1,2}|series/i.test(item.title || '');
    if (isMovie && !isSeries) score += 10;
    if (!isMovie && isSeries) score += 10;
    return score;
}

function cleanQuality(text) {
    var t = String(text || '');
    if (/2160p|4k|uhd/i.test(t)) return '4K 2160p';
    if (/1440p|2k/i.test(t)) return '1440p';
    if (/1080p|fhd|fullhd/i.test(t)) return '1080p';
    if (/720p|\bhd\b/i.test(t)) return '720p';
    if (/480p/i.test(t)) return '480p';
    if (/360p/i.test(t)) return '360p';
    return '';
}

function qualityNum(text) {
    var t = cleanQuality(text);
    if (t === '4K 2160p') return 2160;
    if (t === '1440p') return 1440;
    if (t === '1080p') return 1080;
    if (t === '720p') return 720;
    if (t === '480p') return 480;
    if (t === '360p') return 360;
    return 0;
}

function unpackJS(code) {
    try {
        var m = String(code || '').match(/eval\s*\(\s*function\s*\(p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[dr]\s*\)\s*\{([\s\S]*?)\}\s*\(\s*'((?:[^'\\]|\\.)*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:[^'\\]|\\.)*)'\.split\(\s*['"]\|['"]\s*\)\s*\)\s*\)/);
        if (!m) return '';
        var payload = m[2].replace(/\\'/g, "'").replace(/\\\\/g, '\\');
        var radix = parseInt(m[3], 10) || 36;
        var count = parseInt(m[4], 10) || 0;
        var symtab = m[5].split('|');
        var body = m[1];
        var unbase = function(c) {
            if (!c) return '';
            var n = parseInt(c, radix);
            return (isNaN(n) || n >= symtab.length || !symtab[n]) ? c : symtab[n];
        };
        var out = payload.replace(/\b[a-zA-Z0-9_]+\b/g, function(w) {
            var n = parseInt(w, radix);
            if (!isNaN(n) && n < symtab.length && symtab[n]) return symtab[n];
            return w;
        });
        return out;
    } catch (_) { return ''; }
}

function unpackAll(html) {
    var out = [];
    var re = /eval\s*\(\s*function\s*\(p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[dr]\s*\)/g;
    var m;
    while ((m = re.exec(html))) {
        var start = m.index;
        var depth = 0, started = false, end = start;
        for (var i = start; i < html.length && i < start + 300000; i++) {
            if (html[i] === '{') { depth++; started = true; }
            else if (html[i] === '}') { depth--; if (started && depth === 0) { var tail = html.slice(i, i + 400); var close = tail.indexOf('))'); if (close >= 0) { end = i + close + 2; } break; } }
        }
        var chunk = html.slice(start, end);
        var u = unpackJS(chunk);
        if (u) out.push(u);
    }
    return out;
}

function directUrlsFromText(text) {
    var s = String(text || '').replace(/\\\//g, '/').replace(/\\u002F/gi, '/');
    var out = [], seen = {}, m;
    var re = /https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mp4)(?:\?[^\s"'<>\\]*)?/gi;
    while ((m = re.exec(s))) {
        var u = decodeEntities(m[0]).replace(/[),;]+$/, '');
        if (!seen[u]) { seen[u] = true; out.push(u); }
    }
    return out;
}

function mediaTypeOf(url) {
    return /\.m3u8(\?|$)/i.test(url) ? 'm3u8' : (/\.mpd(\?|$)/i.test(url) ? 'mpd' : (/\.(mp4|mkv|webm)(\?|$)/i.test(url) ? 'mp4' : 'm3u8'));
}

function makeStream(url, referer, name, quality, extraHeaders) {
    var headers = Object.assign({ 'User-Agent': UA }, extraHeaders || {});
    if (referer) headers['Referer'] = referer;
    return { url: url, name: name || 'Stream', quality: quality || cleanQuality(url) || 'Auto', type: mediaTypeOf(url), headers: headers };
}

async function genericExtract(url, referer, name) {
    var res = await safeFetch(url, { headers: { 'User-Agent': UA, 'Referer': referer || url }, redirect: 'follow' }, 8000).catch(function() { return null; });
    if (!res) return [];
    var finalUrl = res.url || url;
    var html = '';
    try { html = await res.text(); } catch (_) {}
    if (!html) return [];
    var sources = [html].concat(unpackAll(html));
    var cands = [];
    var seen = {};
    var add = function(u) {
        if (!u) return;
        u = decodeEntities(String(u).trim()).replace(/\\\//g, '/');
        if (u.indexOf('//') === 0) u = 'https:' + u;
        u = absUrl(u, finalUrl);
        if (!/^https?:\/\//i.test(u)) return;
        if (/\.(m3u8|mp4|mkv)(\?|$)|m3u8|playlist|\.mpd(\?|$)/i.test(u) && !seen[u]) { seen[u] = true; cands.push(u); }
    };
    for (var i = 0; i < sources.length; i++) {
        var s = sources[i], m;
        var re1 = /(?:file|source|src|url|link|hls|video_url)\s*[:=]\s*["']([^"']+)["']/gi;
        while ((m = re1.exec(s))) { if (/\.(m3u8|mp4|mkv)|\.mpd/i.test(m[1])) add(m[1]); }
        var re2 = /data-(?:stream|video|source)-url=["']([^"']+)["']/gi;
        while ((m = re2.exec(s))) add(m[1]);
        var re3 = /https?:\/\/[^"'\s<>\\]+?\.(?:m3u8|mp4)(?:\?[^"'\s<>\\]*)?/gi;
        while ((m = re3.exec(s))) add(m[0]);
    }
    return cands.map(function(u) { return makeStream(u, finalUrl, name || 'Stream', cleanQuality(u) || 'Auto'); });
}

function hubB64(s) { return b64Decode(s); }

async function followRedirects(url, referer) {
    var cur = url;
    for (var hop = 0; hop < 6; hop++) {
        var res = await safeFetch(cur, { redirect: 'manual', headers: { 'User-Agent': UA, 'Referer': referer || '', 'Range': 'bytes=0-1023' } }, 7000).catch(function() { return null; });
        if (!res) return '';
        var loc = res.headers && (res.headers.get('location') || res.headers.get('Location'));
        if (loc) {
            try { cur = new URL(loc, cur).href; } catch (_) { cur = loc; }
            if (cur.indexOf('link=') >= 0) { var m = cur.match(/[?&]link=([^&]+)/); if (m) { try { cur = decodeURIComponent(m[1]); } catch (_) {} } }
            continue;
        }
        var ct = String((res.headers && res.headers.get('content-type')) || '').toLowerCase();
        if (res.body && typeof res.body.cancel === 'function') { try { res.body.cancel(); } catch (_) {} }
        if (res.status === 200 || res.status === 206 || /video|octet-stream|mpegurl|matroska|mp4/.test(ct)) return cur;
        return '';
    }
    return cur;
}

async function resolveHubCloud(url, referer) {
    var out = [], seen = {};
    var push = function(u, label, quality) {
        if (!u || seen[u]) return; seen[u] = true;
        out.push({ url: u, name: label || 'HubCloud', quality: quality || cleanQuality(u) || 'Auto' });
    };
    if (/\.(mkv|mp4|m3u8)(\?|$)|\.r2\.dev|r2\.cloudflarestorage\.com/i.test(url)) { push(url, 'Direct', cleanQuality(url) || 'Auto'); return out; }
    var page = await getText(url, { 'User-Agent': UA, 'Referer': referer || url });
    if (!page) return out;
    var body = page;
    var inner = (page.match(/var\s+url\s*=\s*['"]([^'"]+)['"]/i) || [])[1] || '';
    if (/^https?:\/\//i.test(inner) && !/hubcloud/i.test(inner) && /\.(php|html)/i.test(inner)) {
        var second = await getText(inner, { 'User-Agent': UA, 'Referer': url });
        if (second) body = second;
    }
    var hb = (body.match(/hbplay\.pages\.dev\/\?u=([^"'\s<>]+)/i) || [])[1];
    if (hb) { var d = b64Decode(hb); if (/^https?:\/\//i.test(d)) push(d, 'HubCloud', cleanQuality(body) || 'Auto'); }
    var gxList = body.match(/https:\/\/gamerxyt\.com\/hubcloud\.php\?[^"'\s<>]+/gi) || [];
    for (var gi = 0; gi < gxList.length; gi++) {
        var gx = decodeEntities(gxList[gi]);
        var g = await getText(gx, { 'User-Agent': UA, 'Referer': url });
        var anchors = g.match(/<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi) || [];
        for (var i = 0; i < anchors.length; i++) {
            var hm = anchors[i].match(/href=["']([^"']+)["']/i);
            if (!hm) continue;
            var href = decodeEntities(hm[1]);
            var text = anchors[i].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
            if (/10Gbps/i.test(text)) {
                var final = await followRedirects(href, gx);
                if (final && /\.(mkv|mp4|m3u8)|r2\.|googleusercontent|workers\.dev/i.test(final)) push(final, 'HubCloud 10Gbps', cleanQuality(body) || 'Auto');
            } else if (/pixeldrain/i.test(href)) {
                var pid = (href.match(/\/u\/([A-Za-z0-9]+)/) || [])[1];
                if (pid) push('https://pixeldrain.dev/api/file/' + pid + '?download', 'PixelDrain', cleanQuality(body) || 'Auto');
            } else if (/\.(mkv|mp4|m3u8)|r2\.|googleusercontent|workers\.dev/i.test(href)) {
                push(href, /FSL/i.test(text) ? 'FSL Server' : 'Direct', cleanQuality(body) || 'Auto');
            }
        }
    }
    var anchors2 = body.match(/<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi) || [];
    for (var j = 0; j < anchors2.length; j++) {
        var h2 = anchors2[j].match(/href=["']([^"']+)["']/i);
        if (!h2) continue;
        var href2 = decodeEntities(h2[1]);
        if (/\.(mkv|mp4|m3u8)|r2\.(dev|cloudflarestorage\.com)|googleusercontent|workers\.dev/i.test(href2)) {
            if (/pixeldrain/i.test(href2)) { var pid2 = (href2.match(/\/u\/([A-Za-z0-9]+)/) || [])[1]; if (pid2) push('https://pixeldrain.dev/api/file/' + pid2 + '?download', 'PixelDrain', cleanQuality(body) || 'Auto'); }
            else push(href2, 'HubCloud', cleanQuality(body) || 'Auto');
        }
    }
    var r2s = body.match(/https?:\/\/[^"'\s<>]+\.r2\.(?:dev|cloudflarestorage\.com)[^"'\s<>]*/gi) || [];
    r2s.forEach(function(u) { push(decodeEntities(u.replace(/\\\//g, '/')), 'FSL Server', cleanQuality(body) || 'Auto'); });
    return out;
}

async function resolveHubCdn(url, referer) {
    var out = [], seen = {};
    var body = await getText(url, { 'User-Agent': UA, 'Referer': referer || url });
    if (!body) return out;
    var dec = function(u, label) {
        if (!u) return;
        u = decodeEntities(String(u)).replace(/\\\//g, '/');
        if (/^https?:\/\//i.test(u) || /\.(mkv|mp4|m3u8)(\?|$)|r2\.(dev|cloudflarestorage)/i.test(u)) {
            if (u.indexOf('//') === 0) u = 'https:' + u;
            if (!seen[u]) { seen[u] = true; out.push({ url: u, name: label || 'HubCDN', quality: cleanQuality(u) || 'Auto' }); }
        }
    };
    var reurl = (body.match(/var\s+reurl\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (reurl) {
        var b64 = (reurl.match(/[?&]r=([A-Za-z0-9+/=%_-]+)/) || [])[1];
        if (b64) {
            var decoded = b64Decode(decodeURIComponent(b64));
            var m = decoded.match(/[?&]link=([^&]+)/);
            dec(m ? decodeURIComponent(m[1]) : decoded, 'HubCDN');
            if (decoded && !m) directUrlsFromText(decoded).forEach(function(u) { dec(u, 'HubCDN'); });
        }
    }
    var links = body.match(/[?&]link=(https?%3A[^&"'\s<>]+|https?:\/\/[^&"'\s<>]+)/gi) || [];
    links.forEach(function(l) {
        var v = l.replace(/^[?&]link=/i, '');
        try { v = decodeURIComponent(v); } catch (_) {}
        if (/^https?:\/\//i.test(v) && !/hubcdn/i.test(v)) dec(v, 'HubCDN');
        else if (/^https?:\/\//i.test(v)) { /* nested hubcdn, skip */ }
    });
    directUrlsFromText(body).forEach(function(u) { dec(u, 'HubCDN'); });
    return out;
}

async function extractDood(url, referer, name) {
    var out = [], seen = {};
    var page = await getText(url, { 'User-Agent': UA, 'Referer': referer || url }, 8000);
    if (!page) return out;
    var base = baseOf(url);
    var path = (page.match(/\/pass_md5\/[^"'\s<>]+/i) || [])[0];
    if (path) {
        var token = await getText(base + path, { 'User-Agent': UA, 'Referer': url }, 8000);
        token = String(token || '').trim();
        if (token) {
            var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
            var rnd = '';
            for (var i = 0; i < 10; i++) rnd += chars.charAt(Math.floor(Math.random() * chars.length));
            var direct = token + rnd + '?token=' + encodeURIComponent(token) + '&expiry=' + Date.now();
            if (!seen[direct]) { seen[direct] = true; out.push({ url: direct, name: name || 'Dood', quality: cleanQuality(direct) || 'Auto' }); }
        }
    }
    if (!out.length) {
        var unpacked = [page].concat(unpackAll(page));
        for (var k = 0; k < unpacked.length; k++) {
            var m = unpacked[k].match(/(?:file|source|src)\s*:\s*["']([^"']+\.(?:mp4|m3u8)[^"']*)["']/i) || unpacked[k].match(/https?:\/\/[^"'\s<>\\]+\.(?:mp4|m3u8)[^"'\s<>\\]*/i);
            if (m) {
                var u = decodeEntities(m[1] || m[0]).replace(/\\\//g, '/');
                if (u.indexOf('//') === 0) u = 'https:' + u;
                if (!seen[u]) { seen[u] = true; out.push({ url: u, name: name || 'Dood', quality: cleanQuality(u) || 'Auto' }); }
            }
        }
    }
    return out;
}

async function extractStreamTape(url, referer, name) {
    var out = [], seen = {};
    var page = await getText(url, { 'User-Agent': UA, 'Referer': referer || url }, 8000);
    if (!page) return out;
    var patterns = [
        /getElementById\(['"]robotlink['"]\)\.innerHTML\s*=\s*['"]([^'"]+)['"]\s*\+\s*['"]([^'"]+)['"]/i,
        /getElementById\(['"](?:robotlink|ideoolink|botlink)['"]\)\.innerHTML\s*=\s*['"]([^'"]*)['"]\s*\+\s*\(?['"]([^'"]*)['"]/i,
        /robotlink['"]\)\.innerHTML\s*=\s*['"]([^'"]+)['"]\s*\+\s*['"]([^'"]+)['"]/i,
        /ideoolink['"]\)\.innerHTML\s*=\s*['"]([^'"]+)['"]\s*\+\s*['"]([^'"]+)['"]/i
    ];
    for (var i = 0; i < patterns.length; i++) {
        var m = page.match(patterns[i]);
        if (m) {
            var u = (m[1] + m[2]).replace(/\\\//g, '/');
            if (u.indexOf('//') === 0) u = 'https:' + u;
            if (!/^https?:\/\//i.test(u)) u = 'https:' + u;
            if (!seen[u]) { seen[u] = true; out.push({ url: u, name: name || 'StreamTape', quality: cleanQuality(u) || 'Auto' }); }
            break;
        }
    }
    if (!out.length) {
        var r = page.match(/['"](\/\/[^'"]*streamtape[^'"]*)['"]/i);
        if (!r) { var d = directUrlsFromText(page); if (d.length) { out.push({ url: d[0], name: name || 'StreamTape', quality: cleanQuality(d[0]) || 'Auto' }); } }
    }
    return out;
}

async function extractVidHide(url, referer, name) {
    var out = await extractDood(url, referer, name || 'VidHide');
    if (out.length) return out;
    return genericExtract(url, referer, name || 'VidHide');
}

async function extractAbyass(url, referer, name) {
    var out = [], seen = {};
    var headers = { 'User-Agent': UA, 'Origin': 'https://playhydrax.com', 'Referer': 'https://playhydrax.com/' };
    var html = await getText(url, headers, 8000);
    if (!html) return out;
    var scripts = (html.match(/<script[^>]*>[\s\S]*?<\/script>/gi) || []).join('\n');
    var m = scripts.match(/const\s+datas\s*=\s*"([^"]*)"/) || scripts.match(/datas\s*=\s*"([^"]*)"/);
    if (!m) return out;
    var res = null;
    try {
        var r = await safeFetch('https://enc-dec.app/api/dec-abyss', {
            method: 'POST',
            headers: { 'User-Agent': UA, 'Content-Type': 'application/json', 'Origin': 'https://playhydrax.com', 'Referer': 'https://playhydrax.com/' },
            body: JSON.stringify({ text: m[1] })
        }, 8000);
        if (r) res = JSON.parse(await r.text());
    } catch (_) {}
    var sources = res && res.result && res.result.sources ? res.result.sources : (res && res.sources ? res.sources : []);
    for (var i = 0; i < sources.length; i++) {
        var s = sources[i];
        if (!s || !s.url || s.status === false || seen[s.url]) continue;
        seen[s.url] = true;
        var codec = s.codec ? ' [' + String(s.codec).toUpperCase() + ']' : '';
        out.push({ url: s.url, name: (name || 'Abyass') + codec, quality: cleanQuality(s.type || s.quality || '') || 'Auto' });
    }
    return out;
}

async function extractGDFlix(url, referer, name) {
    var out = [], seen = {};
    var page = await getText(url, { 'User-Agent': UA, 'Referer': referer || url }, 8000);
    if (!page) return out;
    var base = baseOf(url) || 'https://gdflix.dev';
    var fileName = (page.match(/Name\s*:\s*([^<\n]+)/i) || [])[1] || '';
    var fileSize = (page.match(/Size\s*:\s*([^<\n]+)/i) || [])[1] || '';
    var quality = cleanQuality((fileName + ' ' + fileSize + ' ' + page)) || 'Auto';
    var anchors = page.match(/<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi) || [];
    for (var i = 0; i < anchors.length; i++) {
        var hm = anchors[i].match(/href=["']([^"']+)["']/i);
        if (!hm) continue;
        var href = decodeEntities(hm[1]);
        var text = anchors[i].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        if (!/FSL|Direct|Cloud|Instant|Pixeldrain|GoFile|CF|FAST|GD/i.test(text) && !/https?:\/\//i.test(href)) continue;
        var full = absUrl(href, base);
        if (/pixeldrain/i.test(full)) {
            if (!/download/i.test(full)) { var pid = full.split('/').filter(Boolean).pop(); if (pid) full = 'https://pixeldrain.dev/api/file/' + pid + '?download'; }
            if (!seen[full]) { seen[full] = true; out.push({ url: full, name: (name || 'GDFlix') + ' PixelDrain', quality: quality }); }
        } else if (/gofile/i.test(full)) {
            var gf = await extractGofile(full);
            gf.forEach(function(x) { if (!seen[x.url]) { seen[x.url] = true; out.push({ url: x.url, name: (name || 'GDFlix') + ' GoFile', quality: quality }); } });
        } else if (/fastdlserver|instant/i.test(full) || /Instant Download/i.test(text)) {
            var loc = await followRedirects(full, url);
            if (loc && !seen[loc]) { seen[loc] = true; out.push({ url: loc, name: (name || 'GDFlix') + ' ' + text.slice(0, 30).trim(), quality: quality }); }
        } else if (/gdflix|gdlink/i.test(full) && !/\.(mkv|mp4|m3u8)/i.test(full)) {
            var nested = await extractGDFlix(full, url, name);
            nested.forEach(function(x) { if (!seen[x.url]) { seen[x.url] = true; out.push({ url: x.url, name: x.name, quality: x.quality || quality }); } });
        } else if (/\.(mkv|mp4|m3u8)|r2\.|workers\.dev|googleusercontent/i.test(full)) {
            if (!seen[full]) { seen[full] = true; out.push({ url: full, name: (name || 'GDFlix') + ' ' + text.slice(0, 20).trim(), quality: quality }); }
        }
    }
    return out;
}

async function extractGofile(url) {
    var out = [];
    try {
        var id = url.split('/').filter(Boolean).pop();
        var token = '';
        try { var acc = await (await fetch('https://api.gofile.io/accounts', { method: 'POST' })).json(); token = acc && acc.data && acc.data.token; } catch (_) {}
        if (!token) return out;
        var j = await getJson('https://api.gofile.io/contents/' + id + '?wt=4fd6sg89d7s6' + (token ? '&token=' + token : ''), { 'Authorization': 'Bearer ' + token });
        var children = (j && j.data && j.data.children) || {};
        Object.keys(children).forEach(function(k) {
            var c = children[k];
            if (c && c.link && c.type === 'file') out.push({ url: c.link + (token ? '?accountToken=' + token : ''), name: c.name || 'GoFile', quality: cleanQuality(c.name || '') || 'Auto' });
        });
    } catch (_) {}
    return out;
}

async function extractDailymotion(url, referer) {
    var out = [];
    try {
        var id = (url.match(/dailymotion\.com\/(?:video|embed\/video)\/([a-zA-Z0-9]+)/) || url.match(/dai\.ly\/([a-zA-Z0-9]+)/) || [])[1];
        if (!id) return genericExtract(url, referer, 'Dailymotion');
        var meta = await getJson('https://www.dailymotion.com/player/metadata/video/' + id, { 'User-Agent': UA, 'Referer': 'https://www.dailymotion.com/' });
        var qualities = meta && meta.qualities ? meta.qualities : {};
        Object.keys(qualities).forEach(function(q) {
            var arr = qualities[q];
            if (!Array.isArray(arr)) return;
            arr.forEach(function(x) {
                if (x && x.url) out.push({ url: x.url, name: 'Dailymotion', quality: q === 'auto' ? 'Auto' : (/^\d+$/.test(q) ? q + 'p' : q) });
            });
        });
    } catch (_) {}
    return out;
}

async function resolveEmbed(url, referer, name) {
    var out = [], seen = {}, pushAll = function(arr) { (arr || []).forEach(function(x) { if (x && x.url && !seen[x.url]) { seen[x.url] = true; out.push(x); } }); };
    if (!url) return out;
    url = String(url).trim();
    if (url.indexOf('//') === 0) url = 'https:' + url;
    if (!/^https?:\/\//i.test(url)) return out;
    var host = '';
    try { host = new URL(url).hostname.toLowerCase(); } catch (_) {}
    var ref = referer || url;
    if (/\.(mkv|mp4|m3u8|mpd)(\?|$)/i.test(url)) return [makeStream(url, ref, name || 'Direct', cleanQuality(url) || 'Auto')];
    if (/dood\.|doodstream|do7go|doply|dsvplay|doodla/i.test(host + url) || /\/(?:e|d)\/[a-z0-9]+/i.test(url) && /dood/i.test(url)) pushAll(await extractDood(url, ref, name || 'Dood'));
    else if (/streamtape/i.test(host + url)) pushAll(await extractStreamTape(url, ref, name || 'StreamTape'));
    else if (/hubcloud\./i.test(host + url)) pushAll(await resolveHubCloud(url, ref));
    else if (/hubcdn\./i.test(host + url)) pushAll(await resolveHubCdn(url, ref));
    else if (/abyssplayer|short\.icu|playhydrax|prvs\.top/i.test(host + url)) pushAll(await extractAbyass(url, ref, name || 'Abyass'));
    else if (/dailymotion\.com|dai\.ly/i.test(host)) pushAll(await extractDailymotion(url, ref));
    else if (/gdflix|gdlink/i.test(host + url)) pushAll(await extractGDFlix(url, ref, name || 'GDFlix'));
    else if (/pixeldrain\./i.test(host)) { var pid = url.split('/').filter(Boolean).pop(); pushAll([{ url: 'https://pixeldrain.dev/api/file/' + pid + '?download', name: name || 'PixelDrain', quality: cleanQuality(url) || 'Auto' }]); }
    else {
        var g = await genericExtract(url, ref, name || 'Stream');
        pushAll(g);
        if (!out.length && /vidhide|streamwish|mivalyo|filemoon|voe|rubystm|vidstack|upns|cdnwish|multimovies|animezia|vidmoly|hgcloud|hglink|streamruby/i.test(host + url)) {
            pushAll(await extractVidHide(url, ref, name || 'Stream'));
        }
        if (!out.length && /rubystm|streamruby/i.test(host)) {
            var ruby = await getText(url.replace(/\/e\/?$/, '').replace(/\/$/, ''), { 'User-Agent': UA, 'X-Requested-With': 'XMLHttpRequest', 'Referer': ref }, 8000);
            if (ruby) {
                var ru = ruby.match(/file\s*:\s*["']([^"']+)["']/i) || ruby.match(/file\s*:\s*\\"([^"\\]+)\\"/i);
                if (ru) pushAll([{ url: decodeEntities(ru[1]).replace(/\\\//g, '/'), name: name || 'StreamRuby', quality: cleanQuality(ruby) || 'Auto' }]);
            }
        }
    }
    return out;
}


var MAIN = 'https://www.desi-serials.to';
var DESI_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
var DESI_SLUGS = ['latest-episodes', 'star-plus-hdepisodes', 'color-tv-hd', 'zee-tv', 'sony-tv', 'sab-tv-hd', 'and-tv', 'star-bharat'];

function parseDesiCards(html, base) {
    var out = [], seen = {};
    var chunks = html.split(/<article[^>]*class=["'][^"']*(?:type-post|post-grid|post)[^"']*["'][^>]*>/i).slice(1);
    chunks.forEach(function(b) {
        b = b.slice(0, 6000);
        var am = b.match(/<h[1-5][^>]*class=["'][^"']*(?:thumb-info-inner|entry-title|porto-sicon-title-link|porto-post-title)[^"']*["'][^>]*>[\s\S]*?<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i) || b.match(/<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
        if (!am) return;
        var href = absUrl(am[1], base || MAIN + '/');
        if (seen[href]) return; seen[href] = true;
        var title = decodeEntities(am[2].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
        var im = b.match(/<img[^>]*?(?:data-oi|data-src|data-lazy-src|data-original|src)=["']([^"']+)["']/i);
        out.push({ title: title || 'Unknown Series', url: href, poster: im ? absUrl(im[1], base || MAIN + '/') : '' });
    });
    if (!out.length) {
        var re = /<a[^>]*href=["'](https?:\/\/[^"']*desi-serials[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, m;
        while ((m = re.exec(html))) {
            var u = absUrl(m[1], MAIN + '/');
            if (seen[u]) continue; seen[u] = true;
            var t = decodeEntities(m[2].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
            if (!t) continue;
            out.push({ title: t, url: u, poster: '' });
        }
    }
    return out;
}

async function searchDesi(query) {
    var qn = String(query || '').toLowerCase().trim();
    var merged = [], seen = {};
    var add = function(items) {
        (items || []).forEach(function(it) { if (!it.url || seen[it.url]) return; seen[it.url] = true; merged.push(it); });
    };
    var cats = await Promise.all(DESI_SLUGS.map(function(slug) { return getText(MAIN + '/' + slug + '/', { 'User-Agent': DESI_UA, 'Referer': MAIN + '/' }, 8000).catch(function() { return ''; }); }));
    cats.forEach(function(html) {
        parseDesiCards(html, MAIN + '/').forEach(function(it) {
            if (normalize(it.title).indexOf(normalize(qn)) >= 0) add([it]);
        });
    });
    var wp = await getText(MAIN + '/?s=' + encodeURIComponent(qn).replace(/%20/g, '+'), { 'User-Agent': DESI_UA, 'Referer': MAIN + '/' }, 8000);
    add(parseDesiCards(wp, MAIN + '/'));
    return merged;
}

function collectDirectFromText(html, referer, name, quality) {
    var out = [], seen = {}, s = String(html || '').replace(/\\\//g, '/');
    var re = /https?:\/\/[^"'\s<>\\]+?\.(?:m3u8|mp4)(?:\?[^"'\s<>\\]*)?/gi, m;
    while ((m = re.exec(s))) {
        var u = decodeEntities(m[0]).replace(/[),;]+$/, '');
        if (seen[u]) continue; seen[u] = true;
        var isHls = /\.m3u8(\?|$)/i.test(u);
        out.push({ url: u, name: name || 'DesiSerials', quality: isHls ? 'Auto' : (quality || '720p'), type: isHls ? 'm3u8' : 'mp4' });
    }
    return out;
}

async function resolveNestedDesi(nestedUrl, referer) {
    var out = [], seen = {};
    var add = function(arr) { (arr || []).forEach(function(x) { if (x && x.url && !seen[x.url]) { seen[x.url] = true; out.push(x); } }); };
    var headers = { 'User-Agent': DESI_UA, 'Referer': referer || MAIN + '/' };
    var html = await getText(nestedUrl, headers, 8000);
    if (!html) return [];
    if (/flow\.tvlogy/i.test(nestedUrl)) {
        var fh = { 'User-Agent': DESI_UA, 'Referer': 'https://flow.tvlogy.to/', 'Origin': 'https://flow.tvlogy.to' };
        var links = collectDirectFromText(html, referer, 'DesiSerials', '720p');
        links.forEach(function(l) { l.headers = fh; add([l]); });
    } else if (/speedwatch/i.test(nestedUrl)) {
        var jm = html.match(/JuicyCodes\.Run\s*\(\s*["']([^"']+)["']\s*\)/i);
        var decoded = '';
        if (jm) {
            var b = b64Decode(jm[1]);
            decoded = unpackJS(b) || b;
        }
        var sw = collectDirectFromText(decoded || html, nestedUrl, 'SpeedWatch', 'Auto').filter(function(l) { return l.type === 'm3u8'; });
        sw.forEach(function(l) { l.headers = { 'User-Agent': DESI_UA, 'Referer': nestedUrl }; add([l]); });
    } else if (/vkprime|vkspeed/i.test(nestedUrl)) {
        var un = unpackJS(html) || html;
        var vk = collectDirectFromText(un, nestedUrl, 'VkPrime', '720p');
        if (!vk.length) vk = collectDirectFromText(html, nestedUrl, 'VkPrime', '720p');
        vk.forEach(function(l) { l.headers = { 'User-Agent': DESI_UA, 'Referer': nestedUrl }; add([l]); });
    } else {
        var gen = collectDirectFromText(html, referer, 'DesiSerials', '720p');
        gen.forEach(function(l) { l.headers = { 'User-Agent': DESI_UA, 'Referer': l.type === 'mp4' ? l.url : (referer || nestedUrl) }; add([l]); });
    }
    if (!out.length) {
        var fb = await resolveEmbed(nestedUrl, referer || MAIN + '/', 'DesiSerials');
        add(fb);
    }
    return out;
}

async function resolveDesiEmbed(link, referer) {
    if (!link) return [];
    if (link.indexOf('//') === 0 && !/^https?:/i.test(link)) link = 'https:' + link;
    var l = link.toLowerCase();
    if (!/desi-snation|tvarticles|desi-serials|bolly/.test(l)) {
        return await resolveEmbed(link, referer || MAIN + '/', 'DesiSerials');
    }
    var page = await getText(link, { 'User-Agent': DESI_UA, 'Referer': referer || MAIN + '/' }, 8000);
    var nested = [], re = /<iframe[^>]*src=["']([^"']+)["']/gi, m;
    while ((m = re.exec(page))) {
        var u = decodeEntities(m[1]).trim();
        if (!u) continue;
        if (u.indexOf('//') === 0) u = 'https:' + u;
        else if (!/^https?:/i.test(u)) u = 'https:' + u;
        if (nested.indexOf(u) < 0) nested.push(u);
    }
    var out = [], seen = {};
    for (var i = 0; i < nested.length; i++) {
        var res = await resolveNestedDesi(nested[i], referer || MAIN + '/');
        res.forEach(function(x) { if (!seen[x.url]) { seen[x.url] = true; out.push(x); } });
    }
    if (!out.length) {
        var fb = await resolveEmbed(link, referer || MAIN + '/', 'DesiSerials');
        fb.forEach(function(x) { if (!seen[x.url]) { seen[x.url] = true; out.push(x); } });
    }
    return out;
}


var DS_MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
function dsDateLabel(airDate) {
    var m = String(airDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return '';
    var d = parseInt(m[3], 10), mo = parseInt(m[2], 10) - 1, y = m[1];
    if (mo < 0 || mo > 11) return '';
    var suf = (d % 100 >= 11 && d % 100 <= 13) ? 'th' : (d % 10 === 1 ? 'st' : (d % 10 === 2 ? 'nd' : (d % 10 === 3 ? 'rd' : 'th')));
    return d + suf + ' ' + DS_MONTHS[mo] + ' ' + y;
}
function dsNorm(t) { return String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
function dsDecode(s) { return decodeEntities(s).replace(/&#0?38;/g, '&'); }
async function dsJinaHtml(url, timeoutMs) {
    try {
        var res = await safeFetch('https://r.jina.ai/' + url, {
            headers: { 'X-Return-Format': 'html', 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml,*/*;q=0.8' }
        }, timeoutMs || 8000);
        if (res && res.ok) {
            var t = await res.text();
            if (t && /<html|<title|<body/i.test(t)) return t;
        }
    } catch (_) {}
    try { return await getText(url, { 'User-Agent': DESI_UA, 'Referer': MAIN + '/' }, 3500); } catch (_) { return ''; }
}
async function dsEpisodeAirDate(tmdbId, sNum, eNum) {
    try {
        var url = TMDB_PROXY_URL + '/tv/' + encodeURIComponent(tmdbId) + '/season/' + encodeURIComponent(sNum) + '/episode/' + encodeURIComponent(eNum) + '?language=en-US';
        var j = await getJson(url, { 'Accept': 'application/json' }, 3000);
        return (j && j.air_date) || '';
    } catch (_) { return ''; }
}
async function dsFindSeriesSlug(title) {
    var out = [];
    try {
        var html = await getText('https://yodesionline.org/?s=' + encodeURIComponent(title), { 'User-Agent': DESI_UA, 'Referer': 'https://yodesionline.org/' }, 3200);
        if (!html) return out;
        var re = /<a[^>]*href=["'](https:\/\/yodesionline\.org\/category\/([^"'\/]+)\/?)["'][^>]*>([\s\S]*?)<\/a>/gi, m, seen = {};
        var nt = dsNorm(stripTitle(title));
        while ((m = re.exec(html))) {
            var slug = m[2], t = dsDecode(m[3].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
            if (seen[slug]) continue; seen[slug] = true;
            var st = dsNorm(t);
            var sc = 0;
            if (st === nt) sc += 100; else if (st.indexOf(nt) >= 0 || nt.indexOf(st) >= 0) sc += 60;
            var tw = nt.split(' ').filter(function(w) { return w.length > 1; });
            var hits = tw.filter(function(w) { return st.indexOf(w) >= 0; }).length;
            sc += tw.length ? Math.round(40 * hits / tw.length) : 0;
            if (hits / Math.max(1, tw.length) >= 0.6) out.push({ slug: slug, score: sc });
        }
        out.sort(function(a, b) { return b.score - a.score; });
    } catch (_) {}
    return out;
}
async function dsResolveIframe(iframeUrl, referer) {
    var out = [], seen = {};
    try {
        var page = await safeFetch(iframeUrl, { headers: { 'User-Agent': DESI_UA, 'Referer': referer || MAIN + '/', 'Accept': 'text/html,*/*;q=0.8' } }, 3800).catch(function() { return null; });
        if (!page || !page.ok) return out;
        var html = await page.text();
        if (!html) return out;
        var s = html.replace(/\\\//g, '/');
        var candidates = [];
        var add = function(u) {
            if (!u) return;
            u = dsDecode(String(u).trim()).replace(/\\\//g, '/');
            if (u.indexOf('//') === 0) u = 'https:' + u;
            if (!/^https?:\/\//i.test(u)) return;
            if (!/\.(m3u8|mp4)(\?|$)/i.test(u) && !/m3u8/i.test(u)) return;
            if (seen[u]) return; seen[u] = true; candidates.push(u);
        };
        var m, re1 = /["'](?:src|file|url|link)["']\s*:\s*["']([^"']+)["']/gi;
        while ((m = re1.exec(s))) { if (/\.(m3u8|mp4)(\?|$)|m3u8/i.test(m[1])) add(m[1]); }
        var re2 = /https?:\/\/[^"'\s<>\\]+?\.(?:m3u8|mp4)(?:\?[^"'\s<>\\]*)?/gi;
        while ((m = re2.exec(s))) add(m[0]);
        if (!candidates.length) {
            var nested = collectDirectFromText(html, iframeUrl, 'DesiSerials', '720p');
            nested.forEach(function(n) { add(n.url); });
        }
        candidates.slice(0, 4).forEach(function(u) {
            var isHls = /\.m3u8(\?|$)|m3u8/i.test(u) && !/\.mp4(\?|$)/i.test(u);
            out.push({ url: u, name: /flow\.tvlogy/i.test(iframeUrl) ? 'Flow TVLogy' : 'Desi Player', quality: /1080/.test(html) ? '1080p' : (/720/.test(html) ? '720p' : 'Auto'), type: isHls ? 'm3u8' : 'mp4', headers: { 'User-Agent': DESI_UA, 'Referer': iframeUrl } });
        });
    } catch (_) {}
    return out;
}

async function getStreams(tmdbId, mediaType, season, episode, extraArgs) {
    var __T0 = Date.now();
    try {
        var callArgs = (typeof globalThis !== 'undefined' && globalThis.__CALL_ARGS__) || {};
        extraArgs = Object.assign({}, callArgs, extraArgs || {});
        if (!tmdbId) return [];
        var isMovie = mediaType !== 'tv' && mediaType !== 'anime';
        var sNum = Number(season) || 1, eNum = Number(episode) || 1;
        var epTag = 'S' + String(sNum).padStart(2, '0') + 'E' + String(eNum).padStart(2, '0');
        var meta = await resolveMetadata(tmdbId, mediaType, extraArgs);
        if (!meta || !meta.title) return [];

        var streams = [], seenStream = {};
        function addStream(st, sourceLabel) {
            if (!st || !st.url || seenStream[st.url]) return;
            seenStream[st.url] = true;
            var q = (st.quality && st.quality !== 'Auto') ? st.quality : (cleanQuality(st.name + ' ' + st.url) || '720p');
            var type = st.type === 'mp4' || /\.mp4(\?|$)/i.test(st.url) ? 'mp4' : 'm3u8';
            var title = isMovie
                ? (meta.title + (meta.year ? ' (' + meta.year + ')' : '') + ' - DesiSerials [' + q + ']')
                : (meta.title + ' ' + epTag + ' - DesiSerials [' + q + ']');
            var obj = {
                name: 'DesiSerials | ' + (st.name || sourceLabel || 'Player') + ' (' + q + ')',
                title: title,
                url: st.url,
                quality: q,
                type: type,
                provider: 'desiserials',
                language: 'hi',
                headers: st.headers || { 'User-Agent': DESI_UA, 'Referer': MAIN + '/' },
                subtitles: []
            };
            streams.push(obj);
            __pushPartial(obj);
        }

        var dateLabel = '';
        if (!isMovie) {
            var airDate = await dsEpisodeAirDate(tmdbId, sNum, eNum);
            dateLabel = dsDateLabel(airDate);
        }
        if (!dateLabel) {
            // Movies / specials: fall back to latest episodes page matching title
            console.log('[DesiSerials] No episode date available for ' + meta.title);
            return [];
        }

        var slugs = await dsFindSeriesSlug(meta.title);
        var candidates = [];
        if (slugs.length && slugs[0].score >= 50) {
            for (var si = 0; si < Math.min(slugs.length, 2); si++) {
                candidates.push(MAIN + '/' + slugs[si].slug + '-episode-' + dateLabel.toLowerCase().replace(/\s+/g, '-') + '-watch-online/');
            }
        }
        if (!candidates.length) return [];

        var tvLinks = [];
        for (var ci = 0; ci < candidates.length && !tvLinks.length; ci++) {
            var pageHtml = await dsJinaHtml(candidates[ci], 5200);
            if (!pageHtml) continue;
            var tre = /https?:\/\/tvarticles\.org\/[a-z0-9]+\.php\?id=\d+/gi, tm;
            var seenTv = {};
            while ((tm = tre.exec(pageHtml))) {
                var u = dsDecode(tm[0]);
                if (seenTv[u]) continue; seenTv[u] = true;
                tvLinks.push(u);
            }
        }
        if (!tvLinks.length) {
            console.log('[DesiSerials] Episode page not found for ' + meta.title + ' ' + epTag + ' (' + dateLabel + ')');
            return [];
        }

        var remaining = Math.max(1500, Math.min(6500, 10200 - (Date.now() - __T0)));
        var tasks = tvLinks.slice(0, 5).map(function(tvUrl) {
            return (async function() {
                var page = await safeFetch(tvUrl, { headers: { 'User-Agent': DESI_UA, 'Referer': MAIN + '/' } }, 3500).catch(function() { return null; });
                if (!page || !page.ok) return;
                var html = await page.text();
                var iframes = [], ire = /<iframe[^>]*src=["']([^"']+)["']/gi, im, seenI = {};
                while ((im = ire.exec(html))) {
                    var iu = dsDecode(im[1]).trim();
                    if (iu.indexOf('//') === 0) iu = 'https:' + iu;
                    if (!/^https?:\/\//i.test(iu) || /youtube|googletagmanager|google\.com/i.test(iu) || seenI[iu]) continue;
                    seenI[iu] = true; iframes.push(iu);
                }
                for (var ii = 0; ii < iframes.length && ii < 2; ii++) {
                    var resolved = await Promise.race([
                        dsResolveIframe(iframes[ii], tvUrl),
                        new Promise(function(resolve) { setTimeout(function() { resolve([]); }, Math.min(4000, remaining)); })
                    ]);
                    (resolved || []).forEach(function(st) { addStream(st, 'DesiSerials'); });
                }
            })().catch(function() {});
        });
        await Promise.race([
            Promise.allSettled(tasks),
            new Promise(function(resolve) { setTimeout(resolve, remaining + 100); })
        ]);
        console.log('[DesiSerials] Discovered ' + streams.length + ' stream(s)');
        return streams;
    } catch (e) {
        console.log('[DesiSerials] Error: ' + (e && e.message ? e.message : e));
        return [];
    }
}

var __PARTIAL = [];
var __DEADLINE_MS = 20000;
function __pushPartial(st) { if (st && st.url && __PARTIAL.indexOf(st) < 0) __PARTIAL.push(st); }
function __normalizeCallArgs(a, b, c, d, e) {
    var callArgs = (typeof globalThis !== 'undefined' && globalThis.__CALL_ARGS__) || {};
    var info = {};
    if (a && typeof a === 'object') Object.assign(info, callArgs, a);
    else {
        Object.assign(info, callArgs);
        if (a !== undefined && a !== null && a !== '') info.tmdbId = a;
        if (b) info.mediaType = b;
        if (c !== undefined && c !== null && c !== '') info.season = c;
        if (d !== undefined && d !== null && d !== '') info.episode = d;
        if (e && typeof e === 'object') Object.assign(info, e);
    }
    return info;
}
function __pickArg(obj, keys) {
    for (var i = 0; i < keys.length; i++) {
        var v = obj[keys[i]];
        if (v !== undefined && v !== null && v !== '') return v;
    }
    return '';
}
function __withDeadline(promise, ms) {
    return new Promise(function(resolve) {
        var done = false;
        var timer = setTimeout(function() { if (!done) { done = true; resolve(__PARTIAL.slice()); } }, ms);
        Promise.resolve(promise).then(function(v) {
            if (!done) {
                done = true; clearTimeout(timer);
                var arr = Array.isArray(v) ? v.slice() : [];
                __PARTIAL.forEach(function(x) { if (arr.indexOf(x) < 0) arr.push(x); });
                resolve(arr);
            }
        }, function() {
            if (!done) { done = true; clearTimeout(timer); resolve(__PARTIAL.slice()); }
        });
    });
}
var __baseGetStreams = getStreams;
getStreams = async function(mediaInfo, mediaType, season, episode, extraArgs) {
    var info = __normalizeCallArgs(mediaInfo, mediaType, season, episode, extraArgs);
    var tmdbId = String(__pickArg(info, ['tmdbId', 'tmdb_id', 'tmdbID', 'id']) || '').trim();
    if (!tmdbId || /^tt\d+/i.test(tmdbId)) return [];
    var type = String(__pickArg(info, ['mediaType', 'media_type', 'type']) || 'movie').toLowerCase();
    var sNum = Number(__pickArg(info, ['season', 'seasonNumber', 'season_number'])) || 1;
    var eNum = Number(__pickArg(info, ['episode', 'episodeNumber', 'episode_number'])) || 1;
    __PARTIAL = [];
    try {
        return await __withDeadline(__baseGetStreams(tmdbId, type, sNum, eNum, info), __DEADLINE_MS);
    } catch (_) { return __PARTIAL.slice(); }
};
if (typeof module !== 'undefined' && module.exports) module.exports = { getStreams: getStreams };
if (typeof globalThis !== 'undefined') globalThis.getStreams = getStreams;
