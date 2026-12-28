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
    timeoutMs = timeoutMs || 7000;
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
        var res = await safeFetch(url, options, timeoutMs || 8000);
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
        var data = await getJson(url, { headers: HEADERS }, 4200);
        var arr = data && Array.isArray(data.results) ? data.results : [];
        if (arr.length) return arr;
    }
    return [];
}


function amlExtractHdvb(body) {
    if (!body) return null;
    var m = body.match(/new\s+HDVBPlayer\s*\(\s*(\{[\s\S]*?\})\s*\)\s*;/);
    if (!m) return null;
    var txt = m[1];
    try { return JSON.parse(txt); } catch (_) {}
    // fallback: pull the needed fields
    var get = function(k) {
        var mm = txt.match(new RegExp('"' + k + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"'));
        if (!mm) return '';
        try { return JSON.parse('"' + mm[1] + '"'); } catch (_) { return mm[1].replace(/\\\\\\//g, '/'); }
    };
    var obj = { file: get('file'), key: get('key') };
    return obj.file ? obj : null;
}

async function amlHdvbPost(origin, file, key, referer, timeoutMs) {
    var url = file;
    if (/^~|^#/.test(file)) url = origin + '/playlist/' + file.slice(1) + '.txt';
    else if (file.indexOf('//') === 0) url = 'https:' + file;
    else if (file.indexOf('/') === 0) url = origin + file;
    var res = await safeFetch(url, {
        method: 'POST',
        headers: {
            'User-Agent': UA,
            'Referer': referer,
            'Origin': origin,
            'Content-type': 'application/x-www-form-urlencoded',
            'X-CSRF-TOKEN': key || ''
        }
    }, timeoutMs || 8000).catch(function() { return null; });
    if (!res || !res.ok) return '';
    var t = '';
    try { t = await res.text(); } catch (_) {}
    return String(t || '').trim();
}

function amlCollectPlaylistEntries(node, out, ctx, depth) {
    if (!node || depth > 5) return;
    if (Array.isArray(node)) {
        for (var i = 0; i < node.length; i++) amlCollectPlaylistEntries(node[i], out, ctx, depth + 1);
        return;
    }
    if (typeof node !== 'object') return;
    var next = {
        season: ctx.season,
        episode: ctx.episode,
        seasonTitle: ctx.seasonTitle,
        episodeTitle: ctx.episodeTitle
    };
    if (node.episode !== undefined && node.episode !== null && String(node.episode).trim() !== '') next.episode = parseInt(node.episode, 10) || ctx.episode;
    if (node.season !== undefined && node.season !== null && String(node.season).trim() !== '') next.season = parseInt(node.season, 10) || ctx.season;
    var ttl = String(node.title || node.name || '');
    if (/^season\s*\d+/i.test(ttl)) next.season = parseInt((ttl.match(/\d+/) || [])[0], 10) || ctx.season;
    if (node.file && typeof node.file === 'string') {
        out.push({
            file: node.file,
            title: ttl,
            translator: String(node.translator || ''),
            season: ctx.season,
            episode: ctx.episode,
            folderTitle: ctx.episodeTitle || ctx.seasonTitle || ''
        });
    }
    if (node.folder || node.folders || node.children) {
        var kids = node.folder || node.folders || node.children;
        var childCtx = Object.assign({}, next, {
            seasonTitle: next.season !== ctx.season ? ttl : ctx.seasonTitle,
            episodeTitle: (next.episode !== ctx.episode && next.episode !== undefined) ? ttl : ctx.episodeTitle
        });
        if (Array.isArray(kids)) {
            for (var k = 0; k < kids.length; k++) {
                var kid = kids[k];
                if (kid && typeof kid === 'object' && (kid.episode !== undefined || kid.title || kid.file)) {
                    amlCollectPlaylistEntries(kid, out, childCtx, depth + 1);
                } else {
                    amlCollectPlaylistEntries(kid, out, next, depth + 1);
                }
            }
        }
    }
}

function amlLabelForEntry(entry, idx) {
    var t = String(entry.title || '').trim();
    if (t && !/^\d+$/.test(t) && !/^\d+\s*episode/i.test(t)) {
        if (/hindi/i.test(t)) return 'Hindi';
        if (/english/i.test(t)) return 'English';
        if (/tamil/i.test(t)) return 'Tamil';
        if (/telugu/i.test(t)) return 'Telugu';
        if (/russian/i.test(t)) return 'Russian';
        return t.slice(0, 24);
    }
    var tr = String(entry.translator || '').trim();
    if (tr === '5') return 'Hindi';
    if (tr === '1') return 'English';
    return 'Server ' + (idx + 1);
}

async function amlResolveHdvbPlayer(iframeUrl, pageReferer, isMovie, sNum, eNum, meta, addStream, deadlineAt) {
    var page = await getText(iframeUrl, { headers: { 'User-Agent': UA, 'Referer': pageReferer, 'Accept': 'text/html,*/*' } }, 3500);
    if (!page) return;
    var opts = amlExtractHdvb(page);
    if (!opts || !opts.file) {
        // page may already expose direct m3u8
        var dm = page.match(/https?:\/\/[^"'\s<>\\]+\.m3u8[^"'\s<>\\]*/i);
        if (dm && isMovie) addStream('AllMovieLand', 'm3u8', 'Auto', dm[0], 'ENG');
        return;
    }
    var origin = '';
    try { origin = new URL(iframeUrl).origin; } catch (_) {}
    var key = opts.key || '';
    var raw = await amlHdvbPost(origin, opts.file, key, iframeUrl, 3800);
    if (!raw) return;

    // Direct URL returned for movies / single-file players
    if (/^https?:\/\//i.test(raw) && !/\s/.test(raw)) {
        if (isMovie) addStream('AllMovieLand', 'm3u8', 'Auto', raw.split('\n')[0].trim(), 'ENG');
        return;
    }
    var playlist = null;
    if (/^[\{\[]/.test(raw)) {
        try { playlist = JSON.parse(raw); } catch (_) {}
    }
    if (playlist) {
        var entries = [];
        amlCollectPlaylistEntries(playlist, entries, { season: 0, episode: 0 }, 0);
        var picked = entries;
        if (!isMovie) {
            var epMatch = entries.filter(function(en) { return en.episode === eNum && (!en.season || en.season === sNum); });
            if (!epMatch.length) epMatch = entries.filter(function(en) { return en.episode === eNum; });
            if (!epMatch.length && entries.length && !entries.some(function(en) { return en.episode; })) epMatch = entries;
            picked = epMatch;
        }
        picked = picked.slice(0, 6);
        var epTasks = picked.map(function(entry, idx) {
            return (async function() {
                if (Date.now() > deadlineAt) return;
                var resp = await amlHdvbPost(origin, entry.file, key, iframeUrl, 3000);
                if (!resp) return;
                var url = '';
                if (/^https?:\/\//i.test(resp)) url = resp.split(/\s+/)[0].trim();
                else {
                    var mm = resp.match(/https?:\/\/[^"'\s<>\\]+(?:\.m3u8|\.mp4)[^"'\s<>\\]*/i);
                    if (mm) url = mm[0];
                }
                if (!url) return;
                var label = amlLabelForEntry(entry, idx);
                addStream(label, /\.mp4(\?|$)/i.test(url) ? 'mp4' : 'm3u8', 'Auto', url, label === 'Hindi' ? 'HIN' : (label === 'English' ? 'ENG' : 'MULTI'));
            })().catch(function() {});
        });
        await Promise.race([Promise.all(epTasks), new Promise(function(r) { setTimeout(r, Math.max(300, Math.min(3500, deadlineAt - Date.now()))); })]);
    } else if (isMovie) {
        var mm2 = raw.match(/https?:\/\/[^"'\s<>\\]+(?:\.m3u8|\.mp4)[^"'\s<>\\]*/i);
        if (mm2) addStream('AllMovieLand', 'm3u8', 'Auto', mm2[0], 'ENG');
    }
}

async function getStreams(tmdbId, mediaType, season, episode, extraArgs) {
    var __T0 = Date.now();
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

        var scored = candidates.map(function(c) { return { c: c, score: scoreCandidate(c, meta, isMovie) }; });
        scored.sort(function(a, b) { return b.score - a.score; });
        var best = scored[0].c;
        if (scored[0].score < 75) return [];
        // Guard against unrelated fuzzy match (e.g. "Breaking" instead of "Breaking Bad")
        var targetNorm = normalize(stripTitle(meta.title));
        var candNorm = normalize(best.title_en || best.title_ru || best.title || '');
        if (targetNorm && candNorm) {
            var tw = targetNorm.split(' ').filter(function(w) { return w.length > 1; });
            var hits = tw.filter(function(w) { return candNorm.indexOf(w) >= 0; }).length;
            if (tw.length && hits / tw.length < 0.6) return [];
        }
        var mediaId = best.kinopoisk_id || best.id;
        if (!mediaId) return [];

        var detail = await getJson(BASE_URL + '/api/v1/movies/' + mediaId, { headers: HEADERS }, 4200);
        var res = detail && detail.result;
        if (!res) return [];
        var players = Array.isArray(res.player) ? res.player : [];
        if (!players.length) return [];

        var streams = [], seen = {};
        var finalTitle = isMovie
            ? meta.title + ' (' + (meta.year || '2024') + ')'
            : meta.title + ' S' + String(sNum).padStart(2, '0') + 'E' + String(eNum).padStart(2, '0');
        var addStream = function(label, type, quality, url, langTag) {
            if (!url || seen[url] || !/^https?:\/\//i.test(url)) return;
            seen[url] = true;
            var q = quality && quality !== 'Auto' ? quality : (qualityLabel('') || 'Auto');
            var tag = langTag || 'ENG';
            var headers = { 'User-Agent': UA, 'Referer': REFERER_URL, 'Origin': REFERER_URL.replace(/\/$/, '') };
            var obj = {
                name: 'AllMovieLand | ' + label + ' [' + tag + '] (' + q + ')',
                title: finalTitle + ' [' + tag + '] - AllMovieLand ' + label + ' [' + q + ']',
                url: url,
                quality: q,
                type: type || 'm3u8',
                provider: 'allmovieland',
                language: tag.toLowerCase(),
                headers: headers,
                subtitles: []
            };
            streams.push(obj);
            __pushPartial(obj);
        };

        var deadlineAt = __T0 + 10200;
        var tasks = players.slice(0, 5).map(function(p) {
            return (async function() {
                if (!p || !p.url || !/^https?:\/\//i.test(p.url)) return;
                var url = p.url;
                var label = String(p.translator || '').trim() || ('Player ' + (Number(p.server) || 1));
                var src = String(p.source || '').toLowerCase();
                var isHls = src === 'm3u8' || /\.m3u8(\?|$)/i.test(url) || /\/getm3u8\//i.test(url);
                if (isHls) {
                    var rawQuality = qualityLabel(p.quality);
                    if ((rawQuality === 'Auto' || rawQuality === '720p') && Date.now() < deadlineAt - 1500) {
                        var probed = await probeMasterQuality(url, { 'User-Agent': UA, 'Referer': REFERER_URL });
                        if (probed) rawQuality = probed;
                    }
                    addStream(label, 'm3u8', rawQuality, url, parseAudio(label, '').tag);
                    return;
                }
                if (src === 'iframe' || /\/play\//i.test(url) || /player/i.test(url)) {
                    await amlResolveHdvbPlayer(url, REFERER_URL, isMovie, sNum, eNum, meta, function(lbl, type, q, u, tag) {
                        addStream(label + ' ' + lbl, type, q, u, tag);
                    }, deadlineAt);
                }
            })().catch(function() {});
        });
        await Promise.race([
            Promise.all(tasks),
            new Promise(function(resolve) { setTimeout(resolve, Math.max(400, deadlineAt - Date.now())); })
        ]);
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
