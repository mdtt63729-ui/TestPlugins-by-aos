/**
 * FilmyFly Provider Plugin (Nuvio-compatible)
 * Ported from CloudStream extension FilmyFly.
 *
 * Flow: webfind JSON search -> filmyfly.haus detail -> linkmake.in -> filesdl /cloud/ pages
 *       -> signed direct R2 .mkv/.mp4 link (a.download-link[href]).
 */

/* =========================================================================
   CONFIG BLOCK: If the site changes domain, update ONLY the URLs in this block.
   ========================================================================= */
var MAIN = 'https://filmyfly.haus';
var API = 'https://webfind.filmyflydla.space';
var TMDB_PROXY_URL = 'https://db.wecollege.net/3';
/* ========================================================================= */

var UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

function safeFetch(url, options, timeoutMs) {
    timeoutMs = timeoutMs || 7000;
    var timer;
    return Promise.race([
        fetch(url, options),
        new Promise(function(_, reject) {
            timer = setTimeout(function() { reject(new Error('timeout')); }, timeoutMs);
        })
    ]).then(function(r) { clearTimeout(timer); return r; }, function(e) { clearTimeout(timer); throw e; });
}

async function getText(url, headers, timeoutMs) {
    try {
        var h = Object.assign({ 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' }, headers || {});
        var res = await safeFetch(url, { headers: h }, timeoutMs || 8000);
        if (!res || !res.ok) return '';
        return await res.text();
    } catch (_) { return ''; }
}

async function getJson(url, headers, timeoutMs) {
    var txt = await getText(url, Object.assign({ 'Accept': 'application/json' }, headers || {}), timeoutMs || 8000);
    if (!txt) return null;
    try { return JSON.parse(txt); } catch (_) { return null; }
}

function normalize(t) { return String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
function stripTitle(t) { return String(t || '').replace(/\((19|20)\d{2}\)/g, '').replace(/\[[^\]]*\]/g, '').replace(/\([^)]*\)/g, '').trim(); }
function yearOf(t) { var m = String(t || '').match(/\((19|20)\d{2}\)/); return m ? m[0].slice(1, 5) : ''; }

async function resolveMetadata(tmdbId, mediaType, extraArgs) {
    var callArgs = (typeof globalThis !== 'undefined' && globalThis.__CALL_ARGS__) || {};
    extraArgs = Object.assign({}, callArgs, extraArgs || {});
    var title = extraArgs.title || extraArgs.name || '';
    var year = extraArgs.year || (extraArgs.releaseDate ? String(extraArgs.releaseDate).substring(0, 4) : '');
    var origTitle = extraArgs.originalTitle || '';
    var origLang = extraArgs.originalLanguage || extraArgs.original_language || 'hi';
    if (!title && tmdbId) {
        var type = mediaType === 'movie' ? 'movie' : 'tv';
        var data = await getJson(TMDB_PROXY_URL + '/' + type + '/' + tmdbId + '?language=en-US', {}, 8000);
        if (data) {
            title = data.title || data.name || '';
            origTitle = data.original_title || data.original_name || '';
            year = year || String(data.release_date || data.first_air_date || '').substring(0, 4);
            origLang = data.original_language || origLang;
        }
    }
    return { title: title || ('Media ' + tmdbId), origTitle: origTitle, year: year ? String(year) : '', origLang: origLang };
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
    var iy = yearOf(item.title);
    if (meta.year && iy) score += iy === String(meta.year) ? 30 : (Math.abs(parseInt(iy, 10) - parseInt(meta.year, 10)) <= 1 ? 10 : -15);
    var isSeries = /web\s*series|season|s\d{1,2}/i.test(item.title);
    if (isMovie && !isSeries) score += 10;
    if (!isMovie && isSeries) score += 10;
    return score;
}

function qualityOf(text) {
    var t = String(text || '');
    if (/2160p|4k|uhd/i.test(t)) return '4K 2160p';
    if (/1440p|2k/i.test(t)) return '1440p';
    if (/1080p|fhd/i.test(t)) return '1080p';
    if (/720p|\bhd\b/i.test(t)) return '720p';
    if (/480p/i.test(t)) return '480p';
    if (/360p/i.test(t)) return '360p';
    return 'Auto';
}

function parseParts(html) {
    var re = /(?:Part[-\s]*\d+[^<]{0,70}|Episode[-\s]*\d+[^<]{0,70}|Ep\.?\s*\d+[^<]{0,50})|href\s*=\s*["']([^"']*filesdl[^"']*)["']/gi;
    var parts = [], cur = null, m;
    while ((m = re.exec(html)) !== null) {
        if (m[1]) {
            var link = m[1].replace(/&amp;/g, '&');
            if (!cur) { cur = { label: 'Download', links: [] }; parts.push(cur); }
            if (cur.links.indexOf(link) < 0) cur.links.push(link);
        } else {
            cur = { label: m[0].trim(), links: [] };
            parts.push(cur);
        }
    }
    if (!parts.length) {
        var all = [];
        var re2 = /href\s*=\s*["']([^"']*filesdl[^"']*)["']/gi;
        while ((m = re2.exec(html)) !== null) {
            var l = m[1].replace(/&amp;/g, '&');
            if (all.indexOf(l) < 0) all.push(l);
        }
        if (all.length) parts.push({ label: 'Download', links: all });
    }
    return parts.filter(function(p) { return p.links.length; });
}

async function resolveFilesdl(url, referer) {
    if (url.indexOf('/cloud/') < 0) return null;
    var page = await getText(url, { 'Referer': referer }, 8000);
    if (!page) return null;
    var direct = (page.match(/<a[^>]+class=["'][^"']*download-link[^"']*["'][^>]+href=["']([^"']+)["']/i) ||
                  page.match(/<a[^>]+href=["']([^"']+)["'][^>]+class=["'][^"']*download-link[^"']*["']/i) || [])[1] || '';
    if (!direct) {
        var m, re = /href=["']([^"']+)["']/gi, cands = [];
        while ((m = re.exec(page)) !== null) cands.push(m[1].replace(/&amp;/g, '&'));
        for (var i = 0; i < cands.length; i++) {
            if (/r2\.dev|\.mkv|\.mp4/i.test(cands[i])) { direct = cands[i]; break; }
        }
    }
    if (!direct || !/^https?:\/\//i.test(direct)) return null;
    var qText = url + ' ' + page.replace(/<[^>]+>/g, ' ').slice(0, 4000);
    return { url: direct, quality: qualityOf(qText), pageText: page };
}

async function getStreams(tmdbId, mediaType, season, episode, extraArgs) {
    try {
        var isMovie = mediaType !== 'tv' && mediaType !== 'anime';
        var sNum = Number(season) || 1;
        var eNum = Number(episode) || 1;
        var meta = await resolveMetadata(tmdbId, mediaType, extraArgs);
        var queries = [meta.title];
        var stripped = stripTitle(meta.title);
        if (stripped && stripped !== meta.title) queries.push(stripped);

        var items = [];
        for (var qi = 0; qi < queries.length && !items.length; qi++) {
            var data = await getJson(API + '/search?q=' + encodeURIComponent(queries[qi].trim()) + '&page=1&per_page=20');
            if (data && Array.isArray(data.results)) items = data.results.filter(function(x) { return x && x.filmyfly && x.title; });
        }
        if (!items.length) return [];
        items.sort(function(a, b) { return scoreItem(b, meta, isMovie) - scoreItem(a, meta, isMovie); });

        var streams = [];
        var seen = {};
        for (var ci = 0; ci < items.length && ci < 2; ci++) {
            var detailUrl = MAIN + '/movie/' + String(items[ci].filmyfly).trim() + '/x.html';
            var detailHtml = await getText(detailUrl);
            if (!detailHtml || !/linkmake|filesdl/i.test(detailHtml)) continue;
            var lm = (detailHtml.match(/href=["']([^"']*linkmake[^"']*)["']/i) || [])[1] || '';
            if (!lm) continue;
            lm = lm.replace(/&amp;/g, '&');
            var linkPage = await getText(lm, { 'Referer': detailUrl }, 8000);
            if (!linkPage) continue;
            var parts = parseParts(linkPage);
            var links = [];
            if (parts.length) {
                var idx = isMovie ? 0 : Math.min(Math.max(eNum - 1, 0), parts.length - 1);
                links = parts[idx].links.slice();
                if (!links.length) parts.forEach(function(p) { links = links.concat(p.links); });
            }
            if (!links.length) {
                var m, re = /href=["']([^"']*filesdl[^"']*)["']/gi;
                while ((m = re.exec(linkPage)) !== null) links.push(m[1].replace(/&amp;/g, '&'));
            }
            var tasks = links.filter(function(l) { return l.indexOf('/cloud/') >= 0; }).map(function(l) {
                return resolveFilesdl(l, lm).catch(function() { return null; });
            });
            var resolved = await Promise.all(tasks);
            for (var ri = 0; ri < resolved.length; ri++) {
                var r = resolved[ri];
                if (!r || seen[r.url + '|' + r.quality]) continue;
                seen[r.url + '|' + r.quality] = true;
                var type = /\.m3u8(\?|$)/i.test(r.url) ? 'm3u8' : 'mp4';
                var epTag = 'S' + String(sNum).padStart(2, '0') + 'E' + String(eNum).padStart(2, '0');
                var titleLine = isMovie
                    ? meta.title + ' (' + (meta.year || '2024') + ')' + ' [HIN] - FilmyFly [' + r.quality + ']'
                    : meta.title + ' ' + epTag + ' [HIN] - FilmyFly [' + r.quality + ']';
                streams.push({
                    name: 'FilmyFly | Server ' + (ri + 1) + ' • [HIN] (' + r.quality + ')',
                    title: titleLine,
                    url: r.url,
                    quality: r.quality,
                    type: type,
                    provider: 'filmyfly',
                    language: 'hin',
                    headers: { 'User-Agent': UA, 'Referer': links[ri] || lm }
                });
            }
            if (streams.length) break;
        }
        return streams;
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
