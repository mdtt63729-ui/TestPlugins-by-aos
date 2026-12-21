/**
 * AllMovieLand Provider Plugin (Nuvio-compatible)
 * Ported from CloudStream extension AllMovieLand.
 *
 * Catalogue / detail API: https://mapi.elochkaigolochla.com
 *   search  /api/v1/new-search/movies?title=<q>&limit=40
 *   detail  /api/v1/movies/<id> -> result.player[] (m3u8 / iframe)
 */

/* =========================================================================
   CONFIG BLOCK: If the site changes domain, update ONLY the URLs in this block.
   ========================================================================= */
var BASE_URL = 'https://mapi.elochkaigolochla.com';
var REFERER_URL = 'https://allmovielandapp.app/';
var TMDB_PROXY_URL = 'https://db.wecollege.net/3';
/* ========================================================================= */

var UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
var API_UA = 'okhttp/4.12.0';
var HEADERS = { 'User-Agent': API_UA, 'Accept': 'application/json' };

function safeFetch(url, options, timeoutMs) {
    timeoutMs = timeoutMs || 3200;
    var timer;
    var timeoutPromise = new Promise(function(_, reject) {
        timer = setTimeout(function() { reject(new Error('timeout')); }, timeoutMs);
    });
    try {
        return Promise.race([fetch(url, options), timeoutPromise]).then(function(r) {
            clearTimeout(timer);
            return r;
        }, function(e) {
            clearTimeout(timer);
            throw e;
        });
    } catch (e) {
        clearTimeout(timer);
        return Promise.reject(e);
    }
}

async function getText(url, options, timeoutMs) {
    try {
        var res = await safeFetch(url, options, timeoutMs || 3800);
        if (!res) return '';
        if (!res.ok) return '';
        return await res.text();
    } catch (_) {
        return '';
    }
}

async function getJson(url, options, timeoutMs) {
    var txt = await getText(url, options, timeoutMs);
    if (!txt) return null;
    try { return JSON.parse(txt); } catch (_) { return null; }
}

function normalize(t) {
    return String(t || '').toLowerCase().replace(/[^a-z0-9\u0980-\u09ff]+/g, ' ').trim();
}

function stripTitle(t) {
    return String(t || '').replace(/\s*\([^)]*\)\s*$/g, '').replace(/[._]+/g, ' ').trim();
}

async function resolveMetadata(tmdbId, mediaType, extraArgs) {
    var callArgs = (typeof globalThis !== 'undefined' && globalThis.__CALL_ARGS__) || {};
    extraArgs = Object.assign({}, callArgs, extraArgs || {});
    var title = extraArgs.title || extraArgs.name || '';
    var year = extraArgs.year || (extraArgs.releaseDate ? String(extraArgs.releaseDate).substring(0, 4) : '');
    var origTitle = extraArgs.originalTitle || extraArgs.original_title || extraArgs.original_name || '';
    var origLang = extraArgs.originalLanguage || extraArgs.original_language || '';
    if (!title && tmdbId) {
        try {
            var type = mediaType === 'movie' ? 'movie' : 'tv';
            var res = await safeFetch(TMDB_PROXY_URL + '/' + type + '/' + tmdbId + '?language=en-US', { headers: { 'User-Agent': UA } }, 2600);
            if (res && res.ok) {
                var data = await res.json();
                title = data.title || data.name || '';
                origTitle = origTitle || data.original_title || data.original_name || '';
                year = year || String(data.release_date || data.first_air_date || '').substring(0, 4);
                origLang = origLang || data.original_language || '';
            }
        } catch (_) {}
    }
    return { title: title || ('Media ' + tmdbId), originalTitle: origTitle, year: year ? String(year) : '', originalLanguage: origLang };
}

function scoreCandidate(c, meta, isMovie) {
    var ct = normalize(c.title_en || c.title_ru || c.title || '');
    var target = normalize(stripTitle(meta.title));
    var orig = normalize(stripTitle(meta.originalTitle || ''));
    var score = 0;
    if (ct && target && ct === target) score += 100;
    else if (ct && target && (ct.indexOf(target) >= 0 || target.indexOf(ct) >= 0)) score += 60;
    if (orig && ct && (ct === orig || ct.indexOf(orig) >= 0 || orig.indexOf(ct) >= 0)) score += 50;
    if (target && ct) {
        var tw = target.split(' ').filter(function(w) { return w.length > 1; });
        var cw = ct.split(' ');
        var hits = 0;
        tw.forEach(function(w) { if (cw.indexOf(w) >= 0) hits++; });
        if (tw.length) score += Math.round(30 * hits / tw.length);
    }
    var cy = String(c.year || '');
    if (meta.year && cy) {
        if (cy === String(meta.year)) score += 40;
        else if (Math.abs(parseInt(cy, 10) - parseInt(meta.year, 10)) <= 1) score += 15;
        else score -= 15;
    }
    var cSerial = String(c.type || '').toLowerCase() === 'serial';
    if (isMovie && !cSerial) score += 20;
    if (!isMovie && cSerial) score += 20;
    return score;
}

function qualityLabel(raw) {
    var s = String(raw || '').toLowerCase();
    if (/2160|4k/.test(s)) return '4K 2160p';
    if (/1440|2k/.test(s)) return '1440p';
    if (/1080/.test(s)) return '1080p';
    if (/720|hd/.test(s)) return '720p';
    if (/480/.test(s)) return '480p';
    if (/360/.test(s)) return '360p';
    return 'Auto';
}

function qualityFromHeight(h) {
    h = Number(h) || 0;
    if (h >= 2000) return '4K 2160p';
    if (h >= 1300) return '1440p';
    if (h >= 1000) return '1080p';
    if (h >= 700) return '720p';
    if (h >= 460) return '480p';
    if (h > 0) return h + 'p';
    return '';
}

function parseAudio(text, origLang) {
    var u = String(text || '').toUpperCase();
    var langs = [];
    if (/\bHINDI\b|\bHIN\b/.test(u)) langs.push('HIN');
    if (/\bENGLISH\b|\bENG\b/.test(u)) langs.push('ENG');
    if (/\bTAMIL\b|\bTAM\b/.test(u)) langs.push('TAM');
    if (/\bTELUGU\b|\bTEL\b/.test(u)) langs.push('TEL');
    if (/\bMALAYALAM\b|\bMAL\b/.test(u)) langs.push('MAL');
    if (/\bKANNADA\b|\bKAN\b/.test(u)) langs.push('KAN');
    if (/\bJAPANESE\b|\bJPN\b/.test(u)) langs.push('JPN');
    if (/\bKOREAN\b|\bKOR\b/.test(u)) langs.push('KOR');
    if (/\bMULTI\b|\bDUAL\b/.test(u)) langs.push('MULTI');
    if (langs.length > 1) return { tag: 'MULTI', badge: '[MULTI] [' + langs.join(' · ') + ']' };
    if (langs.length === 1) return { tag: langs[0], badge: '[' + langs[0] + ']' };
    var map = { hi: 'HIN', en: 'ENG', ta: 'TAM', te: 'TEL', ml: 'MAL', kn: 'KAN', ja: 'JPN', ko: 'KOR' };
    var tag = map[String(origLang || '').toLowerCase()] || 'ENG';
    return { tag: tag, badge: '[' + tag + ']' };
}

async function probeMasterQuality(url, headers) {
    try {
        var res = await safeFetch(url, { headers: headers }, 3200);
        if (!res || !res.ok) return '';
        var text = await res.text();
        var maxH = 0;
        var re = /RESOLUTION=\d+x(\d+)/g;
        var m;
        while ((m = re.exec(text)) !== null) {
            var h = parseInt(m[1], 10) || 0;
            if (h > maxH) maxH = h;
        }
        return maxH > 0 ? qualityFromHeight(maxH) : '';
    } catch (_) {
        return '';
    }
}

async function searchCandidates(title) {
    var queries = [title];
    var stripped = stripTitle(title);
    if (stripped && stripped !== title) queries.push(stripped);
    var words = stripped.split(/\s+/).filter(Boolean);
    if (words.length > 2) queries.push(words.slice(0, 2).join(' '));

    for (var i = 0; i < queries.length; i++) {
        var url = BASE_URL + '/api/v1/new-search/movies?title=' + encodeURIComponent(queries[i].trim()) + '&limit=40';
        var data = await getJson(url, { headers: HEADERS }, 3000);
        var arr = data && Array.isArray(data.results) ? data.results : [];
        if (arr.length) return arr;
    }
    return [];
}

async function getStreams(tmdbId, mediaType, season, episode, extraArgs) {
    try {
        var isMovie = mediaType !== 'tv' && mediaType !== 'anime';
        var sNum = Number(season) || 1;
        var eNum = Number(episode) || 1;
        var callArgs = (typeof globalThis !== 'undefined' && globalThis.__CALL_ARGS__) || {};
        extraArgs = Object.assign({}, callArgs, extraArgs || {});
        var meta = await resolveMetadata(tmdbId, mediaType, extraArgs);
        var candidates = await searchCandidates(meta.title);
        if (!candidates.length && meta.originalTitle && normalize(meta.originalTitle) !== normalize(meta.title)) {
            candidates = await searchCandidates(meta.originalTitle);
        }
        if (!candidates.length) return [];

        candidates.sort(function(a, b) { return scoreCandidate(b, meta, isMovie) - scoreCandidate(a, meta, isMovie); });
        var best = candidates[0];
        var mediaId = best.kinopoisk_id || best.id;
        if (!mediaId) return [];

        var detail = await getJson(BASE_URL + '/api/v1/movies/' + mediaId, { headers: HEADERS }, 3000);
        var res = detail && detail.result;
        if (!res) return [];
        var players = Array.isArray(res.player) ? res.player : [];
        if (!players.length) return [];

        var streams = [];
        var seen = {};
        var audio = parseAudio((meta.title || '') + ' ' + (meta.originalTitle || ''), meta.originalLanguage);
        var tasks = players.map(async function(p) {
            if (!p || !p.url || !/^https?:\/\//i.test(p.url)) return null;
            var url = p.url;
            var isHls = String(p.source || '').toLowerCase() === 'm3u8' || /\.m3u8(\?|$)/i.test(url) || /\/getm3u8\//i.test(url);
            if (!isHls) return null;
            var headers = {
                'User-Agent': UA,
                'Referer': REFERER_URL,
                'Origin': REFERER_URL.replace(/\/$/, '')
            };
            var rawQuality = qualityLabel(p.quality);
            if (rawQuality === 'Auto' || rawQuality === '720p') {
                var probed = await probeMasterQuality(url, headers);
                if (probed) rawQuality = probed;
            }
            var translator = String(p.translator || '').trim() || ('Server ' + (Number(p.server) || 1));
            var badge = parseAudio(translator, '').badge || audio.badge;
            var key = url + '|' + rawQuality;
            if (seen[key]) return null;
            seen[key] = true;
            var epTag = 'S' + String(sNum).padStart(2, '0') + 'E' + String(eNum).padStart(2, '0');
            var titleLine = isMovie
                ? meta.title + ' (' + (meta.year || '2024') + ')' + ' ' + badge + ' - AllMovieLand ' + translator + ' [' + rawQuality + ']'
                : meta.title + ' ' + epTag + ' ' + badge + ' - AllMovieLand ' + translator + ' [' + rawQuality + ']';
            return {
                name: 'AllMovieLand | ' + translator + ' • ' + badge + ' (' + rawQuality + ')',
                title: titleLine,
                url: url,
                quality: rawQuality,
                type: 'm3u8',
                provider: 'allmovieland',
                language: audio.tag.toLowerCase(),
                headers: headers
            };
        });
        var settled = await Promise.all(tasks);
        for (var i = 0; i < settled.length; i++) {
            if (settled[i]) streams.push(settled[i]);
        }
        return streams;
    } catch (_) {
        return [];
    }
}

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
