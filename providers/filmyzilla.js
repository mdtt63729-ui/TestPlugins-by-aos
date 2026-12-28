/**
 * FilmyZilla Provider Plugin (Nuvio-compatible)
 * Ported from CloudStream extension FilmyZilla.
 *
 * Flow: /search?q= HTML cards -> /movie/<slug> detail -> /download-prepare?url=...
 *       -> hubcdn.club (base64 r= -> r2.dev) or hubcloud.mov (hbplay/r2) direct link.
 */

/* =========================================================================
   CONFIG BLOCK: If the site changes domain, update ONLY the URLs in this block.
   ========================================================================= */
var MAIN = 'https://filmyzilla.digital';
var TMDB_PROXY_URL = 'https://db.wecollege.net/3';
/* ========================================================================= */

var UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

function safeFetch(url, options, timeoutMs) {
    timeoutMs = timeoutMs || 7000;
    var timer;
    return Promise.race([
        fetch(url, options),
        new Promise(function(_, reject) { timer = setTimeout(function() { reject(new Error('timeout')); }, timeoutMs); })
    ]).then(function(r) { clearTimeout(timer); return r; }, function(e) { clearTimeout(timer); throw e; });
}

async function getText(url, referer, timeoutMs) {
    try {
        var headers = { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' };
        if (referer) headers['Referer'] = referer;
        var res = await safeFetch(url, { headers: headers }, timeoutMs || 8000);
        if (!res || !res.ok) return '';
        return await res.text();
    } catch (_) { return ''; }
}

async function getJson(url, timeoutMs) {
    try {
        var res = await safeFetch(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json' } }, timeoutMs || 8000);
        if (!res || !res.ok) return null;
        return await res.json();
    } catch (_) { return null; }
}

function normalize(t) { return String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
function stripTitle(t) { return String(t || '').replace(/^download\s+/i, '').replace(/\((19|20)\d{2}\)/g, '').replace(/\([^)]*\)/g, '').trim(); }
function decodeEntities(s) {
    return String(s || '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
}

async function resolveMetadata(tmdbId, mediaType, extraArgs) {
    var callArgs = (typeof globalThis !== 'undefined' && globalThis.__CALL_ARGS__) || {};
    extraArgs = Object.assign({}, callArgs, extraArgs || {});
    var title = extraArgs.title || extraArgs.name || '';
    var year = extraArgs.year || '';
    var origTitle = extraArgs.originalTitle || '';
    if (!title && tmdbId) {
        var type = mediaType === 'movie' ? 'movie' : 'tv';
        var data = await getJson(TMDB_PROXY_URL + '/' + type + '/' + tmdbId + '?language=en-US', 3000);
        if (data) {
            title = data.title || data.name || '';
            origTitle = data.original_title || data.original_name || '';
            year = year || String(data.release_date || data.first_air_date || '').substring(0, 4);
        }
    }
    return { title: title || ('Media ' + tmdbId), origTitle: origTitle, year: year ? String(year) : '' };
}

function scoreItem(item, meta, isMovie) {
    var it = normalize(item.title);
    var tt = normalize(stripTitle(meta.title));
    var ot = normalize(stripTitle(meta.origTitle || ''));
    var score = 0;
    if (it && tt && it === tt) score += 100;
    else if (it && tt && (it.indexOf(tt) >= 0 || tt.indexOf(it) >= 0)) score += 55;
    if (ot && it && it.indexOf(ot) >= 0) score += 30;
    var tw = tt.split(' ').filter(function(w) { return w.length > 1; });
    var hits = 0;
    tw.forEach(function(w) { if (it.indexOf(w) >= 0) hits++; });
    if (tw.length) score += Math.round(35 * hits / tw.length);
    if (meta.year && item.year) score += String(item.year) === String(meta.year) ? 30 : (Math.abs(parseInt(item.year, 10) - parseInt(meta.year, 10)) <= 1 ? 10 : -15);
    var isSeries = item.isSeries;
    if (isMovie && !isSeries) score += 10;
    if (!isMovie && isSeries) score += 10;
    return score;
}

function qualityOf(text) {
    var t = String(text || '');
    if (/2160p|4k|uhd/i.test(t)) return '4K 2160p';
    if (/1440p/i.test(t)) return '1440p';
    if (/1080p|fhd/i.test(t)) return '1080p';
    if (/720p/i.test(t)) return '720p';
    if (/480p/i.test(t)) return '480p';
    if (/360p/i.test(t)) return '360p';
    return 'Auto';
}

function parseGrid(html) {
    var out = [];
    var re = /<a\b[^>]*href=["']([^"']*(?:\/movie\/|\/webseries\/)[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
    var m;
    while ((m = re.exec(html)) !== null) {
        var href = decodeEntities(m[1]);
        var body = m[2];
        if (!/movie-card|webseries-card/i.test(body)) continue;
        var title = decodeEntities((body.match(/class=["'][^"']*(?:movie-title|card-title)[^"']*["'][^>]*>([\s\S]*?)<\//i) || [])[1] || '').replace(/<[^>]+>/g, '').trim();
        if (!title) {
            var alt = (body.match(/<img[^>]+alt=["']([^"']+)["']/i) || [])[1] || '';
            title = decodeEntities(alt).replace(/^Download\s+/i, '').replace(/\s+\d{3,4}p.*$/i, '').trim();
        }
        if (!title) continue;
        var year = (body.match(/itemprop=["']datePublished["'][^>]*content=["'](\d{4})/i) || body.match(/content=["'](\d{4})-\d{2}-\d{2}["']/i) || [])[1] || '';
        var full = href.indexOf('http') === 0 ? href : MAIN + href;
        out.push({ title: title, url: full, year: year, isSeries: href.indexOf('/webseries/') >= 0 });
    }
    return out;
}

function parseDownloads(html) {
    var out = [];
    var re = /<a\b[^>]*href=["']([^"']*download-prepare[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
    var m;
    while ((m = re.exec(html)) !== null) {
        var href = decodeEntities(m[1]);
        var qs = href.split('?')[1] || '';
        var params = {};
        qs.split('&').forEach(function(part) {
            var idx = part.indexOf('=');
            if (idx <= 0) return;
            try { params[decodeURIComponent(part.slice(0, idx))] = decodeURIComponent(part.slice(idx + 1)); } catch (_) {}
        });
        var host = params.url || '';
        for (var k = 0; k < 3 && /%3a|%2f/i.test(host); k++) { try { host = decodeURIComponent(host); } catch (_) { break; } }
        if (!/^https?:\/\//i.test(host)) continue;
        var quality = params.quality || (m[2].match(/(\d{3,4})p|4K/i) || [])[0] || '';
        var around = html.slice(Math.max(0, m.index - 250), m.index + m[0].length + 150).replace(/<[^>]+>/g, ' ');
        var epMatch = around.match(/episode[\s._-]*0?(\d{1,3})/i);
        out.push({ host: host, quality: qualityOf(quality + ' ' + m[2]), title: params.title || '', episode: epMatch ? parseInt(epMatch[1], 10) : 0 });
    }
    var seen = {};
    return out.filter(function(x) { if (seen[x.host + '|' + x.quality]) return false; seen[x.host + '|' + x.quality] = true; return true; });
}

function b64decode(str) {
    try {
        var s = String(str || '').replace(/%2B/g, '+').replace(/%2b/g, '+').replace(/%3D/g, '=').replace(/%3d/g, '=').replace(/%2F/g, '/').replace(/%2f/g, '/').replace(/%3A/g, ':').replace(/%3a/g, ':').replace(/[^A-Za-z0-9+/=_-]/g, '').replace(/-/g, '+').replace(/_/g, '/');
        while (s.length % 4) s += '=';
        return atob(s);
    } catch (_) { return ''; }
}

function isDirectMedia(url) {
    var l = String(url || '').toLowerCase();
    return /\.r2\.dev\//.test(l) || /\.r2\.cloudflarestorage\.com\//.test(l) || /pixeldrain\./.test(l) || /\.workers\.dev\//.test(l) || /\.(mkv|mp4)(\?|$)/.test(l);
}

async function resolveHubCdn(url) {
    var body = await getText(url, MAIN + '/');
    if (!body) return '';
    var reurl = (body.match(/var\s+reurl\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (reurl) {
        var b64 = (reurl.match(/[?&]r=([A-Za-z0-9+/=%_-]+)/) || [])[1];
        if (b64) {
            var decoded = b64decode(b64);
            var link = (decoded.match(/[?&]link=([^&]+)/) || [])[1];
            if (link) {
                var direct = link.indexOf('%') >= 0 ? (function() { try { return decodeURIComponent(link); } catch (_) { return link; } })() : link;
                if (isDirectMedia(direct)) return direct;
            }
            if (isDirectMedia(decoded)) return decoded;
        }
    }
    return (body.match(/https?:\/\/[^"'\s<>]+\.r2\.dev[^"'\s<>]*/) || [])[0] || '';
}

async function resolveHubCloud(url) {
    var page = await getText(url, MAIN + '/');
    if (!page) return '';
    var inner = (page.match(/var\s+url\s*=\s*['"]([^'"]+)['"]/i) || [])[1] || '';
    var body = page;
    if (/^https?:\/\//i.test(inner)) {
        var second = await getText(inner, url);
        if (second) body = second;
    }
    var b64 = (body.match(/hbplay\.pages\.dev\/\?u=([^"'\s<>]+)/i) || [])[1];
    if (b64) {
        var decoded = b64decode(b64);
        if (/^https?:\/\//i.test(decoded)) return decoded;
    }
    var r2 = (body.match(/https?:\/\/[^"'\s<>]+\.r2\.cloudflarestorage\.com[^"'\s<>]*/i) || [])[0];
    if (r2) return r2;
    var gx = (body.match(/https:\/\/gamerxyt\.com\/hubcloud\.php\?[^"'\s<>]+/i) || [])[0];
    if (gx) {
        var g = await getText(decodeEntities(gx), url);
        var anchors = g.match(/<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi) || [];
        for (var i = 0; i < anchors.length; i++) {
            var hm = anchors[i].match(/href=["']([^"']+)["']/i);
            if (hm && /r2\.cloudflarestorage\.com|\.r2\.dev/i.test(hm[1])) return decodeEntities(hm[1]);
        }
    }
    var px = (body.match(/pixeldrain\.(?:dev|com)\/u\/([A-Za-z0-9]+)/i) || [])[1];
    if (px) return 'https://pixeldrain.dev/api/file/' + px;
    return '';
}

async function resolveHost(host) {
    var l = String(host || '').toLowerCase();
    if (isDirectMedia(host)) return host;
    if (/hubcdn\./.test(l)) return await resolveHubCdn(host);
    if (/hubcloud\./.test(l)) return await resolveHubCloud(host);
    return '';
}

async function getStreams(tmdbId, mediaType, season, episode, extraArgs) {
    try {
        var isMovie = mediaType !== 'tv' && mediaType !== 'anime';
        var sNum = Number(season) || 1;
        var eNum = Number(episode) || 1;
        var meta = await resolveMetadata(tmdbId, mediaType, extraArgs);
        var queries = [meta.title, stripTitle(meta.title)];
        var items = [];
        for (var qi = 0; qi < queries.length && !items.length; qi++) {
            if (!queries[qi]) continue;
            var html = await getText(MAIN + '/search?q=' + encodeURIComponent(queries[qi].trim()), MAIN + '/');
            if (html && /movie-card|webseries-card/i.test(html)) items = parseGrid(html);
        }
        if (!items.length) return [];
        items.sort(function(a, b) { return scoreItem(b, meta, isMovie) - scoreItem(a, meta, isMovie); });

        var streams = [], seen = {};
        for (var ci = 0; ci < items.length && ci < 2; ci++) {
            var detail = await getText(items[ci].url, MAIN + '/');
            if (!detail) continue;
            var downloads = parseDownloads(detail);
            if (!downloads.length) continue;
            if (!isMovie) {
                var epDownloads = downloads.filter(function(d) { return d.episode === eNum; });
                if (!epDownloads.length) epDownloads = downloads.filter(function(d) { return d.episode === 0; });
                if (epDownloads.length) downloads = epDownloads;
            } else {
                var movieOnly = downloads.filter(function(d) { return d.episode === 0; });
                if (movieOnly.length) downloads = movieOnly;
            }
            var resolved = await Promise.all(downloads.map(function(d) {
                return resolveHost(d.host).then(function(u) { return { d: d, url: u }; }).catch(function() { return null; });
            }));
            for (var ri = 0; ri < resolved.length; ri++) {
                var r = resolved[ri];
                if (!r || !r.url) continue;
                var key = r.url + '|' + r.d.quality;
                if (seen[key]) continue;
                seen[key] = true;
                var type = /\.m3u8(\?|$)/i.test(r.url) ? 'm3u8' : 'mp4';
                var epTag = 'S' + String(sNum).padStart(2, '0') + 'E' + String(eNum).padStart(2, '0');
                var server = /r2\.dev|cloudflarestorage/i.test(r.url) ? 'Direct R2' : 'Direct CDN';
                var __st = {
                    name: 'FilmyZilla | ' + server + ' • [HIN] (' + r.d.quality + ')',
                    title: isMovie
                        ? meta.title + ' (' + (meta.year || '2024') + ')' + ' [HIN] - FilmyZilla ' + server + ' [' + r.d.quality + ']'
                        : meta.title + ' ' + epTag + ' [HIN] - FilmyZilla ' + server + ' [' + r.d.quality + ']',
                    url: r.url,
                    quality: r.d.quality,
                    type: type,
                    provider: 'filmyzilla',
                    language: 'hin',
                    headers: { 'User-Agent': UA, 'Referer': r.d.host }
                };
                streams.push(__st);
                __pushPartial(__st);
            }
            if (streams.length) break;
        }
        return streams;
    } catch (_) {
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
    for (var i = 0; i < keys.length; i++) { var v = obj[keys[i]]; if (v !== undefined && v !== null && v !== '') return v; }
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
        }, function() { if (!done) { done = true; clearTimeout(timer); resolve(__PARTIAL.slice()); } });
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
