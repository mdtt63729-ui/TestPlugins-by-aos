/**
 * CNC Verse Mobile Provider Plugin (Nuvio-compatible)
 * Ported from CloudStream extension CNC Verse Mobile.
 *
 * Flow: rotating NewTV mirror domains (/check.php) -> t_hash_t cookie bootstrap (/mobile/home + verify2.php)
 *       -> multi-OTT search (nf/pv/hs) -> post/episodes/playlist mobile APIs -> adaptive HLS + captions.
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
        var res = await safeFetch(url, { headers: Object.assign({ 'User-Agent': UA }, headers || {}) }, Math.min(Number(timeoutMs) || 3000, 8000));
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
            var data = await getJson(TMDB_PROXY_URL + '/' + type + '/' + tmdbId + '?language=en-US&append_to_response=external_ids', { 'User-Agent': UA }, 8000);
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
        var res = await safeFetch(cur, { redirect: 'manual', headers: { 'User-Agent': UA, 'Referer': referer || '', 'Range': 'bytes=0-1023' } }, 8000).catch(function() { return null; });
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
        }, 12000);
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


var CNC_DOMAINS = ['mobiledetects.com','mobiledetect.app','mobidetect.art','mobidetect.cc','mobidetect.click','mobidetect.ink','mobidetect.live','mobidetect.pro','mobidetect.shop','mobidetect.site','mobidetect.space','mobidetect.store','mobidetect.vip','mobidetect.wiki','mobidetect.xyz','mobidetects.art','mobidetects.cc','mobidetects.info','mobidetects.ink','mobidetects.live','mobidetects.pro','mobidetects.store','mobidetects.top','mobidetects.xyz'];
var CNC_FALLBACK = 'https://net89.cc';
var CNC_COOKIE_UA = 'Mozilla/5.0 (Linux; Android 12; RMX2117 Build/SP1A.210812.016; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/147.0.7727.55 Mobile Safari/537.36 /OS.Gatu v3.0';
var CNC_PLAYLIST_UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 5 Build/TQ3A.230901.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/149.0.7827.91 Safari/537.36 /OS.Gatu v3.0';
var cncResolved = '', cncResolvedAt = 0, cncCookie = null, cncCookieAt = 0, cncCookieHost = '';
var CNC_OTTS = [
    { ott: 'nf', name: 'NetflixM', prefix: '/mobile' },
    { ott: 'pv', name: 'PrimeM', prefix: '/mobile/pv' },
    { ott: 'hs', name: 'HotstarM', prefix: '/mobile/hs' }
];

function cncHeader(headers, name) {
    if (!headers) return '';
    try { if (typeof headers.get === 'function') return headers.get(name) || headers.get(name.toLowerCase()) || ''; } catch (_) {}
    var low = name.toLowerCase();
    for (var k in headers) { if (Object.prototype.hasOwnProperty.call(headers, k) && k.toLowerCase() === low) return headers[k] || ''; }
    return '';
}

async function cncResolveMobile(force) {
    if (!force && cncResolved && Date.now() - cncResolvedAt < 3600000) return cncResolved;
    var found = '';
    for (var i = 0; i < CNC_DOMAINS.length && i < 10; i++) {
        var base = 'https://' + CNC_DOMAINS[i];
        var res = await safeFetch(base + '/check.php', { headers: { 'Accept': 'application/json, text/plain, */*', 'Cache-Control': 'no-cache', 'Pragma': 'no-cache', 'Expires': '0', 'User-Agent': 'okhttp/4.9.2' } }, 2600).catch(function() { return null; });
        if (!res || !res.ok) continue;
        var txt = await res.text().catch(function() { return ''; });
        try {
            var j = JSON.parse(txt);
            var tok = j && (j.token_hash || j.token || j.data);
            var dec = b64Decode(String(tok || ''));
            var m = dec.match(/^(https?:\/\/[^\/?#]+)/i);
            if (m) { found = m[1]; break; }
        } catch (_) {}
    }
    if (found) { cncResolved = found; cncResolvedAt = Date.now(); return found; }
    if (cncResolved) return cncResolved;
    cncResolved = CNC_FALLBACK; cncResolvedAt = Date.now(); return cncResolved;
}

function cncMobileHeaders(cookie, ott, referer, studio) {
    var h = {
        'User-Agent': CNC_COOKIE_UA,
        'X-Requested-With': 'app.netmirror.netmirrornew',
        'Accept': 'application/json, text/plain, */*',
        'Accept-Language': 'en-IN,en-US;q=0.9,en;q=0.8',
        'Cache-Control': 'no-cache',
        'Pragma': 'no-cache',
        'Expires': '0',
        'Referer': referer || '/home',
        'Cookie': 't_hash_t=' + cookie + '; ott=' + ott + '; hd=on' + (studio ? '; studio=' + studio : '')
    };
    return h;
}

async function cncVerifyCookie(mainUrl) {
    var home = await getText(mainUrl + '/mobile/home?app=1', {
        'User-Agent': CNC_COOKIE_UA, 'X-Requested-With': 'app.netmirror.netmirrornew',
        'Cache-Control': 'no-cache', 'Pragma': 'no-cache', 'Expires': '0',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
    }, 12000);
    if (!home) return '';
    var addhash = (home.match(/data-addhash=["']([^"']+)["']/i) || [])[1] || '';
    if (!addhash) return '';
    for (var attempt = 0; attempt < 5; attempt++) {
        var res = await safeFetch(mainUrl + '/mobile/verify2.php', {
            method: 'POST',
            headers: { 'User-Agent': CNC_COOKIE_UA, 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded', 'Referer': mainUrl + '/mobile/home?app=1', 'Origin': mainUrl },
            body: 'verify=' + encodeURIComponent(addhash)
        }, 12000).catch(function() { return null; });
        if (res) {
            var txt = await res.text().catch(function() { return ''; });
            var sc = cncHeader(res.headers, 'set-cookie');
            var m = sc.match(/t_hash_t=([^;]+)/);
            if (m && (txt.indexOf('"statusup":"All Done"') >= 0 || txt.indexOf('All Done') >= 0 || m[1])) {
                if (txt.indexOf('All Done') >= 0 || /t_hash_t=/.test(sc)) return m[1];
            }
        }
        await sleep(1500);
    }
    return '';
}

async function cncByPass(mainUrl) {
    if (cncCookie && cncCookieHost === mainUrl && Date.now() - cncCookieAt < 39600000) return cncCookie;
    var c = '';
    // Classic verify.php flow first (fast, returns t_hash_t cookie on redirect).
    var bases = [mainUrl, 'https://net89.cc'];
    for (var b = 0; b < bases.length && !c; b++) {
        var vb = bases[b];
        try {
            var uuid = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(ch) { var r = Math.random() * 16 | 0; return (ch === 'x' ? r : (r & 0x3 | 0x8)).toString(16); });
            var res = await safeFetch(vb + '/verify.php', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Origin': vb, 'Referer': vb + '/verify2', 'User-Agent': CNC_COOKIE_UA }, body: 'g-recaptcha-response=' + encodeURIComponent(uuid), redirect: 'manual' }, 8000).catch(function() { return null; });
            if (res) {
                var sc = cncHeader(res.headers, 'set-cookie');
                var m = sc.match(/t_hash_t=([^;]+)/);
                if (m) c = m[1];
            }
        } catch (_) {}
    }
    if (!c) c = await cncVerifyCookie(mainUrl);
    if (c) { cncCookie = c; cncCookieAt = Date.now(); cncCookieHost = mainUrl; }
    return c || '';
}

async function cncSearchOtt(mainUrl, cookie, ot, query) {
    var url = mainUrl + ot.prefix + '/search.php?s=' + encodeURIComponent(query) + '&t=' + Date.now();
    var j = await getJson(url, cncMobileHeaders(cookie, ot.ott, mainUrl + '/home'), 8000);
    if (!j) return [];
    var arr = Array.isArray(j.search_result) ? j.search_result : (Array.isArray(j.searchResult) ? j.searchResult : (Array.isArray(j.results) ? j.results : []));
    return arr.map(function(x) { return { id: x.id, title: x.t || x.title || x.name || '' }; }).filter(function(x) { return x.id; });
}

async function cncPost(mainUrl, cookie, ot, id) {
    var url = mainUrl + ot.prefix + '/post.php?id=' + encodeURIComponent(id) + '&t=' + Date.now();
    return await getJson(url, cncMobileHeaders(cookie, ot.ott, mainUrl + '/home'), 8000);
}

async function cncEpisodes(mainUrl, cookie, ot, eid, sid, page) {
    var out = [], p = page || 1;
    for (var guard = 0; guard < 10; guard++) {
        var url = mainUrl + ot.prefix + '/episodes.php?s=' + encodeURIComponent(sid) + '&series=' + encodeURIComponent(eid) + '&t=' + Date.now() + '&page=' + p;
        var j = await getJson(url, cncMobileHeaders(cookie, ot.ott, mainUrl + '/home'), 8000);
        if (!j) break;
        var eps = Array.isArray(j.episodes) ? j.episodes : [];
        eps.forEach(function(e) { out.push(e); });
        if (!j.next_page_show) break;
        p = Number(j.next_page) || (p + 1);
    }
    return out;
}

async function cncPlaylist(mainUrl, cookie, ot, epId, title) {
    var headers = cncMobileHeaders(cookie, ot.ott, mainUrl + '/mobile/home?app=1');
    headers['User-Agent'] = CNC_PLAYLIST_UA;
    headers['Accept'] = '*/*';
    headers['Connection'] = 'keep-alive';
    headers['sec-ch-ua'] = '"Android WebView";v="149", "Chromium";v="149", "Not)A;Brand";v="24"';
    headers['sec-ch-ua-mobile'] = '?0';
    headers['sec-ch-ua-platform'] = '"Android"';
    headers['Sec-Fetch-Dest'] = 'empty';
    headers['Sec-Fetch-Mode'] = 'cors';
    headers['Sec-Fetch-Site'] = 'same-origin';
    var url = mainUrl + ot.prefix + '/playlist.php?id=' + encodeURIComponent(epId) + '&t=' + encodeURIComponent(title || '') + '&tm=' + Date.now();
    var j = await getJson(url, headers, 8000);
    return { data: j, headers: headers };
}

function cncParseEpNum(v) { var m = String(v || '').match(/(\d+)/); return m ? parseInt(m[1], 10) : 0; }

async function getStreams(tmdbId, mediaType, season, episode, extraArgs) {
    try {
        var isMovie = mediaType !== 'tv' && mediaType !== 'anime';
        var sNum = Number(season) || 1, eNum = Number(episode) || 1;
        var meta = await resolveMetadata(tmdbId, mediaType, extraArgs);
        var mainUrl = await cncResolveMobile(false);
        var cookie = await cncByPass(mainUrl);
        if (!cookie) return [];
        var queries = [stripTitle(meta.title), meta.title, meta.origTitle].filter(Boolean);
        var streams = [], seen = {}, epTag = 'S' + String(sNum).padStart(2, '0') + 'E' + String(eNum).padStart(2, '0');
        var results = await Promise.all(CNC_OTTS.map(async function(ot) {
            var items = [];
            for (var qi = 0; qi < queries.length && !items.length; qi++) items = await cncSearchOtt(mainUrl, cookie, ot, queries[qi]);
            if (!items.length) return [];
            items.sort(function(a, b) { return scoreItem(b, meta, isMovie) - scoreItem(a, meta, isMovie); });
            var out = [];
            for (var ci = 0; ci < items.length && ci < 2; ci++) {
                var post = await cncPost(mainUrl, cookie, ot, items[ci].id);
                if (!post) continue;
                var title = post.title || items[ci].title || meta.title;
                var epId = '';
                var eps = Array.isArray(post.episodes) ? post.episodes : [];
                if (isMovie || !eps.length) {
                    // Movie: episodes empty. Series with empty current episodes might still have season data.
                    if (!isMovie && Array.isArray(post.season) && post.season.length) {
                        eps = [];
                        var firstSeason = post.season[0];
                        if (firstSeason && firstSeason.id) eps = await cncEpisodes(mainUrl, cookie, ot, items[ci].id, firstSeason.id, 1);
                    }
                    if (isMovie || !eps.length) { epId = items[ci].id; }
                }
                if (!epId) {
                    var match = function(list) {
                        return list.filter(function(e) {
                            return cncParseEpNum(e.ep) === eNum && (cncParseEpNum(e.s) === sNum || !e.s);
                        })[0] || list.filter(function(e) { return cncParseEpNum(e.ep) === eNum; })[0];
                    };
                    var chosen = match(eps);
                    if (!chosen && Array.isArray(post.season) && post.season.length) {
                        var seasons = post.season.slice();
                        for (var si = 0; si < seasons.length && !chosen; si++) {
                            var se = seasons[si];
                            var sn = cncParseEpNum(se.s) || (si + 1);
                            if (sn !== sNum && seasons.length > 1) continue;
                            var sid = se.id || se.season_id || se.sele;
                            var all = await cncEpisodes(mainUrl, cookie, ot, items[ci].id, sid, 1);
                            if (sn !== sNum) all = all.filter(function(e) { return cncParseEpNum(e.s) === sNum; });
                            chosen = match(all);
                            if (chosen) break;
                        }
                    }
                    if (!chosen && eps.length) chosen = eps[Math.min(eNum - 1, eps.length - 1)];
                    if (chosen) epId = chosen.id;
                }
                if (!epId) continue;
                var pl = await cncPlaylist(mainUrl, cookie, ot, epId, title);
                var arr = Array.isArray(pl.data) ? pl.data : (pl.data && Array.isArray(pl.data.playlist) ? pl.data.playlist : []);
                var subs = [], seenSub = {}, seenSrc = {};
                arr.forEach(function(item) {
                    if (!item) return;
                    (Array.isArray(item.tracks) ? item.tracks : []).forEach(function(tr) {
                        if (!tr || tr.kind !== 'captions' || !tr.file) return;
                        var su = String(tr.file).replace(/\\/g, '');
                        if (su.indexOf('//') === 0) su = 'https:' + su;
                        if (!/^https?:\/\//i.test(su) || seenSub[su]) return; seenSub[su] = true;
                        subs.push({ url: su, lang: tr.label || 'Unknown' });
                    });
                    (Array.isArray(item.sources) ? item.sources : []).forEach(function(src) {
                        if (!src || !src.file) return;
                        var f = String(src.file);
                        var full = /^https?:\/\//i.test(f) ? f : (mainUrl + (f.charAt(0) === '/' ? '' : '/') + f);
                        if (seenSrc[full]) return; seenSrc[full] = true;
                        var qm = f.match(/[?&]q=([^&]+)/i);
                        var q = qm ? decodeURIComponent(qm[1]) : (cleanQuality(src.label || f) || 'Auto');
                        if (/^\d+$/.test(q)) q = q + 'p';
                        out.push({
                            name: 'CNCVerse | ' + ot.name + ' • ' + (src.label || 'Auto') + ' (' + q + ')',
                            title: isMovie ? meta.title + ' (' + (meta.year || '') + ') - ' + ot.name + ' [' + q + ']' : meta.title + ' ' + epTag + ' - ' + ot.name + ' [' + q + ']',
                            url: full, quality: q, type: 'm3u8', provider: 'cncversemobile', language: 'en',
                            headers: Object.assign({}, pl.headers, { 'Cookie': 't_hash_t=' + cookie + '; ott=' + ot.ott + '; hd=on', 'Referer': mainUrl + '/mobile/home?app=1' }),
                            subtitles: subs
                        });
                    });
                });
                if (out.length) break;
            }
            return out;
        }));
        results.forEach(function(list) { (list || []).forEach(function(s) { if (s && s.url && !seen[s.url]) { seen[s.url] = true; streams.push(s); } }); });
        return streams;
    } catch (_) { return []; }
}

if (typeof globalThis !== 'undefined') globalThis.getStreams = getStreams;

/* ===== Nuvio entry wrapper: dual contract + hard deadline (added) ===== */
var __DEADLINE_MS = 20000;

function __normalizeCallArgs(a, b, c, d, e) {
    var callArgs = (typeof globalThis !== 'undefined' && globalThis.__CALL_ARGS__) || {};
    var info = {};
    if (a && typeof a === 'object') {
        Object.assign(info, callArgs, a);
    } else {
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
        var timer = setTimeout(function() {
            if (!done) { done = true; resolve([]); }
        }, ms);
        Promise.resolve(promise).then(function(v) {
            if (!done) { done = true; clearTimeout(timer); resolve(v || []); }
        }, function() {
            if (!done) { done = true; clearTimeout(timer); resolve([]); }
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
    try {
        return await __withDeadline(__baseGetStreams(tmdbId, type, sNum, eNum, info), __DEADLINE_MS);
    } catch (_) {
        return [];
    }
};

if (typeof module !== 'undefined' && module.exports) module.exports = { getStreams: getStreams };
if (typeof globalThis !== 'undefined') globalThis.getStreams = getStreams;
