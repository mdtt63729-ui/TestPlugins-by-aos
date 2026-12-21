/**
 * UHDMovies+ (4KHDHub.shop) Provider Plugin (Nuvio-compatible)
 * Ported from CloudStream extension UhdMovies.
 *
 * Flow: /api/search?q= JSON -> /<slug> page (embedded Next.js JSON "packs")
 *       -> pack.sourceUrl or links.episodes[].hubcloud -> hubcloud.mov/drive/<id>
 *       -> gamerxyt.com/hubcloud.php -> direct FSL R2 / 10Gbps / PixelDrain.
 */

/* =========================================================================
   CONFIG BLOCK: If the site changes domain, update ONLY this URL.
   ========================================================================= */
var MAIN = 'https://4khdhub.shop';
var TMDB_PROXY_URL = 'https://db.wecollege.net/3';
/* ========================================================================= */

var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function safeFetch(url, options, timeoutMs) {
    timeoutMs = timeoutMs || 2500;
    var timer;
    return Promise.race([
        fetch(url, options),
        new Promise(function(_, reject) { timer = setTimeout(function() { reject(new Error('timeout')); }, timeoutMs); })
    ]).then(function(r) { clearTimeout(timer); return r; }, function(e) { clearTimeout(timer); throw e; });
}

async function getText(url, referer, timeoutMs) {
    try {
        var headers = { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8' };
        if (referer) headers['Referer'] = referer;
        var res = await safeFetch(url, { headers: headers }, timeoutMs || 3000);
        if (!res || !res.ok) return '';
        return await res.text();
    } catch (_) { return ''; }
}

async function getJson(url, timeoutMs) {
    try {
        var res = await safeFetch(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json', 'Referer': MAIN + '/' } }, timeoutMs || 3000);
        if (!res || !res.ok) return null;
        return await res.json();
    } catch (_) { return null; }
}

function normalize(t) { return String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
function stripTitle(t) { return String(t || '').replace(/\((19|20)\d{2}\)/g, '').replace(/\([^)]*\)/g, '').trim(); }
function decodeEntities(s) { return String(s || '').replace(/&amp;/g, '&'); }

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
    var it = normalize(item.cleanTitle || item.title || '');
    var tt = normalize(stripTitle(meta.title));
    var ot = normalize(stripTitle(meta.origTitle || ''));
    var score = 0;
    if (it && tt && it === tt) score += 100;
    else if (it && tt && (it.indexOf(tt) >= 0 || tt.indexOf(it) >= 0)) score += 55;
    if (ot && it && it.indexOf(ot) >= 0) score += 35;
    var tw = tt.split(' ').filter(function(w) { return w.length > 1; });
    var hits = 0;
    tw.forEach(function(w) { if (it.indexOf(w) >= 0) hits++; });
    if (tw.length) score += Math.round(35 * hits / tw.length);
    if (meta.year && item.year) score += String(item.year) === String(meta.year) ? 30 : (Math.abs(parseInt(item.year, 10) - parseInt(meta.year, 10)) <= 1 ? 10 : -15);
    var slug = String(item.slug || '');
    var isSeries = /-series-\d+/.test(slug) || Number(item.seasonSummary ? 1 : 0) > 0;
    if (isMovie && !isSeries) score += 10;
    if (!isMovie && isSeries) score += 10;
    return score;
}

function qualityOf(text) {
    var t = String(text || '').toLowerCase();
    if (/2160p|4k|uhd/.test(t)) return '4K 2160p';
    if (/1440p|2k/.test(t)) return '1440p';
    if (/1080p|fhd/.test(t)) return '1080p';
    if (/720p/.test(t)) return '720p';
    if (/480p/.test(t)) return '480p';
    return 'Auto';
}

function extractPacks(html) {
    var decoded = String(html || '').replace(/\\"/g, '"');
    var idx = decoded.indexOf('"packs":[');
    if (idx < 0) return [];
    var start = decoded.indexOf('[', idx);
    if (start < 0) return [];
    var depth = 0, inStr = false, esc = false, end = -1;
    for (var i = start; i < decoded.length; i++) {
        var ch = decoded[i];
        if (inStr) {
            if (esc) esc = false;
            else if (ch === '\\') esc = true;
            else if (ch === '"') inStr = false;
        } else {
            if (ch === '"') inStr = true;
            else if (ch === '[') depth++;
            else if (ch === ']') { depth--; if (depth === 0) { end = i; break; } }
        }
    }
    if (end < 0) return [];
    try { var arr = JSON.parse(decoded.slice(start, end + 1)); return Array.isArray(arr) ? arr : []; } catch (_) { return []; }
}

function collectSources(packs, isMovie, sNum, eNum) {
    var sources = [];
    var sPad = String(sNum).padStart(2, '0');
    var ePad = String(eNum).padStart(2, '0');
    for (var i = 0; i < packs.length; i++) {
        var p = packs[i] || {};
        var links = p.links || {};
        if (!isMovie) {
            var eps = Array.isArray(links.episodes) ? links.episodes : [];
            var matchEp = null;
            for (var k = 0; k < eps.length; k++) {
                var ep = eps[k] || {};
                var ft = String(ep.fileTitle || '') + ' ' + String(ep.name || '');
                var seasonOk = new RegExp('S0?' + sNum + '(?:E|\\b)', 'i').test(ft) || new RegExp('S0?' + sNum + '\\b', 'i').test(String(links.episodeBadge || p.label || ''));
                var epOk = new RegExp('S0?' + sNum + 'E0?' + eNum + '\\b', 'i').test(ft) || new RegExp('Episode[-\\s]*0?' + eNum + '\\b', 'i').test(ft);
                if (epOk && seasonOk) { matchEp = ep; break; }
            }
            if (matchEp) {
                var epUrl = matchEp.hubcloud || matchEp.hubdrive || matchEp.sourceUrl || '';
                if (epUrl) sources.push({ url: epUrl, quality: qualityOf(p.quality + ' ' + p.label), packLabel: p.label || '', serverHint: 'Direct' });
            }
        } else {
            var url = (links.hubcloud || p.sourceUrl || links.hubdrive || '');
            if (url) sources.push({ url: url, quality: qualityOf(p.quality + ' ' + p.label), packLabel: p.label || '', serverHint: 'Direct' });
        }
    }
    var seen = {};
    return sources.filter(function(x) {
        var key = x.url + '|' + x.quality;
        if (seen[key]) return false;
        seen[key] = true;
        return true;
    });
}

function isDirectMedia(url) {
    var l = String(url || '').toLowerCase();
    return /r2\.cloudflarestorage\.com|\.r2\.dev|\.workers\.dev|\.(mkv|mp4|m3u8)(\?|$)/.test(l);
}

async function followRedirects(url, referer) {
    var cur = url;
    for (var hop = 0; hop < 4; hop++) {
        try {
            var res = await safeFetch(cur, {
                method: 'GET',
                redirect: 'manual',
                headers: { 'User-Agent': UA, 'Referer': referer || MAIN + '/', 'Range': 'bytes=0-1023' }
            }, 5000);
            var loc = res.headers && (res.headers.get('location') || res.headers.get('Location'));
            if (loc) {
                try { cur = new URL(loc, cur).href; } catch (_) { cur = loc; }
                continue;
            }
            var ct = String((res.headers && res.headers.get('content-type')) || '').toLowerCase();
            if (res.status === 200 || res.status === 206 || /video|octet-stream|mpegurl|matroska|mp4/.test(ct)) {
                if (res.body && typeof res.body.cancel === 'function') { try { res.body.cancel(); } catch (_) {} }
                return cur;
            }
            return '';
        } catch (_) { return ''; }
    }
    return cur;
}

async function resolveHubCloud(url, referer) {
    var out = [];
    var l = String(url || '').toLowerCase();
    if (isDirectMedia(url)) return [{ url: url, label: 'Direct' }];
    if (l.indexOf('hubdrive.') >= 0) {
        // hubdrive.blog/file/<id> -> try redirect chain
        var final = await followRedirects(url, referer);
        if (final && isDirectMedia(final)) return [{ url: final, label: 'Direct' }];
        return out;
    }
    if (l.indexOf('hubcloud.') < 0) return out;
    var page = await getText(url, referer || MAIN + '/', 3000);
    if (!page) return out;
    var gx = decodeEntities((page.match(/https:\/\/gamerxyt\.com\/hubcloud\.php\?[^"'\s<>]+/i) || [])[0] || '');
    if (gx) {
        var g = await getText(gx, url, 3000);
        var anchors = g.match(/<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi) || [];
        for (var i = 0; i < anchors.length; i++) {
            var hm = anchors[i].match(/href=["']([^"']+)["']/i);
            if (!hm) continue;
            var href = decodeEntities(hm[1]);
            var text = anchors[i].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
            if (/FSL Server|FSLv2|Server\s*:\s*10Gbps|PixelDrain|Mega Server|Download File/i.test(text)) {
                if (/10Gbps/i.test(text)) {
                    var final = await followRedirects(href, gx);
                    if (final) out.push({ url: final, label: /10Gbps/i.test(text) ? '10Gbps' : 'Direct' });
                } else if (/pixeldrain/i.test(href)) {
                    var pid = (href.match(/\/u\/([A-Za-z0-9]+)/) || [])[1];
                    if (pid) out.push({ url: 'https://pixeldrain.dev/api/file/' + pid, label: 'PixelDrain' });
                } else if (isDirectMedia(href)) {
                    out.push({ url: href, label: /FSL/i.test(text) ? 'FSL Server' : 'Direct' });
                } else {
                    var f2 = await followRedirects(href, gx);
                    if (f2 && isDirectMedia(f2)) out.push({ url: f2, label: 'Direct' });
                }
            }
        }
    }
    if (!out.length) {
        // Fallback: direct r2 link or hbplay base64 inside page
        var r2 = (page.match(/https?:\/\/[^"'\s<>]+\.r2\.cloudflarestorage\.com[^"'\s<>]*/i) || [])[0];
        if (r2) out.push({ url: r2, label: 'FSL Server' });
        var b64 = (page.match(/hbplay\.pages\.dev\/\?u=([^"'\s<>]+)/i) || [])[1];
        if (b64) {
            try {
                var s = b64.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '=';
                var dec = atob(s);
                if (/^https?:\/\//i.test(dec)) out.push({ url: dec, label: 'Direct' });
            } catch (_) {}
        }
    }
    return out;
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
            var data = await getJson(MAIN + '/api/search?q=' + encodeURIComponent(queries[qi].trim()), 3000);
            if (data && Array.isArray(data.items)) items = data.items.filter(function(x) { return x && x.slug; });
        }
        if (!items.length) return [];
        items.sort(function(a, b) { return scoreItem(b, meta, isMovie) - scoreItem(a, meta, isMovie); });

        var candidates = items.slice(0, 2);
        for (var ci = 0; ci < candidates.length; ci++) {
            var slug = String(candidates[ci].slug).replace(/^\/+/, '');
            var detailUrl = MAIN + '/' + slug;
            var html = await getText(detailUrl, MAIN + '/', 3000);
            if (!html) continue;
            var packs = extractPacks(html);
            if (!packs.length) continue;
            var sources = collectSources(packs, isMovie, sNum, eNum);
            if (!sources.length) continue;

            var resolved = await Promise.all(sources.map(function(src) {
                return resolveHubCloud(src.url, detailUrl).then(function(list) {
                    return list.map(function(x) { return { src: src, link: x }; });
                }).catch(function() { return []; });
            }));
            var streams = [], seen = {};
            for (var i = 0; i < resolved.length; i++) {
                var arr = resolved[i];
                for (var j = 0; j < arr.length; j++) {
                    var item = arr[j], link = item.link, src = item.src;
                    if (!link.url || !/^https?:\/\//i.test(link.url)) continue;
                    var key = link.url + '|' + src.quality;
                    if (seen[key]) continue;
                    seen[key] = true;
                    var type = /\.m3u8(\?|$)/i.test(link.url) ? 'm3u8' : 'mp4';
                    var server = link.label || 'Direct R2';
                    var epTag = 'S' + String(sNum).padStart(2, '0') + 'E' + String(eNum).padStart(2, '0');
                    streams.push({
                        name: '4KHDHub | ' + server + ' • [MULTI] [HIN · ENG] (' + src.quality + ')',
                        title: isMovie
                            ? meta.title + ' (' + (meta.year || '2024') + ')' + ' [MULTI] [HIN · ENG] - 4KHDHub ' + server + ' [' + src.quality + ']'
                            : meta.title + ' ' + epTag + ' [MULTI] [HIN · ENG] - 4KHDHub ' + server + ' [' + src.quality + ']',
                        url: link.url,
                        quality: src.quality,
                        type: type,
                        provider: 'uhdmoviesplus',
                        language: 'multi',
                        headers: { 'User-Agent': UA, 'Referer': detailUrl }
                    });
                }
            }
            if (streams.length) return streams;
        }
        return [];
    } catch (_) {
        return [];
    }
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
